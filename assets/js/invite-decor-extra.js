// Third decorative layer, on top of invite-decor-plus.js: a row of diyas in
// the footer that light one by one as the guest reaches the end.
//
// Same rules as the other layers: built here, aria-hidden, no pointer events,
// and nothing in it can change what the RSVP does.
(function () {
  const SVG = "http://www.w3.org/2000/svg";
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  function el(tag, attrs, parent) {
    const node = document.createElementNS(SVG, tag);
    Object.keys(attrs).forEach((key) => node.setAttribute(key, attrs[key]));
    if (parent) {
      parent.appendChild(node);
    }
    return node;
  }

  function box(className) {
    const node = document.createElement("div");
    node.className = className;
    node.setAttribute("aria-hidden", "true");
    return node;
  }

  function onceVisible(node, threshold, run) {
    if (reducedMotion || !("IntersectionObserver" in window)) {
      run();
      return;
    }
    const watch = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        run();
        watch.disconnect();
      }
    }, { threshold });
    watch.observe(node);
  }

  // Diyas ---------------------------------------------------------------------

  function diya(parent, index) {
    const svg = el("svg", { viewBox: "0 0 40 44", class: "extra-diya" }, parent);
    svg.style.setProperty("--i", index);
    const flame = el("g", { class: "extra-diya-flame" }, svg);
    el("ellipse", { cx: 20, cy: 18, rx: 7, ry: 9, class: "extra-diya-glow" }, flame);
    el("path", { d: "M20 6 C24 12 25 17 20 22 C15 17 16 12 20 6 Z", class: "extra-diya-fire" }, flame);
    el("path", { d: "M20 12 C22 15 22 18 20 20 C18 18 18 15 20 12 Z", class: "extra-diya-core" }, flame);
    el("path", { d: "M3 24 C6 36 34 36 37 24 C30 27 10 27 3 24 Z", class: "extra-diya-clay" }, svg);
    el("path", { d: "M3 24 C10 27 30 27 37 24", class: "extra-diya-rim" }, svg);
    el("path", { d: "M14 35 C16 40 24 40 26 35", class: "extra-diya-clay" }, svg);
  }

  // A group in each bottom corner, standing on the page's closing band, lit
  // from the outside in on both sides at once.
  function diyas(foot) {
    const count = window.innerWidth < 700 ? 2 : 3;
    const groups = ["left", "right"].map((side) => {
      const group = box(`extra-diyas extra-diyas--${side}`);
      for (let i = 0; i < count; i += 1) {
        diya(group, side === "left" ? i : count - 1 - i);
      }
      foot.appendChild(group);
      return group;
    });
    onceVisible(groups[0], 0.9, () => groups.forEach((group) => group.classList.add("is-lit")));
  }

  const foot = document.querySelector(".foot");
  if (foot) {
    diyas(foot);
  }
  document.documentElement.classList.add("extra-on");
})();
