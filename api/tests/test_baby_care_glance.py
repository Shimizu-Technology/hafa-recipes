"""The widget snapshot's rules against the cases the app's careGlance, nextSide and runningFeed are tested on."""
import json
from datetime import date, datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

from app.domains.baby.care_glance import (
    care_glance,
    care_stage,
    contraction_session,
    next_side,
    running_feed,
    today_range,
)

FIXTURE = Path(__file__).parents[2] / "baby-mobile/lib/fixtures/care-glance.json"
FIXTURE_DATA = json.loads(FIXTURE.read_text())
CASES, STAGE_CASES, CONTRACTION_CASES = FIXTURE_DATA["cases"], FIXTURE_DATA["stage_cases"], FIXTURE_DATA["contraction_cases"]


@pytest.mark.parametrize("case", CASES, ids=[case["name"] for case in CASES])
def test_the_api_reads_the_glance_as_the_app_does(case):
    now, zone, child = datetime.fromisoformat(case["now"]), ZoneInfo(case["time_zone"]), case["child_id"]
    rows = [{**row, "occurred_at": datetime.fromisoformat(row["occurred_at"])} for row in case["records"]]
    expected = case["expected"]
    start, end = today_range(now, zone)
    assert (start, end) == (datetime.fromisoformat(expected["today_start"]),
                            datetime.fromisoformat(expected["next_midnight"]))
    glance = care_glance(rows, child, now, zone)
    assert (glance["last_feed"] or {}).get("id") == expected["last_feed_id"]
    assert next_side(rows, child) == expected["next_side"]
    assert glance["feeds"] == expected["feeds"]
    assert glance["diaper_counts"] == expected["diapers"]
    assert [row["id"] for row in glance["open_sleeps"]] == expected["open_sleep_ids"]
    feed = running_feed(rows, child, now)
    assert (feed and {"id": feed["record"]["id"], "started_at": feed["started_at"],
                      "segments": feed["segments"]}) == expected["running_feed"]


@pytest.mark.parametrize("case", STAGE_CASES, ids=[case["name"] for case in STAGE_CASES])
def test_the_api_reads_the_widgets_stage_as_the_app_does(case):
    today = datetime.fromisoformat(case["now"]).astimezone(ZoneInfo(case["time_zone"])).date()
    dated = {key: case[key] and date.fromisoformat(case[key]) for key in ("birth_date", "due_date")}
    assert care_stage(dated["birth_date"], dated["due_date"], today) == case["expected"]


@pytest.mark.parametrize("case", CONTRACTION_CASES, ids=[case["name"] for case in CONTRACTION_CASES])
def test_the_api_reads_the_contraction_session_as_the_app_does(case):
    rows = [{**row, "occurred_at": datetime.fromisoformat(row["occurred_at"])} for row in case["records"]]
    session = contraction_session(rows, case["child_id"], datetime.fromisoformat(case["now"]))
    expected = case["expected"]
    assert session == (expected and {"count": expected["count"], "last_at": datetime.fromisoformat(expected["last_at"])})
