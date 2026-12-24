import subprocess
import sys
import time

import pytest

from app.core import settings
from app.core.errors import AppError
from app.downloads.job import Progress
from app.worker import jobs, main


def add(title="T"):
    return jobs.create("download", "https://www.youtube.com/watch?v=jNQXAC9IVRw", {}, {"title": title})


@pytest.fixture
def worker(monkeypatch):
    instance = main.Worker()
    monkeypatch.setattr(main, "start", lambda _: subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"]))
    yield instance
    for process in instance.running.values():
        main.kill_tree(process)


def test_limit_order_and_cancel(worker):
    ids = [add(str(n)) for n in range(3)]
    worker.tick()
    assert list(worker.running) == ids[:2]
    process = worker.running[ids[0]]
    work = worker.workdir(ids[0])
    work.mkdir()
    jobs.request_cancel(ids[0])
    worker.tick()
    assert process.poll() is not None and not work.exists()
    assert jobs.get(ids[0])["status"] == "canceled"
    assert ids[2] in worker.running
    settings.save(settings.Settings(max_concurrent=1))
    fourth = add()
    worker.tick()
    assert fourth not in worker.running


def test_dead_process_is_reported(worker):
    job_id = add()
    worker.tick()
    main.kill_tree(worker.running[job_id])
    worker.tick()
    assert jobs.get(job_id)["status"] == "failed" and not worker.running


def test_shutdown_requeues(worker):
    job_id = add()
    worker.tick()
    worker.shutdown()
    assert jobs.get(job_id)["status"] == "queued"


def test_recover_after_crash(worker, env):
    job_id, other = add(), add()
    jobs.claim()
    (env.tmp_dir / f"job-{job_id}").mkdir()
    (env.tmp_dir / "job-huerfano").mkdir()
    worker.recover()
    assert jobs.get(job_id)["status"] == jobs.get(other)["status"] == "queued"
    assert [p.name for p in env.tmp_dir.iterdir()] == [f"job-{job_id}"]
    for _ in range(2):
        jobs.claim()
        jobs.requeue_interrupted()
    assert jobs.get(job_id)["status"] == "failed"


def test_canceled_job_stays_canceled():
    job_id = add()
    jobs.request_cancel(job_id)
    assert not jobs.update_running(job_id, progress=0.5)
    assert not jobs.finish(job_id, "done")
    assert jobs.get(job_id)["status"] == "canceled"
    with pytest.raises(AppError):
        jobs.request_cancel(job_id)


def test_cannot_cancel_while_saving():
    job_id = add()
    jobs.claim()
    jobs.update_running(job_id, stage="saving")
    with pytest.raises(AppError, match="terminando"):
        jobs.request_cancel(job_id)


def test_only_one_worker(env):
    lock = main.single_instance()
    done = subprocess.run([sys.executable, "-m", "app.worker.main"], capture_output=True, text=True, timeout=20, cwd=main.BACKEND_DIR)
    lock.close()
    assert done.returncode == 1 and "otro worker" in done.stderr


def test_progress_joins_streams():
    job_id = add()
    jobs.claim()
    progress = Progress(job_id, [900, 100])
    progress.download_hook({"status": "downloading", "downloaded_bytes": 450, "total_bytes": 900, "speed": 55})
    job = jobs.get(job_id)
    assert (job["progress"], job["total"], job["eta"]) == (0.45, 1000, 10)
    progress.download_hook({"status": "finished", "downloaded_bytes": 900, "total_bytes": 900})
    progress.last = time.monotonic() - 1
    progress.download_hook({"status": "downloading", "downloaded_bytes": 50, "total_bytes": 100})
    assert jobs.get(job_id)["progress"] == 0.95
