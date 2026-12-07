/**
 * `LoadMatrixRunner` — orchestrates the load-measurement matrix.
 *
 * The two scripts (`scripts/load-gate-cells.mjs` and
 * `scripts/load-full-matrix.mjs`) call this runner with a cell
 * specification; the runner computes the cells to run, invokes the
 * playwright spec once per cell as its own bounded command (one
 * cell/session kind per StepRunner step, 15-minute hard timeout per
 * step, never retried), and writes a JSON result of one record per step
 * `{status, steps: [{step, command, exitCode, durationMs, log}],
 * summary, cells, plannedSteps, sharedConstants, mode}`
 * under `e2e/results/` plus a markdown summary.
 *
 * Gate cells (run on every phase and fix) = HTTP/2 + gzip, Fast 4G +
 * 4x CPU, cold, shell+1, shell+5-sequential AND shell+5-parallel-
 * startup, plus the HTTP/1.1 office-LAN and Fast 4G boot cells and the
 * MFE load-to-mount step (`e2e/load-time.spec.ts`). Full matrix (once
 * per phase close) = compression × protocol × network × cache state ×
 * session.
 *
 * Each cell is run as its own bounded command via the shared
 * `StepRunner` (one process, stdin closed, output to a log under
 * `e2e/results/logs/`, own 15-minute timeout enforced by the
 * StepRunner, kill on timeout, mark failed, never retry).
 *
 * Gate cells are judged against the merge base at the noise margin
 * (`cpt-frontx-workspace-templates-constraint-merge-base-gates`): the run
 * receives two built trees, the merge base (`base`) and the tree under test
 * (`head`), measures every planned step on base and then on head in
 * sequence (the e2e server serves the tree's root, `E2E_SERVE_ROOT`; each
 * tree's measurement files land in `<resultsDir>/<label>/`), and a guard
 * fails when head exceeds base by more than the margin. Without a base
 * tree the run fails closed, unless it is report-only: then head is
 * measured and reported with no verdicts. A full matrix measures the head
 * tree and reports; it judges nothing.
 *
 * Two guards judge a package's first load differently, because a package's
 * first load in a page fetches its manifest before its files, an accepted
 * cost: the MFE load-to-mount guard judges boot + first screen (the median
 * boot plus the median menu-click-to-mount of the same tree), and the
 * parallel-startup guards judge the startup entries whose package had loaded
 * before the session (`StartupGuardSet.mjs`), reporting the full window and
 * the first-load entries without judging them. When no startup entry is
 * guarded the full step is judged and the finding says so.
 *
 * `--runs` precedence: `--runs N` > `LOAD_GATE_RUNS` env >
 * default (30 gate / 10 full). The CLI scripts resolve this via
 * `LoadMatrixRunner.resolveRuns` and pass the resolved value to
 * `run({ runs })`.
 *
 * One class per file (OOP). The runner is a coordinator over the
 * harness modules and a playwright CLI invocation; it does not embed
 * the measurement logic itself. The class takes its collaborators as
 * constructor args so a unit test passes fakes (no real playwright in
 * unit tests). The CLI entry points in `scripts/load-gate-cells.mjs`
 * and `scripts/load-full-matrix.mjs` wire the real `StepRunner`.
 */

import { writeFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import {
  PROFILES,
  PROTOCOLS,
  COMPRESSIONS,
  CACHE_STATES,
  SESSION_KINDS,
  LOAD_GATE_RUNS,
  LOAD_GATE_RUNS_FULL_MATRIX,
  SHARED_CONSTANTS,
  NOISE_MARGIN,
} from './MatrixProfiles.mjs';
import { LoadGuards } from './LoadGuards.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const RESULTS_DIR = path.join(REPO_ROOT, 'e2e', 'results');

/** @typedef {'gate-cells' | 'full-matrix'} MatrixMode */

/**
 * @typedef {Object} Cell
 * @property {string} protocol
 * @property {string} profile
 * @property {string} compression
 * @property {string} cacheState
 * @property {string} session
 */

/**
 * @typedef {Object} PlannedStep
 * @property {Cell} cell
 * @property {string} step
 * @property {'load-matrix' | 'mfe-load-to-mount'} kind the spec the step runs
 */

/**
 * @typedef {Object} Tree
 * @property {'base' | 'head'} label
 * @property {string} root the built tree the e2e server serves
 */

/** The MFE load-to-mount step: `e2e/load-time.spec.ts` on its Fast 4G cell, over HTTP/1.1. */
const MFE_STEP = 'http1-fast-4g-mfe-load-to-mount';
const MFE_RESULT_FILE = 'load-time-results-fast-4g.json';

/**
 * @typedef {Object} StepResult
 * @property {string} step
 * @property {string} command
 * @property {number | null} exitCode
 * @property {number} durationMs
 * @property {string} log
 * @property {string} [reason]
 * @property {string} [tree] the tree (base or head) the step measured
 */

/** Filename prefix per mode — `<prefix>-<ISO>.json` under `e2e/results/`. */
const FILENAME_PREFIX = /** @type {const} */ ({
  'gate-cells': 'load-gate-cells',
  'full-matrix': 'load-full-matrix',
});

export class LoadMatrixRunner {
  /** @type {MatrixMode} */
  #mode;
  /** @type {{ run: (desc: object) => Promise<StepResult> }} */
  #stepRunner;
  /** @type {string} */
  #resultsDir;
  /** @type {string} */
  #repoRoot;
  /** @type {() => Date} */
  #now;
  /** @type {typeof writeFileSync} */
  #writeFile;
  /** @type {(file: string) => string} */
  #readFile;
  /** @type {(dir: string) => void} */
  #mkdirFn;
  /** @type {(file: string) => void} */
  #removeFile;

  /**
   * @param {Object} opts
   * @param {MatrixMode} opts.mode
   * @param {{ run: (desc: object) => Promise<StepResult> }} opts.stepRunner bounded-step runner.
   * @param {string} [opts.resultsDir]
   * @param {string} [opts.repoRoot]
   * @param {() => Date} [opts.now]
   * @param {typeof writeFileSync} [opts.writeFile]
   * @param {(file: string) => string} [opts.readFile] reads a cell's measurements file
   * @param {(dir: string) => void} [opts.mkdirFn]
   * @param {(file: string) => void} [opts.removeFile] removes a stale measurements file
   */
  constructor({
    mode,
    stepRunner,
    resultsDir = RESULTS_DIR,
    repoRoot = REPO_ROOT,
    now = () => new Date(),
    writeFile = writeFileSync,
    readFile = (file) => readFileSync(file, 'utf-8'),
    mkdirFn = (dir) => mkdirSync(dir, { recursive: true }),
    removeFile = (file) => rmSync(file, { force: true }),
  } = {}) {
    if (mode !== 'gate-cells' && mode !== 'full-matrix') {
      throw new Error(`LoadMatrixRunner: unknown mode ${mode}`);
    }
    if (!stepRunner) {
      throw new Error('LoadMatrixRunner: stepRunner is required (bounded steps via StepRunner)');
    }
    this.#mode = mode;
    this.#stepRunner = stepRunner;
    this.#resultsDir = resultsDir;
    this.#repoRoot = repoRoot;
    this.#now = now;
    this.#writeFile = writeFile;
    this.#readFile = readFile;
    this.#mkdirFn = mkdirFn;
    this.#removeFile = removeFile;
  }

  /**
   * Resolves the run count with precedence `--runs` > `LOAD_GATE_RUNS`
   * env > default. A non-finite or negative `cliRuns`/`envRuns`
   * is ignored (the caller's parsing already produced `NaN` for a
   * missing `--runs` argument; fall through to the next precedence
   * tier rather than propagating `NaN`).
   *
   * @param {Object} p
   * @param {number | undefined} p.cliRuns
   * @param {number | undefined} p.envRuns
   * @param {number} p.defaultRuns
   * @returns {number}
   */
  static resolveRuns({ cliRuns, envRuns, defaultRuns }) {
    const valid = (n) => typeof n === 'number' && Number.isFinite(n) && n > 0;
    if (valid(cliRuns)) return Math.floor(cliRuns);
    if (valid(envRuns)) return Math.floor(envRuns);
    return defaultRuns;
  }

  /**
   * Returns the cells for the chosen mode.
   *
   * Gate cells = HTTP/2 + gzip, Fast 4G + 4x CPU, cold, shell+1,
   * shell+5-sequential AND shell+5-parallel-startup, plus the
   * HTTP/1.1 office-LAN and Fast 4G boot cells (judged against the merge
   * base).
   * Full matrix = compression × protocol × network × cache state ×
   * session.
   *
   * @returns {Cell[]}
   */
  cells() {
    if (this.#mode === 'gate-cells') {
      /** @type {Cell[]} */
      const cells = [];
      // HTTP/2 + gzip, Fast 4G + 4x CPU, cold — shell+1, shell+5-sequential
      // AND shell+5-parallel-startup.
      for (const session of ['shell+1', 'shell+5-sequential', 'shell+5-parallel-startup']) {
        cells.push({
          protocol: 'h2',
          profile: 'fast-4g',
          compression: 'gzip',
          cacheState: 'cold',
          session,
        });
      }
      // HTTP/1.1 office-LAN boot: judged against the merge base
      cells.push({
        protocol: 'http1',
        profile: 'office-lan',
        compression: 'none',
        cacheState: 'cold',
        session: 'shell+1',
      });
      // HTTP/1.1 Fast 4G boot: judged against the merge base
      cells.push({
        protocol: 'http1',
        profile: 'fast-4g',
        compression: 'none',
        cacheState: 'cold',
        session: 'shell+1',
      });
      return cells;
    }
    // Full matrix: compression × protocol × network × cache state × session
    /** @type {Cell[]} */
    const cells = [];
    for (const compression of COMPRESSIONS) {
      for (const protocol of PROTOCOLS) {
        for (const profile of Object.keys(PROFILES)) {
          for (const cacheState of CACHE_STATES) {
            for (const session of SESSION_KINDS) {
              cells.push({
                protocol,
                profile,
                compression,
                cacheState,
                session,
              });
            }
          }
        }
      }
    }
    return cells;
  }

  /**
   * Computes the planned steps for a run: one step per cell.
   *
   * @param {Cell[]} cells
   * @returns {PlannedStep[]}
   * @private
   */
  #plannedSteps(cells) {
    /** @type {PlannedStep[]} */
    const planned = cells.map((cell) => ({ cell, step: this.#stepName(cell), kind: 'load-matrix' }));
    if (this.#mode === 'gate-cells') {
      // MFE load-to-mount is measured by the timing spec, on its Fast 4G cell over HTTP/1.1.
      planned.push({
        cell: { protocol: 'http1', profile: 'fast-4g', compression: 'none', cacheState: 'cold', session: 'mfe-load-to-mount' },
        step: MFE_STEP,
        kind: 'mfe-load-to-mount',
      });
    }
    return planned;
  }

  /**
   * Runs the matrix. Invokes the playwright spec once per planned
   * step and tree as its own bounded StepRunner step (one cell/session kind
   * per step, 15-minute hard timeout per step, never retried), the merge
   * base first and the tree under test second. Writes the JSON result of one
   * record per step under `e2e/results/<prefix>-<ISO>.json` and a markdown
   * summary.
   *
   * A gate-cells run needs the base tree: without one it throws before any
   * step runs (the guards fail closed), unless `reportOnly` is set, which
   * measures head alone and judges nothing. With `reportOnly` and both trees
   * the verdicts are recorded and printed but never fail the run.
   *
   * `--runs` precedence: `runs` (CLI) > `envRuns` (LOAD_GATE_RUNS
   * env) > default (30 gate / 10 full).
   *
   * A dry-run prints the plan and writes NO result JSON (a
   * pass-shaped file with zero steps is the false-positive that bit
   * `node scripts/load-gate-cells.mjs --dry-run`); the in-memory
   * `json.status` is `"dry-run"` so callers and tests can distinguish
   * a planned-only run from a real one, and `jsonPath` is `null`.
   * Everywhere a result JSON IS written, a result with zero executed
   * steps can never be `"pass"` — it is `"fail"` with `reason` set to
   * `"no steps executed"`.
   *
   * @param {Object} [opts]
   * @param {number} [opts.runs] override LOAD_GATE_RUNS (CLI `--runs`)
   * @param {number} [opts.envRuns] LOAD_GATE_RUNS env var (resolved by the CLI script)
   * @param {boolean} [opts.dryRun] list cells without invoking playwright
   * @param {Tree[]} [opts.trees] the built trees to measure, in order; default: the repository as head
   * @param {boolean} [opts.reportOnly] verdicts are recorded, never failing
   * @returns {Promise<{ results: Cell[]; markdown: string; json: object; jsonPath: string | null; status: 'pass' | 'fail' | 'dry-run' }>}
   */
  async run({ runs, envRuns, dryRun = false, trees, reportOnly = false } = {}) {
    const cells = this.cells();
    const defaultRuns = this.#mode === 'gate-cells' ? LOAD_GATE_RUNS : LOAD_GATE_RUNS_FULL_MATRIX;
    const n = LoadMatrixRunner.resolveRuns({ cliRuns: runs, envRuns, defaultRuns });
    /** @type {Tree[]} */
    const measured = trees ?? [{ label: 'head', root: this.#repoRoot }];
    const compared = this.#mode === 'gate-cells' && measured.some((t) => t.label === 'base');
    // Fail closed before spending the measurement time.
    if (!dryRun && this.#mode === 'gate-cells' && !compared && !reportOnly) {
      throw new Error(
        '[load-matrix] the gate cells are judged against the merge base and no base tree was given; ' +
          'the guards fail closed (--report-only measures the tree under test alone)',
      );
    }
    this.#mkdirFn(this.#resultsDir);
    const planned = this.#plannedSteps(cells);
    /** @type {StepResult[]} */
    const steps = [];
    if (!dryRun) {
      // The base build is measured first, the tree under test second, in
      // sequence on this machine.
      for (const tree of [...measured].sort((a, b) => Number(a.label === 'head') - Number(b.label === 'head'))) {
        this.#mkdirFn(this.#treeResultsDir(tree.label));
        for (const p of planned) {
          // Each planned step is its own bounded command — one
          // StepRunner step per cell/session kind. The StepRunner
          // enforces the 15-minute cap, kills on timeout, marks the step
          // failed, and never retries.
          // A measurements file left by an earlier run is not this run's
          // measurement: a step that fails must leave none to be judged.
          this.#removeFile(path.join(this.#treeResultsDir(tree.label), this.#resultFile(p)));
          const result = await this.#stepRunner.run(this.#stepFor(p, n, tree));
          steps.push({ ...result, tree: tree.label });
        }
      }
    }
    const verdicts = !dryRun && compared ? this.#verdicts(planned) : [];
    const exceeded = verdicts.filter((v) => !v.pass);
    // A result with zero executed steps is never "pass" — it is
    // "fail" with reason "no steps executed". A dry-run writes NO
    // result JSON (only the markdown plan); the in-memory status is
    // "dry-run" so callers can distinguish a planned-only run from a
    // real one, and the CLI scripts exit 0 for a dry-run.
    /** @type {'pass' | 'fail' | 'dry-run'} */
    let status;
    /** @type {string | undefined} */
    let reason;
    if (dryRun) {
      status = 'dry-run';
    } else if (steps.length === 0) {
      status = 'fail';
      reason = 'no steps executed';
    } else if (!steps.every((r) => r.exitCode === 0) || (!reportOnly && exceeded.length > 0)) {
      status = 'fail';
    } else {
      status = 'pass';
    }
    const summary = {
      total: steps.length,
      passed: steps.filter((r) => r.exitCode === 0).length,
      failed: steps.length - steps.filter((r) => r.exitCode === 0).length,
      cells: cells.length,
      plannedSteps: planned.length,
      runsPerCell: n,
    };
    const json = {
      status,
      ...(reason !== undefined ? { reason } : {}),
      steps,
      summary,
      cells,
      plannedSteps: planned,
      trees: measured.map((t) => ({ label: t.label, root: t.root, resultsDir: this.#treeResultsDir(t.label) })),
      comparison: this.#mode === 'gate-cells' ? (compared ? 'head-vs-merge-base' : 'head-only') : 'none',
      reportOnly,
      verdicts,
      sharedConstants: SHARED_CONSTANTS,
      mode: this.#mode,
    };
    // A dry-run prints the plan but writes NO result JSON — a
    // pass-shaped file with zero steps is exactly the false-positive
    // that bit `node scripts/load-gate-cells.mjs --dry-run`. The
    // in-memory `json` is still returned so callers/tests can read
    // the plan without a file.
    /** @type {string | null} */
    let jsonPath = null;
    if (!dryRun) {
      jsonPath = path.join(this.#resultsDir, `${FILENAME_PREFIX[this.#mode]}-${this.#iso()}.json`);
      this.#writeFile(jsonPath, JSON.stringify(json, null, 2));
    }
    const markdown = this.#markdownSummary(cells, planned, n, steps, status, verdicts, { compared, reportOnly, dryRun });
    this.#writeFile(path.join(this.#resultsDir, `${this.#mode}-summary.md`), markdown);
    return { results: cells, markdown, json, jsonPath, status };
  }

  /** @param {PlannedStep} p @returns {string} the measurements file a planned step writes. */
  #resultFile(p) {
    return p.kind === 'mfe-load-to-mount' ? MFE_RESULT_FILE : `${p.step}-measurements.json`;
  }

  /** @param {string} label @returns {string} the directory a tree's measurement files land in. */
  #treeResultsDir(label) {
    return path.join(this.#resultsDir, label);
  }

  /**
   * The medians a planned step's measurement file records for a tree: shell
   * boot, the session (boot plus the session's extension loads; on the
   * parallel-startup cell the loads are the guarded startup step, see
   * `StartupGuardSet`) and the MFE load-to-mount (the file's boot comes back
   * as `boot`, the menu click to mount as `mfe`; the guard judges their sum).
   * Each is `undefined` when the file cannot be read or carries no usable
   * number. The parallel-startup cell's `startup` is the file's report-only
   * startup summary, `undefined` when it records none.
   *
   * @param {string} label
   * @param {PlannedStep} p
   * @returns {{ boot?: number, session?: number, mfe?: number, startup?: object }}
   * @private
   */
  #medians(label, p) {
    const positive = (v) => (Number.isFinite(v) && v > 0 ? v : undefined);
    try {
      const m = JSON.parse(this.#readFile(path.join(this.#treeResultsDir(label), this.#resultFile(p))));
      if (p.kind === 'mfe-load-to-mount') {
        return { boot: positive(Number(m.medianBoot)), mfe: positive(Number(m.medianMfe)) };
      }
      const boot = positive(Number(m.medianBoot));
      const loads = Array.isArray(m.sessionMedians) ? m.sessionMedians.map(Number) : [];
      const session =
        boot !== undefined && loads.length > 0 && loads.every(Number.isFinite)
          ? boot + loads.reduce((a, b) => a + b, 0)
          : undefined;
      const startup = m.startupSummary !== null && typeof m.startupSummary === 'object' ? m.startupSummary : undefined;
      return { boot, session, startup };
    } catch {
      return {};
    }
  }

  /**
   * A tree's startup summary, checked to be well formed: the counts are
   * non-negative integers adding up, the guarded ids match the guarded count,
   * the fallback flag is a boolean true exactly when nothing is guarded, and
   * both steps are positive finite numbers. Anything else fails closed.
   *
   * @param {string} label
   * @param {any} st
   * @returns {{ totalEntries: number, guardedEntries: number, firstLoadEntries: number, guardedEntryIds: string[], fallbackToFullStep: boolean, medianGuardedStepMs: number, medianFullStepMs: number }}
   * @private
   */
  static #validStartupSummary(label, st) {
    if (st === undefined || st === null || typeof st !== 'object') {
      throw new Error(`${label}: no startup summary recorded; the guard fails closed`);
    }
    const count = (v) => Number.isInteger(v) && v >= 0;
    const step = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;
    const ids = st.guardedEntryIds;
    const ok =
      count(st.totalEntries) &&
      count(st.guardedEntries) &&
      count(st.firstLoadEntries) &&
      st.guardedEntries + st.firstLoadEntries === st.totalEntries &&
      Array.isArray(ids) &&
      ids.every((id) => typeof id === 'string' && id !== '') &&
      ids.length === st.guardedEntries &&
      typeof st.fallbackToFullStep === 'boolean' &&
      st.fallbackToFullStep === (st.guardedEntries === 0) &&
      step(st.medianGuardedStepMs) &&
      step(st.medianFullStepMs);
    if (!ok) throw new Error(`${label}: the startup summary is malformed (${JSON.stringify(st)}); the guard fails closed`);
    return st;
  }

  /**
   * What the parallel-startup guards judged in each tree, for the finding:
   * the guarded entries and step, the full window and the first-load entries
   * (both report only), and the fallback when no entry was guarded. Fails
   * closed (throws) when a summary is missing or malformed, or when the two
   * trees did not guard the same entries or differ in the full-step fallback.
   *
   * @param {{ startup?: any }} head
   * @param {{ startup?: any }} base
   * @returns {string}
   * @private
   */
  static #startupDetail(head, base) {
    const h = LoadMatrixRunner.#validStartupSummary('head', head.startup);
    const b = LoadMatrixRunner.#validStartupSummary('merge base', base.startup);
    const same = h.guardedEntryIds.length === b.guardedEntryIds.length && h.guardedEntryIds.every((id, i) => id === b.guardedEntryIds[i]);
    if (!same) {
      throw new Error(
        `the head guarded [${h.guardedEntryIds.join(', ')}] and the merge base guarded [${b.guardedEntryIds.join(', ')}], ` +
          'so the two steps do not measure the same entries; the guard fails closed',
      );
    }
    if (h.fallbackToFullStep !== b.fallbackToFullStep) {
      throw new Error(
        `the head ${h.fallbackToFullStep ? 'judges' : 'does not judge'} the full step and the merge base ` +
          `${b.fallbackToFullStep ? 'does' : 'does not'}; the guard fails closed`,
      );
    }
    const one = (label, st) => {
      const judged =
        st.fallbackToFullStep === true
          ? `no startup entry's package had loaded before the session, so the full step ${st.medianFullStepMs}ms is judged`
          : `guarded ${st.guardedEntries}/${st.totalEntries} entries, guarded step ${st.medianGuardedStepMs}ms`;
      return `${label}: ${judged}; full window ${st.medianFullStepMs}ms and ${st.firstLoadEntries} first-load entries are report only`;
    };
    return `${one('head', h)}; ${one('merge base', b)}`;
  }

  /** @returns {LoadGuards} the guards at the noise margin. */
  static #guards() {
    return new LoadGuards({ noiseMargin: NOISE_MARGIN });
  }

  /**
   * The verdicts of every guard, head judged against base:
   *  - HTTP/1.1 shell boot, office-LAN and Fast 4G, cold;
   *  - on the HTTP/2 + gzip, Fast 4G + 4x CPU, cold cells: the shell boot,
   *    the session (boot plus the session's extension loads), and on the
   *    parallel-startup cell shell + startup extensions (navigation until
   *    the guarded startup entries have loaded: the entries whose package
   *    had loaded before the session);
   *  - MFE load-to-mount, judged as boot + first screen (both medians of the
   *    same tree; the finding reports the sum and both parts).
   * On the parallel-startup cell the session's loads are the guarded startup
   * step (`StartupGuardSet`); each finding names the guarded entries, the
   * report-only full window and first-load entries, and the fallback to the
   * full step when no entry is guarded.
   * A measurement that is missing in either tree is a failed verdict (the
   * guard fails closed).
   *
   * @param {PlannedStep[]} planned
   * @returns {Array<{ step: string, guard: string, pass: boolean, finding: string, headMs?: number, baseMs?: number, ratio?: number }>}
   * @private
   */
  #verdicts(planned) {
    const guards = LoadMatrixRunner.#guards();
    const verdicts = [];
    for (const p of planned) {
      const { cell } = p;
      const base = this.#medians('base', p);
      const head = this.#medians('head', p);
      /** @type {Array<[string, () => import('./LoadGuards.mjs').GuardResult]>} */
      const judgments = [];
      const common = { profile: cell.profile, protocol: cell.protocol, compression: cell.compression };
      if (p.kind === 'mfe-load-to-mount') {
        judgments.push([
          'MFE load-to-mount',
          () =>
            guards.judgeMfeLoadToMount({
              ...common,
              headBootMs: head.boot,
              headMfeMs: head.mfe,
              baseBootMs: base.boot,
              baseMfeMs: base.mfe,
            }),
        ]);
      } else if (cell.protocol === 'http1' && cell.cacheState === 'cold') {
        judgments.push([
          `HTTP/1.1 ${cell.profile} shell boot`,
          () => guards.judgeHttp1Boot({ profile: cell.profile, headMs: head.boot, baseMs: base.boot }),
        ]);
      } else if (
        cell.protocol === 'h2' &&
        cell.profile === 'fast-4g' &&
        cell.compression === 'gzip' &&
        cell.cacheState === 'cold'
      ) {
        const parallel = cell.session === 'shell+5-parallel-startup';
        const detail = () => (parallel ? LoadMatrixRunner.#startupDetail(head, base) : undefined);
        judgments.push(['shell boot', () => guards.judgeBoot({ ...common, headMs: head.boot, baseMs: base.boot })]);
        judgments.push([
          `session ${cell.session}`,
          () =>
            guards.judgeSession({ ...common, sessionKind: cell.session, headMs: head.session, baseMs: base.session, detail: detail() }),
        ]);
        if (parallel) {
          judgments.push([
            'shell + startup extensions',
            () => guards.judgeStartupExtensions({ ...common, headMs: head.session, baseMs: base.session, detail: detail() }),
          ]);
        }
      }
      for (const [guard, judge] of judgments) {
        try {
          const v = judge();
          verdicts.push({
            step: p.step,
            guard,
            pass: v.pass,
            headMs: v.headMs,
            baseMs: v.baseMs,
            ratio: Math.round(v.ratio * 1000) / 1000,
            finding:
              v.finding ??
              `${LoadGuards.describeComparison({ guard, headMs: v.headMs, baseMs: v.baseMs, detail: v.detail })} (ratio ${v.ratio.toFixed(3)}, allowed ${v.allowed}ms)`,
          });
        } catch (error) {
          verdicts.push({
            step: p.step,
            guard,
            pass: false,
            finding: `${guard}: ${error instanceof Error ? error.message : String(error)} (step ${p.step})`,
          });
        }
      }
    }
    return verdicts;
  }

  /**
   * Builds the StepRunner descriptor for a planned step on a tree. The
   * command is the playwright invocation of the step's spec
   * (`e2e/load-matrix.spec.ts`, or `e2e/load-time.spec.ts` for MFE
   * load-to-mount); the cell is selected by env vars (E2E_PROTOCOL,
   * E2E_PROFILE, E2E_COMPRESSION, E2E_CACHE_STATE, E2E_SESSION,
   * LOAD_GATE_RUNS), the tree to serve by E2E_SERVE_ROOT, and where the
   * measurements land by E2E_RESULTS_DIR.
   *
   * @param {PlannedStep} p
   * @param {number} n
   * @param {Tree} tree
   * @returns {{ step: string; command: string[]; cwd: string; env: Record<string, string> }}
   * @private
   */
  #stepFor(p, n, tree) {
    const { cell } = p;
    const spec = p.kind === 'mfe-load-to-mount' ? 'e2e/load-time.spec.ts' : 'e2e/load-matrix.spec.ts';
    return {
      step: `${tree.label}-${p.step}`,
      command: ['node', 'node_modules/.bin/playwright', 'test', spec, '--reporter=list'],
      cwd: this.#repoRoot,
      env: {
        E2E_PROTOCOL: cell.protocol === 'h2' ? 'h2' : '',
        E2E_PROFILE: cell.profile,
        E2E_COMPRESSION: cell.compression,
        E2E_CACHE_STATE: cell.cacheState,
        E2E_SESSION: cell.session,
        LOAD_GATE_RUNS: String(n),
        E2E_SERVE_ROOT: tree.root,
        E2E_RESULTS_DIR: this.#treeResultsDir(tree.label),
      },
    };
  }

  /**
   * @param {Cell} cell
   * @returns {string}
   * @private
   */
  #stepName(cell) {
    return [cell.protocol, cell.profile, cell.compression, cell.cacheState, cell.session].join('-');
  }

  /**
   * The guards a gate-cells run judges, one line per planned step. A cell
   * measured on HTTP/2 + gzip, Fast 4G is judged on boot and session, and the
   * parallel-startup cell also on shell + startup extensions.
   *
   * @param {PlannedStep[]} planned
   * @returns {string[]}
   * @private
   */
  #guardPlan(planned) {
    const lines = [];
    for (const { cell: c, kind } of planned) {
      if (kind === 'mfe-load-to-mount') {
        lines.push(`- fast-4g HTTP/1.1 cold: MFE load-to-mount (boot + first screen)`);
      } else if (c.protocol === 'http1') {
        lines.push(`- ${c.profile} HTTP/1.1 cold: shell boot`);
      } else if (c.protocol === 'h2' && c.profile === 'fast-4g' && c.compression === 'gzip' && c.cacheState === 'cold') {
        const guards = ['shell boot', `session ${c.session}`];
        if (c.session === 'shell+5-parallel-startup') {
          guards[1] = `session ${c.session} (startup entries of already loaded packages; the full step when none is guarded)`;
          guards.push('shell + startup extensions (same entries)');
        }
        lines.push(`- fast-4g HTTP/2 gzip cold ${c.session}: ${guards.join(', ')}`);
      }
    }
    return lines;
  }

  /**
   * @param {Cell[]} cells
   * @param {PlannedStep[]} planned
   * @param {number} n
   * @param {StepResult[]} steps
   * @param {'pass' | 'fail' | 'dry-run'} status
   * @param {Array<{ step: string, pass: boolean, finding: string }>} verdicts
   * @param {{ compared: boolean, reportOnly: boolean, dryRun: boolean }} context
   * @returns {string}
   * @private
   */
  #markdownSummary(cells, planned, n, steps, status, verdicts, { compared, reportOnly, dryRun }) {
    const lines = [
      `# Load matrix — ${this.#mode}`,
      '',
      `Status: ${status}`,
      `Runs per cell: ${n}`,
      `Cells: ${cells.length}`,
      `Planned steps: ${planned.length}`,
      `Steps: ${steps.length} (passed ${steps.filter((s) => s.exitCode === 0).length}, failed ${steps.length - steps.filter((s) => s.exitCode === 0).length})`,
    ];
    if (this.#mode === 'gate-cells' && !dryRun) {
      lines.push(
        compared
          ? `Comparison: head against the merge base${reportOnly ? ' (report only: verdicts never fail the run)' : ''}`
          : 'Comparison: none — the merge base tree was not measured (report only); head alone is reported',
      );
    }
    lines.push('', '## Planned steps', '', '| protocol | profile | compression | cache | session |', '|---|---|---|---|---|');
    for (const p of planned) {
      const c = p.cell;
      lines.push(`| ${c.protocol} | ${c.profile} | ${c.compression} | ${c.cacheState} | ${c.session} |`);
    }
    if (this.#mode === 'gate-cells') {
      lines.push('');
      lines.push('## Guards judged against the merge base');
      lines.push('');
      lines.push(...this.#guardPlan(planned));
    }
    if (steps.length > 0) {
      lines.push('');
      lines.push('## Steps');
      lines.push('');
      lines.push('| step | tree | exitCode | durationMs | log |');
      lines.push('|---|---|---|---|---|');
      for (const s of steps) {
        lines.push(`| ${s.step} | ${s.tree} | ${s.exitCode} | ${s.durationMs} | ${s.log} |`);
      }
    }
    if (verdicts.length > 0) {
      lines.push('');
      lines.push('## Load guards (head vs merge base)');
      lines.push('');
      for (const v of verdicts) {
        const mark = v.pass ? 'PASS' : reportOnly ? 'EXCEEDS (report only)' : 'FAIL';
        lines.push(`- ${mark} ${v.step}: ${v.finding}`);
      }
    }
    lines.push('');
    lines.push('## Shared constants');
    lines.push('```json');
    lines.push(JSON.stringify(SHARED_CONSTANTS, null, 2));
    lines.push('```');
    return lines.join('\n');
  }

  /** @returns {string} ISO timestamp safe for a filename. */
  #iso() {
    return this.#now().toISOString().replace(/[:.]/g, '-');
  }
}
