#!/usr/bin/env python3
"""Run the Baby QA API on loopback and optionally inject 401s on Baby routes."""

import os
import re
from pathlib import Path
from urllib.parse import urlsplit

import uvicorn
from app.config import get_settings
from dotenv import load_dotenv
from starlette.responses import JSONResponse


def main():
    load_dotenv(os.environ["BABY_VERIFY_ENV_FILE"])
    settings = get_settings()
    db = urlsplit(settings.database_url)
    clerk = settings.clerk_environments
    if (
        settings.environment != "development"
        or not settings.baby_api_enabled
        or db.hostname != "127.0.0.1"
        or db.query
        or not re.fullmatch(r"/hafa_baby_verify_[a-z0-9]+", db.path)
        or len(clerk) != 1
        or clerk[0].name != "development"
        or not re.fullmatch(
            r"https://[a-z0-9-]+\.clerk\.accounts\.dev", clerk[0].issuer
        )
    ):
        raise SystemExit(
            "Use the dedicated loopback Baby database and development Clerk only."
        )

    from app.main import app

    fault = Path(os.environ["BABY_VERIFY_401_FILE"])

    async def local_api(scope, receive, send):
        if (
            scope["type"] == "http"
            and scope["path"].startswith("/api/v1/baby/")
            and fault.is_file()
        ):
            print("Baby QA: sent controlled 401", flush=True)
            response = JSONResponse(
                {"detail": "QA session expired"},
                status_code=401,
                headers={"WWW-Authenticate": "Bearer"},
            )
            await response(scope, receive, send)
            return
        await app(scope, receive, send)

    print(
        f"Baby QA database {db.path[1:]} on {db.hostname}:{db.port or 5432}", flush=True
    )
    uvicorn.run(
        local_api, host="127.0.0.1", port=int(os.environ["BABY_VERIFY_API_PORT"])
    )


if __name__ == "__main__":
    main()
