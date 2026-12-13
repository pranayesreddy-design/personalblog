(() => {
  // Phones refuse to start sound until the guest touches the page, so the
  // music begins on their first tap anywhere, or on the button. A guest who
  // turns it off stays off on later visits.
  const STORE = "invite:music";
  const button = document.querySelector("[data-music-toggle]");
  const audio = document.querySelector("[data-music]");
  if (!button || !audio) {
    return;
  }

  let wantsOff = false;
  try {
    wantsOff = localStorage.getItem(STORE) === "off";
  } catch (error) {
    wantsOff = false;
  }

  audio.volume = 0.6;
  button.hidden = false;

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
    const first = (event) => {
      if (event.target.closest("[data-music-toggle]")) {
        return;
      }
      document.removeEventListener("pointerdown", first, true);
      document.removeEventListener("keydown", first, true);
      if (audio.paused) {
        play();
      }
    };
    document.addEventListener("pointerdown", first, true);
    document.addEventListener("keydown", first, true);
  }

  show(false);
})();
