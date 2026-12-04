#!/usr/bin/env python3
"""Prepare or serve the isolated Recipes verification database."""

import argparse
import asyncio
import re
from urllib.parse import urlsplit

from dotenv import load_dotenv


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("env_file")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--schema", action="store_true")
    mode.add_argument("--port", type=int)
    args = parser.parse_args()

    if not load_dotenv(args.env_file):
        raise SystemExit("Could not load the Recipes verification settings.")

    from app.config import get_settings

    settings = get_settings()
    db = urlsplit(settings.database_url)
    clerk = settings.clerk_environments
    if (
        settings.environment != "development"
        or db.scheme != "postgresql"
        or db.hostname != "127.0.0.1"
        or db.query
        or db.fragment
        or not re.fullmatch(r"/hafa_recipes_verify_[a-z0-9]+", db.path)
        or settings.allow_remote_database_in_development
        or settings.clerk_primary_environment != "development"
        or len(clerk) != 1
        or clerk[0].name != "development"
        or not re.fullmatch(
            r"https://[a-z0-9-]+\.clerk\.accounts\.dev", clerk[0].issuer
        )
        or settings.deletion_cleanup_worker_enabled
    ):
        raise SystemExit(
            "Use the disposable loopback Recipes database and development Clerk only."
        )

    print(
        f"Recipes QA database {db.path[1:]} on {db.hostname}:{db.port or 5432}",
        flush=True,
    )
    if args.schema:
        from scripts.seed_development import prepare_schema

        asyncio.run(prepare_schema())
        return

    import uvicorn
    from app.main import app

    uvicorn.run(app, host="127.0.0.1", port=args.port)


if __name__ == "__main__":
    main()
