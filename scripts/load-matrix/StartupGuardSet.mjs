/**
 * `StartupGuardSet` — which startup entries the parallel-startup guards judge.
 *
 * Under on-demand manifest delivery a package's first load in a page fetches
 * its manifest (one round trip) before its files. That cost is real and
 * accepted, and it is judged by the session shell+1 guard (boot plus one
 * step) and by the MFE load-to-mount guard (boot plus first screen). The
 * parallel-startup guards judge the rest: the startup entries whose package
 * had already loaded before the session began.
 *
 * The rule, identical in every tree shape and free of any package, extension
 * or entry name:
 *   - an entry's package is identified by the address its files are served
 *     under (`packageRoot`, the package manifest's `publicPath` resolved
 *     against the boot file; the boot file is `generated-packages.json` or
 *     the aggregate `generated-mfe-manifests.json`, read from Node before the
 *     measured window opens);
 *   - a package has loaded before the session when the page's network log,
 *     up to the moment the session began, holds a request for a file under
 *     its `packageRoot` (the shell's own cache-fill re-reads are not the
 *     package's);
 *   - an entry whose package had not loaded before is a first load: it must
 *     still finish, its time is reported, and it is never judged;
 *   - the guarded step is the session start to the last guarded entry
 *     module's `loadingFinished`; the full step is the session start to the
 *     last of all the entry modules;
 *   - when no entry is guarded, the full step is judged and the report says
 *     so, so a tree never passes with nothing judged.
 *
 * One class per file (OOP). Pure — no I/O.
 */

/**
 * @typedef {Object} StartupEntryRef
 * @property {string} id
 * @property {string} url the entry module address
 * @property {string} packageRoot the address the entry's package is served under
 */

/**
 * @typedef {Object} ClassifiedEntry
 * @property {string} id
 * @property {string} url
 * @property {string} packageRoot
 * @property {boolean} firstLoad the package had not loaded before the session began
 */

/**
 * @typedef {Object} StartupRun
 * @property {ClassifiedEntry[]} entries
 * @property {number} guardedStepMs the step judged: session start to the last guarded entry (the full step when none is guarded)
 * @property {number} fullStepMs session start to the last of all the entries
 */

export class StartupGuardSet {
  /**
   * @param {string} root
   * @returns {string} the root with a trailing slash, so a sibling directory sharing a prefix never matches
   */
  static #directory(root) {
    return root.endsWith('/') ? root : `${root}/`;
  }

  /**
   * Classifies each startup entry by whether its package had loaded before
   * the session began.
   *
   * @param {ReadonlyArray<{ url: string, byShellFill?: boolean }>} net the page's network log, in request order
   * @param {number} sessionStart the log length when the session began
   * @param {readonly StartupEntryRef[]} entries
   * @returns {ClassifiedEntry[]}
   */
  static classify(net, sessionStart, entries) {
    const before = net.slice(0, sessionStart).filter((r) => r.byShellFill !== true);
    return entries.map(({ id, url, packageRoot }) => {
      const root = StartupGuardSet.#directory(packageRoot);
      return { id, url, packageRoot, firstLoad: !before.some((r) => r.url.startsWith(root)) };
    });
  }

  /**
   * @param {readonly ClassifiedEntry[]} classified
   * @returns {string[]} the entry module addresses the guard judges
   */
  static guardedUrls(classified) {
    return classified.filter((e) => !e.firstLoad).map((e) => e.url);
  }

  /**
   * The lower median of the values, `0` for none.
   *
   * @param {readonly number[]} values
   * @returns {number}
   */
  static median(values) {
    if (values.length === 0) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.floor((sorted.length - 1) / 2)];
  }

  /**
   * The cell-level record of the startup runs, for the measurements file and
   * the summary: how many entries were guarded, how many were first loads,
   * whether the full step was judged for want of a guarded entry, and the
   * median guarded and full steps.
   *
   * @param {readonly StartupRun[]} runs
   * @returns {{ totalEntries: number, guardedEntries: number, firstLoadEntries: number, fallbackToFullStep: boolean, medianGuardedStepMs: number, medianFullStepMs: number }}
   */
  static summarize(runs) {
    const counts = (pick) =>
      StartupGuardSet.median(runs.map((run) => run.entries.filter(pick).length));
    return {
      totalEntries: counts(() => true),
      guardedEntries: counts((e) => !e.firstLoad),
      firstLoadEntries: counts((e) => e.firstLoad),
      fallbackToFullStep: runs.some((run) => run.entries.every((e) => e.firstLoad)),
      medianGuardedStepMs: StartupGuardSet.median(runs.map((r) => r.guardedStepMs)),
      medianFullStepMs: StartupGuardSet.median(runs.map((r) => r.fullStepMs)),
    };
  }
}
