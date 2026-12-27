(() => {
  // Two documents, one per person, kept in a hidden tab of the guest sheet and
  // reached through the RSVP endpoint. The repo is public, so nothing personal
  // lives in it: the page is an empty shell until it has the private key, which
  // arrives once as #k=... in the link and is then kept in this browser.
  const ENDPOINT =
    "https://script.google.com/macros/s/AKfycbyi9_FWTguAxE3EM3Ik3f2WWh_pJFJSUbdAJK8ud1La40zIRfeEARk-uMvohGGQ3pBKnA/exec";
  const KEY_STORE = "wardrobe:key";
  const TAB_STORE = "wardrobe:tab";
  const PENDING_STORE = "wardrobe:pending";
  const DOCS = ["groom", "bride"];
  const SAVE_DELAY = 1500;
  const RETRY_DELAY = 10000;
  const POLL_EVERY = 20000;

  const app = document.getElementById("app");
  const bar = document.getElementById("bar");

  const docs = {};
  // Paths edited here and not yet saved, per document. On a clash these are
  // laid over the other person's newer copy, so both sets of edits survive.
  const dirty = { groom: new Set(), bride: new Set() };
  const inflight = { groom: [], bride: [] };

  let key = "";
  let tab = localStorage.getItem(TAB_STORE) || "groom";
  let data = null;
  let editing = false;
  let focusPath = "";
  let saveTimer = 0;
  let saving = false;
  let offline = false;
  let renderWaiting = false;
  const openFolds = new Set();

  // Data access ---------------------------------------------------------------

  const get = (path, root = data) =>
    path ? path.split(".").reduce((node, part) => (node == null ? node : node[part]), root) : root;

  const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

  function set(path, value) {
    const keys = path.split(".");
    const last = keys.pop();
    keys.reduce((node, part) => node[part], data)[last] = value;
    changed(path);
  }

  function ensureArray(path) {
    if (!Array.isArray(get(path))) {
      set(path, []);
    }
    return get(path);
  }

  // A change to a whole list (adding or removing an item) covers every edit
  // inside it, so only the outermost changed path is kept.
  function mark(name, path) {
    const marks = dirty[name];
    for (const existing of marks) {
      if (existing === path || path.startsWith(existing ? `${existing}.` : "")) {
        return;
      }
    }
    for (const existing of [...marks]) {
      if (existing.startsWith(path ? `${path}.` : "")) {
        marks.delete(existing);
      }
    }
    marks.add(path);
  }

  function changed(path) {
    mark(tab, path);
    scheduleSave();
  }

  function unsavedPaths(name) {
    return [...new Set([...inflight[name], ...dirty[name]])];
  }

  // Copy each path from source onto target. Parents go first, and a path whose
  // parent no longer exists in the newer copy is dropped rather than recreated.
  function overlay(target, source, paths) {
    let result = target;
    paths.slice().sort((a, b) => a.length - b.length).forEach((path) => {
      if (!path) {
        result = clone(source);
        return;
      }
      const keys = path.split(".");
      // Looks are found by id, not position: the newer copy may have gained
      // or lost one, and an edit must land on the same event.
      if (keys[0] === "looks" && keys.length > 1) {
        const look = (source.looks || [])[keys[1]];
        const at = look ? (result.looks || []).findIndex((item) => item.id === look.id) : -1;
        if (at < 0) {
          return;
        }
        keys[1] = String(at);
      }
      const last = keys.pop();
      const parent = get(keys.join("."), result);
      if (parent && typeof parent === "object") {
        parent[last] = clone(get(path, source));
      }
    });
    return result;
  }

  // Saving and syncing ----------------------------------------------------------

  function persistPending() {
    const pending = {};
    DOCS.forEach((name) => {
      const paths = unsavedPaths(name);
      if (paths.length && docs[name]) {
        pending[name] = { paths, data: docs[name].data };
      }
    });
    if (Object.keys(pending).length) {
      localStorage.setItem(PENDING_STORE, JSON.stringify(pending));
    } else {
      localStorage.removeItem(PENDING_STORE);
    }
  }

  function scheduleSave(delay = SAVE_DELAY) {
    persistPending();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flush, delay);
    drawBar();
  }

  async function call(params, body) {
    const url = new URL(ENDPOINT);
    Object.entries(params || {}).forEach(([name, value]) => url.searchParams.set(name, value));
    const response = await fetch(url, body ? {
      method: "POST",
      // A "simple" request: Apps Script cannot answer a CORS preflight.
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      redirect: "follow",
      body: JSON.stringify(body)
    } : { cache: "no-store", redirect: "follow" });
    if (!response.ok) {
      throw new Error(`endpoint: ${response.status}`);
    }
    return response.json();
  }

  async function loadAll() {
    const result = await call({ wardrobe: "1", key });
    if (!result.ok) {
      throw new Error(result.error || "load failed");
    }
    return result.docs || {};
  }

  // Take the other person's newer copies, keeping anything unsaved from here.
  function adopt(remote) {
    let shown = false;
    DOCS.forEach((name) => {
      const incoming = remote[name];
      const local = docs[name];
      if (!incoming || (local && local.rev === incoming.rev)) {
        return;
      }
      const merged = local ? overlay(clone(incoming.data), local.data, unsavedPaths(name)) : clone(incoming.data);
      docs[name] = { rev: incoming.rev, savedAt: incoming.saved_at, data: merged };
      shown = shown || name === tab || tab === "together";
    });
    if (docs[tab]) {
      data = docs[tab].data;
    }
    if (shown) {
      renderSoon();
    }
  }

  async function flush() {
    if (saving) {
      return;
    }
    const name = DOCS.find((doc) => dirty[doc].size);
    if (!name) {
      drawBar();
      return;
    }
    saving = true;
    const sent = [...dirty[name]];
    inflight[name] = sent;
    dirty[name].clear();
    const doc = docs[name];
    doc.data.meta.lastUpdated = new Date().toISOString().slice(0, 10);

    let result = null;
    try {
      result = await call(null, { kind: "wardrobe", key, doc: name, rev: doc.rev, data: doc.data });
    } catch (error) {
      result = null;
    }
    saving = false;
    inflight[name] = [];

    if (result && result.ok) {
      doc.rev = result.rev;
      doc.savedAt = new Date().toISOString();
      offline = false;
      persistPending();
      if (DOCS.some((other) => dirty[other].size)) {
        scheduleSave(0);
      }
      drawBar();
      return;
    }

    sent.forEach((path) => mark(name, path));
    persistPending();
    if (result && result.error === "stale") {
      try {
        adopt(await loadAll());
        scheduleSave(0);
      } catch (error) {
        offline = true;
        scheduleSave(RETRY_DELAY);
      }
    } else if (result && result.error === "bad key") {
      locked();
    } else {
      offline = true;
      scheduleSave(RETRY_DELAY);
    }
  }

  async function poll() {
    if (!key || document.hidden || saving || DOCS.some((name) => dirty[name].size)) {
      return;
    }
    try {
      const result = await call({ wardrobe: "1", key, revs: "1" });
      if (result.ok && DOCS.some((name) => (result.revs[name] || 0) !== (docs[name] ? docs[name].rev : 0))) {
        adopt(await loadAll());
      }
      offline = false;
    } catch (error) {
      offline = true;
    }
    drawBar();
  }

  // Redrawing under someone's cursor would throw away what they are typing,
  // so a change from the other page waits until they leave the field.
  function renderSoon() {
    const active = document.activeElement;
    const typing = active && app.contains(active) && (active.isContentEditable || active.tagName === "INPUT");
    if (!typing) {
      render();
      return;
    }
    if (!renderWaiting) {
      renderWaiting = true;
      app.addEventListener("focusout", () => {
        renderWaiting = false;
        setTimeout(renderSoon, 0);
      }, { once: true });
    }
  }

  // Building blocks -------------------------------------------------------------

  function h(tag, attrs, ...children) {
    const node = document.createElement(tag);
    Object.entries(attrs || {}).forEach(([name, value]) => {
      if (value == null || value === false) {
        return;
      }
      if (name === "class") {
        node.className = value;
      } else if (name.startsWith("on")) {
        node.addEventListener(name.slice(2), value);
      } else {
        node.setAttribute(name, value === true ? "" : value);
      }
    });
    children.flat().forEach((child) => {
      if (child != null && child !== false) {
        node.append(child);
      }
    });
    return node;
  }

  // Text that becomes editable in place while editing. Enter finishes the
  // field rather than inserting a line break the JSON would carry around.
  function text(tag, path, attrs = {}) {
    const node = h(tag, { ...attrs, "data-path": path }, get(path) || "");
    if (editing) {
      node.contentEditable = "true";
      node.classList.add("editable");
      node.dataset.placeholder = attrs.placeholder || "Type here";
      node.addEventListener("input", () => set(path, node.textContent.trim()));
      node.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          node.blur();
        }
      });
    }
    return node;
  }

  function urlInput(path, label) {
    if (!editing) {
      return null;
    }
    return h("input", {
      type: "url",
      class: "url-input",
      value: get(path) || "",
      placeholder: "https://...",
      "aria-label": label,
      "data-path": path,
      oninput: (event) => set(path, event.target.value.trim())
    });
  }

  function link(href, label, cls) {
    return h("a", { href, class: cls, target: "_blank", rel: "noopener noreferrer" }, label);
  }

  function addButton(label, onclick) {
    return editing ? h("button", { type: "button", class: "add", onclick }, `+ ${label}`) : null;
  }

  function removeButton(path, index, what) {
    if (!editing) {
      return null;
    }
    return h("button", {
      type: "button",
      class: "remove",
      "aria-label": `Remove this ${what}`,
      onclick: () => {
        get(path).splice(index, 1);
        changed(path);
        render();
      }
    }, "\u00d7");
  }

  function pushAndFocus(path, item, focusSuffix) {
    const list = ensureArray(path);
    list.push(item);
    focusPath = `${path}.${list.length - 1}${focusSuffix || ""}`;
    changed(path);
    render();
  }

  // A list of plain strings. Returns null when there is nothing to show, so
  // the caller can leave out its heading too.
  function stringList(path, { ordered = false, from = 0, label = "point" } = {}) {
    const items = (get(path) || []).slice(from);
    if (!items.length && !editing) {
      return null;
    }
    const list = h(ordered ? "ol" : "ul", { class: "points" });
    items.forEach((_, offset) => {
      const index = from + offset;
      list.append(h("li", {}, text("span", `${path}.${index}`), removeButton(path, index, label)));
    });
    return h("div", {}, list, addButton(`Add ${label}`, () => pushAndFocus(path, "")));
  }

  function linkList(path) {
    const items = get(path) || [];
    if (!items.length && !editing) {
      return null;
    }
    const list = h("ul", { class: "links" });
    items.forEach((item, index) => {
      const base = `${path}.${index}`;
      if (editing) {
        list.append(h("li", { class: "link-edit" },
          text("span", `${base}.label`, { placeholder: "Link name" }),
          urlInput(`${base}.url`, "Link address"),
          removeButton(path, index, "link")));
      } else if (item.url) {
        list.append(h("li", {}, link(item.url, item.label || item.url)));
      }
    });
    return h("div", {}, list, addButton("Add link", () => pushAndFocus(path, { label: "", url: "" }, ".label")));
  }

  function dots(colour, size) {
    const swatches = (colour && colour.swatches) || [];
    return h("span", { class: size ? `swatches ${size}` : "swatches", role: "img", "aria-label": `Colour: ${(colour && colour.name) || "not chosen"}` },
      swatches.map((hex) => h("span", { class: "swatch", style: `background:${hex}` })));
  }

  // People and the schedule -----------------------------------------------------

  function person(name) {
    const doc = docs[name];
    return (doc && doc.data.meta.person) || (name === "groom" ? "Pranay" : "Shruti");
  }

  const other = () => (tab === "groom" ? "bride" : "groom");

  // The groom's document owns the dates and event names, so both pages always
  // list the same events in the same order.
  function schedule(look) {
    const groom = docs.groom ? docs.groom.data.looks : [];
    return groom.find((item) => item.id === look.id) || look;
  }

  function sortedLooks(doc = data) {
    return doc.looks
      .map((look, index) => ({ look, index, when: schedule(look) }))
      .sort((x, y) => (x.when.date || "").localeCompare(y.when.date || "") || (x.when.order || 0) - (y.when.order || 0));
  }

  function partnerLook(look) {
    const doc = docs[other()];
    return doc ? doc.data.looks.find((item) => item.id === look.id) : null;
  }

  const decided = (look) => Boolean(look && ((look.colour && (look.colour.name || (look.colour.swatches || []).length)) || (look.outfit && look.outfit.name)));

  function brideFrom(groom) {
    return {
      meta: {
        title: "Wedding wardrobe: Shruti's looks",
        person: "Shruti",
        role: "bride",
        city: groom.meta.city,
        startDate: groom.meta.startDate,
        endDate: groom.meta.endDate,
        notes: []
      },
      notes: { title: "Notes", fit: [], decided: [], questions: [] },
      // The groom's own ceremony; the bride is not part of it.
      looks: groom.looks.filter((look) => look.id !== "pellikoduku").map((look) => ({
        id: look.id,
        date: look.date,
        order: look.order,
        dateLabel: look.dateLabel,
        event: look.event,
        context: look.context,
        priority: Boolean(look.priority),
        typicalChoice: "",
        concept: "",
        outfit: { name: "", designer: "", retailer: "", url: "", listedPrice: "" },
        colour: { name: "", swatches: [] },
        footwear: "",
        fitNotes: [],
        tips: [],
        alternatives: [],
        links: [],
        photo: ""
      })),
      tailoringRules: [],
      orderPriority: [],
      hyderabadStores: [],
      links: []
    };
  }

  // Sections ------------------------------------------------------------------

  function dateRange(start, end) {
    const options = { day: "numeric", month: "long", year: "numeric" };
    const a = new Date(`${start}T00:00`);
    const b = new Date(`${end}T00:00`);
    if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) {
      return "";
    }
    return `${a.getDate()} to ${b.toLocaleDateString("en-GB", options)}`;
  }

  function tabs() {
    const choices = [["groom", person("groom")], ["bride", person("bride")], ["together", "Together"]];
    return h("nav", { class: "tabs", "aria-label": "Pages" },
      choices.map(([name, label]) => h("button", {
        type: "button",
        class: "tab",
        "aria-current": tab === name ? "page" : null,
        onclick: () => {
          tab = name;
          localStorage.setItem(TAB_STORE, name);
          data = docs[name] ? docs[name].data : null;
          if (name === "together") {
            editing = false;
          }
          render();
          window.scrollTo(0, 0);
        }
      }, label)));
  }

  function header() {
    return h("header", { class: "head" },
      h("p", { class: "kicker" }, [data.meta.city, dateRange(data.meta.startDate, data.meta.endDate)].filter(Boolean).join(" \u00b7 ")),
      text("h1", "meta.title"),
      // While editing, these are edited in their own section at the bottom.
      !editing && linkList("links") ? h("div", { class: "head-links" }, linkList("links")) : null);
  }

  function fold(id, titleText, titlePath, hint, bodyNodes, extraClass = "") {
    const details = h("details", {
      class: extraClass ? `fold ${extraClass}` : "fold",
      open: editing || openFolds.has(id) || null
    },
      h("summary", { class: "fold-head" },
        h("span", { class: "fold-titles" },
          h("span", { class: "fold-title", id }, titleText),
          hint ? h("span", { class: "fold-hint" }, hint) : null),
        h("span", { class: "fold-chev", "aria-hidden": "true" }, "\u25be")),
      h("div", { class: "fold-body" },
        editing && titlePath ? text("h2", titlePath, { class: "fold-edit-title" }) : null,
        ...bodyNodes));
    details.addEventListener("toggle", () => {
      if (details.open) {
        openFolds.add(id);
      } else {
        openFolds.delete(id);
      }
    });
    return h("section", { class: "section section-fold", "aria-labelledby": id }, details);
  }

  function guide() {
    const g = data.guide;
    if (!g) {
      return null;
    }
    const rows = (g.picks || []).map((_, index) => {
      const at = `guide.picks.${index}`;
      return h("tr", {},
        text("td", `${at}.event`, { class: "cell-title", "data-label": "Event" }),
        text("td", `${at}.light`, { "data-label": "Light" }),
        text("td", `${at}.pick`, { "data-label": "Pick" }),
        h("td", { "data-label": "Why" }, text("span", `${at}.why`), removeButton("guide.picks", index, "row")));
    });
    return fold(
      "guide-title",
      g.title || "Why these colours",
      "guide.title",
      "Day vs night colour guide & picks",
      [
        ...(g.intro || []).map((_, index) => text("p", `guide.intro.${index}`, { class: "lede" })),
        h("div", { class: "guide-grid" },
          (g.sections || []).map((_, index) => h("div", { class: "guide-block" },
            text("h3", `guide.sections.${index}.heading`),
            stringList(`guide.sections.${index}.points`, { label: "point" })))),
        text("h3", "guide.picksTitle", { class: "guide-sub" }),
        h("div", { class: "table-scroll" },
          h("table", { class: "resp-table" },
            h("thead", {}, h("tr", {}, ["Event", "Light", "Pick", "Why"].map((label) => h("th", { scope: "col" }, label)))),
            h("tbody", {}, rows))),
        addButton("Add row", () => pushAndFocus("guide.picks", { event: "", light: "", pick: "", why: "" }, ".event"))
      ],
      "guide"
    );
  }

  function notes() {
    if (!data.notes) {
      return null;
    }
    const block = (title, path, label) => {
      const list = stringList(path, { label });
      return list && h("div", { class: "guide-block" }, h("h3", {}, title), list);
    };
    const blocks = [
      block("Fit", "notes.fit", "fit detail"),
      block("Decided", "notes.decided", "decision"),
      block("Before the wedding", "notes.prep", "reminder"),
      block("Still to find out", "notes.questions", "question")
    ].filter(Boolean);
    if (!blocks.length) {
      return null;
    }
    return fold(
      "notes-title",
      data.notes.title || "Notes",
      "notes.title",
      "Fit, decisions, watch prep & open items",
      [h("div", { class: "guide-grid" }, blocks)]
    );
  }

  function colourCell(look) {
    if (decided(look) && look.colour && look.colour.name) {
      return h("div", { class: "pair" }, dots(look.colour, "small"), h("span", {}, look.colour.name));
    }
    if (look.recommended) {
      return h("div", { class: "pair suggested" }, dots(look.recommended.colour, "small"),
        h("span", {}, h("span", { class: "muted" }, "Suggested: "), look.recommended.colour.name));
    }
    return h("span", { class: "muted" }, "Not decided yet");
  }

  function statusBadge(look, when) {
    if (look && look.done) {
      return h("span", { class: "badge is-done" }, "\u2713 Fixed");
    }
    return when && when.priority ? h("span", { class: "badge" }, "Priority") : null;
  }

  function overview() {
    const looks = sortedLooks();
    const fixedCount = looks.filter(({ look }) => look.done).length;
    const rows = looks.map(({ look, index, when }) => {
      const base = `looks.${index}`;
      return h("tr", {},
        h("td", { class: "cell-date", "data-label": "Date" }, when.dateLabel),
        h("td", { class: "cell-event", "data-label": "Event" }, h("a", { href: `#${look.id}` }, when.event), statusBadge(look, when)),
        h("td", { class: "cell-colour", "data-label": "Colour" }, colourCell(look)),
        text("td", `${base}.concept`, { class: "cell-concept", "data-label": "This look" }));
    });
    return h("section", { class: "section", "aria-labelledby": "overview-title" },
      h("h2", { id: "overview-title" }, "At a glance"),
      h("p", { class: "muted sub-count" }, `${fixedCount} of ${looks.length} fixed`),
      h("div", { class: "table-scroll" },
        h("table", { class: "resp-table overview-table" },
          h("thead", {}, h("tr", {}, ["Date", "Event", "Colour", "This look"].map((label) => h("th", { scope: "col" }, label)))),
          h("tbody", {}, rows))));
  }

  function swatches(base) {
    const colour = get(`${base}.colour`) || { name: "", swatches: [] };
    const items = (colour.swatches || []).map((hex, index) => {
      if (editing) {
        return h("span", { class: "swatch-edit" },
          h("input", {
            type: "color",
            value: /^#[0-9a-f]{6}$/i.test(hex) ? hex : "#cccccc",
            "aria-label": `Colour ${index + 1}`,
            oninput: (event) => {
              set(`${base}.colour.swatches.${index}`, event.target.value.toUpperCase());
            }
          }),
          removeButton(`${base}.colour.swatches`, index, "colour"));
      }
      return h("span", { class: "swatch", style: `background:${hex}`, title: colour.name });
    });
    return h("div", { class: "colour" },
      h("span", { class: "swatches", role: "img", "aria-label": `Colour: ${colour.name}` }, items),
      text("span", `${base}.colour.name`, { class: "colour-name", placeholder: "Colour name" }),
      addButton("Colour", () => {
        ensureArray(`${base}.colour.swatches`).push("#C9A24B");
        changed(`${base}.colour.swatches`);
        render();
      }));
  }

  // What the other person wears to the same event, so each page shows the pair.
  function partner(look) {
    const theirs = partnerLook(look);
    if (!theirs) {
      return null;
    }
    const name = person(other());
    if (!decided(theirs)) {
      return h("p", { class: "partner" }, h("span", { class: "partner-label" }, name), h("span", { class: "muted" }, "Not decided yet"));
    }
    return h("p", { class: "partner" },
      h("span", { class: "partner-label" }, name),
      dots(theirs.colour, "small"),
      h("span", {}, (theirs.colour && theirs.colour.name) || theirs.outfit.name),
      theirs.done ? h("span", { class: "badge is-done" }, "\u2713 Fixed") : null);
  }

  // A suggestion kept apart from the look itself, so it never overwrites a
  // choice. Once she has chosen, it folds away rather than disappearing.
  function recommendation(look, base) {
    const reco = look.recommended;
    if (!reco || tab !== "bride") {
      return null;
    }
    const body = [
      h("div", { class: "reco-pick" }, dots(reco.colour, "small"), h("strong", {}, reco.colour.name)),
      h("p", {}, reco.outfit),
      h("p", { class: "muted" }, reco.why),
      h("button", {
        type: "button",
        class: "add",
        onclick: () => {
          set(`${base}.colour`, clone(reco.colour));
          set(`${base}.outfit.name`, reco.outfit);
          if (!look.concept) {
            set(`${base}.concept`, reco.colour.name);
          }
          render();
        }
      }, decided(look) ? "Use this instead" : "Use this")
    ];
    const label = h("span", { class: "reco-label" }, "Recommended by Pranay's agent");
    return decided(look)
      ? h("details", { class: "reco" }, h("summary", {}, label), body)
      : h("div", { class: "reco" }, label, body);
  }

  function alternatives(base) {
    const path = `${base}.alternatives`;
    const items = get(path) || [];
    if (!items.length && !editing) {
      return null;
    }
    const list = h("ul", { class: "alts" });
    items.forEach((alt, index) => {
      const at = `${path}.${index}`;
      list.append(h("li", {},
        editing
          ? h("div", { class: "alt-edit" },
              text("strong", `${at}.name`, { placeholder: "Outfit name" }),
              urlInput(`${at}.url`, "Outfit link"),
              removeButton(path, index, "option"))
          : (alt.url ? link(alt.url, alt.name, "alt-name") : h("strong", {}, alt.name)),
        h("span", { class: "muted" },
          text("span", `${at}.designer`, { placeholder: "Designer" }), " at ",
          text("span", `${at}.retailer`, { placeholder: "Shop" })),
        text("p", `${at}.note`, { placeholder: "Note" })));
    });
    return h("details", { class: "more", open: editing || null },
      h("summary", {}, `Other options (${items.length})`),
      list,
      addButton("Add option", () => pushAndFocus(path, { name: "", designer: "", retailer: "", url: "", note: "" }, ".name")));
  }

  function card({ look, index, when }) {
    const base = `looks.${index}`;
    const outfit = look.outfit || {};
    const tips = look.tips || [];
    const ownsSchedule = tab === "groom";
    // The brief: an unconfirmed listing always shows its first tip as a warning.
    const warn = outfit.menswearConfirmed === false && tips[0];

    const badge = statusBadge(look, when);
    const cardState = look.done ? "card is-done" : (when.priority ? "card is-priority" : "card");
    const title = ownsSchedule
      ? h("h3", {}, text("span", `${base}.dateLabel`), " \u00b7 ", text("span", `${base}.event`))
      : h("h3", {}, `${when.dateLabel} \u00b7 ${when.event}`);
    const context = h("p", { class: "context" },
      ownsSchedule ? text("span", `${base}.context`, { placeholder: "When and where" }) : (when.context || ""), badge);

    if (!editing && !decided(look) && !look.concept) {
      return h("article", { class: `${cardState} is-empty`, id: look.id },
        context, title, h("p", { class: "muted" }, "Not decided yet."), partner(look), recommendation(look, base));
    }

    const photo = look.photo
      ? h("img", { class: "photo", src: look.photo, alt: `${when.event}: ${outfit.name}`, loading: "lazy" })
      : null;

    const fit = stringList(`${base}.fitNotes`, { label: "fit note" });
    const tipList = stringList(`${base}.tips`, { label: "tip", from: warn && !editing ? 1 : 0 });
    const links = linkList(`${base}.links`);
    const price = outfit.listedPrice || editing
      ? h("p", { class: "price" }, "Price: ", text("span", `${base}.outfit.listedPrice`, { placeholder: "price, if known" }))
      : null;

    const toggles = editing ? h("div", { class: "toggle-row" },
      h("label", { class: "priority-toggle" },
        h("input", {
          type: "checkbox",
          checked: look.done || null,
          onchange: (event) => {
            set(`${base}.done`, event.target.checked);
            render();
          }
        }), "Fixed / bought"),
      ownsSchedule ? h("label", { class: "priority-toggle" },
        h("input", {
          type: "checkbox",
          checked: look.priority || null,
          onchange: (event) => {
            set(`${base}.priority`, event.target.checked);
            render();
          }
        }), "Priority look") : null) : null;

    return h("article", { class: cardState, id: look.id },
      photo,
      toggles,
      editing ? h("div", { class: "photo-edit" }, h("label", {}, "Photo (link)"), urlInput(`${base}.photo`, "Photo link")) : null,
      context,
      title,
      text("p", `${base}.concept`, { class: "concept", placeholder: "The idea, in a few words" }),
      h("div", { class: "outfit" },
        text("p", `${base}.outfit.name`, { class: "outfit-name", placeholder: "Outfit" }),
        editing
          ? h("p", { class: "muted" },
              text("span", `${base}.outfit.designer`, { placeholder: "Designer" }), " at ",
              text("span", `${base}.outfit.retailer`, { placeholder: "Shop" }))
          : outfit.designer || outfit.retailer
            ? h("p", { class: "muted" }, [...new Set([outfit.designer, outfit.retailer].filter(Boolean))].join(" at "))
            : null),
      swatches(base),
      partner(look),
      recommendation(look, base),
      warn && !editing ? h("p", { class: "warn" }, h("strong", {}, "Check before ordering: "), tips[0]) : null,
      look.footwear || look.watch || editing
        ? h("dl", { class: "facts" },
            look.footwear || editing ? [h("dt", {}, "Shoes"), text("dd", `${base}.footwear`)] : null,
            look.watch || editing ? [h("dt", {}, "Watch"), text("dd", `${base}.watch`, { placeholder: "Which watch" })] : null)
        : null,
      fit && h("div", { class: "block" }, h("h4", {}, "Fit"), fit),
      tipList && h("div", { class: "block" }, h("h4", {}, "Notes"), tipList),
      links && h("div", { class: "block" }, h("h4", {}, "Links"), links),
      h("div", { class: "cta" },
        outfit.url && !editing ? link(outfit.url, "See the outfit", "button") : null,
        editing ? h("label", { class: "cta-label" }, "Outfit link", urlInput(`${base}.outfit.url`, "Outfit link")) : null,
        price),
      alternatives(base));
  }

  function simpleSection(id, title, body) {
    return body ? h("section", { class: "section", "aria-labelledby": id }, h("h2", { id }, title), body) : null;
  }

  function stores() {
    const path = "hyderabadStores";
    const items = get(path) || [];
    if (!items.length && !editing) {
      return null;
    }
    const list = h("ul", { class: "stores" });
    items.forEach((_, index) => {
      const at = `${path}.${index}`;
      list.append(h("li", {},
        text("strong", `${at}.name`, { placeholder: "Store" }),
        text("span", `${at}.area`, { class: "muted", placeholder: "Area" }),
        text("p", `${at}.note`, { placeholder: "Note" }),
        removeButton(path, index, "store")));
    });
    return h("div", {}, list, addButton("Add store", () => pushAndFocus(path, { name: "", area: "", note: "" }, ".name")));
  }

  function together() {
    const groomLooks = docs.groom.data.looks || [];
    const bride = docs.bride ? docs.bride.data : null;
    const brideLooks = bride ? bride.looks || [] : [];
    const groomDone = groomLooks.filter((item) => item.done).length;
    const brideDone = brideLooks.filter((item) => item.done).length;
    const cell = (look, whoLabel) => h("td", { class: "cell-person", "data-label": whoLabel },
      !look
        ? h("span", { class: "muted" }, "Not her event")
        : decided(look)
        ? h("div", { class: "pair" }, dots(look.colour), h("div", { class: "pair-text" },
            h("div", { class: "pair-head" },
              h("strong", {}, (look.colour && look.colour.name) || look.outfit.name),
              look.done ? h("span", { class: "badge is-done" }, "\u2713 Fixed") : null),
            look.outfit && look.outfit.name && look.colour && look.colour.name ? h("div", { class: "muted" }, look.outfit.name) : null))
        : look && look.recommended
          ? h("div", { class: "pair suggested" }, dots(look.recommended.colour), h("div", { class: "pair-text" },
              h("span", { class: "muted" }, "Suggested: "), look.recommended.colour.name))
          : h("span", { class: "muted" }, "Not decided yet"));
    const groomLabel = person("groom");
    const brideLabel = person("bride");
    const rows = sortedLooks(docs.groom.data).map(({ look, when }) => {
      const her = bride && bride.looks.find((item) => item.id === look.id);
      const bothDone = Boolean(look.done && (!her || her.done));
      return h("tr", { class: bothDone ? "is-both-done" : null },
        h("td", { class: "cell-date", "data-label": "Date" }, when.dateLabel),
        h("td", { class: "cell-event", "data-label": "Event" }, when.event, bothDone ? h("span", { class: "badge is-done" }, "\u2713 Both fixed") : (when.priority ? h("span", { class: "badge" }, "Priority") : null)),
        cell(look, groomLabel),
        cell(her, brideLabel));
    });
    return h("section", { class: "section", "aria-labelledby": "together-title" },
      h("h2", { id: "together-title" }, "Together"),
      h("p", { class: "lede" }, `${groomLabel}: ${groomDone} of ${groomLooks.length} fixed \u00b7 ${brideLabel}: ${brideDone} of ${brideLooks.length} fixed. Change looks on either page.`),
      h("div", { class: "table-scroll" },
        h("table", { class: "resp-table together" },
          h("thead", {}, h("tr", {}, ["Date", "Event", groomLabel, brideLabel].map((label) => h("th", { scope: "col" }, label)))),
          h("tbody", {}, rows))));
  }

  function render() {
    const scroll = window.scrollY;
    document.body.classList.toggle("is-editing", editing);
    app.textContent = "";
    if (tab === "together" || !data) {
      tab = "together";
      app.append(tabs(), together());
    } else {
      app.append(...[
        tabs(),
        header(),
        guide(),
        notes(),
        overview(),
        h("section", { class: "section", "aria-labelledby": "looks-title" },
          h("h2", { id: "looks-title" }, "The looks"),
          h("div", { class: "cards" }, sortedLooks().map(card))),
        simpleSection("rules-title", "Tailoring rules", stringList("tailoringRules", { label: "rule" })),
        simpleSection("order-title", "What to order first", stringList("orderPriority", { ordered: true, label: "step" })),
        simpleSection("stores-title", "Hyderabad stores", stores()),
        editing ? simpleSection("links-title", "Page links (shown at the top)", linkList("links")) : null,
        h("footer", { class: "foot" },
          (data.meta.notes || []).map((note) => h("p", {}, note)),
          data.meta.lastUpdated ? h("p", {}, `Last updated ${data.meta.lastUpdated}.`) : null)
      ].filter(Boolean));
    }
    window.scrollTo(0, scroll);
    drawBar();
    if (focusPath) {
      const target = app.querySelector(`[data-path="${focusPath}"]`);
      focusPath = "";
      if (target) {
        target.focus();
      }
    }
  }

  // Edit bar --------------------------------------------------------------------

  function backup() {
    const blob = new Blob([`${JSON.stringify(data, null, 2)}\n`], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = h("a", { href: url, download: `wardrobe-${person(tab).toLowerCase()}.json` });
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function statusText() {
    if (offline && DOCS.some((name) => unsavedPaths(name).length)) {
      return "Offline. Your edits are kept and will save when you are back online";
    }
    if (saving || DOCS.some((name) => dirty[name].size)) {
      return "Saving...";
    }
    if (offline) {
      return "Offline";
    }
    return editing ? "Saved" : "";
  }

  function drawBar() {
    if (!key || !docs.groom) {
      bar.hidden = true;
      return;
    }
    const status = statusText();
    bar.hidden = false;
    bar.textContent = "";
    bar.append(...[
      status ? h("span", { class: "bar-note", role: "status" }, status) : null,
      editing ? h("button", { type: "button", class: "bar-quiet", onclick: backup }, "Backup") : null,
      tab !== "together" ? h("button", {
        type: "button",
        class: "bar-main",
        "aria-pressed": String(editing),
        onclick: () => {
          editing = !editing;
          render();
        }
      }, editing ? "Done" : "Edit") : null
    ].filter(Boolean));
  }

  function message(textContent, retry) {
    app.textContent = "";
    app.append(h("p", { class: "loading" }, textContent),
      retry ? h("button", { type: "button", class: "add", onclick: () => location.reload() }, "Try again") : null);
    bar.hidden = true;
  }

  function locked() {
    localStorage.removeItem(KEY_STORE);
    key = "";
    message("This page is private. Open it from your private link.");
  }

  // Start -------------------------------------------------------------------------

  async function start() {
    const match = location.hash.match(/(?:^#|&)k=([A-Za-z0-9_-]{20,100})/);
    if (match) {
      localStorage.setItem(KEY_STORE, match[1]);
      history.replaceState(null, "", location.pathname + location.search);
    }
    key = localStorage.getItem(KEY_STORE) || "";
    if (!key) {
      locked();
      return;
    }

    let remote;
    try {
      remote = await loadAll();
    } catch (error) {
      if (String(error.message) === "bad key") {
        locked();
      } else {
        message("The wardrobe could not be reached.", true);
      }
      return;
    }
    DOCS.forEach((name) => {
      if (remote[name]) {
        docs[name] = { rev: remote[name].rev, savedAt: remote[name].saved_at, data: remote[name].data };
      }
    });

    // Edits that never reached the sheet, from a closed tab or a dropped
    // connection, go back on top of whatever is there now.
    let pending = {};
    try {
      pending = JSON.parse(localStorage.getItem(PENDING_STORE) || "{}") || {};
    } catch (error) {
      pending = {};
    }
    DOCS.forEach((name) => {
      const saved = pending[name];
      if (!saved || !Array.isArray(saved.paths)) {
        return;
      }
      const base = docs[name] ? docs[name].data : null;
      if (!base && !saved.paths.includes("")) {
        return;
      }
      docs[name] = { rev: docs[name] ? docs[name].rev : 0, data: overlay(base, saved.data, saved.paths) };
      saved.paths.forEach((path) => mark(name, path));
    });

    // The first run uploads the local file. It only exists on the Mac.
    if (!docs.groom) {
      try {
        const response = await fetch("wardrobe.json", { cache: "no-store" });
        if (response.ok) {
          docs.groom = { rev: 0, data: await response.json() };
          mark("groom", "");
        }
      } catch (error) {
        // Not on the Mac.
      }
    }
    if (!docs.groom) {
      message("Nothing has been saved yet. Open this page once on the Mac to upload it.");
      return;
    }
    if (!docs.bride) {
      docs.bride = { rev: 0, data: brideFrom(docs.groom.data) };
      mark("bride", "");
    }

    if (!DOCS.includes(tab) && tab !== "together") {
      tab = "groom";
    }
    data = tab === "together" ? null : docs[tab].data;
    render();
    if (DOCS.some((name) => dirty[name].size)) {
      scheduleSave(0);
    }
    setInterval(poll, POLL_EVERY);
    document.addEventListener("visibilitychange", poll);
  }

  start();
})();
