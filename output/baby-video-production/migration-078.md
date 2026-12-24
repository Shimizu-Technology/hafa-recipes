# Håfa Baby video rollout and migration 078

On December 23, 2026, production served `deb79b8c9efdd3acfe9108d1202b3f35fed283be`. Git verified that the deployed commit contains the #1354 merge.

| Production check | HTTP status |
| --- | --- |
| `/up` | 200 |
| `/health` | 200 |
| `/api/recipes/?limit=1` without authentication | 401 |
| `/api/v1/baby/bootstrap` without authentication | 401 |

## Backup and restore point

Restore reference **`baby-video-078-20261223T071435Z`**. The private recovery record contains the reference-to-WAL mapping, a pre-migration inventory, and the backup archive. The read-only preflight against the direct Neon endpoint confirmed migration 073 and its attachment table. Both the 078 marker and the video upload table were absent.

The custom-format backup was 2,896,553 bytes and had mode `0600`. The archive listing included the Recipes data, Baby attachments, and schema migration history. `pg_restore` decoded the entire archive offline successfully.

## First failed step

The apply process ran only `migrations.078_add_baby_video_uploads` and exited with status 1. Its minimal process environment omitted the required `OPENAI_API_KEY` setting. A local import with synthetic settings reproduced the error before database initialization. Adding a synthetic value let the import succeed without a database connection.

## Authorized retry

On December 23, 2026, a read-only check confirmed that production uses `schema_migrations` and has no `alembic_version` table. The inventory matched the backup exactly, with 080 the highest recorded version and no 078 marker, table, columns, or constraints. The backup was less than an hour old, so the retry used the same restore point.

A local import validated the required non-database setting with a synthetic value. The production command then ran only `migrations.078_add_baby_video_uploads` against the direct Neon endpoint. It recorded version 078 and created `baby_video_uploads` with `attachment_id` (UUID primary key), `size_bytes` (bigint), `part_bytes` (integer), nullable `upload_id` (text), and `created_at` (timestamp with time zone). Read-only verification confirmed both size checks and the cascading attachment foreign key. The migration inventory changed only by the addition of 078.

At 07:20 UTC, the API still served the #1354 merge above. Both health checks returned 200, and both unauthenticated routes returned 401.
