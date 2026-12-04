"""Internal Workouts AI spend check."""

import asyncio
import secrets

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from app.ai_governance import ai_request_context
from app.config import get_settings
from app.db import AsyncSessionLocal
from app.domains.workouts import spend, spend_check

router = APIRouter(include_in_schema=False)


@router.post("/internal/workouts-ai-spend/check")
async def check_workouts_spend(request: Request):
    def response(status, *, error=None, result=None):
        return JSONResponse(
            result if result is not None else {"status": "failed", "error_code": error},
            status_code=status,
            headers={"Cache-Control": "no-store"},
        )

    settings = get_settings()
    token = settings.workouts_spend_check_token
    if token is None or not token.get_secret_value().strip():
        return response(503, error="DISABLED")
    if not secrets.compare_digest(
        request.headers.get("authorization", "").encode(),
        f"Bearer {token.get_secret_value()}".encode(),
    ):
        return response(401, error="UNAUTHORIZED")

    try:
        async with asyncio.timeout(130):
            if request.scope["query_string"]:
                return response(400, error="INVALID_INPUT")
            async for chunk in request.stream():
                if chunk:
                    return response(400, error="INVALID_INPUT")
            key = settings.workouts_spend_resend_key
            coverage = settings.workouts_spend_coverage_start
            if (key is None or not key.get_secret_value().strip()
                    or not settings.workouts_spend_email_from.strip()
                    or not settings.workouts_spend_email_to.strip()
                    or coverage is None or coverage > spend.now()):
                return response(503, error="DISABLED")
            with ai_request_context(route="/internal/workouts-ai-spend/check"):
                result = await spend_check.check(AsyncSessionLocal, settings)
    except Exception:
        return response(503, error="CHECK_FAILED")
    return response(200 if result["status"] == "ok" else 503, result=result)
