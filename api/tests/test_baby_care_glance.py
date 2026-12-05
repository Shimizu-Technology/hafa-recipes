"""The widget snapshot's rules against the cases the app's careGlance, nextSide and runningFeed are tested on."""
import json
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

from app.domains.baby.care_glance import care_glance, next_side, running_feed, today_range

FIXTURE = Path(__file__).parents[2] / "baby-mobile/lib/fixtures/care-glance.json"
CASES = json.loads(FIXTURE.read_text())["cases"]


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
