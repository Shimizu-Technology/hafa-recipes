"""Report unfinished video uploads; with --apply, retry cleanups that gave up. Dry-run by default.

Abandoned uploads normally need nobody: each one's cleanup job runs when it expires. This is for the exception, a job
that failed every attempt (storage was down or refused it). It prints counts only, and --apply touches nothing but the
failed jobs of videos that never finished, stopped ones included. A finished video's job is completed and can't match.

    uv run python -m app.baby_video_cleanup [--apply]
"""

import argparse
import asyncio
import json

from sqlalchemy import func, select

from app.db.database import AsyncSessionLocal
from app.domains.baby.lifecycle import now
from app.domains.baby.models import BabyAttachment
from app.domains.baby.videos import BabyVideoUpload, table_exists
from app.models.deletion import DeletionCleanupJob


async def sweep(*, apply=False, sessions=AsyncSessionLocal):
    async with sessions() as db, db.begin():
        if not await table_exists(db):
            return {"unfinished": 0, "bytes": 0, "stuck": 0, "requeued": 0}
        unfinished, size = (await db.execute(
            select(func.count(), func.coalesce(func.sum(BabyVideoUpload.size_bytes), 0))
            .join(BabyAttachment, BabyAttachment.id == BabyVideoUpload.attachment_id)
            .where(BabyAttachment.state == "pending"))).one()
        stuck = (select(DeletionCleanupJob)
                 .join(BabyAttachment, BabyAttachment.cleanup_job_id == DeletionCleanupJob.id)
                 .join(BabyVideoUpload, BabyVideoUpload.attachment_id == BabyAttachment.id)
                 .where(BabyAttachment.state != "ready", DeletionCleanupJob.status == "failed"))
        jobs = list(await db.scalars(stuck.with_for_update(of=DeletionCleanupJob) if apply else stuck))
        if apply:
            for job in jobs:
                job.status, job.attempt_count, job.completed_at = "queued", 0, None
                job.next_attempt_at = job.updated_at = now()
        return {"unfinished": unfinished, "bytes": int(size), "stuck": len(jobs), "requeued": len(jobs) if apply else 0}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--apply", action="store_true")
    print(json.dumps(asyncio.run(sweep(apply=parser.parse_args().apply))))
