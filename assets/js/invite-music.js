(() => {
  // Phones refuse to start sound until the guest touches the page, so the
  // music begins on their first tap anywhere. Phones get no button at all; on a
  // computer the button stays, and a guest who turns it off stays off on later
  // visits.
  const STORE = "invite:music";
  const button = document.querySelector("[data-music-toggle]");
  const audio = document.querySelector("[data-music]");
  if (!button || !audio) {
    return;
  }

  const touchOnly = window.matchMedia("(hover: none) and (pointer: coarse)").matches;

  let wantsOff = false;
  try {
    wantsOff = !touchOnly && localStorage.getItem(STORE) === "off";
  } catch (error) {
    wantsOff = false;
  }

  audio.volume = 0.6;
  button.hidden = touchOnly;

  function show(playing) {
    button.setAttribute("aria-pressed", String(playing));
    button.setAttribute("aria-label", playing ? "Pause the music" : "Play the music");
    button.classList.toggle("is-playing", playing);
  }

  function remember(off) {
    try {
      localStorage.setItem(STORE, off ? "off" : "on");
    } catch (error) {
      // Private browsing; the choice just isn't kept.
    }
  }

  function play() {
    const started = audio.play();
    if (started && started.catch) {
      started.catch(() => show(false));
    }
  }

  audio.addEventListener("play", () => show(true));
  audio.addEventListener("pause", () => show(false));

  button.addEventListener("click", (event) => {
    event.stopPropagation();
    if (audio.paused) {
      remember(false);
      play();
    } else {
      remember(true);
      audio.pause();
    }
  });

  if (!wantsOff) {
    // pointerdown alone is not enough on iPhones, which only unlock sound on
    // touchend or click.
    const GESTURES = ["pointerdown", "touchend", "click", "keydown"];
    const first = (event) => {
      if (event.target.closest && event.target.closest("[data-music-toggle]")) {
        return;
      }
      if (audio.paused) {
        play();
      }
      audio.addEventListener(
        "play",
        () => GESTURES.forEach((type) => document.removeEventListener(type, first, true)),
        { once: true }
      );
    };
    GESTURES.forEach((type) => document.addEventListener(type, first, true));
    // Works only where the browser already trusts the site with sound.
    play();
  }

  // Without a button on phones, leaving the tab is the only way to stop it.
  let resume = false;
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      resume = !audio.paused;
      audio.pause();
    } else if (resume) {
      play();
    }
  });

  show(false);
})();
