#!/usr/bin/env python3
"""Write a calendar file for every combination of events into assets/ics/.

    python3 tools/invite/make_ics.py

The "Add to my calendar" button after a yes links to the file for exactly the
events the guest said yes to, e.g. assets/ics/haldi-cocktail-wedding.ics. A
served file opens straight into Calendar on an iPhone; one built in the page
does not, reliably. Names, places and times come from the schedule in
template.html, so re-run this after changing any of them.
"""

import html
import itertools
import pathlib
import re

HERE = pathlib.Path(__file__).resolve().parent
TEMPLATE = HERE / "template.html"
OUT = HERE.parent.parent / "assets" / "ics"
COUPLE = "Pranay & Shruti"
# Fixed, so re-running without changes leaves every file byte for byte the same.
DTSTAMP = "20261130T000000Z"


def text(fragment, cls):
    found = re.search(rf'class="{cls}"[^>]*>(.*?)</', fragment, re.S)
    return re.sub(r"\s+", " ", html.unescape(found.group(1))).strip() if found else ""


def utc(local):
    # The schedule is India time, which is UTC+5:30 all year.
    date, clock = local.split("T")
    hours, minutes = map(int, clock.split(":"))
    total = hours * 60 + minutes - 330
    day = date.replace("-", "")
    if total < 0:
        raise SystemExit(f"{local}: before 5:30 AM, handle the day change first")
    return f"{day}T{total // 60:02d}{total % 60:02d}00Z"


def escape(value):
    return re.sub(r"([\\;,])", r"\\\1", value).replace("\n", "\\n")


def events():
    found = []
    for attrs, body in re.findall(r'<li class="slot" ([^>]*)>(.*?)</li>', TEMPLATE.read_text(), re.S):
        key = re.search(r'data-event-key="(\w+)"', attrs).group(1)
        start = re.search(r'data-start="([^"]+)"', attrs).group(1)
        end = re.search(r'data-end="([^"]+)"', attrs).group(1)
        directions = re.search(r'class="slot-directions" href="([^"]+)"', body)
        found.append({
            "key": key,
            "name": text(body, "slot-name"),
            "venue": text(body, "slot-venue"),
            "map": directions.group(1) if directions else "",
            "start": utc(start),
            "end": utc(end),
        })
    return found


def calendar(chosen):
    lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Pranay and Shruti//Invite//EN",
             "CALSCALE:GREGORIAN", "METHOD:PUBLISH", f"X-WR-CALNAME:{escape(COUPLE)}"]
    for event in chosen:
        lines += [
            "BEGIN:VEVENT",
            f"UID:{event['key']}-2027@krishnapranay.com",
            f"DTSTAMP:{DTSTAMP}",
            f"DTSTART:{event['start']}",
            f"DTEND:{event['end']}",
            f"SUMMARY:{escape(event['name'] + ' · ' + COUPLE)}",
            f"LOCATION:{escape(event['venue'])}",
            f"DESCRIPTION:{escape('Directions: ' + event['map'] if event['map'] else '')}",
            "END:VEVENT",
        ]
    lines.append("END:VCALENDAR")
    return "\r\n".join(lines) + "\r\n"


def main():
    schedule = events()
    OUT.mkdir(parents=True, exist_ok=True)
    for old in OUT.glob("*.ics"):
        old.unlink()
    count = 0
    for size in range(1, len(schedule) + 1):
        for chosen in itertools.combinations(schedule, size):
            name = "-".join(event["key"] for event in chosen)
            (OUT / f"{name}.ics").write_bytes(calendar(chosen).encode("utf-8"))
            count += 1
    print(f"wrote {count} calendar files to {OUT}")


if __name__ == "__main__":
    main()
