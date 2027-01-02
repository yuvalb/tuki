interface Dictation {
  start(): void;
  finish(): void;
  // False once the recording ends, even while its words are still on their way.
  recording(): boolean;
  visible(): boolean;
}

// The main and side composers share one shortcut and one microphone.
const composers = new Map<string, Dictation>();
export function registerDictation(inputId: string, dictation: Dictation) {
  composers.set(inputId, dictation);
  return () => {
    if (composers.get(inputId) === dictation) composers.delete(inputId);
  };
}

const hold = 500;
const modifiers = /^(Control|Shift|Meta)/;
let ignoreRepeats: AbortController | undefined;
let held: AbortController | undefined;

// Tap to start and tap again to finish, or hold while talking and let go to finish.
export function pressDictation(inputId: string, code = "KeyD") {
  const all = [...composers.values()];
  const active = all.find((c) => c.recording());
  // A phone-width window shows one chat at a time.
  const composer = active ?? [composers.get(inputId), ...all].find((c) => c?.visible());
  if (!composer) return false;

  // A key held past the shortcut would type into the draft or reach the browser's own shortcuts.
  ignoreRepeats?.abort();
  held?.abort();
  const repeats = (ignoreRepeats = new AbortController());
  window.addEventListener(
    "keydown",
    (event) => {
      if (event.code !== code) return;
      if (event.repeat) event.preventDefault();
      else repeats.abort();
    },
    { capture: true, signal: repeats.signal },
  );
  if (active) {
    active.finish();
    return true;
  }

  composer.start();
  const pressed = performance.now();
  const holding = (held = new AbortController());
  const options = { capture: true, signal: holding.signal };
  function release(finish: boolean) {
    holding.abort();
    if (finish && composer?.recording()) composer.finish();
  }
  window.addEventListener(
    "keyup",
    (event) =>
      (event.code === code || modifiers.test(event.code)) &&
      release(performance.now() - pressed >= hold),
    options,
  );
  // Another window took the release, so this can no longer become a tap.
  window.addEventListener("blur", () => release(true), options);
  return true;
}
