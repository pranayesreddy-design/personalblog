#!/usr/bin/env python3
"""Rename guest photos from names to tokens.

    python3 tools/invite/rename_photos.py ~/Desktop/guest-photos --dry-run
    python3 tools/invite/rename_photos.py ~/Desktop/guest-photos

The generator looks for assets/images/invite/<token>.jpg, but a token is random,
so a folder of rc66pchc.jpg is impossible to curate by hand. Name the files
after the guest instead - "Kishan.jpg", "Sai Teja.jpeg" - and this maps them
through guests.csv.

Nine first names repeat in the list. For those, put the serial number in the
filename, either "20 Ajay.jpg" or "Ajay-20.jpg"; an ambiguous name is reported
rather than assigned, because the wrong photo on a page is worse than none.

Originals are copied, never moved, so the folder you curate stays intact.
"""

import argparse
import csv
import re
import shutil
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
GUESTS = REPO / "tools" / "invite" / "guests.csv"
PHOTO_DIR = REPO / "assets" / "images" / "invite"

SUFFIXES = {".jpg", ".jpeg", ".png", ".webp"}
# Folder mode converts with macOS sips, so it also takes what an iPhone sends.
FOLDER_SUFFIXES = SUFFIXES | {".heic", ".heif"}
# Hidden inside each guest's folder. The folder name is for people and can be
# renamed freely; the token in here is what decides whose photo it is.
TAG = ".guest-token"
LONG_EDGE = 1000

# Files the generator owns rather than guests: never treat these as a guest
# photo, and never overwrite them.
RESERVED = {"couple", "us-together", "k7m2qp4x"}


def normalise(text):
    return re.sub(r"[^a-z0-9]", "", (text or "").lower())


def parse_stem(stem):
    """Split a filename stem into (serial or None, name).

    Accepts "20 Ajay", "Ajay-20", "Ajay_20" and plain "Ajay".
    """
    stem = stem.strip()
    lead = re.match(r"^(\d{1,4})\s*[-_. ]\s*(.+)$", stem)
    if lead:
        return lead.group(1), lead.group(2).strip()
    trail = re.match(r"^(.+?)\s*[-_ ]\s*(\d{1,4})$", stem)
    if trail:
        return trail.group(2), trail.group(1).strip()
    return None, stem


def load_guests(path):
    if not path.exists():
        print("error: no %s. Pull the sheet first." % path, file=sys.stderr)
        return None
    with path.open(newline="", encoding="utf-8") as handle:
        rows = [r for r in csv.DictReader(handle) if (r.get("token") or "").strip()]
    if not rows:
        print("error: %s has no tokens. Run generate.py --tokens." % path, file=sys.stderr)
        return None
    return rows


def folder_label(row):
    serial = (row.get("sno") or "").strip()
    label = "%03d %s" % (int(serial), row["name"]) if serial.isdigit() else row["name"]
    return re.sub(r"[/:]", "-", label).strip()


def tagged_folders(root):
    """{token: folder} for every guest folder under root."""
    found = {}
    for folder in sorted(root.iterdir()):
        tag = folder / TAG
        if folder.is_dir() and tag.is_file():
            found[tag.read_text(encoding="utf-8").strip()] = folder
    return found


def make_folders(root, rows):
    root.mkdir(parents=True, exist_ok=True)
    existing = tagged_folders(root)
    made = 0
    for row in rows:
        if row["token"] in existing:
            continue
        folder = root / folder_label(row)
        if folder.exists():
            print("   skipped %s: a folder by that name is already there" % folder.name)
            continue
        folder.mkdir()
        (folder / TAG).write_text(row["token"] + "\n", encoding="utf-8")
        made += 1
    print("made %d guest folder(s) in %s (%d were already there)" % (made, root, len(existing)))
    print("Drop one photo into each. Empty folders are fine: those guests get the")
    print("photo of the two of you.")
    return 0


def import_folders(root, rows, into, dry_run):
    """Place the one photo in each guest folder, converted to a JPEG.

    Re-running only redoes folders whose photo is newer than the copy already
    in place, so it is safe to run after every batch.
    """
    by_token = {row["token"]: row for row in rows}
    planned, problems, empty, current = [], [], 0, 0
    for token, folder in tagged_folders(root).items():
        images = sorted(
            p for p in folder.iterdir()
            if p.is_file() and not p.name.startswith(".") and p.suffix.lower() in FOLDER_SUFFIXES
        )
        others = [
            p.name for p in folder.iterdir()
            if p.is_file() and not p.name.startswith(".") and p not in images
        ]
        if others:
            problems.append((folder.name, "not a photo this can read: %s" % ", ".join(others)))
        if not images:
            empty += 1
            continue
        if token not in by_token:
            problems.append((folder.name, "no guest with this folder's token any more"))
            continue
        if len(images) > 1:
            problems.append((folder.name, "%d photos; keep the one you want" % len(images)))
            continue
        target = into / (token + ".jpg")
        if target.exists() and target.stat().st_mtime >= images[0].stat().st_mtime:
            current += 1
            continue
        planned.append((images[0], target, by_token[token]["name"]))

    print("%d photo(s) to place, %d already up to date, %d folder(s) still empty"
          % (len(planned), current, empty))
    for src, _, name in planned[:10]:
        print("   %-24s %s" % (name[:24], src.name))
    if len(planned) > 10:
        print("   ... and %d more" % (len(planned) - 10))
    if problems:
        print("\n%d folder(s) need attention:" % len(problems))
        for name, why in problems:
            print("   %-28s %s" % (name[:28], why))
    if dry_run:
        print("\ndry run, nothing copied")
        return 0

    into.mkdir(parents=True, exist_ok=True)
    failed = 0
    for src, target, name in planned:
        # The generator would otherwise find an older .png or .webp for the same
        # guest and might show that instead.
        for suffix in SUFFIXES - {".jpg"}:
            stale = target.with_suffix(suffix)
            if stale.exists():
                stale.unlink()
        result = subprocess.run(
            ["sips", "-s", "format", "jpeg", "-s", "formatOptions", "82",
             "-Z", str(LONG_EDGE), str(src), "--out", str(target)],
            capture_output=True, text=True,
        )
        if result.returncode != 0 or not target.exists():
            failed += 1
            print("   could not convert %s for %s: %s" % (src.name, name, result.stderr.strip()))
    print("\nplaced %d photo(s) in %s" % (len(planned) - failed, into))
    print("This repo is public, so these photos will be visible to anyone who")
    print("browses it once committed.")
    return 1 if failed else 0


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("folder", type=Path, help="folder of photos named after guests, or of guest folders")
    parser.add_argument("--guests", type=Path, default=GUESTS)
    parser.add_argument("--into", type=Path, default=PHOTO_DIR)
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument(
        "--replace",
        action="store_true",
        help="overwrite a photo already in place for that guest",
    )
    parser.add_argument(
        "--make-folders",
        action="store_true",
        help="create one empty folder per guest to drop a photo into",
    )
    args = parser.parse_args(argv)

    rows = load_guests(args.guests)
    if rows is None:
        return 1
    rows = [row for row in rows if not row["name"].lower().startswith("test guest")]

    if args.make_folders:
        return make_folders(args.folder, rows)

    if not args.folder.is_dir():
        print("error: %s is not a folder" % args.folder, file=sys.stderr)
        return 1

    if tagged_folders(args.folder):
        return import_folders(args.folder, rows, args.into, args.dry_run)

    by_name = {}
    by_serial = {}
    for row in rows:
        by_name.setdefault(normalise(row["name"]), []).append(row)
        serial = (row.get("sno") or "").strip()
        if serial:
            by_serial[serial] = row

    files = sorted(
        p for p in args.folder.iterdir()
        if p.is_file() and p.suffix.lower() in SUFFIXES
    )
    print("%d image file(s) in %s" % (len(files), args.folder))

    planned, problems = [], []
    for path in files:
        if normalise(path.stem) in {normalise(r) for r in RESERVED}:
            problems.append((path.name, "reserved filename, skipped"))
            continue

        serial, name = parse_stem(path.stem)
        matches = by_name.get(normalise(name), [])

        if serial and serial in by_serial:
            row = by_serial[serial]
            if matches and row not in matches:
                problems.append(
                    (path.name, "serial %s is %r, not %r" % (serial, row["name"], name))
                )
                continue
        elif len(matches) == 1:
            row = matches[0]
        elif not matches:
            problems.append((path.name, "no guest called %r" % name))
            continue
        else:
            problems.append((
                path.name,
                "%d guests called %r (S.No %s); add the serial to the filename"
                % (len(matches), name, ", ".join(m.get("sno", "?") for m in matches)),
            ))
            continue

        target = args.into / (row["token"] + path.suffix.lower())
        if target.exists() and not args.replace:
            problems.append((path.name, "%s already has a photo; pass --replace" % row["name"]))
            continue
        planned.append((path, target, row["name"], row["token"]))

    # Keyed on the token, not the filename. Two files for one guest with
    # different extensions land on different filenames but the same person, and
    # the generator would quietly pick whichever suffix it checks first.
    seen = {}
    for src, target, name, token in planned:
        seen.setdefault(token, []).append((src.name, name))
    for token, sources in seen.items():
        if len(sources) > 1:
            problems.append((
                ", ".join(s for s, _ in sources),
                "all belong to %s; keep one" % sources[0][1],
            ))
    planned = [p for p in planned if len(seen[p[3]]) == 1]

    print("%d photo(s) ready to place" % len(planned))
    for src, target, name, _ in planned[:10]:
        print("   %-28s -> %-16s (%s)" % (src.name, target.name, name))
    if len(planned) > 10:
        print("   ... and %d more" % (len(planned) - 10))

    if problems:
        print("\n%d file(s) need attention:" % len(problems))
        for name, why in problems:
            print("   %-28s %s" % (name[:28], why))

    if args.dry_run:
        print("\ndry run, nothing copied")
        return 0

    for src, target, _, _token in planned:
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src, target)
    print("\ncopied %d photo(s) into %s" % (len(planned), args.into))

    have = sum(
        1 for row in rows
        if any((args.into / (row["token"] + s)).exists() for s in SUFFIXES)
    )
    print("%d of %d guests now have their own photo" % (have, len(rows)))
    print("The rest fall back to the photo of the two of you.")
    print("\nThis repo is public, so these photos will be visible to anyone who")
    print("browses it once committed.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
