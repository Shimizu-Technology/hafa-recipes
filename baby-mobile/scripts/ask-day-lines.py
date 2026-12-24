"""Prints lib/ask-day-lines.json from the API's day-line functions: python3 -I scripts/ask-day-lines.py <ask_layout.py>.

Only the line functions are read, from plural() to day_lines(), so it needs nothing beyond Python itself.
"""
import itertools, json, math, re, sys
from datetime import date, datetime, timedelta

source = open(sys.argv[1], encoding="utf-8").read()
lines = {"math": math, "date": date, "datetime": datetime, "timedelta": timedelta,
         "OZ_TO_ML": int(re.search(r"^OZ_TO_ML = ([0-9]+)", source, re.M).group(1))}
exec(source[source.index("def plural("):source.index("def day_lines(")], lines)
diapers_line, feeds_line, latest_line, sleep_line, spit_up_line = (lines[name] for name in
    ("diapers_line", "feeds_line", "latest_line", "sleep_line", "spit_up_line"))

out = {}
def add(label, line, count):
    if line is None:
        return
    shape = re.sub(r"[0-9][0-9,.]*", "N", line)
    shape = re.sub(r"(about )?(N hours? )?N minutes?|(about )?N hours?|under N minute", "T", shape)
    shape = re.sub(r"(formula |breast milk )", "", shape)
    shape = re.sub(r"N (mL|oz)", "AMT", shape)
    out.setdefault((label, shape), [label, line, count])

# Feeds: the day's total is feeding["count"]. Bottles with and without amounts in mL, oz or both, nursing timed and
# untimed, breastfeed counts, feeds with no end time.
for count, bottles, breast, ml, oz, mins, formula, milk, unended in itertools.product(
        [1, 4, 9], [0, 1, 3], [None, 0, 1, 3], [0, 120], [0, 4.5], [0, 0.5, 38, 60, 75.5], [0, 1, 3], [0, 1, 3], [0, 2]):
    if bottles + (breast or 0) > count or formula + milk > bottles:
        continue
    add("Feeds", feeds_line(dict(count=count, bottle_count=bottles, breast_count=breast, bottle_ml=ml, bottle_oz=oz, breast_minutes=mins,
                                formula_count=formula, breast_milk_count=milk, unknown_end_feeds=unended), True), count)
add("Feeds", feeds_line({}, True), None)
for count, pee, poo, dry in itertools.product([0, 1, 2, 6], [0, 1, 5], [0, 1, 2], [0, 1]):
    if max(pee, poo, dry) > count:
        continue
    add("Diapers", diapers_line(dict(count=count, pee=pee, poo=poo, dry=dry), True), count or None)
for count, vomits, most, flagged in itertools.product([1, 2, 3], [0, 1, 2, 3], [0, 1], [0, 1]):
    if vomits <= count:
        add("Spit-up", spit_up_line(dict(count=count, vomits=vomits, most=most, flagged=flagged)), None if 0 < vomits < count else count)
day = date(2026, 1, 1)
for sleeps, total, longest, sleeping, ongoing, unusable in itertools.product(
        [0, 1, 5], [0, 45, 612.5], [0, 185], [[], ["2026-01-01T13:40:00"], ["2025-12-31T22:00:00"]], [True, False], [0, 2]):
    add("Sleep", sleep_line(dict(sleeps=sleeps, total_minutes=total, longest_minutes=longest, unusable=unusable), sleeping, ongoing, day, True), None)
for method, side, state, took, value, unit in itertools.product(
        ["breast", "bottle", None], ["left", "both", None], ["running", "done", "unknown_end"], [None, 0.5, 12], [None, 0, 60, 2.5], ["mL", "oz"]):
    add("Latest", latest_line(dict(at="2026-01-01T10:05:00", method=method, side=side, state=state, duration_minutes=took, amount=value, unit=unit)), None)

about = ("Every shape of line api/app/domains/baby/ask_layout.py's feeds_line, diapers_line, spit_up_line, sleep_line and latest_line "
         "write, over a grid of totals, with the day's total where a row may show it as its count, else null.")
rows = sorted(out.values(), key=lambda row: (row[0], row[1]))
print('{\n "about": ' + json.dumps(about) + ',\n "lines": [\n' + ",\n".join("  " + json.dumps(row, ensure_ascii=False) for row in rows) + "\n ]\n}")
