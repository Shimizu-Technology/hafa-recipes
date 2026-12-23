"""Private asset bytes: existing S3 in production, explicit local QA directory."""

import asyncio
import os
import re
import shutil
from pathlib import Path
from uuid import uuid4

from botocore.exceptions import ClientError

from app.config import get_settings
from app.services.storage import StorageCleanupError, storage_service

PREFIX = re.compile(
    r"^baby-private/[0-9a-f]{64}/[1-9][0-9]*/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/$"
)


def local_root():
    settings = get_settings()
    configured = getattr(settings, "baby_local_storage_dir", None)
    if not configured:
        return None
    if settings.environment == "production":
        raise RuntimeError("Baby local file storage is forbidden in production")
    path = Path(configured)
    if (
        not path.is_absolute()
        or not path.is_dir()
        or path.is_symlink()
        or path.resolve() in {Path("/"), Path.home()}
    ):
        raise RuntimeError("Baby local storage requires an existing absolute task-owned directory")
    return path.resolve()


def local_path(key):
    root = local_root()
    if root is None:
        return None
    # Keys are server-generated; reject symlink escape even in a QA directory.
    result = (root / key).resolve()
    if not result.is_relative_to(root) or result == root:
        raise RuntimeError("Invalid private asset path")
    return result


def available(service=None):
    return local_root() is not None or (service or storage_service).is_enabled


def put(key, payload, mime, *, service=None):
    path = local_path(key)
    if path is not None:
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary = path.parent / (".upload-" + uuid4().hex)
        try:
            with temporary.open("xb") as handle:
                os.chmod(temporary, 0o600)
                handle.write(payload)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temporary, path)
        finally:
            temporary.unlink(missing_ok=True)
        return
    service = service or storage_service
    service.client.put_object(
        Bucket=service.bucket_name,
        Key=key,
        Body=payload,
        ContentType=mime,
        ServerSideEncryption="AES256",
        CacheControl="private, no-store",
    )


def read(key, size, *, service=None):
    path = local_path(key)
    if path is not None:
        with path.open("rb") as handle:
            return handle.read(size + 1)
    service = service or storage_service
    stream = service.client.get_object(Bucket=service.bucket_name, Key=key)["Body"]
    try:
        return stream.read(size + 1)
    finally:
        stream.close()


class PartsMissing(Exception):
    """Parts that never arrived, or arrived at the wrong size. Sending one again replaces it."""

    def __init__(self, numbers):
        super().__init__(f"{len(numbers)} parts missing")
        self.numbers = numbers


def _gone(error, *codes):
    return error.response.get("Error", {}).get("Code") in codes


def begin_multipart(key, mime):
    if (path := local_path(key)) is not None:
        (path.parent / "parts").mkdir(parents=True, exist_ok=True)
        return "local"
    return storage_service.client.create_multipart_upload(
        Bucket=storage_service.bucket_name, Key=key, ContentType=mime,
        ServerSideEncryption="AES256", CacheControl="private, no-store")["UploadId"]


def part_url(key, upload_id, number, size, seconds):
    """The length is signed too, so S3 refuses a PUT of any other size."""
    return storage_service.presign_client.generate_presigned_url("upload_part", ExpiresIn=seconds, Params={
        "Bucket": storage_service.bucket_name, "Key": key, "UploadId": upload_id, "PartNumber": number, "ContentLength": size})


def playback_url(key, seconds):
    # Range is supplied by the player. Leaving it unsigned allows later seeks with the same URL.
    return storage_service.presign_client.generate_presigned_url("get_object", ExpiresIn=seconds, Params={
        "Bucket": storage_service.bucket_name, "Key": key, "ResponseCacheControl": "private, no-store",
    })


def put_local_part(key, number, payload):
    put(key.rsplit("/", 1)[0] + f"/parts/{number}", payload, None)


def list_parts(key, upload_id):
    """{number: (size, etag)}, or None when there's no open upload: it was joined, or dropped."""
    if (path := local_path(key)) is not None:
        parts = path.parent / "parts"
        return {int(item.name): (item.stat().st_size, "") for item in parts.iterdir() if item.name.isdigit()} if parts.is_dir() else None
    try:
        return {part["PartNumber"]: (part["Size"], part["ETag"])
                for page in storage_service.client.get_paginator("list_parts").paginate(
                    Bucket=storage_service.bucket_name, Key=key, UploadId=upload_id)
                for part in page.get("Parts", [])}
    except ClientError as error:
        if _gone(error, "NoSuchUpload"):
            return None
        raise


def finish_multipart(key, upload_id, sizes):
    """Join the parts and return the object's real size and first bytes, or (None, b"") if there's no object.

    Asked again after a lost answer, the upload is already gone and the joined object is simply read back.
    """
    parts = list_parts(key, upload_id)
    if parts is not None:
        if missing := [number for number, size in enumerate(sizes, 1) if parts.get(number, (None,))[0] != size]:
            raise PartsMissing(missing)
        if (path := local_path(key)) is not None:
            whole = path.parent / ".joined"
            with whole.open("wb") as target:
                for number in range(1, len(sizes) + 1):
                    with (path.parent / "parts" / str(number)).open("rb") as part:
                        shutil.copyfileobj(part, target)
            os.replace(whole, path)
            shutil.rmtree(path.parent / "parts")
        else:
            storage_service.client.complete_multipart_upload(
                Bucket=storage_service.bucket_name, Key=key, UploadId=upload_id, MultipartUpload={
                    "Parts": [{"PartNumber": number, "ETag": parts[number][1]} for number in range(1, len(sizes) + 1)]})
    return joined(key)


def joined(key):
    """A joined object's real size and first bytes, or (None, b"") if there isn't one."""
    if (path := local_path(key)) is not None:
        return (path.stat().st_size, read(key, 63)) if path.is_file() else (None, b"")
    try:
        found = storage_service.client.get_object(Bucket=storage_service.bucket_name, Key=key, Range="bytes=0-63")
    except ClientError as error:
        if _gone(error, "NoSuchKey"):
            return None, b""
        raise
    with found["Body"] as body:
        return int(found["ContentRange"].rsplit("/", 1)[1]), body.read()


def abort_multiparts(prefix):
    """Parts of an unjoined upload aren't objects, so deleting the prefix alone would leave them stored and billed."""
    client, bucket = storage_service.client, storage_service.bucket_name
    for page in client.get_paginator("list_multipart_uploads").paginate(Bucket=bucket, Prefix=prefix):
        for upload in page.get("Uploads", []):
            try:
                client.abort_multipart_upload(Bucket=bucket, Key=upload["Key"], UploadId=upload["UploadId"])
            except ClientError as error:
                if not _gone(error, "NoSuchUpload"):
                    raise


async def delete_private_prefix(prefix):
    """Called by shared durable cleanup worker under the exact asset media lock."""
    if not PREFIX.fullmatch(prefix):
        raise ValueError("Invalid Baby cleanup prefix")
    path = local_path(prefix)
    if path is not None:
        if path.exists():
            await asyncio.to_thread(shutil.rmtree, path)
        return
    if not storage_service.is_enabled:
        raise StorageCleanupError("Private object storage is not configured")
    # Only with videos on: until then the API's key may not have the multipart permissions, and every cleanup would fail.
    if getattr(get_settings(), "baby_video_uploads_enabled", False):
        await asyncio.to_thread(abort_multiparts, prefix)
    await storage_service.delete_prefix(prefix)
