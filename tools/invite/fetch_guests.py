#!/usr/bin/env python3
"""Pull the guest list out of a Google Sheet into tools/invite/guests.csv.

Authenticates as a service account. No third-party packages: the RS256 JWT is
signed by shelling out to openssl, which ships with macOS, so this stays
consistent with the rest of the invite tooling and needs no venv.

    python3 tools/invite/fetch_guests.py --sheet <spreadsheet-id>
    python3 tools/invite/fetch_guests.py --sheet <id> --range 'Guests!A:Z'

Reads credentials from tools/invite/service-account.json by default. That file
is a private key: it is gitignored and must stay that way.

Scope is read-only on purpose. This script never writes to your sheet, so it
cannot damage the guest list.
"""

import argparse
import base64
import csv
import json
import os
import re
import stat
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
CREDENTIALS = REPO / "tools" / "invite" / "service-account.json"
OUT = REPO / "tools" / "invite" / "guests.csv"

TOKEN_URI = "https://oauth2.googleapis.com/token"
# Read only by default. Writing is only ever needed to put the tokens back, so
# --push-tokens asks for the wider scope and nothing else does.
SCOPE = "https://www.googleapis.com/auth/spreadsheets.readonly"
SCOPE_WRITE = "https://www.googleapis.com/auth/spreadsheets"
JWT_BEARER = "urn:ietf:params:oauth:grant-type:jwt-bearer"

# The CSV columns the generator expects, in order, followed by ones only this
# script and a human reader care about; generate.py passes unknown columns
# through untouched.
#
# "side" and "sno" together are the token carry-over key. Serial numbers restart
# at 1 on each tab, so sno alone is ambiguous across them.
# "party_size" is how many people the row stands for.
COLUMNS = [
    "token",
    "name",
    "photo_url",
    "household_id",
    "events_invited",
    "caption",
    "rsvp_status",
    "responded_at",
    "side",
    "sno",
    "party_size",
    "phone",
]

# Accepted sheet header spellings for each column. Matched after lowercasing
# and stripping everything that is not a letter or a digit, so "Guest Name",
# "guest_name" and "guestname" all land in the same place.
ALIASES = {
    "token": ["token", "code", "invitetoken", "invitecode", "link"],
    "name": ["name", "guest", "guestname", "firstname", "invitee"],
    "photo_url": ["photourl", "photo", "photolink", "image", "imageurl", "pic"],
    "household_id": ["householdid", "household", "family", "familyid", "group"],
    "events_invited": [
        "eventsinvited",
        "events",
        "invitedevents",
        "functions",
        "invitedto",
    ],
    "caption": ["caption", "photocaption", "note"],
    "rsvp_status": ["rsvpstatus", "rsvp", "status", "attending"],
    "responded_at": ["respondedat", "responded", "repliedat", "timestamp"],
    "sno": ["sno", "srno", "serialno", "serial", "id", "no", "number"],
    "phone": ["phone", "phonenumber", "mobile", "mobilenumber", "contact", "whatsapp"],
}

# Every event the invite knows about, in the order the schedule shows them.
# Must match data-event-key in the template.
EVENT_KEYS = ("pellikoduku", "haldi", "cocktail", "mehendi", "wedding", "reception")

# Events with no column of their own that copy another event's guests:
# {derived: source}. Empty now that Haldi has its own column.
DERIVED_EVENTS = {}

# Events with no column of their own that every invited guest gets.
EVERYONE_EVENTS = ("reception",)

# Keys from before Haldi and Mehendi were separate events. An explicit
# events_invited list may still hold them.
LEGACY_KEYS = {"haldimehendi": "mehendi"}

# The events the sheet is expected to have a column for.
GRID_KEYS = tuple(key for key in EVENT_KEYS if key not in DERIVED_EVENTS and key not in EVERYONE_EVENTS)

# Tabs left out of the import for now. Shruti's side is still being filled in:
# only 7 of 42 rows have any event marked, so importing it mostly produces
# guests invited to nothing. Delete the entry to bring it back, or override with
# --tabs. Skipping is announced on every run rather than done quietly, because
# a tab silently missing from the import is exactly how 42 guests went missing
# once already.
#
# RSVPs and Test are never guest lists. rsvp.gs creates RSVPs on the first
# response, and it carries token and name columns, so without this every reply
# would be imported as a second copy of the guest who sent it. Test holds a
# throwaway row for exercising the RSVP endpoint and must not get a page.
# Wardrobe is the private wardrobe page's storage, hidden in the same sheet.
SKIP_TABS = ("Shruti", "RSVPs", "Songs", "Test", "Wardrobe")

# A guest list is far easier to keep by hand as a grid with one column per
# event, so accept that shape too and fold it into events_invited. Keys on the
# right must match data-event-key in the template.
EVENT_COLUMNS = {
    "pellikoduku": "pellikoduku",
    "pellikuduku": "pellikoduku",
    "pellikurukku": "pellikoduku",
    "cocktail": "cocktail",
    "cocktailparty": "cocktail",
    "haldi": "haldi",
    "mehendi": "mehendi",
    "mehndi": "mehendi",
    "haldimehendi": "mehendi",
    "haldimehndi": "mehendi",
    "wedding": "wedding",
    "marriage": "wedding",
    "themarriage": "wedding",
    "muhurtham": "wedding",
    # Misnamed in the sheet. This column is the wedding invite list: 188 rows
    # covering 191 people, matching what the plain "Wedding" column held before
    # it was renamed. The actual confidence figure lives next to it in
    # "Confidence Wedding". Accepted here so the rename does not cancel every
    # wedding invitation, but the sheet is clearer with this called "Wedding".
    "weddingconfidence": "wedding",
    # Optional. Reception still goes to everyone invited to anything; this
    # column only matters for guests invited to the reception alone.
    "reception": "reception",
}

# Separate from the invite columns: how likely the couple think each guest is
# to turn up, pending real RSVPs. Never an invitation. Listed explicitly so
# that a column named after an event is not read as one by accident.
CONFIDENCE_PREFIX = "confidence"

# What counts as "invited" in a grid cell, for sheets that tick rather than
# count. A 0 or a blank means not invited: erring the other way would invite
# someone to an event they were never meant to attend.
TRUTHY = {"y", "yes", "true", "x", "✓", "✔", "yep"}


def head_count(cell):
    """How many people a grid cell stands for. 0 means not invited.

    The cells hold a head count, not a flag, which is why the sheet's own SUM
    row reads 191 for 188 ticked wedding rows: one cell holds a 4. Reading only
    "1" as invited silently dropped every row with a 2 or a 4 in it.
    """
    cell = str(cell or "").strip()
    if not cell:
        return 0
    # Lowercased but not normalise()d: that strips everything non alphanumeric,
    # which would turn a tick mark into an empty string.
    if cell.lower() in TRUTHY:
        return 1
    try:
        value = float(cell)
    except ValueError:
        # Any other text is deliberately not an invitation. A note like "maybe"
        # should not put someone on the list.
        return 0
    # Rounded, not truncated, so a stray 1.5 counts as 2 seats rather than 1.
    return int(value + 0.5) if value >= 1 else 0

# Only a name is genuinely required. Tokens are generated locally by
# generate.py --tokens, and every other column is optional per guest.
REQUIRED = ["name"]


class Failure(Exception):
    """Something the user needs to fix, reported without a traceback."""


def warn(message):
    # stdout is block buffered when piped but stderr never is, so a bare print
    # to stderr jumps ahead of the progress lines and arrives with no context.
    sys.stdout.flush()
    print("\nwarning: %s" % message, file=sys.stderr)
    sys.stderr.flush()


def normalise(header):
    return re.sub(r"[^a-z0-9]", "", (header or "").strip().lower())


def b64url(raw):
    return base64.urlsafe_b64encode(raw).rstrip(b"=")


def load_credentials(path):
    if not path.exists():
        raise Failure(
            "no credentials at %s\n"
            "Create a service account, download its JSON key, and save it there.\n"
            "Setup steps are in RULEBOOK.md section 11." % path
        )

    mode = stat.S_IMODE(path.stat().st_mode)
    if mode & 0o077:
        # A private key readable by other accounts on the machine. Worth saying
        # out loud rather than silently using it.
        warn("%s is mode %o; tighten it with chmod 600" % (path, mode))

    try:
        creds = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise Failure("%s is not valid JSON: %s" % (path, exc))

    for key in ("client_email", "private_key"):
        if not creds.get(key):
            raise Failure(
                "%s has no %r. That looks like an OAuth client file rather than a\n"
                "service account key; re-download the key from the service account." % (path, key)
            )
    return creds


def sign_rs256(message, private_key_pem):
    """RSASSA-PKCS1-v1_5 over SHA-256, via openssl.

    The key is written to a private temp file because openssl will not read it
    from a pipe alongside the data being signed. It is created 0600 by
    mkstemp and removed in the finally block.
    """
    fd, key_path = tempfile.mkstemp(prefix="invite-sa-", suffix=".pem")
    try:
        with os.fdopen(fd, "w") as handle:
            handle.write(private_key_pem)
        try:
            done = subprocess.run(
                ["openssl", "dgst", "-sha256", "-sign", key_path],
                input=message,
                capture_output=True,
                check=True,
            )
        except FileNotFoundError:
            raise Failure("openssl not found on PATH; it is needed to sign the token request")
        except subprocess.CalledProcessError as exc:
            raise Failure(
                "openssl could not sign with this key: %s"
                % exc.stderr.decode("utf-8", "replace").strip()
            )
        return done.stdout
    finally:
        try:
            os.unlink(key_path)
        except OSError:
            pass


def access_token(creds, scope=None):
    now = int(time.time())
    header = {"alg": "RS256", "typ": "JWT"}
    claims = {
        "iss": creds["client_email"],
        "scope": scope or SCOPE,
        "aud": creds.get("token_uri") or TOKEN_URI,
        "iat": now,
        # Google rejects anything over an hour.
        "exp": now + 3600,
    }
    signing_input = b".".join(
        [
            b64url(json.dumps(header, separators=(",", ":")).encode()),
            b64url(json.dumps(claims, separators=(",", ":")).encode()),
        ]
    )
    assertion = signing_input + b"." + b64url(sign_rs256(signing_input, creds["private_key"]))

    body = urllib.parse.urlencode(
        {"grant_type": JWT_BEARER, "assertion": assertion.decode()}
    ).encode()
    request = urllib.request.Request(
        creds.get("token_uri") or TOKEN_URI,
        data=body,
        headers={"Content-Type": "application/x-www-form-urlencoded"},
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            payload = json.loads(response.read())
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", "replace")
        raise Failure(
            "Google refused the credentials (HTTP %s):\n%s\n"
            "If this says invalid_grant, the machine clock may be wrong or the key may be revoked."
            % (exc.code, detail.strip())
        )
    except urllib.error.URLError as exc:
        raise Failure("could not reach %s: %s" % (TOKEN_URI, exc.reason))

    if not payload.get("access_token"):
        raise Failure("no access_token in Google's reply: %s" % payload)
    return payload["access_token"]


def api_get(url, token, sheet_id, client_email=""):
    request = urllib.request.Request(url, headers={"Authorization": "Bearer " + token})
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return json.loads(response.read())
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", "replace")

        # Two very different problems both come back as 403. The API-disabled
        # one names the API in its message; the other is simply not shared.
        if exc.code == 403 and "has not been used in project" in detail:
            raise Failure(
                "the Google Sheets API is not enabled on this project yet.\n"
                "Enable it here, wait a minute, then retry:\n"
                "  https://console.cloud.google.com/apis/library/sheets.googleapis.com"
            )

        if exc.code in (403, 404):
            raise Failure(
                "Google returned HTTP %s for that spreadsheet, which means the\n"
                "credentials are fine but this account cannot see the sheet.\n\n"
                "Open the sheet, click Share, and add this address as Viewer:\n"
                "  %s\n\n"
                "A 404 here means the same thing as a 403: an unshared sheet is\n"
                "indistinguishable from one that does not exist."
                % (exc.code, client_email or "run --whoami to print it")
            )
        raise Failure("Sheets API error HTTP %s:\n%s" % (exc.code, detail.strip()))
    except urllib.error.URLError as exc:
        raise Failure("could not reach the Sheets API: %s" % exc.reason)


def read_values(token, sheet_id, cell_range, client_email=""):
    url = "https://sheets.googleapis.com/v4/spreadsheets/%s/values/%s" % (
        urllib.parse.quote(sheet_id, safe=""),
        urllib.parse.quote(cell_range, safe=""),
    )
    return api_get(url, token, sheet_id, client_email).get("values", [])


def write_column(token, sheet_id, cell_range, column, client_email=""):
    """Write one column of values, header included, in a single call."""
    url = (
        "https://sheets.googleapis.com/v4/spreadsheets/%s/values/%s"
        "?valueInputOption=RAW"
        % (urllib.parse.quote(sheet_id, safe=""), urllib.parse.quote(cell_range, safe=""))
    )
    body = json.dumps({"values": [[value] for value in column]}).encode()
    request = urllib.request.Request(
        url,
        data=body,
        method="PUT",
        headers={
            "Authorization": "Bearer " + token,
            "Content-Type": "application/json",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return json.loads(response.read())
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", "replace")
        if exc.code in (403, 404):
            raise Failure(
                "Google returned HTTP %s writing to the sheet. Reading works, so\n"
                "this is almost certainly share level: writing needs Editor, not\n"
                "Viewer.\n\n"
                "Open the sheet, click Share, find this address and change it to\n"
                "Editor:\n"
                "  %s" % (exc.code, client_email or "run --whoami to print it")
            )
        raise Failure("Sheets API error HTTP %s:\n%s" % (exc.code, detail.strip()))
    except urllib.error.URLError as exc:
        raise Failure("could not reach the Sheets API: %s" % exc.reason)


def column_letter(index):
    letters = ""
    index += 1
    while index:
        index, remainder = divmod(index - 1, 26)
        letters = chr(ord("A") + remainder) + letters
    return letters


def describe_mapping(header_row, mapping, event_cols):
    """Print what matched and what did not.

    A column silently failing to map is the dangerous failure here: with no
    events at all, every invite renders with an empty schedule, and nothing
    else in the pipeline would notice.
    """
    print("column mapping:")
    used = set()
    for column in COLUMNS:
        index = mapping.get(column)
        if index is None:
            print("  %-15s -> MISSING" % column)
        else:
            used.add(index)
            header = header_row[index] if index < len(header_row) else "?"
            print("  %-15s <- column %s %r" % (column, column_letter(index), header))

    for key in sorted(event_cols):
        index = event_cols[key]
        used.add(index)
        header = header_row[index] if index < len(header_row) else "?"
        print("  event %-9s <- column %s %r" % (key, column_letter(index), header))

    spare = [
        (column_letter(i), raw)
        for i, raw in enumerate(header_row)
        if i not in used and str(raw).strip()
    ]
    if spare:
        print("ignored sheet columns: %s" % ", ".join("%s %r" % s for s in spare))


def map_event_columns(header_row):
    """Sheet column index for each event key, for grid-shaped guest lists."""
    found = {}
    for index, raw in enumerate(header_row):
        name = normalise(raw)
        # "Confidence Wedding" is a guess at who will turn up, not an invite,
        # and must never be mistaken for one.
        if name.startswith(CONFIDENCE_PREFIX):
            continue
        key = EVENT_COLUMNS.get(name)
        if key and key not in found:
            found[key] = index
    return found


def map_headers(header_row):
    """Sheet column index for each of our CSV columns."""
    seen = {}
    for index, raw in enumerate(header_row):
        key = normalise(raw)
        if key and key not in seen:
            seen[key] = index

    mapping = {}
    for column, names in ALIASES.items():
        for candidate in names:
            if candidate in seen:
                mapping[column] = seen[candidate]
                break

    missing = [column for column in REQUIRED if column not in mapping]
    if missing:
        raise Failure(
            "the sheet has no column for: %s\n"
            "Header row was: %s\n"
            "Rename a column to one of the accepted spellings, for example %s."
            % (
                ", ".join(missing),
                ", ".join(repr(h) for h in header_row) or "(empty)",
                ", ".join(ALIASES[missing[0]][:3]),
            )
        )
    return mapping


def list_tabs(token, sheet_id, client_email=""):
    """Every tab name in the spreadsheet, in the order they appear."""
    url = (
        "https://sheets.googleapis.com/v4/spreadsheets/%s"
        "?fields=sheets.properties.title" % urllib.parse.quote(sheet_id, safe="")
    )
    payload = api_get(url, token, sheet_id, client_email)
    tabs = [
        sheet.get("properties", {}).get("title", "")
        for sheet in payload.get("sheets", [])
    ]
    tabs = [tab for tab in tabs if tab]
    if not tabs:
        raise Failure("that spreadsheet reports no tabs, which should not happen")
    return tabs


def carry_key(side, sno):
    """The identity of a row for token carry-over.

    Scoped to the tab because serial numbers restart at 1 on each one: 39 of
    them are shared between the two tabs, so an unscoped serial would hand one
    side's live link to the other side's guest.
    """
    return "%s\x00%s" % ((side or "").strip().lower(), (sno or "").strip())


def existing_tokens(path):
    """Tokens already issued locally, keyed by serial number and by name.

    A token is a live URL the moment it is sent to someone. Re-pulling a sheet
    that does not yet carry the tokens must not silently orphan those links, so
    anything already in guests.csv wins over a blank cell in the sheet.

    Serial number is the reliable key; name is kept only as a fallback for
    lists that have no serial column, and is unusable when it is not unique.
    """
    empty = {"by_sno": {}, "by_name": {}}
    if not path.exists():
        return empty
    try:
        with path.open(newline="", encoding="utf-8") as handle:
            rows = list(csv.DictReader(handle))
    except (OSError, csv.Error):
        return empty

    by_sno = {}
    by_name = {}
    duplicated = set()
    for row in rows:
        token = (row.get("token") or "").strip()
        if not token:
            continue
        sno = (row.get("sno") or "").strip()
        name = (row.get("name") or "").strip().lower()
        if sno:
            # The name is kept alongside so the carry-over can check the serial
            # still refers to the same person. Deleting one row renumbers every
            # row below it, which silently repoints 27 serials at their
            # neighbour and would hand those guests the wrong invite.
            by_sno.setdefault(carry_key(row.get("side"), sno), (token, name))
        if name:
            if name in by_name:
                duplicated.add(name)
            by_name.setdefault(name, token)
    for name in duplicated:
        # Two guests with this name already hold tokens. Matching on name could
        # hand one person the other's invite, so refuse to match on it at all.
        by_name.pop(name, None)
    return {"by_sno": by_sno, "by_name": by_name}


def is_test_row(row):
    return row["name"].strip().lower().startswith("test guest")


def events_from_grid(raw, event_cols):
    """Turn one-column-per-event head counts into keys plus a party size.

    Returns (space separated keys, party size). The party size is the largest
    count across the events the guest is actually invited to, so a row reading
    "Cocktail 2, Wedding 1" is treated as two people rather than three.
    """
    keys = []
    party = 0
    for key in EVENT_KEYS:
        index = event_cols.get(key)
        if index is None or index >= len(raw):
            continue
        count = head_count(raw[index])
        if count:
            keys.append(key)
            party = max(party, count)
    return " ".join(keys), party


def normalise_events(value):
    """Map legacy keys, add derived events, and put keys in schedule order."""
    keys = {LEGACY_KEYS.get(key, key) for key in value.split()}
    for derived, source in DERIVED_EVENTS.items():
        if source in keys:
            keys.add(derived)
    if keys:
        keys.update(EVERYONE_EVENTS)
    known = [key for key in EVENT_KEYS if key in keys]
    return " ".join(known + sorted(keys - set(EVENT_KEYS)))


def build_rows(values, mapping, event_cols, carried, side=""):
    rows = []
    blank = 0
    reused = []
    renumbered = []
    unmatched_marks = set()

    def raw_cell(raw, column):
        index = mapping.get(column)
        if index is None or index >= len(raw):
            return ""
        return str(raw[index] or "").strip()

    # Tokens some other row already owns: written in the sheet, or carried by
    # an unchanged serial number. The by-name fallback must never hand one of
    # these out, or a second guest with the same first name gets the first
    # guest's invite page.
    owned = set()
    for raw in values:
        owned.add(raw_cell(raw, "token"))
        sno = raw_cell(raw, "sno")
        match = carried["by_sno"].get(carry_key(side, sno)) if sno else None
        if match and match[1] == raw_cell(raw, "name").lower():
            owned.add(match[0])
    owned.discard("")
    used = set()

    for raw in values:
        def cell(column):
            index = mapping.get(column)
            if index is None or index >= len(raw):
                return ""
            return str(raw[index] or "").strip()

        name = cell("name")
        if not name:
            # Blank rows and the totals row at the bottom both land here. The
            # totals row holds sums under the event columns, so dropping it on
            # "no name" is what keeps those out of the guest list.
            blank += 1
            continue

        row = {column: cell(column) for column in COLUMNS}
        row["side"] = side

        # An explicit list column wins if present; otherwise derive from the
        # grid. Doing it in this order means adding an events_invited column
        # later overrides the grid without having to delete it.
        if not row["events_invited"] and event_cols:
            row["events_invited"], party = events_from_grid(raw, event_cols)
            if party > 1:
                row["party_size"] = str(party)
        row["events_invited"] = normalise_events(row["events_invited"])

        if not row["token"]:
            token = None
            if row["sno"]:
                match = carried["by_sno"].get(carry_key(side, row["sno"]))
                if match:
                    saved_token, saved_name = match
                    if saved_name == name.lower():
                        token = saved_token
                    else:
                        # The serial now belongs to someone else. Carrying the
                        # token over would give this guest another guest's page.
                        renumbered.append((row["sno"], saved_name, name))
            if not token:
                by_name = carried["by_name"].get(name.lower())
                if by_name and by_name not in owned and by_name not in used:
                    token = by_name
            if token:
                row["token"] = token
                reused.append(name)
        if row["token"]:
            used.add(row["token"])

        for index, value in enumerate(raw):
            text = str(value or "").strip().lower()
            if (
                text in TRUTHY
                and index not in event_cols.values()
                and index not in mapping.values()
            ):
                unmatched_marks.add(index)

        rows.append(row)

    if blank:
        print("skipped %d row(s) with no name" % blank)
    if reused:
        # Truncated: on a full re-import this is every guest on the tab, and a
        # 190-name wall buries the warnings printed around it.
        print(
            "kept %d existing token(s) the sheet does not have yet: %s%s"
            % (len(reused), ", ".join(reused[:6]), "..." if len(reused) > 6 else "")
        )
    if renumbered:
        warn(
            "%d serial number(s) now name a different guest than the saved CSV, so\n"
            "their tokens were NOT carried over. Deleting a row renumbers every row\n"
            "below it. Once tokens live in the sheet this cannot happen, because the\n"
            "token travels with the row:\n%s"
            % (
                len(renumbered),
                "\n".join(
                    "  S.No %-5s was %r, now %r" % (s, was, now)
                    for s, was, now in renumbered[:8]
                ),
            )
        )

    names = [row["name"].lower() for row in rows]
    duplicates = sorted({name for name in names if names.count(name) > 1})
    # "is None", not falsiness: a serial column in column A maps to index 0.
    if duplicates and mapping.get("sno") is None:
        # Without a serial column there is nothing stable to match a re-import
        # against, so a shared first name could move a live link.
        warn(
            "duplicate names and no serial column, so token carry-over is\n"
            "ambiguous for: %s" % ", ".join(duplicates)
        )

    # Test rows are not guests and their serial is not matched on, so a real
    # guest numbered after the last one does not collide with them.
    snos = [row["sno"] for row in rows if row["sno"] and not is_test_row(row)]
    repeated = sorted({s for s in snos if snos.count(s) > 1})
    if repeated:
        raise Failure(
            "these serial numbers appear more than once%s: %s\n"
            "They are what a re-import matches tokens on, so they have to be unique."
            % (" on the %s tab" % side if side else "", ", ".join(repeated))
        )
    return rows


def check_combined(rows):
    """Checks that only make sense once every tab has been read."""
    tokens = [row["token"] for row in rows if row["token"]]
    clashes = sorted({token for token in tokens if tokens.count(token) > 1})
    if clashes:
        raise Failure(
            "the same token appears on more than one guest: %s\n"
            "Two people would share one invite page. Fix the sheet first."
            % ", ".join(clashes)
        )

    # A name on two tabs is usually one person entered by both of you, and
    # would otherwise get two invite links for the same wedding.
    seen = {}
    for row in rows:
        seen.setdefault(row["name"].strip().lower(), set()).add(row["side"])
    both = sorted(name for name, sides in seen.items() if len(sides) > 1)
    if both:
        warn(
            "%d name(s) appear on more than one tab, so they would get two\n"
            "separate links: %s" % (len(both), ", ".join(both))
        )


def push_tokens(creds, sheet_id, csv_path, cell_range, tabs, dry_run):
    """Write the tokens from guests.csv back into the sheet.

    The sheet is where you will actually look someone up, and the RSVP script
    matches on a token column that lives there, so the tokens cannot only exist
    in a local CSV.
    """
    if not csv_path.exists():
        raise Failure(
            "no %s yet. Pull the sheet, then fill in tokens:\n"
            "  python3 tools/invite/fetch_guests.py --sheet ID\n"
            "  python3 tools/invite/generate.py --tokens %s" % (csv_path, csv_path)
        )

    with csv_path.open(newline="", encoding="utf-8") as handle:
        local = list(csv.DictReader(handle))

    have = [row for row in local if (row.get("token") or "").strip()]
    if not have:
        raise Failure(
            "no tokens in %s yet. Fill them in first:\n"
            "  python3 tools/invite/generate.py --tokens %s" % (csv_path, csv_path)
        )
    print("%d of %d local row(s) have a token" % (len(have), len(local)))

    token = access_token(creds, SCOPE_WRITE)
    email = creds["client_email"]
    tabs = tabs or list_tabs(token, sheet_id, email)

    for tab in tabs:
        mine = [
            row
            for row in have
            if (row.get("side") or "").strip().lower() == tab.strip().lower()
        ]
        by_sno = {
            (row.get("sno") or "").strip(): (row.get("token") or "").strip()
            for row in mine
            if (row.get("sno") or "").strip()
        }
        # Serial number is the only thing tying a CSV row back to a sheet row,
        # so a blank one means that guest's token has nowhere to go.
        orphans = [row["name"] for row in mine if not (row.get("sno") or "").strip()]
        if orphans:
            warn(
                "%d guest(s) on the %s tab have no S.No, so their token cannot be\n"
                "placed. Number those rows in the sheet and re-run: %s"
                % (len(orphans), tab, ", ".join(orphans))
            )
        if not by_sno:
            print("%s: nothing to write" % tab)
            continue

        cells = read_values(token, sheet_id, "'%s'!%s" % (tab, cell_range), email)
        if not cells:
            warn("the %s tab is empty, skipping it" % tab)
            continue

        header = cells[0]
        mapping = map_headers(header)
        sno_col = mapping.get("sno")
        if sno_col is None:
            warn("the %s tab has no serial column, so rows cannot be matched" % tab)
            continue

        # Reuse the existing token column if there is one, otherwise take the
        # first column past every cell on the tab. Going past the header row
        # alone is not enough: Shruti's header stops at F but her rows carry
        # group labels in G, which this would have overwritten.
        target = mapping.get("token")
        if target is None:
            target = max([len(row) for row in cells] + [len(header)])
        letter = column_letter(target)

        column = ["Token"]
        written = 0
        for raw in cells[1:]:
            sno = (raw[sno_col] if sno_col < len(raw) else "").strip()
            existing = (raw[target] if target < len(raw) else "").strip()
            new = by_sno.get(sno, "")
            if existing and new and existing != new:
                # A token already out in the world. Overwriting it would break
                # a link someone already has.
                raise Failure(
                    "%s row with S.No %s already holds token %r but the CSV says\n"
                    "%r. Refusing to overwrite a link that may already be sent."
                    % (tab, sno, existing, new)
                )
            keep = existing or new
            column.append(keep)
            if new and not existing:
                written += 1

        print(
            "%s: %d new token(s) into column %s%s"
            % (tab, written, letter, " (dry run)" if dry_run else "")
        )
        if written and not dry_run:
            write_column(
                token,
                sheet_id,
                "'%s'!%s1:%s%d" % (tab, letter, letter, len(column)),
                column,
                email,
            )

    if dry_run:
        print("\ndry run, the sheet was not changed")
    return 0


def push_phones(creds, sheet_id, csv_path, tab, dry_run):
    """Write resolved phone numbers from resolve_phones.py into the sheet.

    Matched on name, not on the review workbook's row number. A row was deleted
    from the sheet after that workbook was generated, so every row number past
    it is one too high; trusting them would write eight numbers against the
    wrong people. The row number is kept only to tell duplicate names apart.
    """
    if not csv_path.exists():
        raise Failure(
            "no %s. Produce it first:\n"
            "  python3 tools/invite/resolve_phones.py REVIEW.xlsx \\\n"
            "      --contacts Contacts.vcf --out %s" % (csv_path, csv_path)
        )

    with csv_path.open(newline="", encoding="utf-8") as handle:
        wanted = [r for r in csv.DictReader(handle) if (r.get("phone") or "").strip()]
    if not wanted:
        raise Failure("%s has no resolved numbers" % csv_path)
    print("%d resolved number(s) in %s" % (len(wanted), csv_path.name))

    token = access_token(creds, SCOPE_WRITE)
    email = creds["client_email"]
    cells = read_values(token, sheet_id, "'%s'!A:AZ" % tab, email)
    if not cells:
        raise Failure("the %s tab came back empty" % tab)

    mapping = map_headers(cells[0])
    target = mapping.get("phone")
    if target is None:
        target = max([len(row) for row in cells] + [len(cells[0])])
        print("no phone column found; adding one at %s" % column_letter(target))

    where = {}
    for index, row in enumerate(cells):
        name = (row[1] if len(row) > 1 else "").strip()
        if index and name:
            where.setdefault(normalise(name), []).append(index + 1)

    column = [cells[0][target] if target < len(cells[0]) else "Phone number"]
    column += [
        (row[target] if target < len(row) else "").strip() for row in cells[1:]
    ]

    placed = 0
    skipped = []
    conflicts = []
    for item in wanted:
        name = (item.get("name") or "").strip()
        rows = where.get(normalise(name), [])
        if not rows:
            skipped.append("%s (not on the %s tab)" % (name, tab))
            continue
        if len(rows) == 1:
            row = rows[0]
        else:
            # Same name twice. Pick whichever is nearest the row the review
            # workbook recorded, which is still a good enough pointer for that.
            try:
                hint = int(item.get("sheet_row") or 0)
            except ValueError:
                hint = 0
            if not hint:
                skipped.append("%s (appears %d times, no row to tell them apart)"
                               % (name, len(rows)))
                continue
            row = min(rows, key=lambda r: abs(r - hint))

        existing = column[row - 1]
        phone = item["phone"].strip()
        if existing and last_ten(existing) != last_ten(phone):
            conflicts.append("row %d %s: sheet has %s, CSV says %s"
                             % (row, name, existing, phone))
            continue
        if not existing:
            placed += 1
        column[row - 1] = phone

    for note in conflicts:
        warn("not overwriting a different number, %s" % note)
    if skipped:
        warn(
            "%d number(s) had nowhere to go: %s"
            % (len(skipped), "; ".join(skipped[:6]))
        )

    letter = column_letter(target)
    print(
        "%s: %d number(s) into column %s%s"
        % (tab, placed, letter, " (dry run)" if dry_run else "")
    )
    if placed and not dry_run:
        write_column(
            token,
            sheet_id,
            "'%s'!%s1:%s%d" % (tab, letter, letter, len(column)),
            column,
            email,
        )
        print("written")
    elif dry_run:
        print("\ndry run, the sheet was not changed")
    return 0


def last_ten(number):
    """Compare numbers by their last ten digits, so +91 and bare agree."""
    digits = re.sub(r"\D", "", str(number or ""))
    return digits[-10:] if len(digits) >= 10 else digits


def write_csv(rows, path):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=COLUMNS)
        writer.writeheader()
        writer.writerows(rows)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument(
        "--sheet",
        default=os.environ.get("INVITE_SHEET_ID", ""),
        help="spreadsheet id, the long string in its URL (or set INVITE_SHEET_ID)",
    )
    parser.add_argument(
        "--range",
        dest="cell_range",
        default="A:AZ",
        help="columns to read from each tab, including the header row (default A:AZ)",
    )
    parser.add_argument(
        "--tabs",
        default="",
        help="comma separated tab names (default: every tab in the spreadsheet)",
    )
    parser.add_argument("--credentials", type=Path, default=CREDENTIALS)
    parser.add_argument("--out", type=Path, default=OUT)
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="show what would be written without touching the CSV",
    )
    parser.add_argument(
        "--whoami",
        action="store_true",
        help="print the address to share the sheet with, then exit",
    )
    parser.add_argument(
        "--push-tokens",
        action="store_true",
        help="write tokens from the CSV back into the sheet (needs Editor access)",
    )
    parser.add_argument(
        "--allow-empty-events",
        action="store_true",
        help="accept an event with no guests at all, instead of treating it as a broken column",
    )
    parser.add_argument(
        "--push-phones",
        metavar="CSV",
        type=Path,
        help="write resolved numbers from resolve_phones.py into the sheet (needs Editor)",
    )
    args = parser.parse_args(argv)

    # Needs no sheet and no network: this is the address the sheet has to be
    # shared with, and not sharing it is the usual cause of a 403.
    if args.whoami:
        creds = load_credentials(args.credentials)
        print(creds["client_email"])
        print("\nShare the sheet with that address (Viewer is enough).")
        return 0

    if not args.sheet:
        parser.error("--sheet is required (or set INVITE_SHEET_ID)")

    creds = load_credentials(args.credentials)
    print("authenticating as %s" % creds["client_email"])
    chosen = [name.strip() for name in args.tabs.split(",") if name.strip()]

    if args.push_phones:
        return push_phones(
            creds,
            args.sheet,
            args.push_phones,
            chosen[0] if chosen else "Pranay",
            args.dry_run,
        )

    if args.push_tokens:
        return push_tokens(
            creds, args.sheet, args.out, args.cell_range, chosen, args.dry_run
        )

    token = access_token(creds)

    # Both of you keep a tab, so reading only the first one silently left 42
    # guests off the list. Every tab is read unless --tabs narrows it.
    tabs = chosen or list_tabs(token, args.sheet, creds["client_email"])
    if not chosen:
        skipped = [tab for tab in tabs if tab in SKIP_TABS]
        tabs = [tab for tab in tabs if tab not in SKIP_TABS]
        if skipped:
            print("skipping tab(s) on purpose: %s" % ", ".join(skipped))
    if not tabs:
        raise Failure("every tab was skipped; pass --tabs to choose one")
    print("reading tab(s): %s" % ", ".join(tabs))

    carried = existing_tokens(args.out)
    rows = []
    all_event_cols = {}
    explicit_list = False

    for tab in tabs:
        cells = read_values(
            token, args.sheet, "'%s'!%s" % (tab, args.cell_range), creds["client_email"]
        )
        if not cells:
            warn("the %s tab is empty, skipping it" % tab)
            continue

        mapping = map_headers(cells[0])
        event_cols = map_event_columns(cells[0])
        all_event_cols.update(event_cols)
        explicit_list = explicit_list or "events_invited" in mapping
        if args.dry_run:
            print("\n%s tab:" % tab)
            describe_mapping(cells[0], mapping, event_cols)

        # Per tab, not merged across tabs. Checking the merged set let a renamed
        # Wedding column on one tab hide behind an intact one on the other, and
        # every guest on that tab silently lost their wedding invitation.
        if "events_invited" not in mapping:
            absent = sorted(set(GRID_KEYS) - set(event_cols))
            if absent and event_cols:
                warn(
                    "the %s tab has no column for: %s\n"
                    "Those columns exist on other tabs, so this is probably a renamed\n"
                    "or inserted header rather than a deliberate omission. Nobody on\n"
                    "this tab will be invited to them.\n"
                    "Headers seen here: %s"
                    % (
                        tab,
                        ", ".join(absent),
                        ", ".join(repr(h) for h in cells[0] if str(h).strip()),
                    )
                )

        if "events_invited" not in mapping and not event_cols:
            raise Failure(
                "found no events on the %s tab, so those invites would show an\n"
                "empty schedule. Either add one column per event named Pelli Koduku,\n"
                "Cocktail, Mehendi and Wedding holding a head count (Haldi follows\n"
                "Cocktail), or a single events_invited column holding space\n"
                "separated keys from:\n"
                "  %s" % (tab, " ".join(EVENT_KEYS))
            )

        found = build_rows(cells[1:], mapping, event_cols, carried, side=tab)
        print("%s: %d guest(s)" % (tab, len(found)))
        rows.extend(found)

    if not rows:
        raise Failure("no guest rows found below the header on any tab")

    check_combined(rows)

    without = sum(1 for row in rows if not row["token"])
    print("read %d guest(s) in total; %d still need a token" % (len(rows), without))

    missing = sorted(set(GRID_KEYS) - set(all_event_cols))
    if all_event_cols and missing and not explicit_list:
        warn(
            "no column found on any tab for: %s\n"
            "Nobody will be invited to those, which is wrong unless they are deliberate."
            % ", ".join(missing)
        )

    empty = [row["name"] for row in rows if not row["events_invited"]]
    if empty:
        # generate.py refuses to build a page with an empty schedule, so this is
        # a heads-up about rows to fix in the sheet, not a page that shipped.
        warn(
            "%d guest(s) are invited to nothing, so they get no page until the\n"
            "sheet says what they are invited to: %s%s"
            % (len(empty), ", ".join(empty[:8]), "..." if len(empty) > 8 else "")
        )

    # Rows and people are different numbers once a row can stand for a party,
    # which is what the caterer actually needs.
    print("invited per event (rows / people):")
    deserted = []
    for key in EVENT_KEYS:
        invited = [row for row in rows if key in row["events_invited"].split()]
        people = sum(int(row["party_size"] or 1) for row in invited)
        print("  %-14s %4d / %4d" % (key, len(invited), people))
        if not invited:
            deserted.append(key)

    # Nobody at all is the loudest possible symptom of a header that stopped
    # matching, and it is otherwise invisible: the run succeeds and every page
    # renders, just without that event on it.
    if deserted and not args.allow_empty_events:
        raise Failure(
            "nobody is invited to: %s\n"
            "That is almost certainly a renamed or moved column rather than the\n"
            "truth. Check the headers against the names in EVENT_COLUMNS, or pass\n"
            "--allow-empty-events if an event really has no guests yet."
            % ", ".join(deserted)
        )

    parties = [row for row in rows if (row["party_size"] or "") not in ("", "1")]
    if parties:
        print(
            "rows standing for more than one person: %s"
            % ", ".join("%s (%s)" % (row["name"], row["party_size"]) for row in parties)
        )

    if args.dry_run:
        print("\ndry run, %s not written" % args.out)
        print("first rows:")
        for row in rows[:6]:
            print(
                "  %-4s %-12s %-20s %s"
                % (
                    row["sno"] or "-",
                    row["token"] or "(no token)",
                    row["name"],
                    row["events_invited"] or "(none)",
                )
            )
        return 0

    write_csv(rows, args.out)
    print("wrote %s" % args.out)
    if without:
        print("next: python3 tools/invite/generate.py --tokens %s" % args.out)
    print(
        "\nThis file is gitignored and holds the whole guest list. Keep it that way."
    )
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Failure as error:
        # Flush first, or this lands above the progress lines that explain
        # which tab it got to.
        sys.stdout.flush()
        print("\nerror: %s" % error, file=sys.stderr)
        sys.exit(1)
