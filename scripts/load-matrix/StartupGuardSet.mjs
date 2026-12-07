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
 *   - a package's manifest names files: the exposed entry modules and their
 *     stylesheets, the own chunks of its fetch lists and its unit files, each
 *     resolved the way the runtime resolves it (`e2e/startupDispatch.ts`
 *     resolves them from Node before the measured window opens, for every
 *     package record of the boot file, `generated-packages.json` or the
 *     aggregate `generated-mfe-manifests.json`);
 *   - a package has loaded before the session when the page's network log,
 *     up to the moment the session began, holds a successful request (finished,
 *     not failed, a 2xx status when one was recorded) for a file its manifest
 *     names. A request for anything else under the package's address, such as
 *     a label dictionary, is not a load; the shell's own cache-fill re-reads
 *     are not the package's; a file that the manifests of more than one
 *     package name cannot tell whose load fetched it and decides for none;
 *   - the startup entries' package addresses must not overlap (one a prefix of
 *     another) and none may be the shell's origin root; otherwise the set is
 *     reported and the classification fails closed;
 *   - an entry whose package had not loaded before is a first load: it must
 *     still finish, its time is reported, and it is never judged;
 *   - the guarded step is the session start to the last guarded entry module
 *     observed finished; the full step is the session start to the last of
 *     all the entry modules observed finished (observed by a poll, so a step
 *     is the moment the poll saw the request end). A failed or non-2xx entry
 *     request is an error;
 *   - when no entry is guarded, the full step is judged and the report says
 *     so, so a tree never passes with nothing judged;
 *   - every run of a cell must classify the same set, else the cell fails
 *     closed.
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
 * @typedef {Object} PackageFiles
 * @property {string} packageRoot the package address
 * @property {readonly string[]} files the files its manifest names, as absolute addresses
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

/**
 * @typedef {Object} NetRecord one request of the page's network log
 * @property {string} url
 * @property {boolean} [byShellFill]
 * @property {number} [end] set when the request finished or failed
 * @property {boolean} [failed] the request failed (`loadingFailed`)
 * @property {number} [status] the response status, when one was recorded
 */

export class StartupGuardSet {
  /**
   * @param {string} root
   * @returns {string} the root as a directory address: a trailing slash, no query, no hash
   */
  static #directory(root) {
    const url = new URL(root);
    if (!url.pathname.endsWith('/')) url.pathname += '/';
    url.search = '';
    url.hash = '';
    return url.href;
  }

  /** @param {string} url @returns {string} the address without its fragment */
  static #withoutHash(url) {
    const i = url.indexOf('#');
    return i === -1 ? url : url.slice(0, i);
  }

  /**
   * @param {NetRecord} r
   * @returns {boolean} the request finished, did not fail, and answered 2xx when a status was recorded
   */
  static succeeded(r) {
    return (
      r.end !== undefined &&
      r.failed !== true &&
      (r.status === undefined || (r.status >= 200 && r.status < 300))
    );
  }

  /**
   * Fails closed when the startup entries' package addresses overlap or one is
   * the shell's origin root.
   *
   * @param {readonly string[]} roots the directory addresses of the startup entries' packages
   * @param {string | undefined} shellRoot
   */
  static #assertDistinctRoots(roots, shellRoot) {
    const distinct = [...new Set(roots)];
    const shell = shellRoot === undefined ? undefined : StartupGuardSet.#directory(shellRoot);
    for (const a of distinct) {
      if (a === shell) {
        throw new Error(`[startup guards] the package address ${a} is the shell origin root; the classification fails closed`);
      }
      for (const b of distinct) {
        if (a !== b && b.startsWith(a)) {
          throw new Error(
            `[startup guards] the package address ${a} contains the package address ${b}; the classification fails closed`,
          );
        }
      }
    }
  }

  /**
   * Classifies each startup entry by whether its package had loaded before
   * the session began.
   *
   * @param {readonly NetRecord[]} net the page's network log, in request order
   * @param {number} sessionStart the log length when the session began
   * @param {readonly StartupEntryRef[]} entries
   * @param {readonly PackageFiles[]} packages every package record of the boot file with the files its manifest names
   * @param {{ shellRoot?: string }} [opts] `shellRoot`: the shell's origin root
   * @returns {ClassifiedEntry[]}
   */
  static classify(net, sessionStart, entries, packages, { shellRoot } = {}) {
    const roots = entries.map((e) => StartupGuardSet.#directory(e.packageRoot));
    StartupGuardSet.#assertDistinctRoots(roots, shellRoot);
    const loaded = new Set(
      net
        .slice(0, sessionStart)
        .filter((r) => r.byShellFill !== true && StartupGuardSet.succeeded(r))
        .map((r) => StartupGuardSet.#withoutHash(r.url)),
    );
    /** @type {Map<string, Set<string>>} file -> the package addresses naming it */
    const owners = new Map();
    /** @type {Map<string, Set<string>>} package address -> its files */
    const filesOf = new Map();
    for (const { packageRoot, files } of packages) {
      const root = StartupGuardSet.#directory(packageRoot);
      const own = filesOf.get(root) ?? new Set();
      filesOf.set(root, own);
      for (const file of files) {
        own.add(file);
        const set = owners.get(file) ?? new Set();
        set.add(root);
        owners.set(file, set);
      }
    }
    return entries.map(({ id, url, packageRoot }, i) => {
      const own = filesOf.get(roots[i]);
      if (own === undefined) {
        throw new Error(`[startup guards] ${id}: no package record names the address ${roots[i]}; the classification fails closed`);
      }
      const named = [...own].filter((f) => owners.get(f)?.size === 1);
      return { id, url, packageRoot, firstLoad: !named.some((f) => loaded.has(f)) };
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
   * The requests for the given entry module addresses, one per distinct
   * address. Only requests issued after the session began count: the boot's
   * own are not the session's.
   *
   * @template {{ url: string }} R
   * @param {readonly R[]} net
   * @param {number} sessionStart
   * @param {readonly string[]} urls
   * @returns {R[]}
   */
  static entryRequests(net, sessionStart, urls) {
    const wanted = new Set(urls);
    const byUrl = new Map();
    for (const r of net.slice(sessionStart)) {
      if (wanted.has(r.url) && !byUrl.has(r.url)) byUrl.set(r.url, r);
    }
    return [...byUrl.values()];
  }

  /**
   * Measures one run: waits for the guarded entry modules, then for all of
   * them, and returns the classified entries with the guarded and full steps.
   * The caller took `t0` from the same clock just before the dispatch, and
   * `waitFor` resolves once its condition holds and rejects on timeout.
   *
   * @param {Object} p
   * @param {readonly NetRecord[]} p.net
   * @param {number} p.sessionStart
   * @param {readonly ClassifiedEntry[]} p.entries
   * @param {number} p.t0
   * @param {() => number} p.now
   * @param {(condition: () => boolean) => Promise<void>} p.waitFor
   * @returns {Promise<StartupRun>}
   */
  static async measure({ net, sessionStart, entries, t0, now, waitFor }) {
    const allUrls = entries.map((e) => e.url);
    const guardedUrls = StartupGuardSet.guardedUrls(entries);
    const requests = (urls) => StartupGuardSet.entryRequests(net, sessionStart, urls);
    const finished = (urls) => {
      const found = requests(urls);
      return found.length === new Set(urls).size && found.every((r) => r.end !== undefined);
    };
    const assertSucceeded = (urls) => {
      const bad = requests(urls).find((r) => !StartupGuardSet.succeeded(r));
      if (bad !== undefined) {
        throw new Error(
          `[startup guards] the entry module request ${bad.url} ${bad.failed === true ? 'failed' : `answered ${bad.status}`}`,
        );
      }
    };
    let guardedStepMs;
    if (guardedUrls.length > 0) {
      await waitFor(() => finished(guardedUrls));
      guardedStepMs = now() - t0;
      assertSucceeded(guardedUrls);
    }
    await waitFor(() => finished(allUrls));
    const fullStepMs = now() - t0;
    assertSucceeded(allUrls);
    return { entries: [...entries], guardedStepMs: guardedStepMs ?? fullStepMs, fullStepMs };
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
   * the summary: the guarded entries (their ids, one set for every run), how
   * many entries were guarded, how many were first loads, whether the full
   * step was judged for want of a guarded entry, and the median guarded and
   * full steps. Every run must classify the same set, else this throws.
   *
   * @param {readonly StartupRun[]} runs
   * @returns {{ totalEntries: number, guardedEntries: number, firstLoadEntries: number, guardedEntryIds: string[], fallbackToFullStep: boolean, medianGuardedStepMs: number, medianFullStepMs: number }}
   */
  static summarize(runs) {
    if (runs.length === 0) throw new Error('[startup guards] no startup run to summarize');
    const guardedIds = (run) =>
      run.entries
        .filter((e) => !e.firstLoad)
        .map((e) => e.id)
        .sort();
    const set = guardedIds(runs[0]);
    const total = runs[0].entries.length;
    runs.forEach((run, i) => {
      const ids = guardedIds(run);
      if (run.entries.length !== total || ids.length !== set.length || ids.some((id, j) => id !== set[j])) {
        throw new Error(
          `[startup guards] run ${i + 1} guarded [${ids.join(', ')}] of ${run.entries.length} entries, run 1 guarded ` +
            `[${set.join(', ')}] of ${total}; the cell fails closed`,
        );
      }
    });
    return {
      totalEntries: total,
      guardedEntries: set.length,
      firstLoadEntries: total - set.length,
      guardedEntryIds: set,
      fallbackToFullStep: set.length === 0,
      medianGuardedStepMs: StartupGuardSet.median(runs.map((r) => r.guardedStepMs)),
      medianFullStepMs: StartupGuardSet.median(runs.map((r) => r.fullStepMs)),
    };
  }
}
