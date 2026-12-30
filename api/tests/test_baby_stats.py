"""Care totals against numbers worked out by hand, in the parent's time zone."""

from datetime import UTC, date, datetime
from types import SimpleNamespace
from uuid import uuid4
from zoneinfo import ZoneInfo

import pytest

from app.domains.baby import stats
from app.domains.baby.models import BabyChild, BabyMembership, BabyRecord
from app.domains.baby.stats import care_stats, custom_days, last_days, rolling_24h, summarize
from tests import test_baby_integration as shared
from tests.test_baby_care_summary import by_date, log
from tests.test_baby_care_summary import frozen as frozen
from tests.test_baby_care_summary import stats as range_stats

baby_api = shared.baby_api
GUAM = ZoneInfo("Pacific/Guam")
# Wednesday, Nov 4 2026, 8:00 PM on Guam.
AT = datetime(2026, 11, 4, 20, 0, tzinfo=GUAM)
needs_database = pytest.mark.skipif(
    not shared.DATABASE_URL, reason="Disposable TEST_DATABASE_URL required"
)


def guam(month, day, hour=0, minute=0):
    return datetime(2026, month, day, hour, minute, tzinfo=GUAM)


def row(kind, at, **data):
    return SimpleNamespace(id=uuid4(), kind=kind, occurred_at=at, data=data)


def breast(at, side=None, minutes=None):
    data = {"method": "breast"}
    if side:
        data["side"] = side
    if minutes is not None:
        data["duration_minutes"] = minutes
    return row("feeding", at, **data)


def bottle(at, amount, unit):
    return row("feeding", at, method="bottle", amount=amount, unit=unit)


def diaper(at, kind):
    return row("diaper", at, type=kind)


def sleep(at, end=None):
    return row("sleep", at, **({"end_at": end.isoformat()} if end else {}))


def week_rows():
    return [
        breast(guam(11, 1, 8), "left", 20),
        breast(guam(11, 1, 11), "right"),
        bottle(guam(11, 1, 14), 90, "ml"),
        breast(guam(11, 2, 7), "both", 30),
        bottle(guam(11, 4, 6), 3, "oz"),
        breast(guam(11, 4, 9), "left", 10),
        diaper(guam(11, 1, 8), "wet"),
        diaper(guam(11, 1, 9), "both"),
        diaper(guam(11, 1, 10), "dirty"),
        diaper(guam(11, 1, 11), "dry"),
        diaper(guam(11, 2, 8), "both"),
        diaper(guam(11, 4, 7), "wet"),
        sleep(guam(10, 31, 23), guam(11, 1, 7)),
        sleep(guam(11, 1, 13), guam(11, 1, 14, 30)),
        sleep(guam(11, 4, 1), guam(11, 4, 4)),
        sleep(guam(11, 4, 19)),
    ]


def check_week(result):
    # Seven finished days, Oct 28 to Nov 3. Today, Nov 4, is partial and leaves the averages alone.
    assert [day["date"] for day in result["days"]][0] == "2026-10-28"
    assert len(result["days"]) == 8
    assert [day["partial"] for day in result["days"]] == [False] * 7 + [True]
    feeding = result["feeding"]
    assert feeding == {
        "count": 6,
        "average_per_day": 2.0,  # (3 + 1) over the 2 finished days with feeds, not over 7.
        # 180, 180, 1020 and 180 minutes; Nov 2 to Nov 4 crosses an empty day and is skipped.
        "average_gap_minutes": 390.0,
        "left": 2,
        "right": 1,
        "both": 1,
        "bottle_count": 2,
        "bottles": 2,
        "bottle_ml": 90,
        "bottle_oz": 3,
        # These bottles predate saying what was in them, so they count in neither.
        "bottle_contents": {
            "formula": {"count": 0, "bottles": 0, "ml": 0, "oz": 0},
            "breast_milk": {"count": 0, "bottles": 0, "ml": 0, "oz": 0},
        },
        "breast_minutes": 60,  # The untimed right-side feed adds nothing.
        "timed_breast_feeds": 3,
        "unknown_end_feeds": 0,
        "days_logged": 2,
        "days_total": 7,
    }
    assert result["diapers"] == {
        "count": 6,
        "pee": 4,  # Wet, both, both, wet.
        "poo": 3,  # Both, dirty, both.
        "dry": 1,
        "average_per_day": 2.5,  # (4 + 1) over 2 logged days.
        "days_logged": 2,
        "days_total": 7,
    }
    by_date = {day["date"]: day for day in result["days"]}
    assert by_date["2026-11-01"]["feeding"]["count"] == 3
    assert by_date["2026-11-03"]["feeding"]["count"] == 0
    assert by_date["2026-11-01"]["diapers"] == {"count": 4, "pee": 2, "poo": 2, "dry": 1}
    # 11 PM to 7 AM splits 60 and 420 across midnight.
    assert by_date["2026-10-31"]["sleep"] == {"total_minutes": 60, "longest_minutes": 60}
    assert by_date["2026-11-01"]["sleep"] == {"total_minutes": 510, "longest_minutes": 420}
    assert by_date["2026-11-04"]["sleep"] == {"total_minutes": 180, "longest_minutes": 180}
    sleeping = result["sleep"]
    assert sleeping["total_minutes"] == 750  # 60 + 510 + 180; the open sleep adds nothing.
    assert sleeping["average_minutes_per_day"] == 285.0  # (60 + 510) over 2 logged days.
    assert sleeping["longest_minutes"] == 480  # The whole night, not its split parts.
    assert sleeping["sleeps"] == 3
    assert sleeping["days_logged"] == 2 and sleeping["days_total"] == 7
    assert [item["started_at"] for item in sleeping["open"]] == ["2026-11-04T19:00:00+10:00"]


def test_seven_days_by_hand():
    result = summarize(week_rows(), last_days(7, GUAM, AT), GUAM)
    check_week(result)
    assert result["complete"] is True
    assert result["range"] == {
        "kind": "7d",
        "start": "2026-10-28T00:00:00+10:00",
        "end": "2026-11-04T20:00:00+10:00",
    }


def test_rolling_24_hours_reads_from_now():
    rows = [
        breast(guam(11, 3, 19, 59), "left"),
        breast(guam(11, 3, 20), "right"),
        breast(guam(11, 4, 19, 59), "left"),
        breast(guam(11, 4, 20), "left"),  # The window closes now.
        diaper(guam(11, 3, 19), "wet"),
        diaper(guam(11, 4, 1), "both"),
        sleep(guam(11, 3, 19), guam(11, 3, 21)),  # Only the last hour is in the window.
        sleep(guam(11, 3, 23), guam(11, 4, 2)),
    ]
    result = summarize(rows, rolling_24h(GUAM, AT), GUAM)
    assert result["range"]["start"] == "2026-11-03T20:00:00+10:00"
    assert [(day["date"], day["partial"]) for day in result["days"]] == [
        ("2026-11-03", True), ("2026-11-04", True),
    ]
    assert result["feeding"]["count"] == 2 and result["feeding"]["left"] == 1
    assert result["feeding"]["average_per_day"] is None
    assert result["feeding"]["days_total"] == 0
    assert result["diapers"]["count"] == 1
    assert result["sleep"]["total_minutes"] == 240  # 60 + 180.
    assert result["sleep"]["longest_minutes"] == 180
    assert result["days"][0]["sleep"]["total_minutes"] == 120  # 60 + the hour before midnight.
    assert result["days"][1]["sleep"]["total_minutes"] == 120


def test_bottles_split_formula_from_breast_milk_in_every_range():
    rows = [
        row("feeding", guam(11, 4, 6), method="bottle", amount=3, unit="oz", contents="formula"),
        row("feeding", guam(11, 4, 9), method="bottle", amount=2.5, unit="oz", contents="formula"),
        row("feeding", guam(11, 4, 12), method="bottle", amount=60, unit="ml", contents="breast_milk"),
        row("feeding", guam(11, 4, 13), method="bottle", contents="breast_milk"),  # No amount: counted, adds nothing.
        row("feeding", guam(11, 2, 8), method="bottle", amount=90, unit="ml", contents="formula"),
        bottle(guam(11, 4, 15), 4, "oz"),  # An older bottle, with no milk type.
        row("feeding", guam(11, 4, 16), method="bottle", amount=1, unit="oz", contents="juice"),
        breast(guam(11, 4, 17), "left", 15),
    ]

    def split(window):
        return summarize(rows, window, GUAM)["feeding"]["bottle_contents"]

    today = {
        "formula": {"count": 2, "bottles": 2, "ml": 0, "oz": 5.5},
        "breast_milk": {"count": 2, "bottles": 2, "ml": 60, "oz": 0},
    }
    assert split(rolling_24h(GUAM, AT)) == today
    week = {**today, "formula": {"count": 3, "bottles": 3, "ml": 90, "oz": 5.5}}
    assert split(last_days(7, GUAM, AT)) == week
    assert split(last_days(30, GUAM, AT)) == week
    assert split(custom_days(date(2026, 11, 2), date(2026, 11, 2), GUAM, AT)) == {
        "formula": {"count": 1, "bottles": 1, "ml": 90, "oz": 0},
        "breast_milk": {"count": 0, "bottles": 0, "ml": 0, "oz": 0},
    }
    # The older bottle and the unknown one still count as bottles, with their amounts.
    feeding = summarize(rows, rolling_24h(GUAM, AT), GUAM)["feeding"]
    assert feeding["bottle_count"] == 6 and feeding["bottle_oz"] == 10.5 and feeding["left"] == 1


MIX = ("breast_count", "bottle_count", "formula_count", "breast_milk_count", "other_count")


def test_feeds_count_by_kind_each_day_and_in_total():
    rows = [
        breast(guam(11, 2, 6), "left", 15),
        breast(guam(11, 2, 9)),
        row("feeding", guam(11, 2, 12), method="bottle", amount=3, unit="oz", contents="formula"),
        row("feeding", guam(11, 3, 6), method="bottle", amount=60, unit="ml", contents="breast_milk"),
        bottle(guam(11, 3, 9), 2, "oz"),  # Not marked: a bottle, but neither milk.
        row("feeding", guam(11, 3, 10), method="bottle", contents="juice"),  # Unknown contents: the same.
        row("feeding", guam(11, 3, 12), method="other"),
        row("feeding", guam(11, 3, 15)),  # An older row with no method.
        row("feeding", guam(11, 3, 18), method=[]),  # A malformed one.
    ]
    result = summarize(rows, last_days(7, GUAM, AT), GUAM, checkup=True)
    days = {day["date"]: day["feeding"] for day in result["days"]}
    assert {key: days["2026-11-02"][key] for key in MIX} == {
        "breast_count": 2, "bottle_count": 1, "formula_count": 1, "breast_milk_count": 0, "other_count": 0,
    }
    assert {key: days["2026-11-03"][key] for key in MIX} == {
        "breast_count": 0, "bottle_count": 3, "formula_count": 0, "breast_milk_count": 1, "other_count": 3,
    }
    assert {key: days["2026-11-04"][key] for key in MIX} == dict.fromkeys(MIX, 0)
    feeding = result["feeding"]
    assert {key: feeding[key] for key in MIX} == {
        "breast_count": 2, "bottle_count": 4, "formula_count": 1, "breast_milk_count": 1, "other_count": 3,
    }
    # Nursing, bottles and the rest add up to every feed, each day and in total.
    for totals in (feeding, *days.values()):
        assert totals["breast_count"] + totals["bottle_count"] + totals["other_count"] == totals["count"]
    # The split by milk agrees with the bottle_contents counts that were already there.
    assert feeding["formula_count"] == feeding["bottle_contents"]["formula"]["count"]
    assert feeding["breast_milk_count"] == feeding["bottle_contents"]["breast_milk"]["count"]
    # The calendar summary and Today's totals keep the keys they had.
    plain = summarize(rows, last_days(7, GUAM, AT), GUAM)
    assert not set(MIX) - {"bottle_count"} & set(plain["feeding"])
    assert all(not set(MIX) & set(day["feeding"]) for day in plain["days"])
    assert plain["feeding"]["bottle_count"] == 4


def test_a_day_counts_for_sleep_only_when_a_log_began_on_it():
    rows = [
        sleep(guam(10, 31, 22), guam(11, 1, 6)),  # Oct 31 120 min; Nov 1 360 min, and nothing else on Nov 1.
        sleep(guam(11, 2, 23), guam(11, 3, 5)),  # Nov 2 60 min; Nov 3 300 min.
        diaper(guam(11, 3, 8), "wet"),  # Nov 3 has a log of its own.
        breast(guam(11, 1, 8), "left"),  # Before the custom range below starts.
    ]
    result = summarize(rows[:3], last_days(7, GUAM, AT), GUAM)
    sleeping = result["sleep"]
    # Nov 1's minutes still count in the total, but Nov 1 is not a logged sleep day.
    assert sleeping["total_minutes"] == 840
    assert sleeping["days_logged"] == 3 and sleeping["days_total"] == 7
    assert sleeping["average_minutes_per_day"] == 160.0  # (120 + 60 + 300) over 3 days, not 840 over 4.
    # Feeds and diapers are unchanged by this: they only ever counted days with their own logs.
    assert result["diapers"]["days_logged"] == 1
    # Any care log of its own makes the day count, even one that is not a sleep.
    with_feed = summarize(rows, last_days(7, GUAM, AT), GUAM)["sleep"]
    assert with_feed["days_logged"] == 4 and with_feed["average_minutes_per_day"] == 210.0
    # A sleep started before a range does not make the range's first day count.
    first_day = summarize(rows[:1], custom_days(date(2026, 11, 1), date(2026, 11, 2), GUAM, AT), GUAM)["sleep"]
    assert first_day["total_minutes"] == 360
    assert first_day["days_logged"] == 0 and first_day["average_minutes_per_day"] is None


def test_bottle_totals_and_the_split_round_once_so_they_agree():
    # 1.04 + 1.04 is 2.08: rounding each day first would say 2.0 here and 2.1 in the split.
    rows = [
        row("feeding", guam(11, 2, 8), method="bottle", amount=1.04, unit="oz", contents="formula"),
        row("feeding", guam(11, 3, 8), method="bottle", amount=1.04, unit="oz", contents="formula"),
    ]
    feeding = summarize(rows, last_days(7, GUAM, AT), GUAM)["feeding"]
    assert feeding["bottle_oz"] == feeding["bottle_contents"]["formula"]["oz"] == 2.1


def test_rolling_window_closing_at_midnight_has_no_new_day():
    window = rolling_24h(GUAM, guam(11, 4))
    assert window.days == [date(2026, 11, 3)]
    result = summarize([], window, GUAM)
    # All of Nov 3, so it counts as a finished day.
    assert result["days"][0]["partial"] is False and result["feeding"]["days_total"] == 1


def test_thirty_days_and_custom_ranges():
    thirty = last_days(30, GUAM, AT)
    assert len(thirty.days) == 31 and thirty.days[0] == date(2026, 10, 5)
    past = custom_days(date(2026, 11, 1), date(2026, 11, 2), GUAM, AT)
    assert past.end == guam(11, 3).astimezone(UTC)
    result = summarize(week_rows(), past, GUAM)
    assert result["feeding"]["count"] == 4
    assert result["feeding"]["days_logged"] == 2 and result["feeding"]["days_total"] == 2
    assert result["feeding"]["average_per_day"] == 2.0
    # The sleep from Oct 31 contributes only what falls inside the range.
    assert result["sleep"]["total_minutes"] == 510 and result["sleep"]["longest_minutes"] == 420
    # A range running past today stops now, and a future log is not counted.
    ahead = custom_days(date(2026, 11, 4), date(2026, 11, 9), GUAM, AT)
    assert ahead.days == [date(2026, 11, 4)] and ahead.end == AT
    today = summarize([*week_rows(), diaper(guam(11, 4, 21), "wet")], ahead, GUAM)
    assert today["feeding"]["count"] == 2 and today["diapers"]["count"] == 1
    assert today["feeding"]["average_per_day"] is None and today["feeding"]["days_total"] == 0
    with pytest.raises(ValueError):
        custom_days(date(2026, 11, 5), date(2026, 11, 9), GUAM, AT)
    with pytest.raises(ValueError):
        custom_days(date(2026, 1, 1), date(2026, 11, 1), GUAM, AT)


def test_sleep_crossing_two_midnights_and_a_clock_change():
    days = custom_days(date(2026, 11, 1), date(2026, 11, 3), GUAM, AT)
    result = summarize([sleep(guam(11, 1, 22), guam(11, 3, 2))], days, GUAM)
    assert [day["sleep"]["total_minutes"] for day in result["days"]] == [120, 1440, 120]
    assert result["sleep"]["longest_minutes"] == 1680
    # US clocks fall back on Nov 1 2026, so 11 PM to 7 AM is really nine hours.
    york = ZoneInfo("America/New_York")
    moment = datetime(2026, 11, 2, 12, tzinfo=york)
    night = sleep(datetime(2026, 10, 31, 23, tzinfo=york), datetime(2026, 11, 1, 7, tzinfo=york))
    result = summarize([night], custom_days(date(2026, 10, 31), date(2026, 11, 1), york, moment), york)
    assert [day["sleep"]["total_minutes"] for day in result["days"]] == [60, 480]


def test_unusable_rows_do_not_break_or_change_totals():
    rows = [
        row("sleep", guam(11, 1, 9), end_at="not a time"),
        row("sleep", guam(11, 1, 10), end_at=guam(11, 1, 9).isoformat()),
        row("sleep", guam(11, 1, 11), end_at=42),
        row("feeding", guam(11, 1, 8), method="breast", duration_minutes=True, side="middle"),
        row("feeding", guam(11, 1, 9), method="bottle", amount="lots", unit="ml"),
        row("diaper", guam(11, 1, 8), type="sparkly"),
        SimpleNamespace(id=uuid4(), kind="diaper", occurred_at=guam(11, 1, 9), data=None),
    ]
    result = summarize(rows, last_days(7, GUAM, AT), GUAM)
    assert result["sleep"]["total_minutes"] == 0 and result["sleep"]["unusable"] == 3
    assert result["feeding"]["count"] == 2 and result["feeding"]["breast_minutes"] == 0
    assert result["feeding"]["timed_breast_feeds"] == 0 and result["feeding"]["bottle_ml"] == 0
    assert result["diapers"] == {
        "count": 2, "pee": 0, "poo": 0, "dry": 0,
        "average_per_day": 2.0, "days_logged": 1, "days_total": 7,
    }


def test_container_values_in_old_rows_are_unknown_not_a_crash():
    rows = [
        row("diaper", guam(11, 1, 8), type=[]),
        row("feeding", guam(11, 1, 9), method=[], side={}),
        row("feeding", guam(11, 1, 10), method="breast", side=[]),
        row("feeding", guam(11, 1, 11), method="bottle", amount=2, unit=[]),
    ]
    result = summarize(rows, last_days(7, GUAM, AT), GUAM)
    assert result["diapers"]["count"] == 1 and result["diapers"]["pee"] == 0
    assert result["feeding"]["count"] == 3 and result["feeding"]["left"] == 0
    assert result["feeding"]["bottle_ml"] == 2


def test_seven_days_means_seven_finished_days_plus_today():
    window = last_days(7, GUAM, AT)
    assert len(window.days) == 8 and window.days[0] == date(2026, 10, 28)
    result = summarize([], window, GUAM)
    assert result["feeding"]["days_total"] == 7 and result["days"][-1]["partial"] is True


def test_the_same_nap_logged_by_two_parents_counts_once():
    rows = [sleep(guam(11, 1, 9), guam(11, 1, 11)), sleep(guam(11, 1, 10), guam(11, 1, 12))]
    result = summarize(rows, last_days(7, GUAM, AT), GUAM)
    assert result["sleep"]["total_minutes"] == 180
    assert result["sleep"]["sleeps"] == 1 and result["sleep"]["longest_minutes"] == 180


def test_rolling_24_hours_are_real_hours_across_a_clock_change():
    york = ZoneInfo("America/New_York")
    window = rolling_24h(york, datetime(2026, 11, 1, 12, 0, tzinfo=york))
    assert (window.end - window.start).total_seconds() == 24 * 3600


def test_results_never_judge():
    text = str(summarize(week_rows(), last_days(7, GUAM, AT), GUAM)).lower()
    for word in ("normal", "abnormal", "low", "high", "healthy", "concern"):
        assert word not in text


def stored(child, kind, at, data, *, owner="owner", generation=1, deleted=None):
    return BabyRecord(
        id=uuid4(), app_user_id=owner, generation=generation, kind=kind, title=kind, body="",
        child_id=child, occurred_at=at, data=data, revision=1, creation_hash="x",
        created_at=at, updated_at=at, deleted_at=deleted,
    )


@needs_database
async def test_stats_count_only_poo_details_by_local_day(baby_api, frozen):
    for at, data in (
        ("2026-11-01T13:59:00+00:00", {"type": "dirty", "color": "yellow", "texture": "other", "texture_note": "sample note"}),
        ("2026-11-01T13:00:00+00:00", {"type": "both", "color": "yellow", "texture": "seedy"}),
        ("2026-11-01T14:00:00+00:00", {"type": "both", "color": "green", "texture": "other"}),
        ("2026-11-01T15:00:00+00:00", {"type": "dirty"}),
    ):
        await log(baby_api, "diaper", at, **data)
    # Older stored data can have details on non-poo diapers or unsupported values.
    async with baby_api.sessions() as db:
        member = await db.get(BabyMembership, "owner")
        for data in (
            {"type": "wet", "color": "red", "texture": "runny"},
            {"type": "dry", "color": "black", "texture": "hard"},
            {"type": "dirty", "color": [], "texture": "unknown"},
        ):
            diaper_row = stored(None, "diaper", guam(11, 2, 7), data)
            diaper_row.space_id = member.personal_space_id
            db.add(diaper_row)
        await db.commit()

    result = await range_stats(baby_api)
    assert result["diapers"]["color_counts"] == {"yellow": 2, "green": 1}
    assert result["diapers"]["texture_counts"] == {"other": 2, "seedy": 1}
    days = by_date(result)
    assert days["2026-11-01"]["diapers"] == {
        "count": 2, "pee": 1, "poo": 2, "dry": 0,
        "color_counts": {"yellow": 2}, "texture_counts": {"other": 1, "seedy": 1},
    }
    assert days["2026-11-02"]["diapers"] == {
        "count": 5, "pee": 2, "poo": 3, "dry": 1,
        "color_counts": {"green": 1}, "texture_counts": {"other": 1},
    }
    assert days["2026-11-03"]["diapers"] == {
        "count": 0, "pee": 0, "poo": 0, "dry": 0, "color_counts": {}, "texture_counts": {},
    }


@needs_database
async def test_stats_longest_feed_gap_uses_starts_and_skips_unlogged_days(baby_api, frozen):
    await log(baby_api, "feeding", "2026-11-01T12:00:00+10:00", method="bottle")
    await log(baby_api, "feeding", "2026-11-04T12:00:00+10:00", method="bottle")
    assert (await range_stats(baby_api))["feeding"]["longest_gap_minutes"] is None

    await log(baby_api, "feeding", "2026-11-01T22:00:00+10:00", method="breast", duration_minutes=20)
    await log(baby_api, "feeding", "2026-11-02T09:00:00+10:00", method="bottle")
    feeding = (await range_stats(baby_api))["feeding"]
    assert feeding["longest_gap_minutes"] == 660
    assert feeding["average_gap_minutes"] == 630

    only_november_2 = {"from": "2026-11-02", "to": "2026-11-02"}
    feeding = (await range_stats(baby_api, "custom", **only_november_2))["feeding"]
    assert feeding["longest_gap_minutes"] is None


@needs_database
async def test_stats_split_saved_bottles_by_what_was_in_them(baby_api, frozen):
    await log(baby_api, "feeding", "2026-11-04T08:00:00+10:00", method="bottle", amount=3, unit="oz", contents="formula")
    await log(baby_api, "feeding", "2026-11-04T11:00:00+10:00", method="bottle", amount=80, unit="ml", contents="breast_milk")
    await log(baby_api, "feeding", "2026-11-04T14:00:00+10:00", method="bottle", amount=2, unit="oz")
    await log(baby_api, "feeding", "2026-11-04T16:00:00+10:00", method="breast", side="left", duration_minutes=10)
    await log(baby_api, "feeding", "2026-11-04T18:00:00+10:00", method="other")
    result = await range_stats(baby_api)
    feeding = result["feeding"]
    assert feeding["bottle_count"] == 3
    expected_mix = {
        "breast_count": 1, "bottle_count": 3, "formula_count": 1, "breast_milk_count": 1, "other_count": 1,
    }
    assert {key: feeding[key] for key in MIX} == expected_mix
    assert {key: by_date(result)["2026-11-04"]["feeding"][key] for key in MIX} == expected_mix
    assert feeding["bottle_contents"] == {
        "formula": {"count": 1, "bottles": 1, "ml": 0, "oz": 3},
        "breast_milk": {"count": 1, "bottles": 1, "ml": 80, "oz": 0},
    }


@needs_database
async def test_database_rows_match_hand_numbers_and_stay_scoped(baby_api, monkeypatch):
    child, sibling = uuid4(), uuid4()
    async with baby_api.sessions() as db:
        for identifier, name in ((child, "Noa"), (sibling, "Kai")):
            db.add(BabyChild(id=identifier, app_user_id="owner", generation=1, name=name, creation_hash="x"))
        with db.no_autoflush:
            for seeded in list(db.new):
                seeded.space_id = (await db.get(BabyMembership, seeded.app_user_id)).personal_space_id
        await db.flush()
        for item in week_rows():
            db.add(stored(child, item.kind, item.occurred_at, item.data))
        wet = {"type": "wet"}
        moment = guam(11, 1, 12)
        # None of these count for this child in this range.
        db.add(stored(child, "diaper", moment, wet, deleted=AT))  # Soft deleted.
        db.add(stored(child, "diaper", moment, wet, generation=2))
        db.add(stored(child, "diaper", moment, wet, owner="other"))
        db.add(stored(sibling, "diaper", moment, wet))
        db.add(stored(None, "diaper", moment, wet))
        db.add(stored(child, "diaper", guam(10, 27, 23), wet))  # Before the range.
        db.add(stored(child, "journal", moment, {}))
        # Looked back for, and split at the range start.
        db.add(stored(sibling, "sleep", guam(10, 27, 22), {"end_at": guam(10, 28, 2).isoformat()}))
        db.add(stored(sibling, "sleep", guam(10, 20, 22), {"end_at": guam(10, 28, 3).isoformat()}))
        with db.no_autoflush:
            for seeded in list(db.new):
                if hasattr(seeded, "space_id") and seeded.space_id is None:
                    seeded.space_id = (await db.get(BabyMembership, seeded.app_user_id)).personal_space_id
        await db.commit()
    window = last_days(7, GUAM, AT)
    async with baby_api.sessions() as db:
        check_week(await care_stats(db, "owner", 1, child, GUAM, window))
        other = await care_stats(db, "owner", 1, sibling, GUAM, window)
        assert other["diapers"]["count"] == 1
        # 2 hours in range. The sleep begun over 48 hours before the range is not looked for.
        assert other["sleep"]["total_minutes"] == 120
        loose = await care_stats(db, "owner", 1, None, GUAM, window)
        assert loose["diapers"]["count"] == 1
        monkeypatch.setattr(stats, "ROW_LIMIT", 3)
        assert (await care_stats(db, "owner", 1, child, GUAM, window))["complete"] is False
