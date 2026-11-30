/**
 * `CacheFillWait` - wait for the FrontX shell's realm-cache fill, observed
 * on the network through a `FillRequestWatcher`.
 *
 * Completion of a measured load is the shell's first render for a boot and
 * the mounted screen for an MFE load; the fill is the shell re-reading the
 * units it loaded, to put their text in the realm cache. A fill that issues
 * no request, or never completes, within the bound fails the measurement:
 * it is a broken shell, not a slow one.
 *
 * A pure helper module: no class state to keep consistent. The helper takes
 * the watcher the spec already holds, so a unit test passes a fake one.
 */

/**
 * @typedef {Object} CacheFillWaitResult
 * @property {boolean} waited    the fill issued requests and all finished
 * @property {number}  elapsedMs wall time spent in the wait
 */

/**
 * Waits for the shell's fill requests to finish. Rejects when the fill
 * issues no request, or does not finish, within `timeoutMs`.
 *
 * @param {{ settled: (timeoutMs: number) => Promise<void> }} watcher
 * @param {Object} [opts]
 * @param {number} [opts.timeoutMs=60000]
 * @param {() => number} [opts.now=Date.now]
 * @returns {Promise<CacheFillWaitResult>}
 */
export async function awaitCacheFill(watcher, { timeoutMs = 60_000, now = Date.now } = {}) {
  if (!watcher || typeof watcher.settled !== 'function') {
    throw new Error('awaitCacheFill: watcher.settled is required');
  }
  const t0 = now();
  await watcher.settled(timeoutMs);
  return { waited: true, elapsedMs: now() - t0 };
}
