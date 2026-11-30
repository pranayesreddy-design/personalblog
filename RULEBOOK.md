# Krishna Pranay Blog Rulebook

This file defines the semantics and structure for every new page/section.

## 1) Core principles

1. Keep pages modular and data-driven.
2. Reuse shared assets from `assets/css` and `assets/js`.
3. Never hardcode section content inside HTML page templates.
4. Use consistent naming and folder conventions.

## 2) Folder semantics

- `index.html` = homepage that lists all sections.
- `sections/<section-key>.html` = section template page.
- `content/sections/<section-key>.json` = posts/content data for that section.
- `post.html` = reusable single-post template.
- `content/posts/<section-key>/<post-slug>.json` = full article content.
- `assets/js/site-config.js` = global site metadata + section registry.
- `assets/js/home.js` = homepage rendering logic.
- `assets/js/section.js` = reusable section page logic.
- `assets/js/post.js` = reusable single-post rendering logic.
- `assets/css/styles.css` = shared styles.
- `sections/travel-diary.html` = running travel diary page.
- `content/travel-diary.json` = diary entries.
- `assets/js/travel-diary.js` = diary rendering logic.

## 3) Naming conventions

- Use lowercase kebab-case for section keys and filenames.
  - Good: `market-psychology`
  - Bad: `MarketPsychology`
- Section keys in `site-config.js` must exactly match:
  - `sections/<key>.html`
  - `content/sections/<key>.json`
  - `body data-section="<key>"`

## 4) Page template contract

Every section HTML page must:

1. Include `data-section="<key>"` on `<body>`.
2. Include these target nodes:
   - `[data-section-title]`
   - `[data-section-description]`
   - `[data-post-list]`
   - `[data-post-sentinel]` (see section 10)
3. Load scripts in this order:
   1. `../assets/js/site-config.js`
   2. `../assets/js/lazy-feed.js`
   3. `../assets/js/section.js`

## 4b) Section layouts

A section object in `site-config.js` may set `layout`:

- omitted (default): posts render as image cards in a grid.
- `"index"`: posts render as a plain numbered list of links (title + date), no images or CTAs.

This applies to both the section page and the Related Reads block on that section's posts.

Use `"index"` for text-first sections where thumbnails add nothing.

## 5) Content contract

Each section data file must follow this JSON shape:

```json
{
  "posts": [
    {
      "slug": "post-slug",
      "title": "Post title",
      "date": "YYYY-MM-DD",
      "summary": "1-2 sentence summary",
      "ctaLabel": "Quirky custom button label",
      "image": "assets/images/posts/<section-key>/<post-slug>.svg",
      "imageAlt": "Accessible short image description"
    }
  ]
}
```

Rules:
- Keep `slug` in lowercase kebab-case.
- Keep `date` format as `YYYY-MM-DD`.
- Keep summaries concise and informative.
- Add a quirky `ctaLabel` for every post card button.
- Keep each `ctaLabel` unique per post (avoid repeating generic labels).
- Keep `image` path relative to project root.
- Keep `imageAlt` meaningful for accessibility.
- Add newest posts first.

## 6) Single-post content contract

Each file in `content/posts/<section-key>/<post-slug>.json` must follow:

```json
{
  "title": "Post title",
  "date": "YYYY-MM-DD",
  "summary": "1-2 sentence summary",
  "markdownFile": "content/posts/<section-key>/<post-slug>.md"
}
```

Rules:
- `<post-slug>.json` must match the `slug` in section list JSON.
- Prefer `markdownFile` for authoring comfort.
- Markdown supports:
  - headings via `## Heading`
  - paragraphs separated by blank lines
  - images via `![alt](path "optional caption")`
  - quotes via `> quote text`
  - bold via `**text**` and links via `[label](url)`
  - lists via `-` or `1.`, nested by indenting exactly 2 spaces per level

### Heading rules

- Never repeat the post title as a heading in the body. The page template already
  renders `title` as the `<h1>`, so a `# Title` line duplicates it.
- `##` = major section, prefixed with a Roman numeral (`I.`, `II.`, `III.`...),
  numbered sequentially from `I.` with no gaps.
- `###` = sub-section, prefixed with an Arabic numeral (`1.`, `2.`, `3.`...),
  restarting at `1.` inside each major section.
- `####` = leaf item under a sub-section, also prefixed with an Arabic numeral
  restarting at `1.`.
- A labelled sequence (`Day 1:`, `Day 2:`) is an accepted substitute for `1.`/`2.`
  at the `###` level when the label carries meaning, as in itinerary routes.
- Do not add a sub-heading that only restates its parent. Put the content directly
  under the major section instead.
- Heading level drives size on the page, so use the level that matches the real
  depth rather than picking one for appearance.

### Unsupported markdown

- Italics (`*text*`) are not parsed. Single asterisks render literally, so use
  `**bold**` or plain text.
- A list item's continuation line must be a nested list item (`  - ...`). A bare
  indented line ends the list and splits it into separate lists.
- Keep markdown files at `content/posts/<section-key>/<post-slug>.md`.
- Legacy `blocks` and `content` arrays are still supported for backward compatibility.
- when user provides new raw content, normalize grammar and punctuation while preserving tone/meaning.
- merge over-fragmented one-line blocks into coherent paragraphs when readability improves.
- keep clear section labels as headings with concise wording.

## 6b) Travel diary contract

The diary is a single continuous feed in `content/travel-diary.json`. Entries load
in batches of three as you scroll and stop when the list runs out.

```json
{
  "entries": [
    {
      "date": "YYYY-MM-DD",
      "location": "Neighbourhood, City",
      "title": "Short entry title",
      "text": ["Paragraph one.", "Paragraph two."],
      "orientation": "portrait",
      "ratio": "4:3",
      "photos": [
        { "src": "assets/images/posts/travel/<file>", "alt": "...", "caption": "..." }
      ]
    }
  ]
}
```

Photo rules, enforced by the renderer:

- `orientation` sets photos per row: `portrait` = 3 per row, `landscape` = 2 per row.
- `ratio` is `4:3` or `3:2`, always written landscape-style. Portrait entries flip it
  automatically, so `portrait` + `4:3` renders each photo as 3:4.
- Every photo inside one entry shares that orientation and ratio. Never mix
  orientations or ratios within an entry.
- To show both shapes on the same day, write two entries with the same `date`.
- Give each entry a photo count that is a multiple of its row size (3 or 2), otherwise
  the last row is left partially filled.
- Photos are cropped with `object-fit: cover`, so pick source images that already match
  the declared shape to avoid losing edges.
- Add newest entries first.

## 7) How to add a new section

1. Add a section object in `assets/js/site-config.js`.
2. Create `sections/<new-key>.html` by copying an existing section page.
3. Update `<title>` and `<body data-section="...">`.
4. Create `content/sections/<new-key>.json` using the content contract.
5. Open `index.html` in browser and verify the new section card appears and links correctly.

## 8) How to add a new post

1. Open `content/sections/<key>.json`.
2. Insert a post object at the top of `posts` with `slug`, `title`, `date`, `summary`, and a unique quirky `ctaLabel`.
3. Create `content/posts/<key>/<slug>.md` with the post body.
4. Create `content/posts/<key>/<slug>.json` with metadata and `markdownFile`.
5. Refresh section page and click "Read post" to verify the article opens.

## 9) SEO + discoverability checklist for every new post

When adding any new post, always do all of the following:

1. Add the post to `content/sections/<key>.json` (this powers cards and Related Reads).
2. Add a unique quirky `ctaLabel` in section data (do not reuse generic labels).
3. Ensure `summary` is clear and search-friendly (concise, specific, human language).
4. Ensure `imageAlt` is meaningful whenever an image is used.
5. Add at least 2 contextual internal links inside the post body where relevant.
6. Set/verify a share-ready OG image for the post (or use a section-level fallback image).
7. Add/update the post in `sitemap.xml` with the correct URL and `lastmod`.
8. Keep `robots.txt` sitemap pointer intact: `Sitemap: https://krishnapranay.com/sitemap.xml`.
9. After deployment, submit/inspect the URL in Google Search Console.
10. Check analytics after publish to confirm pageviews are being captured for the new URL.

## 10) Lazy loading contract

`assets/js/lazy-feed.js` owns all progressive rendering. Never hand-roll another
IntersectionObserver; use `window.LAZY_FEED`:

- `mountLazyFeed({ items, batchSize, sentinelNode, renderItem, onBatch })` renders the
  first batch immediately and appends the rest as `sentinelNode` nears the viewport.
- `whenNearViewport(node, onReach)` runs a one-shot callback, for work that should not
  happen until the reader gets there.

Rules:

- A sentinel must be a `<div class="lazy-sentinel" data-*-sentinel aria-hidden="true">`
  placed after the content it guards. It needs a non-zero box and must not be `hidden`,
  or it can never intersect and nothing will load.
- Anything deferred must still be reachable. With no sentinel and no
  `IntersectionObserver`, both helpers fall back to rendering everything at once.
- Only defer weight. Card grids and photo feeds are batched; plain link lists
  (`layout: "index"`) and article body text are not, because deferring text saves
  nothing and hides it from find-in-page.

Image attributes, which `loading="lazy"` alone does not handle:

- Every content `<img>` needs `decoding="async"`.
- The first image in a post body is rendered `loading="eager" fetchpriority="high"`
  because it is the LCP element; every later image is `loading="lazy"`.
- Every image needs a CSS `aspect-ratio` so its box is reserved before it loads.
  Without one the page collapses, every image counts as on-screen, and lazy loading
  silently stops working.

To check a page really defers, count requests rather than trusting the attribute: serve
the site with a logging static server, load the page in headless Chrome at a normal
window size, and compare image requests against a deliberately tall window.

## 11) Wedding invite (work in progress)

Lives apart from the blog on purpose. It does not use `styles.css`, `site-config.js`, or
`seo.js`, so nothing here is affected by blog-wide changes and vice versa.

- `tools/invite/template.html` - the template, holding placeholder data. Kept out of `i/`
  on purpose: GitHub Pages serves every file in this repo, so a template under `i/preview/`
  would be a guessable live URL showing the whole invite.
- `assets/css/invite.css` - standalone theme, mobile-first.
- `assets/js/invite.js` - RSVP behaviour. `RSVP_ENDPOINT` is empty until the endpoint
  exists; the form says nothing was sent rather than faking success.
- `assets/images/invite/<token>.jpg` - per-guest photo, long edge 1000px.
- `tools/invite/fetch_guests.py` - pulls the guest list from the Google Sheet.
- `tools/invite/rsvp.gs` - the Apps Script that receives RSVPs into that same sheet.

Generated pages go to `i/<token>/index.html`. The template sits at the same depth
(`tools/invite/`) so its `../../assets/...` paths work unchanged once a page is rendered.

Generator: `tools/invite/generate.py`, pure stdlib Python, no node needed.

```
python3 tools/invite/generate.py --tokens tools/invite/guests.csv   # fill blank tokens
python3 tools/invite/generate.py --guests tools/invite/guests.csv --out dist --limit 5
```

`--out` is emptied on every run, so it must point at a build directory and nothing
else. Pointing it at the repo root deleted 62 tracked files and the gitignored guest
list in one go. It now refuses any directory that has files in it and no
`.invite-build` marker, so only a directory it created can be cleared. To refresh a
page that already lives in the repo, build to a temp directory and copy the one page
across rather than generating over the top.

Preview on a phone with `python3 tools/invite/serve.py`, which prints the LAN address and
detaches from the shell. Stop it with `--stop`. The address changes with the network.

Tokens are unlisted, not private. This repo is public, so anyone reading it can walk to
any `i/<token>/` path, and git history keeps them even after a delete. Fine for the
wedding details themselves; think before committing pages that carry guest photos.

`dist/` is standalone: it carries its own copy of the CSS, JS, and photos, so it can
be deployed on its own. It is gitignored, and so is a real `guests.csv`.

Guest row schema (one row per person):

```
token | name | photo_url | events_invited | rsvp_status | responded_at
```

`household_id` is accepted and ignored. The page no longer names the other people in a
household, so it only matters if you later want to group RSVPs.

Template contract:

- Every personalised value is marked `data-invite-field="..."`. The generator replaces
  text content by that attribute, so no `{{ }}` syntax is needed and the template stays
  a valid, viewable page. Per-guest fields: `name`, `token`, `guestPhoto`, `caption`.
  `couple` and `date` are shared and left exactly as authored.
- Optional regions are marked `data-invite-block="..."` and are removed whole.
- Nothing is matched by CSS class or by position, and every edit asserts how many nodes
  it changed. A restyle that renames a class must not be able to turn a replacement into
  a silent no-op; that has already happened once.
- The generator strips HTML comments from generated pages, and scans a comment-stripped
  copy of the template. Documentation examples like `data-event-key="..."` inside a
  comment otherwise read as real markup.
- Per-guest photos crop to a square via `object-fit: cover`, so any aspect ratio is safe.
- Each event is `<li data-event-key="...">`; drop the ones not in `events_invited`. The
  address and dress code sit inside a `<details>` so the page stays scannable and the
  disclosure still works with JS off.
- The hero photo, story, and the two bios carry no fields. That copy is identical on
  every invite and is edited in the template once. Only the second photo is per guest.
- The RSVP form posts `{ token, attending, events[], note }`. The token comes from the
  hidden field, never from a typed name.
- Guest pages must stay `noindex,nofollow`, out of `sitemap.xml`, and unlinked from
  anywhere on the site.

### Google Sheet, in and out

The sheet is the source of truth for guests. Two separate pieces connect to it, and
neither needs any third-party Python package.

**Reading it** - `tools/invite/fetch_guests.py` authenticates as a service account and
writes `tools/invite/guests.csv`. The RS256 JWT is signed by shelling out to `openssl`,
which is why there is no venv or `requirements.txt`. Scope is
`spreadsheets.readonly`, so the script cannot damage the sheet.

One-time setup:

1. In the Google Cloud console, make a project and enable the **Google Sheets API**.
2. Create a **service account**, then under its Keys tab add a JSON key.
3. Save that file as `tools/invite/service-account.json` and `chmod 600` it. It is
   gitignored, along with `*.pem` and `*-service-account.json`.
4. Open the key file, copy the `client_email` (it ends in
   `.iam.gserviceaccount.com`), and **share the sheet with that address** as Viewer.
   This is the step people miss; without it the API returns 403 or 404 even though the
   credentials are valid.

```
python3 tools/invite/fetch_guests.py --sheet <spreadsheet-id> --dry-run
python3 tools/invite/fetch_guests.py --sheet <spreadsheet-id> --range 'Guests!A:Z'
```

`--dry-run` prints the column mapping, which columns it ignored, and the per-event
invite counts. Cross-check those counts against the sheet's own SUM row; that is the
cheapest way to catch a column that silently stopped mapping.

Sheet headers are matched loosely, so `Guest Name`, `guest_name` and `guestname` all
work; see `ALIASES` in the script for accepted spellings. Only a name column is
required. Rows with no name are skipped, which is also what drops the SUM row.

**Every tab is read**, and the tab name is kept as the guest's `side`. The list is
split across a `Pranay` tab and a `Shruti` tab, so reading only the first one quietly
left 42 guests off. `--tabs Shruti` narrows it when needed.

Events can be given either way:

- **One column per event**, headed `Pelli Koduku`, `Cocktail`, `Mehendi`, `Wedding`.
  There is no Haldi column: Haldi has the same guests as Cocktail, so anyone invited
  to Cocktail is invited to Haldi too. A column still headed `Haldi` is read as Mehendi,
  because it held the old combined Haldi & Mehendi list.
  The cell holds a **head count**, not a tick: `1` is one person, `2` is a couple, `4`
  is a party of four. Blank, `0` and any other text mean not invited, so a note like
  "maybe" never puts someone on the list. `y`/`yes`/`x`/`✓` are accepted as 1 for
  sheets that tick instead of counting.
- **A single `events_invited` column** of space separated keys. If both exist this one
  wins, so adding it later overrides the grid without deleting anything.

Columns beginning `Confidence` are never invitations. They hold how likely a guest is
thought to be to attend, pending real RSVPs, and are skipped before event matching so a
column named after an event cannot be mistaken for one. `Wedding Confidence` is the one
exception and is deliberately read as the wedding invite list: it holds the figures the
plain `Wedding` column used to, and the real confidence number sits beside it in
`Confidence Wedding`. The sheet would read better with it renamed back to `Wedding`.

An event with **no guests at all** is a hard error, not a warning. That is the only
visible symptom of a header that stopped matching, and it has already happened once:
renaming `Wedding` to `Wedding Confidence` cancelled all 191 wedding invitations while
the import still reported success. Missing columns are reported per tab for the same
reason, since an intact column on one tab used to hide a renamed one on another. Use
`--allow-empty-events` only when an event genuinely has nobody yet.

The head count lands in `party_size`, which is why `--dry-run` reports rows *and*
people: 188 rows are invited to the wedding but they stand for 191 guests. That second
number is the one a caterer wants, and matching it against the sheet's SUM row is the
quickest check that nothing was dropped.

A token is a live URL as soon as it is sent to someone, so a re-import must never move
one. `fetch_guests.py` carries over tokens already in `guests.csv`, matching on **tab
plus `S.No`** together. Scoping to the tab is not optional: both tabs number from 1 and
39 serials are shared between them, so an unscoped serial would hand one side's live
link to the other side's guest. Name is only a fallback, and a name shared by two token
holders is refused as a key rather than guessed at. Duplicate serials within a tab and
two guests sharing a token are both hard errors; a name on both tabs is a warning,
since that is usually one person entered twice who would otherwise get two links.
Paste tokens back into the sheet once links go out, so the sheet stays authoritative.

`python3 tools/invite/test_fetch_guests.py` covers the mapping, the grid parsing, the
token carry-over and the JWT signing. No network or credentials needed. Worth running
after touching that file: a column that stops mapping gives every guest an empty
schedule, and a broken carry-over hands someone else's invite to the wrong person.

**Guest photos and captions** - the photo beside the RSVP is per guest, read from the
sheet's `Photo` column or found automatically at
`assets/images/invite/<token>.jpg`. A guest with no photo of their own gets
`us-together.jpg` instead, so no page looks emptier than another. That file is
deliberately **not** `couple.jpg`: the story section already shows that one, and the
same photo twice on a page reads as a bug. The `Caption` column is the line underneath;
with no caption the `figcaption` is removed rather than left as empty space.

Photos are shown at their own shape, portrait or landscape, not cropped to a square.
A 1/1 crop cut the sides off a landscape group shot and the heads off a tall portrait,
which is worse than an uneven column. The generator reads each file's real pixel size
from its header, EXIF rotation included, and writes it into the `img` so the browser
reserves the right shape and the page does not jump as the photo loads. Tall photos are
capped at `max-height: 28rem` so they cannot push the RSVP off the first screen. There
is no image library here, so the headers are parsed by hand and covered by
`python3 tools/invite/test_generate.py`.

Curate photos named after guests, then map them through:

```bash
python3 tools/invite/rename_photos.py ~/Desktop/guest-photos --dry-run
python3 tools/invite/rename_photos.py ~/Desktop/guest-photos
```

Or skip the renaming: make one folder per guest, drop a photo into each, and import.

```bash
python3 tools/invite/rename_photos.py --make-folders ~/Desktop/guest-photos
python3 tools/invite/rename_photos.py ~/Desktop/guest-photos --dry-run
python3 tools/invite/rename_photos.py ~/Desktop/guest-photos
```

Folders are named `020 Ajay` so they sort like the sheet, but the hidden `.guest-token`
file inside each one decides whose photo it is, so renaming a folder is harmless.
Photos are converted to JPEG at 1000px on the long edge with macOS `sips`, which also
reads iPhone HEIC. Re-running only redoes folders whose photo changed; a folder with two
photos is reported, not guessed. Re-run `--make-folders` after new guests are added.

Tokens are random, so a folder of `rc66pchc.jpg` cannot be curated by hand. Nine first
names repeat, so those files need the serial number in the name - `20 Ajay.jpg` or
`Ajay-20.jpg`. An ambiguous name, a serial that does not match the name beside it, and
two files for one guest are all reported rather than resolved: the wrong photo on a page
is worse than the stand-in. Originals are copied, never moved.

Guest photos are committed to a public repo, so anyone browsing it can see them and
match them to names. That is a step further than the unlisted-link model, and it is the
guests' privacy rather than yours.

**Phone numbers** - `tools/invite/resolve_phones.py` turns the phone-match review
workbook into one number per guest:

```bash
python3 tools/invite/resolve_phones.py Phone_Match_Review.xlsx \
    --contacts Contacts.vcf --out tools/invite/phones.csv
```

The review sheet's decision column is mostly hints rather than numbers, and the script
reads each kind: `y` accepts a lone candidate, a bare run of digits names the number
ending in them, `+1...` picks a country code, and anything else names which contact is
meant. Hints are matched most-precise-first - exact contact name, then guest name plus
hint, then contained-in, then one typo away - because "BG" against both "Mohit BG" and
"Mohit BG1" should settle on the exact one rather than give up. Hints naming a contact
filed under another name fall back to searching the vCard export.

Nothing is guessed: a hint fitting two contacts or none is reported, not resolved. It
also flags one number appearing on two rows, which has always meant one person entered
twice who would otherwise be sent two different invite links. Reads `.xlsx` and `.vcf`
with the standard library, since openpyxl is not installed.

**Putting tokens back** - the sheet is where you look a guest up, and `rsvp.gs` matches
RSVPs on a token column that has to live there, so tokens cannot only exist in the local
CSV. `--push-tokens` writes them back:

```bash
python3 tools/invite/fetch_guests.py --sheet ID              # pull
python3 tools/invite/generate.py --tokens tools/invite/guests.csv   # mint
python3 tools/invite/fetch_guests.py --sheet ID --push-tokens --dry-run
python3 tools/invite/fetch_guests.py --sheet ID --push-tokens
```

This is the only operation that writes, so it is the only one that asks for the
read-write scope, and it needs the service account changed from Viewer to **Editor**.
Rows are matched by `S.No`, so a row without one is reported and skipped rather than
guessed at. A cell that already holds a different token is a hard error: that link may
already be in someone's hands. The new column goes after the last cell on the tab, not
the last header cell, because Shruti's rows carry group labels past the end of her
header.

**Writing to it** - `tools/invite/rsvp.gs` goes in the sheet's own Apps Script project
(Extensions > Apps Script), deployed as a web app with *Execute as: Me* and *Who has
access: Anyone*. "Anyone" is unavoidable since guests are not signed into Google; it
exposes only this script, which never reads anything back to the caller. Put the `/exec`
URL in `RSVP_ENDPOINT` in `assets/js/invite.js`.

It searches **every tab** for the token rather than one named `Guests`, since the list
is split by side and a tab without a token column is simply not a guest tab. The side
is recorded on each RSVP row.

Three constraints worth knowing before touching either side:

- Apps Script has no `doOptions` and cannot set CORS headers, so only "simple" requests
  work. The client posts a JSON string as `text/plain` and the script parses
  `e.postData.contents`. Posting `application/json` triggers a preflight and fails with
  405. `doOptions` and `setHeaders` suggestions found online do not work.
- **Edit the existing deployment when redeploying.** A new deployment gets a new `/exec`
  URL, which silently breaks every invite already sent.
- `RSVP_ENDPOINT` ships in public JavaScript, so anyone can find it and POST. An unknown
  token is the only gate: the script rejects any token not in the sheet before writing,
  caps the note length, and ignores malformed event keys. It takes a script lock so two
  simultaneous RSVPs cannot overwrite each other.

**Testing it** - the logic runs locally against mock spreadsheet services under the
JavaScriptCore shell that ships with macOS, so no node is needed:

```bash
/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc tools/invite/test_rsvp.js
```

Against the live endpoint, use the sheet's `Test` tab. It holds one row, `Test Guest`,
with the token `2mv9u5fa` (the sample page at `/i/2mv9u5fa/`) and its own `RSVP Status`
and `Responded At` columns, so you can see the write-back without touching a real
guest. RSVPs from it still land in the `RSVPs` tab with side `Test`; delete those rows
before counting. `fetch_guests.py` skips both `Test` and `RSVPs`: the RSVPs tab carries
token and name columns, so without the skip every reply would be imported as a second
copy of its guest.

**On the guest row** - besides `RSVP Status` and `Responded At`, the script fills
`RSVP Pelli Koduku`, `RSVP Haldi`, `RSVP Cocktail`, `RSVP Mehendi`, `RSVP Wedding` and
`RSVP Note`, found by header name so they can move; a column that is missing is skipped,
not created. Song requests go to the `Songs` tab (one row per request) and, if the guest
tab has a `Song request` column, the latest one is copied there. Each event column is a
number, so the SUM row totals it like a Confidence column: the invited head count for an
event the guest is coming to, 0 for an invited event they are not, blank for one they were
never invited to. The form does not ask how many are coming, so a household invited as 2
that says yes counts as 2. Every new answer overwrites all of these, including clearing
an old note. A tab without the columns, such as Shruti's for now, is left alone.

`RSVP Changes` (column X) counts how many times a guest changed their answer: 0 after
the first reply, blank if they never replied. Only a switch between yes and no, or a
different set of events, counts. The same answer resent, events in a different order,
or a reworded note do not, so a double tap does not inflate it. It is worked out from the
RSVPs tab, so deleting a guest's rows there makes their next reply count as the first.

**Seeing an answer again** - `GET /exec?token=...` returns the latest answer for that
invite, so a guest who replied on a laptop sees it on their phone. The page paints
whatever that browser remembers first, then replaces it with what the sheet says. If
the sheet has nothing for the token, the page shows the form again and forgets its
local copy, so clearing test rows by hand really does reset the invite. This shows an
answer to anyone holding the link, which is who can already open that guest's page; an
unknown token is refused, so it cannot be used to list who has replied.

A failed cross-origin read is indistinguishable from a dropped connection, and in both
cases the row may already be stored. So the form says it could not confirm the save and
asks the guest to text rather than resubmit, instead of claiming a failure that would
invite a duplicate.

**Deployed** on 22 October 2026, *Execute as: Me*, *Who has access: Anyone*. The `/exec`
URL is in `assets/js/invite.js`. It was first deployed as signed-in only, which sends a
signed-out guest to a Google login page instead of running the script, so check any
redeploy from a signed-out browser or with `curl -sL <url>`: it must print
`{"ok":true,"service":"wedding-rsvp"}`. To ship a change to `rsvp.gs`, use Manage
deployments, edit the existing one, and pick New version.

Remaining steps: confirm the three Hyderabad venues; rewrite the two placeholder bios;
decide the 37 guests currently invited to nothing and the one name on both tabs; grant
Editor and push tokens into the sheet; deploy the Apps Script and fill in
`RSVP_ENDPOINT`; batch-generate, spot-check, send.
