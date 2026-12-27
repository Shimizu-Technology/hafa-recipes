"""The day card says each thing once, calls her what the question does, and this year's dates carry no year."""

import time
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from app.domains.baby import ask_layout
from app.domains.baby.ask_format import CAVEAT
from tests.test_baby_ask_layout import EVERY_KIND, answer, feeding, tools_for, totals, with_today

NAME = "Juniper Reyes"
GOING_ON = "What's going on with Juniper today?"
LAST = {"at": "2031-03-04T09:35:00+10:00", "method": "bottle", "amount": 60, "unit": "ml"}


def today(diapers=(2, 2, 1, 0), *, last=LAST, formula=3):
    return with_today(tools_for(NAME), totals(feeding(5, bottles=3, ml=130, breast=2, minutes=11, formula=formula), diapers),
                      name=NAME, last_feed=last, kinds=EVERY_KIND)


def said(draft, tools=None, question=GOING_ON):
    """What's under the app's own lines."""
    rich = answer(question, draft, tools or today(), "2031-03-04").published["rich_message"]
    return [row for row in rich.split("\n") if row.startswith("- ") and not row.startswith("- **")], rich


@pytest.mark.parametrize("draft", [
    "Her latest logged feed was a 60 mL formula bottle at 9:35 AM. 2 diapers logged - 2 wet and 1 also had a bowel movement.",
    "Her last feed was a 60 mL bottle at 9:35 AM. She had 2 diaper changes, 2 wet, and 1 was also dirty.",
    "- **Latest**: The most recent feed was at 9:35 AM.\n- **Diapers**: 2 diapers, and 1 had both.",
    "- **Feeds**: 5 feeds.\n- **Latest**: 60 mL formula bottle at 9:35 AM.",
])
def test_what_the_card_already_says_is_not_said_again(draft):
    rows, rich = said(draft)
    assert rows == [] and rich.endswith(f"\n\n{CAVEAT}")


@pytest.mark.parametrize(("draft", "tools"), [
    ("Her latest feed was a 90 mL bottle at 9:35 AM.", None),  # Not what's logged.
    ("Her latest feed was a 60 mL bottle at 9:40 AM.", None),
    ("Her latest feed was a 60 mL formula bottle at 9:35 AM.", today(formula=2)),  # The card doesn't say which milk it was.
    ("Her latest feed was a 60 mL bottle at 9:35 AM, and she spit up after.", None),
    ("2 diapers, and 2 also had a bowel movement.", None),
    ("3 diapers, 2 wet, and 1 also had a bowel movement.", today((3, 2, 2, 0))),  # Not every one was wet: how many had both isn't known.
    ("1 bowel movement was green.", None),
    # "1 had both" of something else.
    ("She had 2 spit-ups, and 1 also had a bowel movement.", None),
    ("She had 2 breastfeeds, and 1 of them had both.", None),
    ("1 had both.", None),
])
def test_anything_the_card_does_not_say_stays(draft, tools):
    rows, _ = said(draft, tools)
    assert len(rows) == 1


@pytest.mark.parametrize(("question", "lead"), [
    (GOING_ON, "Here's Juniper's day so far today."),
    ("how is juniper doing today", "Here's Juniper's day so far today."),
    ("How is Juniper Reyes doing today?", "Here's Juniper Reyes's day so far today."),
    ("What's going on today?", "Here's Juniper Reyes's day so far today."),
])
def test_the_lead_calls_her_what_the_question_does(question, lead):
    assert said("She had 5 feeds.", question=question)[1].startswith(lead)


@pytest.mark.parametrize(("question", "name", "shown"), [
    ("How is my baby doing today?", "My Linh Tran", "My Linh Tran"), ("What's going on so far today?", "So Young Park", "So Young Park"),
    ("Give me a summary of today.", "A J Reyes", "A J Reyes"), ("How was So Young today?", "So Young Park", "So Young"),
    ("How is Mary-Jane today?", "Mary Jane Reyes", "Mary Jane"), ("How is Mary-Jane today?", "Mary Reyes", "Mary Reyes"),
    ("How did she do on May 4?", "May Claire Reyes", "May Claire Reyes"), ("What may be going on today?", "May Reyes", "May Reyes"),
    ("How is Ana today?", "Ana Reyes", "Ana"), ("How is Ana's day?", "Ana Reyes", "Ana"),
])
def test_a_name_is_never_cut_to_an_ordinary_word_or_half_of_itself(question, name, shown):
    assert ask_layout.called(question, name) == shown


@pytest.mark.parametrize(("text", "shown"), [
    ("It was Dec 14, 2031 at 7:45 PM.", "It was Dec 14 at 7:45 PM."),
    ("On December 14, 2031, she had Enfamil.", "On December 14, she had Enfamil."),
    ("Your note says “started Dec 14, 2031” on Dec 15, 2031.", "Your note says “started Dec 14, 2031” on Dec 15."),
    ('Your journal says "fell off" on Dec 25, 2031.', 'Your journal says "fell off" on Dec 25.'),
    ('Your note says "started\nDec 14, 2031".', None),
    ("Your note says 'started Dec 14, 2031'.", None),
    ("Your note says “she is 20\" tall on Dec 14, 2031”.", None),
    ('She is 20" tall; note says "started Dec 14, 2031".', None),
    ("By Dec 14, 2031 mL had been pumped.", None),
    ("On May 1, 2031 calories were logged.", None),
    ("From Dec 14, 2031 to Jan 2, 2032.", None),
    ("It was Dec 14, 2030.", None),
    ("The visit is 2031-12-14.", None),
])
def test_this_years_dates_carry_no_year(text, shown):
    assert ask_layout.without_this_year(text, 2031) == (shown or text)
    assert ask_layout.without_this_year(text, None) == text


def test_a_published_answer_leaves_this_year_out():
    tools, zone = tools_for(NAME), ZoneInfo("Pacific/Guam")
    tools.zone = zone
    year = datetime.now(zone).year
    published = answer("When did she smile?", f"Your journal says she smiled on March 3, {year}.", tools).published
    assert published["message"] == "Your journal says she smiled on March 3."
    earlier = f"Your journal says she smiled on March 3, {year - 1}."
    assert answer("When did she smile?", earlier, tools).published["message"] == earlier


@pytest.mark.parametrize("text", ["“" * 12000, "“”" * 6000, '" ' * 6000, "Dec 14, 2031 " * 900, "Dec 1" * 2400, "' " * 6000])
def test_a_hostile_answer_is_read_once(text):
    started = time.process_time()
    ask_layout.without_this_year(f"{text} Dec 14, 2031.", 2031)
    assert time.process_time() - started < 0.1
