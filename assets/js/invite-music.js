(() => {
  // Browsers refuse to start sound until the guest touches the page. The
  // opening cover's button is that touch, so the music starts there, or on the
  // first tap anywhere if the cover is gone. There is no music button.
  const audio = document.querySelector("[data-music]");
  if (!audio) {
    return;
  }

  audio.volume = 0.6;

  function play() {
    const started = audio.play();
    if (started && started.catch) {
      started.catch(() => {});
    }
  }

  // pointerdown alone is not enough on iPhones, which only unlock sound on
  // touchend or click.
  const GESTURES = ["pointerdown", "touchend", "click", "keydown"];
  const first = () => {
    if (audio.paused) {
      play();
    }
  };
  GESTURES.forEach((type) => document.addEventListener(type, first, true));
  audio.addEventListener(
    "play",
    () => GESTURES.forEach((type) => document.removeEventListener(type, first, true)),
    { once: true }
  );

  // With no button, leaving the tab is the only way to stop it.
  let resume = false;
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      resume = !audio.paused;
      audio.pause();
    } else if (resume) {
      play();
    }
  });
})();
