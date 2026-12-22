#!/usr/bin/env python3
"""Build the shareable invites: one page per event set, no guest name.

    python3 tools/invite/make_generic.py

For forwarding (Pranay's mother sends these to her friends), so unlike a guest
page there is no RSVP, no story, no photo, and no "don't forward" note. The
tokens are fixed so a rebuild keeps every link that has already gone out.
"""

import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import generate as g  # noqa: E402

PAGES = {
    "6ew9dtwn": {"events": "wedding", "date": "10 Feb 2027", "countdown": "2027-02-10"},
    "amfwk9md": {"events": "reception", "date": "14 Feb 2027", "countdown": "2027-02-14"},
    "zu3s52p5": {"events": "wedding reception", "date": "10 &amp; 14 Feb 2027", "countdown": "2027-02-10"},
}


def replace_once(page, pattern, new, flags=0):
    page, count = re.subn(pattern, new, page, count=1, flags=flags)
    if count != 1:
        raise g.GenerateError("generic: %r matched %d times" % (pattern, count))
    return page


def drop_section(page, section_id):
    return replace_once(
        page,
        r'[ \t]*<section class="split" id="%s"[^>]*>.*?</section>[ \t]*\n' % section_id,
        "",
        re.S,
    )


def build(template, fields, events, token, spec):
    row = {"token": token, "name": "friend", "events_invited": spec["events"]}
    page = g.render(template, row, fields, events)

    page = drop_section(page, "story")
    page = drop_section(page, "rsvp")
    page = replace_once(page, r'[ \t]*<li><a href="#story">Our story</a></li>\n', "")
    page = replace_once(page, r'href="#rsvp">RSVP</a>', 'href="#weekend">Details</a>')
    # Good to know waits for an RSVP on a guest page; here there is none.
    page = replace_once(page, r' data-rsvp-after hidden>', ">")
    if "wedding" not in spec["events"].split():
        # The reception is in Kurnool, so Hyderabad tips do not apply.
        page = replace_once(
            page,
            r'[ \t]*<div class="after-block">\s*<h3 class="after-title">While you\'re in Hyderabad</h3>.*?</div>[ \t]*\n',
            "",
            re.S,
        )
    page = replace_once(
        page,
        r"Scroll down for when and\s+where, then tell us you're coming\.",
        "We would love for you to be there. Scroll down for when and where.",
    )
    page = replace_once(page, r'[ \t]*<p class="foot-note">.*?</p>\n', "")
    page = replace_once(page, r'[ \t]*<p class="foot-token"[^>]*>.*?</p>\n', "")

    page = page.replace("10 Feb 2027", spec["date"])
    page = replace_once(page, r'data-wedding-date="2027-02-10"', 'data-wedding-date="%s"' % spec["countdown"])
    return page


def main():
    template = g.TEMPLATE.read_text(encoding="utf-8")
    events = set(re.findall(r'data-event-key="([^"]+)"', template))
    fields = set(re.findall(r'data-invite-field="(\w+)"', template))
    for token, spec in PAGES.items():
        out = g.REPO / "i" / token / "index.html"
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(build(template, fields, events, token, spec), encoding="utf-8")
        print("%-18s https://krishnapranay.com/i/%s/" % (spec["events"], token))
    return 0


if __name__ == "__main__":
    sys.exit(main())
