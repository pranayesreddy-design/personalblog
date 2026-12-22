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


PHOTO = (
    '            <figure class="guest-photo" data-reveal>\n'
    '              <img src="../../assets/images/invite/%s" alt="Pranay and Shruti" '
    'width="%d" height="%d" loading="lazy" decoding="async" />\n'
    "              <figcaption>Pranay and Shruti</figcaption>\n"
    "            </figure>\n"
)

WELCOME = (
    '            <p class="rsvp-signoff" data-reveal>Your presence is important to us.</p>\n'
    '            <p class="slot-note generic-lede" data-reveal>Please join us, with your '
    "family, to bless Pranay and Shruti as they begin their life together.</p>\n"
)

CLOSING = (
    '\n            <p class="slot-note generic-close" style="margin-top:2.2rem" data-reveal>With love and warm regards, '
    "from our family to yours.</p>\n          "
)

DRESS = {
    "wedding": "Dress: traditional. Silk sarees, kurtas, sherwanis. It's a morning, so light colours are lovely.",
    "reception": "Dress: festive. Sarees, kurtas, or anything you'd wear to a family celebration.",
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

    # Sent by the family rather than the couple, so the page speaks for them,
    # and everything that only makes sense for one named guest goes.
    page = replace_once(page, r"We're getting<br />married", "Our son is getting<br />married")
    page = replace_once(page, r'[ \t]*<section class="intro">.*?</section>[ \t]*\n', "", re.S)
    page = drop_section(page, "story")
    page = drop_section(page, "rsvp")
    page = drop_section(page, "details")
    page = replace_once(
        page,
        r"(<textPath[^>]*>)\s*We're getting married.*?(</textPath>)",
        r"\1Pranay weds Shruti &#9829; Pranay weds Shruti &#9829; Pranay weds Shruti &#9829;\2",
        re.S,
    )
    page = replace_once(page, r'[ \t]*<li><a href="#story">Our story</a></li>\n', "")
    page = replace_once(page, r'[ \t]*<li><a href="#weekend">The celebrations</a></li>\n', "")
    page = replace_once(page, r'href="#rsvp">RSVP</a>', 'href="#weekend">Details</a>')

    # With the other sections gone the schedule is the page, so it carries the
    # photo, the welcome, the dress code, and opens each "What happens".
    width, height = g.image_size(g.PHOTO_DIR / g.DEFAULT_PHOTO)
    page = replace_once(
        page,
        r'(<section class="split" id="weekend">\s*<div class="wrap split-inner">)\s*'
        r'(<h2 class="split-title"[^>]*>.*?</h2>)',
        r'\1\n          <div class="split-aside">\n            \2\n' +
        PHOTO % (g.DEFAULT_PHOTO, width, height) +
        "          </div>",
        re.S,
    )
    page = replace_once(
        page,
        r'(<section class="split" id="weekend">.*?<div class="split-body">)',
        r"\1\n" + WELCOME,
        re.S,
    )
    page = replace_once(page, r"(</ol>\s*</div>\s*</div>\s*</section>)", CLOSING + r"\1", re.S)
    page = page.replace('<details class="slot-about">', '<details class="slot-about" open>')
    for key, dress in DRESS.items():
        page = re.sub(
            r'(data-event-key="%s".*?<p class="slot-venue">.*?</p>\n)' % key,
            r'\1                <p class="slot-note">%s</p>\n' % dress,
            page,
            count=1,
            flags=re.S,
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
