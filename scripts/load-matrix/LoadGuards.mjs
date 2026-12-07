/**
 * `LoadGuards` — the load guards, each judged against the merge base.
 * No absolute budgets and no stored values: every guard compares the median
 * the tree under test (head) measured with the median its merge base
 * measured in the same job, and fails when head exceeds the base by more
 * than the noise margin. One margin serves every guard. The contract is
 * `cpt-frontx-workspace-templates-constraint-merge-base-gates`
 * (architecture/workspace-templates/DESIGN.md).
 *
 * Guards over HTTP/2 + gzip, Fast 4G + 4x CPU, cold:
 *   - shell boot (first render = `#root` ≥ 1 child via `measureBoot`)
 *   - shell + startup extensions
 *   - session shell+1, shell+5-sequential, shell+5-parallel-startup
 *   - MFE load-to-mount, judged as boot + first screen (the median boot plus
 *     the median menu-click-to-mount of the same tree), because a package's
 *     first load fetches its manifest before its files
 * and HTTP/1.1 shell boot on the office-LAN and Fast 4G profiles.
 *
 * The parallel-startup session and shell + startup extensions judge the
 * startup entries whose package had already loaded before the session began
 * (`StartupGuardSet.mjs`); a package's first load in the window is reported
 * and never judged, because shell+1 (boot + step) and the MFE load-to-mount
 * guard (boot + first screen) judge that cost. The judge receives the
 * resulting number and an optional `detail` the finding repeats.
 *
 * A median that is not a positive finite number — the base's or the
 * head's — is a missing measurement: the judge throws, so no guard passes
 * without both numbers.
 *
 * Failing guards are returned as findings (the runner records them in
 * the out file, not fixed here).
 *
 * One class per file (OOP). Pure — no I/O.
 */

/** @typedef {'h2' | 'http1'} Protocol */
/** @typedef {'fast-4g' | 'office-lan'} Profile */
/** @typedef {'none' | 'gzip' | 'brotli'} Compression */
/** @typedef {'shell+1' | 'shell+5-sequential' | 'shell+5-parallel-startup'} SessionKind */

/**
 * @typedef {Object} GuardCell
 * @property {Protocol} protocol
 * @property {Profile} profile
 * @property {Compression} compression
 * @property {'cold' | 'warm' | 'upgrade'} cacheState
 */

/**
 * @typedef {Object} GuardResult
 * @property {boolean} pass
 * @property {number} headMs
 * @property {number} baseMs
 * @property {number} allowed
 * @property {number} ratio headMs / baseMs
 * @property {string} [finding]
 * @property {string} [detail] what the number is made of, repeated in the finding
 * @property {GuardCell} cell
 * @property {string} guard
 */

export class LoadGuards {
  /** @type {number} */
  #noiseMargin;

  /**
   * @param {Object} opts
   * @param {number} opts.noiseMargin
   */
  constructor({ noiseMargin }) {
    this.#noiseMargin = noiseMargin;
  }

  /**
   * @param {string} guard
   * @param {string} tree `base` or `head`
   * @param {unknown} ms
   * @returns {number}
   * @private
   */
  static #requireMeasurement(guard, tree, ms) {
    if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) {
      throw new Error(
        `[load-matrix] ${guard}: the ${tree} measurement ${JSON.stringify(ms)} is absent or not a positive number; the guard fails closed`,
      );
    }
    return ms;
  }

  /**
   * The comparison every verdict line opens with, the failing finding and the
   * runner's passing one alike: the guard, both numbers and the detail.
   *
   * @param {{ guard: string, headMs: number, baseMs: number, detail?: string }} p
   * @returns {string}
   */
  static describeComparison({ guard, headMs, baseMs, detail }) {
    return `${guard}: head ${headMs}ms vs merge base ${baseMs}ms${detail === undefined ? '' : ` [${detail}]`}`;
  }

  /**
   * @param {Object} p
   * @returns {GuardResult}
   * @private
   */
  #judge({ headMs, baseMs, guard, cell, detail }) {
    LoadGuards.#requireMeasurement(guard, 'base', baseMs);
    LoadGuards.#requireMeasurement(guard, 'head', headMs);
    const allowed = Math.ceil(baseMs * (1 + this.#noiseMargin));
    const pass = headMs <= allowed;
    /** @type {GuardResult} */
    const result = { pass, headMs, baseMs, allowed, ratio: headMs / baseMs, cell, guard };
    if (detail !== undefined) result.detail = detail;
    if (!pass) {
      result.finding =
        `${LoadGuards.describeComparison({ guard, headMs, baseMs, detail })} (allowed ${allowed}ms ` +
        `at the ${Math.round(this.#noiseMargin * 100)}% noise margin) — ${guard} regressed in cell ${JSON.stringify(cell)}`;
    }
    return result;
  }

  /**
   * @param {string} guard
   * @param {Object} p
   * @param {number} p.headMs
   * @param {number} p.baseMs
   * @param {Profile} p.profile
   * @param {Protocol} p.protocol
   * @param {Compression} p.compression
   * @param {string} [p.detail]
   * @returns {GuardResult}
   * @private
   */
  #judgeCold(guard, { headMs, baseMs, profile, protocol, compression, detail }) {
    return this.#judge({ headMs, baseMs, guard, detail, cell: { protocol, profile, compression, cacheState: 'cold' } });
  }

  /**
   * Shell boot guard. First render = `#root` ≥ 1 child via `measureBoot`.
   *
   * @param {{ headMs: number, baseMs: number, profile: Profile, protocol: Protocol, compression: Compression }} opts
   * @returns {GuardResult}
   */
  judgeBoot(opts) {
    return this.#judgeCold('shell boot', opts);
  }

  /**
   * Shell + startup extensions guard: navigation until the guarded startup
   * entries have loaded (the entries whose package had loaded before the
   * session).
   *
   * @param {{ headMs: number, baseMs: number, profile: Profile, protocol: Protocol, compression: Compression }} opts
   * @returns {GuardResult}
   */
  judgeStartupExtensions(opts) {
    return this.#judgeCold('shell + startup extensions', opts);
  }

  /**
   * Session guard (shell+1, shell+5 sequential, shell+5 parallel startup).
   *
   * @param {{ headMs: number, baseMs: number, sessionKind: SessionKind, profile: Profile, protocol: Protocol, compression: Compression }} opts
   * @returns {GuardResult}
   */
  judgeSession({ sessionKind, ...opts }) {
    return this.#judgeCold(`session ${sessionKind}`, opts);
  }

  /**
   * MFE load-to-mount guard, boot + first screen: the median shell boot plus
   * the median menu click to the MFE mounted in the screen container, both of
   * the same tree. Each part must be a positive finite number in each tree.
   * The verdict's `headMs` and `baseMs` are the sums; its `detail` (and the
   * finding) names the parts and states the first screen's head/base ratio and
   * delta as report-only text: the sum is judged, so this guard does not bound
   * first-screen growth on its own (the h2 shell+1 cell, whose boot is about
   * 1.5 s, bounds large first-screen regressions).
   *
   * @param {{ headBootMs: number, headMfeMs: number, baseBootMs: number, baseMfeMs: number, profile: Profile, protocol: Protocol, compression: Compression }} opts
   * @returns {GuardResult}
   */
  judgeMfeLoadToMount({ headBootMs, headMfeMs, baseBootMs, baseMfeMs, ...opts }) {
    const guard = 'MFE load-to-mount';
    const base = LoadGuards.#requireMeasurement(`${guard} boot`, 'base', baseBootMs) +
      LoadGuards.#requireMeasurement(`${guard} first screen`, 'base', baseMfeMs);
    const head = LoadGuards.#requireMeasurement(`${guard} boot`, 'head', headBootMs) +
      LoadGuards.#requireMeasurement(`${guard} first screen`, 'head', headMfeMs);
    const screenRatio = Math.round((headMfeMs / baseMfeMs) * 100) / 100;
    return this.#judgeCold(guard, {
      ...opts,
      headMs: head,
      baseMs: base,
      detail:
        `boot + first screen: head ${headBootMs}+${headMfeMs}ms, merge base ${baseBootMs}+${baseMfeMs}ms; ` +
        `first screen alone, report only: ratio ${screenRatio}, delta ${headMfeMs - baseMfeMs}ms`,
    });
  }

  /**
   * HTTP/1.1 shell boot (office-LAN or Fast 4G): head ≤ base ×
   * (1 + noiseMargin).
   *
   * @param {{ profile: Profile, headMs: number, baseMs: number }} opts
   * @returns {GuardResult}
   */
  judgeHttp1Boot({ profile, headMs, baseMs }) {
    return this.#judgeCold(`HTTP/1.1 ${profile} shell boot`, {
      headMs,
      baseMs,
      profile,
      protocol: 'http1',
      compression: 'none',
    });
  }
}
