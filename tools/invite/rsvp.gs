/**
 * RSVP endpoint for the wedding invite. Paste this into the Apps Script editor
 * of the guest spreadsheet (Extensions > Apps Script), then Deploy > New
 * deployment > Web app, with:
 *
 *   Execute as:      Me
 *   Who has access:  Anyone
 *
 * "Anyone" is required because guests are not signed into Google. It does not
 * expose the sheet: this script is the only way in, and it only ever writes.
 *
 * Copy the /exec URL it gives you into RSVP_ENDPOINT in assets/js/invite.js.
 *
 * Two constraints come from Apps Script itself and shape the code below:
 *
 *  - There is no doOptions, and CORS response headers cannot be set. Only
 *    "simple" cross-origin requests work, so the client posts a JSON string as
 *    text/plain and we parse e.postData.contents by hand. Posting as
 *    application/json would trigger a preflight and fail with 405.
 *  - Redeploying changes nothing about the URL only if you "Manage
 *    deployments" and edit the existing one. A brand new deployment gets a new
 *    URL, which would silently break every invite already sent.
 */

// The guest list is split across one tab per side ("Pranay", "Shruti"), and
// more may be added, so every tab is searched rather than one named one. Only
// the output tabs below are skipped; a tab with no token column is ignored
// anyway, so an unrelated tab costs nothing but a read.
var RSVP_SHEET = "RSVPs";
var SONG_SHEET = "Songs";
var WARDROBE_SHEET = "Wardrobe";
var SKIP_SHEETS = [RSVP_SHEET, SONG_SHEET, WARDROBE_SHEET];

// The private wardrobe page (wardrobe/ in the site) keeps its content here
// rather than in the public repo. Only the SHA-256 of its key is in this file,
// so the repo being public does not give the key away.
var WARDROBE_KEY_SHA256 = "54f554ec073ecc49463ed7fda547d7fe43410db063454cf8b9daa9fe0d3dc5b1";
var WARDROBE_DOCS = ["groom", "bride"];
// A cell holds at most 50,000 characters, so a document spans as many cells
// as it needs. Each piece starts with "~" so Sheets never reads one as a
// formula, number or date.
var WARDROBE_CHUNK = 45000;
var WARDROBE_MAX = 400000;

var SONG_HEADERS = ["received_at", "token", "name", "side", "song"];
var SONG_MAX = 200;

var RSVP_HEADERS = [
  "received_at",
  "token",
  "name",
  "side",
  "attending",
  "events",
  "note"
];

/** Normalise a header so "Guest Name", "guest_name" and "guestname" match. */
function normaliseHeader(value) {
  return String(value == null ? "" : value)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

/** Column index (0-based) for each accepted spelling in a header row. */
function headerIndex(headerRow) {
  var index = {};
  for (var i = 0; i < headerRow.length; i++) {
    var key = normaliseHeader(headerRow[i]);
    if (key && !(key in index)) {
      index[key] = i;
    }
  }
  return index;
}

function firstIndexOf(index, names) {
  for (var i = 0; i < names.length; i++) {
    if (names[i] in index) {
      return index[names[i]];
    }
  }
  return -1;
}

function reply(payload) {
  return ContentService.createTextOutput(JSON.stringify(payload)).setMimeType(
    ContentService.MimeType.JSON
  );
}

/**
 * With ?token=, the latest answer for that invite, so a guest who replied on
 * one device sees it on another. Without one, a health check: visiting the URL
 * in a browser is the quickest way to confirm a deployment is live.
 *
 * This hands an answer to anyone holding the token, which is exactly who can
 * already open that guest's invite page. An unknown token gets the same refusal
 * as a POST, so the endpoint cannot be used to list who has replied.
 */
function doGet(e) {
  if (e && e.parameter && e.parameter.wardrobe) {
    return wardrobeGet(e.parameter);
  }
  var token = String((e && e.parameter && e.parameter.token) || "").trim();
  if (!token) {
    return reply({ ok: true, service: "wedding-rsvp" });
  }
  if (!/^[a-z0-9]{6,12}$/.test(token)) {
    return reply({ ok: false, error: "bad token" });
  }

  try {
    var book = SpreadsheetApp.getActiveSpreadsheet();
    if (!findGuest(book, token)) {
      return reply({ ok: false, error: "unknown token" });
    }
    return reply({ ok: true, answer: latestAnswer(book, token), song: latestSong(book, token) });
  } catch (err) {
    console.error(err);
    return reply({ ok: false, error: "server" });
  }
}

/**
 * The most recent RSVPs row for a token, or null. Rows are appended in order,
 * so the last match wins; every earlier answer stays in the sheet as history.
 */
function latestAnswer(book, token) {
  var sheet = book.getSheetByName(RSVP_SHEET);
  if (!sheet || sheet.getLastRow() < 2) {
    return null;
  }
  var values = sheet.getDataRange().getValues();
  var index = headerIndex(values[0]);
  var col = {
    token: firstIndexOf(index, ["token"]),
    attending: firstIndexOf(index, ["attending"]),
    events: firstIndexOf(index, ["events"]),
    note: firstIndexOf(index, ["note"]),
    when: firstIndexOf(index, ["receivedat"])
  };
  if (col.token < 0 || col.attending < 0) {
    return null;
  }
  for (var row = values.length - 1; row >= 1; row--) {
    if (String(values[row][col.token] || "").trim() !== token) {
      continue;
    }
    var attending = String(values[row][col.attending] || "").trim();
    if (attending !== "yes" && attending !== "no") {
      continue;
    }
    var events = col.events >= 0 ? String(values[row][col.events] || "").trim() : "";
    var when = col.when >= 0 ? values[row][col.when] : "";
    return {
      attending: attending,
      events: events ? events.split(/\s+/) : [],
      note: col.note >= 0 ? String(values[row][col.note] || "") : "",
      received_at: when instanceof Date ? when.toISOString() : String(when || "")
    };
  }
  return null;
}

/** The guest's most recent song request, or "". */
function latestSong(book, token) {
  var sheet = book.getSheetByName(SONG_SHEET);
  if (!sheet || sheet.getLastRow() < 2) {
    return "";
  }
  var values = sheet.getDataRange().getValues();
  var index = headerIndex(values[0]);
  var tokenCol = firstIndexOf(index, ["token"]);
  var songCol = firstIndexOf(index, ["song"]);
  if (tokenCol < 0 || songCol < 0) {
    return "";
  }
  for (var row = values.length - 1; row >= 1; row--) {
    if (String(values[row][tokenCol] || "").trim() === token) {
      return String(values[row][songCol] || "");
    }
  }
  return "";
}

/**
 * A song request, sent from the page after the RSVP. Kept on its own tab so
 * the RSVPs tab stays one row per answer, and mirrored onto a "Song request"
 * column on the guest row if the sheet has one.
 */
function saveSong(book, guest, token, data) {
  var song = String(data.song || "").replace(/\s+/g, " ").trim();
  if (!song) {
    return reply({ ok: false, error: "empty song" });
  }
  if (song.length > SONG_MAX) {
    song = song.slice(0, SONG_MAX);
  }
  var sheet = book.getSheetByName(SONG_SHEET);
  if (!sheet) {
    sheet = book.insertSheet(SONG_SHEET);
  }
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(SONG_HEADERS);
    sheet.setFrozenRows(1);
  }
  sheet.appendRow([new Date(), token, guest.name, guest.side, song]);
  var col = firstIndexOf(guest.index, ["songrequest", "song"]);
  if (col >= 0) {
    guest.sheet.getRange(guest.row, col + 1).setValue(song);
  }
  return reply({ ok: true });
}

function doPost(e) {
  // One at a time. Two guests submitting together could otherwise read the
  // same last row and have one overwrite the other.
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
  } catch (err) {
    return reply({ ok: false, error: "busy" });
  }

  try {
    if (!e || !e.postData || !e.postData.contents) {
      return reply({ ok: false, error: "empty request" });
    }

    var data;
    try {
      data = JSON.parse(e.postData.contents);
    } catch (err) {
      return reply({ ok: false, error: "bad json" });
    }

    if (data && data.kind === "wardrobe") {
      return wardrobePost(data);
    }

    var token = String(data.token || "").trim();
    var attending = String(data.attending || "").trim();
    var isSong = data.kind === "song";

    if (!/^[a-z0-9]{6,12}$/.test(token)) {
      return reply({ ok: false, error: "bad token" });
    }
    if (!isSong && attending !== "yes" && attending !== "no") {
      return reply({ ok: false, error: "bad attending" });
    }

    var book = SpreadsheetApp.getActiveSpreadsheet();

    // The endpoint URL is public, so an unknown token is the only thing
    // standing between this sheet and anyone who finds the URL. Reject it
    // before writing anything.
    var guest = findGuest(book, token);
    if (!guest) {
      return reply({ ok: false, error: "unknown token" });
    }

    if (isSong) {
      return saveSong(book, guest, token, data);
    }

    var events = [];
    if (attending === "yes" && Object.prototype.toString.call(data.events) === "[object Array]") {
      for (var i = 0; i < data.events.length; i++) {
        var key = String(data.events[i] || "").trim();
        key = LEGACY_EVENTS[key] || key;
        if (/^[a-z0-9]{1,40}$/.test(key) && events.indexOf(key) === -1) {
          events.push(key);
        }
      }
    }

    var note = String(data.note || "").trim();
    if (note.length > 2000) {
      note = note.slice(0, 2000);
    }

    // Read before appending, or the answer being saved would be compared with
    // itself and nothing would ever count as a change.
    var previous = latestAnswer(book, token);

    var now = new Date();
    appendRsvp(book, [
      now,
      token,
      guest.name,
      guest.side,
      attending,
      events.join(" "),
      note
    ]);
    markGuestResponded(guest, attending, now, events, note, previous);

    return reply({ ok: true });
  } catch (err) {
    // Never leak a stack trace to the page; the guest can do nothing with it.
    console.error(err);
    return reply({ ok: false, error: "server" });
  } finally {
    lock.releaseLock();
  }
}

// ---- Private wardrobe page -----------------------------------------------------

function wardrobeKeyOk(key) {
  key = String(key || "");
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(key)) {
    return false;
  }
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, key, Utilities.Charset.UTF_8);
  var hex = "";
  for (var i = 0; i < bytes.length; i++) {
    hex += ("0" + ((bytes[i] + 256) % 256).toString(16)).slice(-2);
  }
  return hex === WARDROBE_KEY_SHA256;
}

/** Every stored document as { doc: { rev, saved_at, data } }. */
function readWardrobe(book) {
  var docs = {};
  var sheet = book.getSheetByName(WARDROBE_SHEET);
  if (!sheet || sheet.getLastRow() < 2) {
    return docs;
  }
  var values = sheet.getDataRange().getValues();
  for (var row = 1; row < values.length; row++) {
    var name = String(values[row][0] || "");
    if (WARDROBE_DOCS.indexOf(name) === -1) {
      continue;
    }
    var json = "";
    for (var col = 3; col < values[row].length; col++) {
      json += String(values[row][col] || "").replace(/^~/, "");
    }
    try {
      var when = values[row][2];
      docs[name] = {
        rev: Number(values[row][1]) || 0,
        saved_at: when instanceof Date ? when.toISOString() : String(when || ""),
        data: JSON.parse(json),
        row: row + 1,
        width: values[row].length
      };
    } catch (err) {
      console.error(err);
    }
  }
  return docs;
}

/** ?wardrobe=1&key=... for every document, plus &revs=1 for just their versions. */
function wardrobeGet(params) {
  if (!wardrobeKeyOk(params.key)) {
    return reply({ ok: false, error: "bad key" });
  }
  try {
    var docs = readWardrobe(SpreadsheetApp.getActiveSpreadsheet());
    var out = {};
    for (var name in docs) {
      out[name] = params.revs ? docs[name].rev : { rev: docs[name].rev, saved_at: docs[name].saved_at, data: docs[name].data };
    }
    return reply(params.revs ? { ok: true, revs: out } : { ok: true, docs: out });
  } catch (err) {
    console.error(err);
    return reply({ ok: false, error: "server" });
  }
}

/**
 * Replace one document, only if the page saw the latest version of it. A page
 * that was behind gets "stale" and the current version number, and merges its
 * own edits onto the newer copy before trying again, so two people editing at
 * once never silently undo each other. Runs under doPost's lock.
 */
function wardrobePost(data) {
  if (!wardrobeKeyOk(data.key)) {
    return reply({ ok: false, error: "bad key" });
  }
  var name = String(data.doc || "");
  if (WARDROBE_DOCS.indexOf(name) === -1) {
    return reply({ ok: false, error: "bad doc" });
  }
  if (!data.data || typeof data.data !== "object" || Object.prototype.toString.call(data.data) === "[object Array]") {
    return reply({ ok: false, error: "bad data" });
  }
  var json = JSON.stringify(data.data);
  if (json.length > WARDROBE_MAX) {
    return reply({ ok: false, error: "too big" });
  }

  var book = SpreadsheetApp.getActiveSpreadsheet();
  var current = readWardrobe(book)[name];
  var rev = current ? current.rev : 0;
  if (Number(data.rev) !== rev) {
    return reply({ ok: false, error: "stale", rev: rev });
  }

  var sheet = book.getSheetByName(WARDROBE_SHEET);
  if (!sheet) {
    sheet = book.insertSheet(WARDROBE_SHEET);
    // Out of sight for anyone else with the guest sheet open.
    if (typeof sheet.hideSheet === "function") {
      sheet.hideSheet();
    }
  }
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(["doc", "rev", "saved_at", "json"]);
    sheet.setFrozenRows(1);
  }

  var cells = [name, rev + 1, new Date()];
  for (var at = 0; at < json.length; at += WARDROBE_CHUNK) {
    cells.push("~" + json.slice(at, at + WARDROBE_CHUNK));
  }
  if (!current) {
    sheet.appendRow(cells);
  } else {
    // Blank any cells a longer earlier version used, or they would be read
    // back onto the end of this one.
    var width = Math.max(cells.length, current.width);
    for (var col = 0; col < width; col++) {
      sheet.getRange(current.row, col + 1).setValue(col < cells.length ? cells[col] : "");
    }
  }
  return reply({ ok: true, rev: rev + 1 });
}

function shouldSkip(name) {
  for (var i = 0; i < SKIP_SHEETS.length; i++) {
    if (SKIP_SHEETS[i] === name) {
      return true;
    }
  }
  return false;
}

/** Find the token on any guest tab. Returns null if no tab has it. */
function findGuest(book, token) {
  var sheets = book.getSheets();
  for (var s = 0; s < sheets.length; s++) {
    if (shouldSkip(sheets[s].getName())) {
      continue;
    }
    var found = findGuestOnSheet(sheets[s], token);
    if (found) {
      return found;
    }
  }
  return null;
}

function findGuestOnSheet(sheet, token) {
  var values = sheet.getDataRange().getValues();
  if (!values.length) {
    return null;
  }
  var index = headerIndex(values[0]);
  var tokenCol = firstIndexOf(index, ["token", "code", "invitetoken", "invitecode"]);
  var nameCol = firstIndexOf(index, ["name", "guest", "guestname", "invitee"]);
  // No token column means this is not a guest tab.
  if (tokenCol < 0) {
    return null;
  }

  for (var row = 1; row < values.length; row++) {
    if (String(values[row][tokenCol] || "").trim() === token) {
      return {
        sheet: sheet,
        side: sheet.getName(),
        row: row + 1, // getRange is 1-based and row 1 is the header
        name: nameCol >= 0 ? String(values[row][nameCol] || "").trim() : "",
        index: index,
        values: values[row]
      };
    }
  }
  return null;
}

function appendRsvp(book, row) {
  var sheet = book.getSheetByName(RSVP_SHEET);
  if (!sheet) {
    sheet = book.insertSheet(RSVP_SHEET);
  }
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(RSVP_HEADERS);
    sheet.setFrozenRows(1);
  }
  sheet.appendRow(row);
}

// Per event: the headers its invite column may carry, matching EVENT_COLUMNS in
// fetch_guests.py, and the headers of the column that gets the RSVP count.
var EVENT_RSVP = [
  {
    key: "pellikoduku",
    invite: ["pellikoduku", "pellikuduku", "pellikurukku"],
    rsvp: ["rsvppellikoduku", "rsvppellikuduku"]
  },
  {
    // Same guests as the cocktail party, so it reads the Cocktail column.
    key: "haldi",
    invite: ["cocktail", "cocktailparty"],
    rsvp: ["rsvphaldi"]
  },
  {
    key: "cocktail",
    invite: ["cocktail", "cocktailparty"],
    rsvp: ["rsvpcocktail", "rsvpcocktailparty"]
  },
  {
    // The sheet's "Haldi" column predates the split and is the Mehendi list.
    key: "mehendi",
    invite: ["mehendi", "mehndi", "haldimehendi", "haldimehndi", "haldi"],
    rsvp: ["rsvpmehendi", "rsvpmehndi", "rsvphaldimehendi"]
  },
  {
    key: "wedding",
    invite: ["wedding", "marriage", "themarriage", "muhurtham", "weddingconfidence"],
    rsvp: ["rsvpwedding", "rsvpmarriage"]
  },
  {
    // Every guest is invited, so it has no invite column of its own. The head
    // count is the largest across the other events.
    key: "reception",
    everyone: true,
    invite: [],
    rsvp: ["rsvpreception"]
  }
];

// From pages built before Haldi and Mehendi were split, still open on a phone.
var LEGACY_EVENTS = { haldimehendi: "mehendi" };

/** Whether an answer differs from the one before it, ignoring event order. */
function answerChanged(previous, attending, events) {
  if (previous.attending !== attending) {
    return true;
  }
  var before = (previous.events || []).slice().sort().join(" ");
  var after = (events || []).slice().sort().join(" ");
  return before !== after;
}

var TRUTHY = ["y", "yes", "true", "x", "\u2713", "\u2714", "yep"];

/**
 * How many people an invite cell stands for, the same rule as head_count() in
 * fetch_guests.py: a number is a head count, a tick is one, anything else none.
 */
function headCount(value) {
  var cell = String(value == null ? "" : value).trim().toLowerCase();
  if (!cell) {
    return 0;
  }
  if (TRUTHY.indexOf(cell) !== -1) {
    return 1;
  }
  var number = Number(cell);
  if (isNaN(number) || number < 1) {
    return 0;
  }
  return Math.floor(number + 0.5);
}

/**
 * Mirror the answer onto the guest row, if those columns exist. Best effort:
 * the RSVPs tab is the real record, so a missing column must not fail the
 * request after the response has already been stored.
 *
 * Each "RSVP <event>" column gets a number so it can be summed like the
 * Confidence columns it is meant to replace: the head count the guest was
 * invited with for an event they are coming to, 0 for one they are not.
 * Events they were never invited to stay blank, so a 0 always means "invited,
 * declined" rather than "not on the list". The form does not ask how many are
 * coming, so a household invited as 2 that says yes counts as 2.
 */
function markGuestResponded(guest, attending, when, events, note, previous) {
  var index = guest.index;
  var cells = guest.values || [];

  function write(col, value) {
    guest.sheet.getRange(guest.row, col + 1).setValue(value);
  }

  // How many times the answer itself has changed: yes to no, or a different
  // set of events. The same answer sent twice, or a reworded note, is not a
  // change, so a double tap does not make a guest look undecided. 0 means one
  // answer and never changed; blank means never answered.
  var changesCol = firstIndexOf(index, ["rsvpchanges", "rsvpchanged", "changes"]);
  if (changesCol >= 0) {
    if (!previous) {
      write(changesCol, 0);
    } else {
      var raw = cells[changesCol];
      var count = Number(raw);
      count = isNaN(count) ? 0 : count;
      if (answerChanged(previous, attending, events)) {
        write(changesCol, count + 1);
      } else if (String(raw == null ? "" : raw).trim() === "") {
        // Replied before this column existed. Unchanged, but blank would
        // claim they never answered at all.
        write(changesCol, count);
      }
    }
  }

  var statusCol = firstIndexOf(index, ["rsvpstatus", "rsvp", "status", "attending"]);
  var whenCol = firstIndexOf(index, ["respondedat", "responded", "repliedat", "timestamp"]);
  var noteCol = firstIndexOf(index, ["rsvpnote", "rsvpmessage"]);
  if (statusCol >= 0) {
    write(statusCol, attending);
  }
  if (whenCol >= 0) {
    write(whenCol, when);
  }
  if (noteCol >= 0) {
    // Written even when empty, so a later answer with no note clears the
    // earlier one rather than leaving it beside an answer it no longer fits.
    write(noteCol, note || "");
  }

  for (var i = 0; i < EVENT_RSVP.length; i++) {
    var event = EVENT_RSVP[i];
    var rsvpCol = firstIndexOf(index, event.rsvp);
    if (rsvpCol < 0) {
      continue;
    }
    var invited = 0;
    if (event.everyone) {
      for (var j = 0; j < EVENT_RSVP.length; j++) {
        var col = firstIndexOf(index, EVENT_RSVP[j].invite);
        invited = Math.max(invited, col >= 0 ? headCount(cells[col]) : 0);
      }
    } else {
      var inviteCol = firstIndexOf(index, event.invite);
      invited = inviteCol >= 0 ? headCount(cells[inviteCol]) : 0;
    }
    if (!invited) {
      continue;
    }
    var coming = attending === "yes" && (events || []).indexOf(event.key) !== -1;
    write(rsvpCol, coming ? invited : 0);
  }
}
