"""A records page says when the server answered, on the clock that stamps every BabyRecord created_at."""

from datetime import UTC, datetime, timedelta
from itertools import count

import pytest

from tests import test_baby_integration as shared
from tests.test_baby_ask_tools import HEADERS, add

baby_api = shared.baby_api
pytestmark = pytest.mark.skipif(not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required")


def moment(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


async def test_a_records_page_says_when_the_server_answered(baby_api):
    entry = await add(baby_api, HEADERS, kind="journal", title="Night")
    first = await baby_api.client.get("/api/v1/baby/records", headers=HEADERS)
    assert first.status_code == 200, first.text
    page = first.json()
    logged = next(row["created_at"] for row in page["items"] if row["id"] == entry)
    now = moment(page["server_now"])
    assert now.tzinfo is not None
    # After everything the page holds, on the same clock.
    assert now >= moment(logged)
    second = (await baby_api.client.get("/api/v1/baby/records", headers=HEADERS)).json()
    assert moment(second["server_now"]) > now


async def test_an_empty_page_still_says_when(baby_api):
    response = await baby_api.client.get("/api/v1/baby/records?kinds=feeding", headers=HEADERS)
    assert response.status_code == 200, response.text
    assert response.json()["items"] == []
    assert moment(response.json()["server_now"]).tzinfo is not None


async def test_server_now_is_the_api_hosts_clock_that_stamps_created_at_not_the_databases(baby_api, monkeypatch):
    """In production the API host and the database are two machines. Moving the API's clock far ahead moves both together."""
    ahead = datetime.now(UTC) + timedelta(days=3650)
    ticks = count()

    def far_ahead():
        return ahead + timedelta(milliseconds=next(ticks))

    monkeypatch.setattr("app.domains.baby.lifecycle.now", far_ahead)
    monkeypatch.setattr("app.domains.baby.router.now", far_ahead)
    entry = await add(baby_api, HEADERS, kind="journal", title="Night")
    response = await baby_api.client.get("/api/v1/baby/records", headers=HEADERS)
    assert response.status_code == 200, response.text
    page = response.json()
    logged = moment(next(row["created_at"] for row in page["items"] if row["id"] == entry))
    served = moment(page["server_now"])
    assert logged >= ahead
    assert logged <= served
    # It follows that clock, not the database's, which is still ten years behind.
    assert served >= ahead and served - ahead < timedelta(minutes=1)
