# Håfa Baby production video flag

On December 23, 2026, the production flag `BABY_VIDEO_UPLOADS_ENABLED` changed from absent (the default is false) to `true`. Render readback confirmed the setting. `BABY_VIDEO_ALLOWANCE_GB` remained at its default of 100 GB.

The pre-change release and the flag redeploy both used `deb79b8c9efdd3acfe9108d1202b3f35fed283be`, the #1354 merge. Render marked the new deploy live, and at 07:36 UTC the public release endpoint matched that commit.

| Production check | HTTP status |
| --- | --- |
| `/up` | 200 |
| `/health` | 200 |
| `/api/recipes/?limit=1` without authentication | 401 |
| `/api/v1/baby/bootstrap` without authentication | 401 |

A local synthetic check exercised the deployed source's bootstrap expression with the flag enabled. Only an active membership with the 078 table present and storage configured received `video_uploads_available=true`. It also checked inactive membership, missing schema, and unavailable storage. The test used synthetic inputs without a database connection. An authenticated production bootstrap was skipped to avoid account writes.
