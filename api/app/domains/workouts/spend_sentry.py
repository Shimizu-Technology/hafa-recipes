"""Read-only reconciliation and alert audit for anonymous spend markers."""

import asyncio
import re
from datetime import time, timedelta

import httpx
from sqlalchemy.dialects.postgresql import insert

from app.domains.workouts import spend
from app.domains.workouts.spend_check import SpendCheckState, record_checkpoint

CHECKPOINT = "sentry_events"
OVERLAP = timedelta(hours=48)
WINDOW = timedelta(days=7)
DAY_FIELD = "tag[chst_day, string]"
EXCLUSION = f"!monitor:{spend.MARKER_MONITOR}"
READ_ERRORS = (httpx.HTTPError, TimeoutError, ValueError, TypeError, KeyError, AttributeError)


async def pages(client, resource, params, *, field=None):
    """Follow cursor values on the fixed endpoint, never a provider-supplied URL."""
    cursors = set()
    while True:
        response = await client.get(resource, params=params)
        response.raise_for_status()
        data = response.json()
        rows = data[field] if field else data
        if not isinstance(rows, list):
            raise ValueError("Invalid Sentry page")
        yield rows
        link = response.links.get("next", {})
        if link.get("results") != "true":
            return
        cursor = link.get("cursor")
        if not cursor or cursor in cursors:
            raise ValueError("Invalid Sentry cursor")
        cursors.add(cursor)
        params = params | {"cursor": cursor}


async def reconcile(client, sessions, coverage, current):
    async with sessions() as db:
        checkpoint = await db.get(SpendCheckState, CHECKPOINT)
    previous = checkpoint.recorded_at if checkpoint else coverage
    start, end = max(coverage, previous - OVERLAP), min(current, previous + WINDOW)
    days = set()
    try:
        if start < end:
            async with asyncio.timeout(20):
                async for rows in pages(client, "events/", {
                    "dataset": "errors", "environment": "production",
                    "field": [DAY_FIELD, "count()"], "query": f"monitor:{spend.MARKER_MONITOR}",
                    "start": start.isoformat(), "end": end.isoformat(), "per_page": 100,
                }, field="data"):
                    for row in rows:
                        day = spend.parse_chst_day(row.get(DAY_FIELD, row.get("tag[chst_day,string]", row.get("chst_day"))))
                        if day is None:
                            raise ValueError("Invalid Sentry dispatch day")
                        days.add(day)
    except READ_ERRORS:
        return {"status": "SENTRY_QUERY_FAILED", "through": checkpoint.recorded_at.isoformat() if checkpoint else None}

    local_start = coverage.astimezone(spend.CHST)
    async with sessions.begin() as db:
        for day in sorted(days):
            await db.execute(insert(spend.SpendDay).values(
                chst_day=day, marker_gap=True,
                partial_coverage=day == local_start.date() and local_start.time() != time.min,
            ).on_conflict_do_update(index_elements=[spend.SpendDay.chst_day], set_={"marker_gap": True}))
        await record_checkpoint(db, CHECKPOINT, end)
    return {"status": "CATCH_UP" if end < current else "ok", "through": end.isoformat()}


def email_groups(rule):
    return [group for group in rule["actionFilters"] if any(
        action["type"] == "email" and action.get("status", "active") == "active"
        for action in group["actions"]
    )]


def has_exclusion(group):
    return group["logicType"] == "all" and any(
        condition.get("type") == "tagged_event"
        and condition.get("comparison") == {"key": "monitor", "match": "ne", "value": spend.MARKER_MONITOR}
        and condition.get("conditionResult") is True
        for condition in group["conditions"]
    )


def metric_excluded(monitor):
    for source in monitor["dataSources"]:
        query = source["queryObj"]["snubaQuery"]
        if {"default", "error"}.intersection(query["eventTypes"]):
            # Require a single top-level conjunction as specified in the runbook.
            if query["query"] != EXCLUSION and not re.fullmatch(
                rf"\(.+\) AND {re.escape(EXCLUSION)}", query["query"],
            ):
                return False
    return True


async def audit_alerts(client):
    try:
        async with asyncio.timeout(20):
            rules, monitors = [], []
            async for rows in pages(client, "workflows/", {"type": "alert", "per_page": 100}):
                rules.extend(rule for rule in rows if rule["enabled"] and email_groups(rule))
            if not rules:
                return "ok"
            async for rows in pages(client, "detectors/", {"per_page": 100}):
                monitors.extend(rows)
            for rule in rules:
                sources = [item for item in monitors if rule["id"] in item["workflowIds"]]
                if (not sources or any(item["type"] in {"error", "issue_stream"} for item in sources)) and not all(
                    has_exclusion(group) for group in email_groups(rule)
                ):
                    return "SENTRY_ALERT_FILTER_MISSING"
                if any(item["type"] == "metric_issue" and not metric_excluded(item) for item in sources):
                    return "SENTRY_ALERT_FILTER_MISSING"
    except READ_ERRORS:
        return "SENTRY_ALERT_AUDIT_FAILED"
    return "ok"


async def check(sessions, settings, current):
    token = settings.workouts_spend_sentry_token
    org = settings.workouts_spend_sentry_org
    project = settings.workouts_spend_sentry_project
    if (token is None or not token.get_secret_value().strip()
            or not re.fullmatch(r"[a-zA-Z0-9_-]+", org) or not re.fullmatch(r"[1-9][0-9]*", project)):
        return {"status": "SENTRY_NOT_CONFIGURED", "through": None, "alert_filter": "SENTRY_NOT_CONFIGURED"}
    async with httpx.AsyncClient(
        base_url=f"https://sentry.io/api/0/organizations/{org}/",
        headers={"Authorization": f"Bearer {token.get_secret_value()}"},
        params={"project": project},
        timeout=8,
        follow_redirects=False,
    ) as client:
        result = await reconcile(client, sessions, settings.workouts_spend_coverage_start, current)
        return result | {"alert_filter": await audit_alerts(client)}
