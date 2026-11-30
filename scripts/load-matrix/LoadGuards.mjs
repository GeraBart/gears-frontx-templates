/**
 * `LoadGuards` — the load guards, each judged against a stored baseline.
 * No absolute budgets: every guard compares a measured median with the
 * stored value of the current loading model and fails when the
 * measurement exceeds it by more than the noise margin. One margin serves
 * every guard. The contract is
 * `cpt-frontx-workspace-templates-constraint-stored-baseline-gates`
 * (architecture/workspace-templates/DESIGN.md).
 *
 * Guards over HTTP/2 + gzip, Fast 4G + 4x CPU, cold:
 *   - shell boot (first render = `#root` ≥ 1 child via `measureBoot`)
 *   - shell + startup extensions
 *   - session shell+1, shell+5-sequential, shell+5-parallel-startup
 *   - MFE load-to-mount
 * and HTTP/1.1 shell boot on the office-LAN and Fast 4G profiles.
 *
 * A baseline that is not a positive finite number is a placeholder: the
 * judge throws, so no guard passes against an absent value.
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
 * @property {number} newMs
 * @property {number} baselineMs
 * @property {number} allowed
 * @property {number} ratio newMs / baselineMs
 * @property {string} [finding]
 * @property {GuardCell} cell
 * @property {string} guard
 */

/**
 * @typedef {Object} Http1BootResult
 * @property {boolean} pass
 * @property {string} kind
 * @property {Profile} profile
 * @property {number} newMs
 * @property {number} baselineMs
 * @property {number} allowed
 * @property {string} finding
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
   * @param {string} label
   * @param {unknown} baselineMs
   * @returns {number}
   * @private
   */
  static #requireBaseline(label, baselineMs) {
    if (typeof baselineMs !== 'number' || !Number.isFinite(baselineMs) || baselineMs <= 0) {
      throw new Error(
        `[load-matrix] ${label}: stored baseline ${JSON.stringify(baselineMs)} is absent or a placeholder; the guard fails closed`,
      );
    }
    return baselineMs;
  }

  /**
   * @param {Object} p
   * @returns {GuardResult}
   * @private
   */
  #judge({ newMs, baselineMs, guard, cell }) {
    LoadGuards.#requireBaseline(guard, baselineMs);
    const allowed = Math.ceil(baselineMs * (1 + this.#noiseMargin));
    const pass = newMs <= allowed;
    /** @type {GuardResult} */
    const result = { pass, newMs, baselineMs, allowed, ratio: newMs / baselineMs, cell, guard };
    if (!pass) {
      result.finding =
        `${guard}: ${newMs}ms vs stored baseline ${baselineMs}ms (allowed ${allowed}ms ` +
        `at the ${this.#noiseMargin * 100}% noise margin) — ${guard} regressed in cell ${JSON.stringify(cell)}`;
    }
    return result;
  }

  /**
   * Shell boot guard. First render = `#root` ≥ 1 child via `measureBoot`.
   *
   * @param {Object} opts
   * @param {number} opts.newMs
   * @param {number} opts.baselineMs the stored shell boot baseline
   * @param {Profile} opts.profile
   * @param {Protocol} opts.protocol
   * @param {Compression} opts.compression
   * @returns {GuardResult}
   */
  judgeBoot({ newMs, baselineMs, profile, protocol, compression }) {
    return this.#judge({
      newMs,
      baselineMs,
      guard: 'shell boot',
      cell: { protocol, profile, compression, cacheState: 'cold' },
    });
  }

  /**
   * Shell + startup extensions guard: navigation until the startup
   * extensions have loaded.
   *
   * @param {Object} opts
   * @param {number} opts.newMs
   * @param {number} opts.baselineMs the stored shell + startup extensions baseline
   * @param {Profile} opts.profile
   * @param {Protocol} opts.protocol
   * @param {Compression} opts.compression
   * @returns {GuardResult}
   */
  judgeStartupExtensions({ newMs, baselineMs, profile, protocol, compression }) {
    return this.#judge({
      newMs,
      baselineMs,
      guard: 'shell + startup extensions',
      cell: { protocol, profile, compression, cacheState: 'cold' },
    });
  }

  /**
   * Session guard (shell+1, shell+5 sequential, shell+5 parallel startup).
   *
   * @param {Object} opts
   * @param {number} opts.newMs
   * @param {number} opts.baselineMs the stored baseline of this session kind
   * @param {SessionKind} opts.sessionKind
   * @param {Profile} opts.profile
   * @param {Protocol} opts.protocol
   * @param {Compression} opts.compression
   * @returns {GuardResult}
   */
  judgeSession({ newMs, baselineMs, sessionKind, profile, protocol, compression }) {
    return this.#judge({
      newMs,
      baselineMs,
      guard: `session ${sessionKind}`,
      cell: { protocol, profile, compression, cacheState: 'cold' },
    });
  }

  /**
   * MFE load-to-mount guard: menu click to the MFE mounted in the screen
   * container.
   *
   * @param {Object} opts
   * @param {number} opts.newMs
   * @param {number} opts.baselineMs the stored MFE load-to-mount baseline
   * @param {Profile} opts.profile
   * @param {Protocol} opts.protocol
   * @param {Compression} opts.compression
   * @returns {GuardResult}
   */
  judgeMfeLoadToMount({ newMs, baselineMs, profile, protocol, compression }) {
    return this.#judge({
      newMs,
      baselineMs,
      guard: 'MFE load-to-mount',
      cell: { protocol, profile, compression, cacheState: 'cold' },
    });
  }

  /**
   * HTTP/1.1 shell boot (office-LAN or Fast 4G): `newMs` ≤ baseline ×
   * (1 + noiseMargin).
   *
   * @param {Object} opts
   * @param {Profile} opts.profile
   * @param {number} opts.newMs
   * @param {number} opts.baselineMs the stored HTTP/1.1 boot baseline for the profile
   * @returns {Http1BootResult}
   */
  judgeHttp1Boot({ profile, newMs, baselineMs }) {
    LoadGuards.#requireBaseline(`HTTP/1.1 ${profile} shell boot`, baselineMs);
    const allowed = Math.ceil(baselineMs * (1 + this.#noiseMargin));
    const pass = newMs <= allowed;
    return {
      pass,
      kind: 'http1-boot-reported',
      profile,
      newMs,
      baselineMs,
      allowed,
      finding:
        `HTTP/1.1 ${profile} shell boot: ${newMs}ms vs stored baseline ${baselineMs}ms ` +
        `(allowed ${allowed}ms at the noise margin) — ` +
        `${pass ? 'no regression' : 'regressed from the baseline'}`,
    };
  }
}
