/**
 * cancel.mjs -- the cancellation handler of the scratch harness (card agentic-os-redesign; carried CodeRabbit CLI findings on
 * PR 785, run-scratch.mjs:207 and :227).
 *
 * Node ends a process on SIGINT or SIGTERM without running a `finally` block, so a Ctrl+C during the Playwright run left the scratch
 * database allocated. The harness registers its cleanups here (stop the child, drop the database, close the log). The first signal
 * runs them once, in REVERSE order of registration (last added, first run), waits for each, and exits with 128 + the signal number.
 * A cleanup that throws does not stop the others. A second signal while the cleanups run changes nothing: the cleanups must end.
 *
 * On Windows only a console Ctrl+C (SIGINT) or Ctrl+Break (SIGBREAK) reaches a handler. A hard kill (taskkill, a parent that
 * calls kill) ends the process with no handler at all, here and in every Node program. The child Playwright run may then leave its
 * dev server on port 3011: the next harness run refuses to start while that port is busy and says so.
 *
 * The process is a parameter so a spec can test the handler with a fake one and no real signal.
 */
const EXIT_CODE = { SIGINT: 130, SIGTERM: 143, SIGBREAK: 149 };

/**
 * @typedef {{ on(signal: string, listener: () => void): unknown, off(signal: string, listener: () => void): unknown, exit(code: number): unknown }} SignalProcess
 * @param {{ proc?: SignalProcess }} [options]
 */
export function createCancellation({ proc = /** @type {SignalProcess} */ (/** @type {unknown} */ (process)) } = {}) {
  const cleanups = [];
  const listeners = new Map();
  let cancelled = false;
  let done;
  const finished = new Promise((resolve) => { done = resolve; });

  async function onSignal(signal) {
    if (cancelled) return;
    cancelled = true;
    for (const cleanup of [...cleanups].reverse()) {
      try { await cleanup(); } catch { /* a failed cleanup must not stop the next one */ }
    }
    proc.exit(EXIT_CODE[signal]);
    done();
  }

  for (const signal of Object.keys(EXIT_CODE)) {
    const listener = () => { void onSignal(signal); };
    listeners.set(signal, listener);
    proc.on(signal, listener);
  }

  return {
    /** Registers a cleanup. Returns a function that removes it again. */
    add(cleanup) {
      cleanups.push(cleanup);
      return () => { const i = cleanups.indexOf(cleanup); if (i >= 0) cleanups.splice(i, 1); };
    },
    /** True once a signal has started the cleanups: the normal exit path must then leave the exit to this handler. */
    get cancelled() { return cancelled; },
    /** Resolves after the cleanups ran and exit was called. */
    finished,
    /** Removes the signal listeners from the process. */
    dispose() { for (const [signal, listener] of listeners) proc.off(signal, listener); listeners.clear(); },
  };
}
