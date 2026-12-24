"""Exportación de un montaje. Cada trozo se procesa por separado y después se unen: con cien trozos usa la misma
memoria que con uno, y la imagen solo se codifica una vez."""

from __future__ import annotations

import base64
import binascii
import json
import logging
import math
import shutil
import sqlite3
import subprocess
import time
import uuid
from dataclasses import dataclass, field
from fractions import Fraction
from pathlib import Path
from typing import Any

from ..core import db, settings
from ..core.config import get_config
from ..core.errors import AppError
from ..core.files import ensure_free_space, media_path, place_file
from ..media.probe import make_thumbnail, probe
from ..worker import jobs
from . import ffmpeg
from .project import GIF_SECONDS, MIN_CLIP, Clip, ExportOptions, Project, TextImage, check, fast_problem

log = logging.getLogger("export")
RATE = 48000
AUDIO = {
    "mp3": ["-c:a", "libmp3lame", "-b:a", "192k"], "m4a": ["-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart"],
    "opus": ["-c:a", "libopus", "-b:a", "160k"], "flac": ["-c:a", "flac"], "wav": ["-c:a", "pcm_s16le", "-rf64", "auto"],
}  # fmt: skip
PNG = b"\x89PNG\r\n\x1a\n"


# --- Pedido -----------------------------------------------------------------------------------


def _checked_png(encoded: str) -> None:
    try:
        raw = base64.b64decode(encoded, validate=True)
    except (binascii.Error, ValueError) as error:
        raise AppError("Un texto ha llegado dañado.") from error
    if raw[:8] != PNG or raw[12:16] != b"IHDR":
        raise AppError("Un texto ha llegado dañado.")
    width, height = (int.from_bytes(raw[i : i + 4], "big") for i in (16, 20))
    if not (0 < width <= 8192 and 0 < height <= 8192):
        raise AppError("Un texto es demasiado grande.")


def request(project: Project, options: ExportOptions, texts: list[TextImage]) -> str:
    for text in texts:
        _checked_png(text.png)
    with db.transaction() as conn:
        found = check(conn, project)
        kind = next(iter(found.values()))["kind"]
        if kind == "audio" and options.kind != "audio":
            raise AppError("De un archivo de audio solo se puede exportar audio.")
        if options.kind == "audio" and not any(row["acodec"] for row in found.values()):
            raise AppError("Este vídeo no tiene sonido.")
        if options.kind == "gif" and project.duration > GIF_SECONDS:
            raise AppError(f"Un GIF puede durar como mucho {GIF_SECONDS} segundos.")
        if options.kind == "video" and options.mode == "fast" and (problem := fast_problem(project, found)):
            raise AppError(problem)
        first = found[project.clips[0].media_id]
        # `kind` tiene los mismos valores que en una descarga; `format` y `mode` dicen qué exportación es.
        public = {
            "kind": {"gif": "thumbnail", "frame": "thumbnail"}.get(options.kind, options.kind),
            "format": {"video": first["container"] if options.mode == "fast" else "mp4", "audio": options.audio_format,
                       "gif": "gif", "frame": "png"}[options.kind],
            "mode": options.mode, "height": options.height, "export": options.model_dump(),
        }  # fmt: skip
        info = {"title": first["title"], "channel": first["channel"], "duration": project.duration}
        job_id = jobs.insert(conn, "export", first["source_url"] or "", public, info, time.time())
        conn.execute(
            "INSERT INTO exports(job_id, project, texts) VALUES (?, ?, ?)",
            (job_id, project.model_dump_json(), json.dumps([t.model_dump() for t in texts])),
        )
        conn.executemany("INSERT INTO job_sources(job_id, media_id) VALUES (?, ?)", [(job_id, m) for m in project.media_ids])
    return job_id


# --- Cálculos ---------------------------------------------------------------------------------


def even(value: float) -> int:
    return max(2, round(value / 2) * 2)


@dataclass
class Frame:
    """Medidas de la imagen: el lienzo donde encajan los trozos, el recorte y el tamaño final."""

    width: int
    height: int
    crop: tuple[int, int, int, int] | None
    out: tuple[int, int]


def frame_for(project: Project, width: int, height: int, short: int | None = None, wide: int | None = None) -> Frame:
    width, height = even(width), even(height)
    turned = (height, width) if project.rotate in (90, 270) else (width, height)
    crop, out = None, turned
    if project.crop:
        c = project.crop
        w, h = min(even(c.w * turned[0]), turned[0]), min(even(c.h * turned[1]), turned[1])
        x, y = min(int(c.x * turned[0]) // 2 * 2, turned[0] - w), min(int(c.y * turned[1]) // 2 * 2, turned[1] - h)
        crop, out = (w, h, x, y), (w, h)
    scale = 1.0
    if short:
        scale = min(1, short / min(out))
    if wide:
        scale = min(1, wide / out[0])
    return Frame(width, height, crop, (even(out[0] * scale), even(out[1] * scale)))


def picture_filters(project: Project, frame: Frame, hdr: bool) -> list[str]:
    filters = [ffmpeg.TONEMAP] if hdr else []
    filters += [
        f"scale={frame.width}:{frame.height}:force_original_aspect_ratio=decrease:flags=bicubic",
        f"pad={frame.width}:{frame.height}:-1:-1", "setsar=1",
    ]  # fmt: skip
    filters += {0: [], 90: ["transpose=1"], 180: ["hflip", "vflip"], 270: ["transpose=2"]}[project.rotate]
    filters += ["hflip"] * project.flip_h + ["vflip"] * project.flip_v
    if frame.crop:
        filters.append("crop={}:{}:{}:{}".format(*frame.crop))
    filters += [f"scale={frame.out[0]}:{frame.out[1]}:flags=lanczos", "setsar=1"]
    return filters


def fades(clip: Clip) -> tuple[float, float]:
    """Si no caben los dos fundidos, se reparten el trozo."""
    total = clip.fade_in + clip.fade_out
    share = min(1, clip.duration / total) if total else 0
    return clip.fade_in * share, clip.fade_out * share


def sound_filters(clip: Clip, seconds: float) -> str:
    filters = [f"aresample={RATE}:async=1:first_pts=0", "aformat=sample_fmts=s16:channel_layouts=stereo"]
    speed = clip.speed
    while speed < 0.5:
        filters.append("atempo=0.5")
        speed /= 0.5
    if speed != 1:
        filters.append(f"atempo={speed:.6f}")
    if clip.volume != 1:
        filters.append(f"volume={clip.volume:.3f}")
    fade_in, fade_out = fades(clip)
    if fade_in:
        filters.append(f"afade=t=in:st=0:d={fade_in:.3f}")
    if fade_out:
        filters.append(f"afade=t=out:st={seconds - fade_out:.3f}:d={fade_out:.3f}")
    return ",".join([*filters, f"apad=whole_dur={seconds:.6f}", f"atrim=end={seconds:.6f}"])


def keyframe_before(source: Path, index: int, at: float) -> float:
    command = [get_config().tool("ffprobe"), "-v", "error", "-select_streams", str(index), "-read_intervals", f"{at:.3f}%+#1",
               "-show_entries", "packet=pts_time", "-of", "csv=p=0", str(source)]  # fmt: skip
    done = subprocess.run(command, capture_output=True, text=True, timeout=60)
    try:
        return min(max(float(done.stdout.split()[0].strip(",")), 0), at)
    except (IndexError, ValueError):
        return at


def fast_starts(project: Project) -> list[float]:
    """Dónde empezará de verdad cada trozo con el corte rápido."""
    with db.connect() as conn:
        found = check(conn, project)
    result = []
    for clip in project.clips:
        source = media_path(found[clip.media_id]["path"])
        index = ffmpeg.details(source)["video"]
        result.append(clip.start if index is None else keyframe_before(source, index, clip.start))
    return result


# --- Proceso ----------------------------------------------------------------------------------


@dataclass
class Render:
    project: Project
    options: ExportOptions
    texts: list[TextImage]
    paths: dict[str, Path]
    workdir: Path
    report: jobs.Reporter
    gpu: bool = False
    warning: str | None = None
    images: list[Path] = field(default_factory=list)

    def info(self, clip: Clip) -> dict[str, Any]:
        return ffmpeg.details(self.paths[clip.media_id])

    def write_texts(self) -> None:
        for number, text in enumerate(self.texts):
            path = self.workdir / f"text{number}.png"
            path.write_bytes(base64.b64decode(text.png))
            self.images.append(path)

    def graph(self, clip: Clip, frame: Frame, fps: Fraction, offset: float, seconds: float) -> tuple[list[str], str]:
        """Entradas adicionales y filtros de imagen de un trozo que empieza en `offset` del montaje."""
        info = self.info(clip)
        rate = f"{fps.numerator}/{fps.denominator}"
        filters = [f"setpts=PTS/{clip.speed:.6f}", f"fps={rate}:start_time=0", *picture_filters(self.project, frame, info["hdr"])]
        fade_in, fade_out = fades(clip)
        if fade_in:
            filters.append(f"fade=t=in:st=0:d={fade_in:.3f}")
        if fade_out:
            filters.append(f"fade=t=out:st={seconds - fade_out:.3f}:d={fade_out:.3f}")
        # Todo con final: ffmpeg 7 puede no terminar nunca si se deja un relleno sin límite.
        filters.append(f"tpad=stop_mode=clone:stop_duration={seconds + 1:.3f}")
        chain, last, inputs = f"[0:{info['video']}]{','.join(filters)}[v]", "v", []
        for text, image in zip(self.texts, self.images, strict=True):
            start, end = text.start - offset, text.end - offset
            if end <= 0 or start >= seconds:
                continue
            number = len(inputs) // 2 + 1
            inputs += ["-i", str(image)]
            chain += (
                f";[{number}:v]scale={frame.out[0]}:{frame.out[1]},format=rgba[t{number}]"
                f";[{last}][t{number}]overlay=0:0:eof_action=repeat:enable='gte(t,{start:.4f})*lt(t,{end:.4f})'[v{number}]"
            )
            last = f"v{number}"
        return inputs, f"{chain};[{last}]"

    def segments(self, frame: Frame | None, fps: Fraction, sound: bool, crf: int) -> tuple[list[Path], list[Path]]:
        """Un vídeo y un WAV por trozo, de duración idéntica para que no se desincronicen al unirlos."""
        videos, sounds, frames = [], [], 0
        total = self.project.duration
        encoder = ["-c:v", "libx264", "-preset", "veryfast", "-crf", str(crf), "-g", str(math.ceil(fps * 4))]
        finish = "format=yuv420p"
        if self.gpu:
            encoder = ["-c:v", "h264_vaapi", "-qp", str(crf + 1), "-g", str(math.ceil(fps * 4))]
            finish = "format=nv12,hwupload"
        done = 0.0
        for number, clip in enumerate(self.project.clips):
            info = self.info(clip)
            count = max(1, round(clip.duration * fps))
            seconds, offset = float(count / fps), float(frames / fps)
            args = ["-vaapi_device", str(ffmpeg.RENDER_NODE)] if self.gpu and frame else []
            args += ["-ss", f"{clip.start:.6f}", "-t", f"{clip.end - clip.start:.6f}", "-i", str(self.paths[clip.media_id])]
            graphs, outputs, inputs = [], [], []
            if frame:
                inputs, chain = self.graph(clip, frame, fps, offset, seconds)
                graphs.append(f"{chain}{finish}[video]")
                video = self.workdir / f"v{number}.mp4"
                outputs += ["-map", "[video]", "-frames:v", str(count), "-r", f"{fps.numerator}/{fps.denominator}",
                            *encoder, "-video_track_timescale", "90000", str(video)]  # fmt: skip
                videos.append(video)
            if sound:
                index = info["audio"]
                if index is None or clip.muted:
                    inputs += ["-f", "lavfi", "-t", f"{seconds:.6f}", "-i", f"anullsrc=r={RATE}:cl=stereo"]
                    graphs.append(f"[{inputs.count('-i')}:a]aformat=sample_fmts=s16,atrim=end={seconds:.6f}[audio]")
                else:
                    graphs.append(f"[0:{index}]{sound_filters(clip, seconds)}[audio]")
                wave = self.workdir / f"a{number}.wav"
                outputs += ["-map", "[audio]", "-c:a", "pcm_s16le", "-rf64", "auto", str(wave)]
                sounds.append(wave)
            before = done
            ffmpeg.run([*args, *inputs, "-filter_complex", ";".join(graphs), *outputs], seconds,
                       lambda part, b=before, s=seconds: self.report((b + part * s) / total * 0.95))  # fmt: skip
            frames += count
            done += clip.duration
        return videos, sounds

    def listing(self, name: str, files: list[Path]) -> list[str]:
        # Los nombres los pone este programa: no llevan comillas ni nada que escapar.
        path = self.workdir / f"{name}.txt"
        path.write_text("".join(f"file '{file.name}'\n" for file in files), encoding="utf-8")
        return ["-f", "concat", "-safe", "0", "-i", str(path)]

    def video(self) -> Path:
        first = self.info(self.project.clips[0])
        frame = frame_for(self.project, first["width"], first["height"], short=self.options.height)
        sound = any(self.info(clip)["audio"] is not None for clip in self.project.clips)
        try:
            videos, sounds = self.segments(frame, first["fps"], sound, 20)
        except ffmpeg.FfmpegError as error:
            if not self.gpu:
                raise
            log.warning("La gráfica ha fallado; se repite con el procesador: %s", error)
            self.gpu, self.warning = False, "La gráfica no ha podido con este vídeo y se ha usado el procesador."
            videos, sounds = self.segments(frame, first["fps"], sound, 20)
        target = self.workdir / "result.mp4"
        args = self.listing("videos", videos)
        if sound:
            args += [*self.listing("sounds", sounds), "-map", "1:a", *AUDIO["m4a"]]
        else:
            args += ["-movflags", "+faststart"]
        ffmpeg.run([*args, "-map", "0:v", "-c:v", "copy", str(target)])
        return target

    def audio(self) -> Path:
        _, sounds = self.segments(None, Fraction(1000), True, 0)
        target = self.workdir / f"result.{self.options.audio_format}"
        ffmpeg.run([*self.listing("sounds", sounds), *AUDIO[self.options.audio_format], str(target)])
        return target

    def gif(self) -> Path:
        self.gpu = False
        first = self.info(self.project.clips[0])
        frame = frame_for(self.project, first["width"], first["height"], wide=self.options.gif_width)
        videos, _ = self.segments(frame, Fraction(self.options.gif_fps), False, 10)
        target = self.workdir / "result.gif"
        colors = "[0:v]split[a][b];[a]palettegen[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle"
        ffmpeg.run([*self.listing("videos", videos), "-filter_complex", colors, "-loop", "0", str(target)])
        return target

    def frame(self) -> Path:
        first = self.info(self.project.clips[0])
        frame = frame_for(self.project, first["width"], first["height"])
        at, offset, clip = min(self.options.at, self.project.duration - 0.001), 0.0, self.project.clips[-1]
        for candidate in self.project.clips:
            if at < offset + candidate.duration:
                clip = candidate
                break
            offset += candidate.duration
        inside = min(max(at - offset, 0) * clip.speed, max(clip.end - clip.start - 0.05, 0))
        # Los fundidos se notan poco en una imagen suelta: se guarda el fotograma limpio.
        still = clip.model_copy(update={"start": clip.start + inside, "speed": 1, "fade_in": 0, "fade_out": 0})
        inputs, chain = self.graph(still, frame, self.info(clip)["fps"], at, 0.04)
        target = self.workdir / "result.png"
        ffmpeg.run(["-ss", f"{still.start:.6f}", "-t", "1", "-i", str(self.paths[clip.media_id]), *inputs,
                    "-filter_complex", f"{chain}format=rgb24[out]", "-map", "[out]", "-frames:v", "1", str(target)])  # fmt: skip
        return target

    def fast(self) -> Path:
        """Copia las pistas tal cual. Cada trozo empieza en el fotograma clave anterior al corte."""
        suffix = self.paths[self.project.clips[0].media_id].suffix.lower()
        target, lines, total, sound = self.workdir / f"result{suffix}", [], 0.0, False
        for clip in self.project.clips:
            source, info = self.paths[clip.media_id], self.info(clip)
            start = keyframe_before(source, info["video"], clip.start)
            # ffmpeg corta por orden de decodificación, que va adelantado cuando hay fotogramas B:
            # sin descontarlo, el final de un trozo pisa el principio del siguiente.
            stop = max(clip.end - float(info["delay"] / info["fps"]), start + MIN_CLIP)
            name = source.as_posix().replace("'", "'\\''")
            lines += [f"file '{name}'", f"inpoint {start:.6f}", f"outpoint {stop:.6f}", f"duration {clip.end - start:.6f}"]
            total += clip.end - start
            sound = info["audio"] is not None
            first = info
        listing = self.workdir / "parts.txt"
        listing.write_text("\n".join(lines) + "\n", encoding="utf-8")
        args = ["-f", "concat", "-safe", "0", "-i", str(listing), "-map", f"0:{first['video']}"]
        args += ["-map", f"0:{first['audio']}"] if sound else []
        args += ["-c", "copy", "-avoid_negative_ts", "make_zero", *(["-movflags", "+faststart"] if suffix == ".mp4" else [])]
        ffmpeg.run([*args, str(target)], total, self.report)
        return target

    def run(self) -> Path:
        self.write_texts()
        if self.options.kind == "video":
            return self.fast() if self.options.mode == "fast" else self.video()
        return {"audio": self.audio, "gif": self.gif, "frame": self.frame}[self.options.kind]()


def estimate(project: Project, options: ExportOptions, found: dict[str, sqlite3.Row]) -> int:
    """Tamaño aproximado del resultado, por lo alto."""
    if options.kind == "frame":
        return 30_000_000
    if options.kind == "audio":
        return int(project.duration * RATE * 4)
    used = 0.0
    for clip in project.clips:
        row = found[clip.media_id]
        # H.264 ocupa más que AV1 o VP9 con la misma calidad.
        grows = 1 if options.mode == "fast" or row["vcodec"] == "h264" else 2.5
        used += row["size"] * (clip.end - clip.start) / (row["duration"] or project.duration) * grows
    return int(used + project.duration * RATE * 4)


def store(job: sqlite3.Row, source: Path, render: Render, media: sqlite3.Row) -> None:
    kind = json.loads(job["options"])["kind"]
    found = probe(source)
    if not jobs.update_running(job["id"], stage="saving", speed=None, eta=None):
        raise AppError("El trabajo se ha cancelado.")
    media_id, size = uuid.uuid4().hex, source.stat().st_size
    thumbnail = get_config().thumbs_dir / f"{media_id}.jpg"
    has_thumbnail = kind != "audio" and make_thumbnail(source, thumbnail)
    labels = {"gif": "GIF", "frame": "fotograma"}
    path = place_file(source, f"{media['title']} ({labels.get(render.options.kind, 'editado')})", source.suffix)
    now = time.time()
    try:
        with db.transaction() as conn:
            conn.execute(
                "INSERT INTO media(id, kind, title, channel, source_id, source_url, path, size, duration, width, height, vcodec,"
                " acodec, container, has_thumbnail, created_at, temporary) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)",
                (media_id, "image" if kind == "thumbnail" else kind, media["title"], media["channel"], media["source_id"],
                 media["source_url"], path, size, None if kind == "thumbnail" else found["duration"], found["width"],
                 found["height"], found["vcodec"], found["acodec"], source.suffix[1:], int(has_thumbnail), now),
            )  # fmt: skip
            conn.execute(
                "UPDATE jobs SET status = 'done', stage = NULL, eta = NULL, progress = 1, media_id = ?, warning = ?,"
                " finished_at = ?, updated_at = ? WHERE id = ?",
                (media_id, render.warning, now, now, job["id"]),
            )
    except BaseException:
        media_path(path).unlink(missing_ok=True)
        thumbnail.unlink(missing_ok=True)
        raise


def run(job: sqlite3.Row) -> None:
    workdir = get_config().tmp_dir / f"job-{job['id']}"
    shutil.rmtree(workdir, ignore_errors=True)
    workdir.mkdir(parents=True)
    try:
        with db.connect() as conn:
            row = conn.execute("SELECT * FROM exports WHERE job_id = ?", (job["id"],)).fetchone()
            project = Project.model_validate_json(row["project"])
            found = check(conn, project)
        options = ExportOptions(**json.loads(job["options"])["export"])
        texts = [TextImage(**text) for text in json.loads(row["texts"])]
        preferences = settings.load()
        ensure_free_space(estimate(project, options, found), int(preferences.min_free_gb * 1e9))
        paths = {media_id: media_path(media["path"]) for media_id, media in found.items()}
        encodes = options.kind == "video" and options.mode == "precise"
        gpu = encodes and preferences.use_gpu and ffmpeg.gpu_works()
        render = Render(project, options, texts, paths, workdir, jobs.Reporter(job["id"], "exporting"), gpu)
        store(job, render.run(), render, found[project.clips[0].media_id])
    except AppError as error:
        jobs.finish(job["id"], "failed", error.message)
    except ffmpeg.FfmpegError as error:
        log.error("ffmpeg: %s", error)
        full = "No space left" in str(error)
        jobs.finish(job["id"], "failed", "El disco se ha llenado durante la exportación." if full else "ffmpeg no ha podido exportar el montaje. El detalle está en los registros del servidor.")
    except OSError as error:
        log.exception("Error de disco")
        jobs.finish(job["id"], "failed", "El disco se ha llenado durante la exportación." if error.errno == 28 else f"No se ha podido escribir el archivo: {error.strerror}.")
    finally:
        shutil.rmtree(workdir, ignore_errors=True)
