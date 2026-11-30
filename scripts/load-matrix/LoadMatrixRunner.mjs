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
 * startup, plus the HTTP/1.1 office-LAN and Fast 4G boot cells,
 * reported every run against the stored baseline. Full matrix (once
 * per phase close) = compression × protocol × network × cache state ×
 * session.
 *
 * Each cell is run as its own bounded command via the shared
 * `StepRunner` (one process, stdin closed, output to a log under
 * `e2e/results/logs/`, own 15-minute timeout enforced by the
 * StepRunner, kill on timeout, mark failed, never retry).
 *
 * Gate cells are judged against stored baselines at the noise margin
 * (`cpt-frontx-workspace-templates-constraint-stored-baseline-gates`):
 * HTTP/1.1 boot against `http1-boot-baseline.json`; HTTP/2 shell boot,
 * shell + startup extensions and the three sessions against
 * `h2-baseline.json`. The HTTP/2 baseline is loaded before any step runs,
 * and a missing file or a placeholder value fails the run closed.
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

import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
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
  HTTP1_BOOT_BASELINE,
  NOISE_MARGIN,
} from './MatrixProfiles.mjs';
import { LoadGuards } from './LoadGuards.mjs';
import { StoredBaselines } from './StoredBaselines.mjs';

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
 * @property {string} [skipReason]
 */

/**
 * @typedef {Object} StepResult
 * @property {string} step
 * @property {string} command
 * @property {number | null} exitCode
 * @property {number} durationMs
 * @property {string} log
 * @property {string} [reason]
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
  /** @type {() => import('./StoredBaselines.mjs').H2Baseline} */
  #loadH2Baseline;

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
   * @param {() => import('./StoredBaselines.mjs').H2Baseline} [opts.loadH2Baseline] reads the stored HTTP/2 baseline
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
    loadH2Baseline = () => StoredBaselines.readH2(),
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
    this.#loadH2Baseline = loadH2Baseline;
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
   * HTTP/1.1 office-LAN and Fast 4G boot cells (judged against the stored
   * baseline).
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
      // HTTP/1.1 office-LAN boot: judged against the stored baseline
      cells.push({
        protocol: 'http1',
        profile: 'office-lan',
        compression: 'none',
        cacheState: 'cold',
        session: 'shell+1',
      });
      // HTTP/1.1 Fast 4G boot: judged against the stored baseline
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
    return cells.map((cell) => ({ cell, step: this.#stepName(cell) }));
  }

  /**
   * Runs the matrix. Invokes the playwright spec once per planned
   * step as its own bounded StepRunner step (one cell/session kind
   * per step, 15-minute hard timeout per step, never retried). Writes
   * the JSON result of one record per step under
   * `e2e/results/<prefix>-<ISO>.json` and a markdown summary.
   *
   * A gate-cells run loads the stored HTTP/2 baseline before any step
   * runs: a missing file or a placeholder value throws, so the guards
   * fail closed. A dry-run reads no baseline.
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
   * `"no steps executed"`. The matrix is a local report, not a CI gate.
   *
   * @param {Object} [opts]
   * @param {number} [opts.runs] override LOAD_GATE_RUNS (CLI `--runs`)
   * @param {number} [opts.envRuns] LOAD_GATE_RUNS env var (resolved by the CLI script)
   * @param {boolean} [opts.dryRun] list cells without invoking playwright
   * @returns {Promise<{ results: Cell[]; markdown: string; json: object; jsonPath: string | null; status: 'pass' | 'fail' | 'dry-run' }>}
   */
  async run({ runs, envRuns, dryRun = false } = {}) {
    const cells = this.cells();
    const defaultRuns = this.#mode === 'gate-cells' ? LOAD_GATE_RUNS : LOAD_GATE_RUNS_FULL_MATRIX;
    const n = LoadMatrixRunner.resolveRuns({ cliRuns: runs, envRuns, defaultRuns });
    // Fail closed before spending the measurement time.
    const h2Baseline = !dryRun && this.#mode === 'gate-cells' ? this.#loadH2Baseline() : undefined;
    this.#mkdirFn(this.#resultsDir);
    const planned = this.#plannedSteps(cells);
    /** @type {StepResult[]} */
    const steps = [];
    if (!dryRun) {
      for (const p of planned) {
        // Each planned step is its own bounded command — one
        // StepRunner step per cell/session kind. The StepRunner
        // enforces the 15-minute cap, kills on timeout, marks the step
        // failed, and never retries.
        const result = await this.#stepRunner.run(this.#stepFor(p.cell, n));
        steps.push(result);
      }
    }
    // A result with zero executed steps is never "pass" — it is
    // "fail" with reason "no steps executed". A dry-run writes NO
    // result JSON (only the markdown plan); the in-memory status is
    // "dry-run" so callers can distinguish a planned-only run from a
    // real one, and the CLI scripts exit 0 for a dry-run.
    const verdicts = dryRun ? [] : this.#http1BootVerdicts(planned);
    const h2Verdicts = h2Baseline === undefined ? [] : this.#h2GuardVerdicts(planned, h2Baseline);
    /** @type {'pass' | 'fail' | 'dry-run'} */
    let status;
    /** @type {string | undefined} */
    let reason;
    if (dryRun) {
      status = 'dry-run';
    } else if (steps.length === 0) {
      status = 'fail';
      reason = 'no steps executed';
    } else if (
      !(steps.every((r) => r.exitCode === 0) && verdicts.every((v) => v.pass) && h2Verdicts.every((v) => v.pass))
    ) {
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
      http1BootVerdicts: verdicts,
      h2GuardVerdicts: h2Verdicts,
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
    const markdown = this.#markdownSummary(cells, planned, n, steps, status, dryRun, verdicts, h2Verdicts);
    this.#writeFile(path.join(this.#resultsDir, `${this.#mode}-summary.md`), markdown);
    return { results: cells, markdown, json, jsonPath, status };
  }

  /**
   * The medians a cell's measurements file records: shell boot and the
   * session (boot plus the session's extension loads). `undefined` when the
   * file cannot be read or carries no usable numbers.
   *
   * @param {string} step
   * @returns {{ boot: number, session: number } | undefined}
   * @private
   */
  #measured(step) {
    try {
      const m = JSON.parse(this.#readFile(path.join(this.#resultsDir, `${step}-measurements.json`)));
      const boot = Number(m.medianBoot);
      const loads = Array.isArray(m.sessionMedians) ? m.sessionMedians.map(Number) : [];
      if (!Number.isFinite(boot) || loads.length === 0 || !loads.every(Number.isFinite)) return undefined;
      return { boot, session: boot + loads.reduce((a, b) => a + b, 0) };
    } catch {
      return undefined;
    }
  }

  /**
   * The verdict of every HTTP/1.1 boot cell (office-LAN and Fast 4G, cold)
   * against the stored baseline: a regression beyond the noise margin fails
   * the run. A cell whose measurement cannot be read is a failed verdict.
   *
   * @param {PlannedStep[]} planned
   * @returns {Array<{ step: string, pass: boolean, finding: string, newMs?: number, baselineMs: number }>}
   * @private
   */
  #http1BootVerdicts(planned) {
    const guards = LoadMatrixRunner.#guards();
    const verdicts = [];
    for (const p of planned) {
      const { cell } = p;
      const baselineMs = HTTP1_BOOT_BASELINE[cell.profile];
      if (cell.protocol !== 'http1' || cell.cacheState !== 'cold' || baselineMs === undefined) continue;
      let newMs;
      try {
        const measured = JSON.parse(this.#readFile(path.join(this.#resultsDir, `${p.step}-measurements.json`)));
        newMs = Number(measured.medianBoot);
      } catch {
        newMs = Number.NaN;
      }
      if (!Number.isFinite(newMs)) {
        verdicts.push({ step: p.step, pass: false, baselineMs, finding: `HTTP/1.1 ${cell.profile} shell boot: no readable measurement for ${p.step}` });
        continue;
      }
      const verdict = guards.judgeHttp1Boot({ profile: cell.profile, newMs, baselineMs });
      verdicts.push({ step: p.step, pass: verdict.pass, newMs, baselineMs, finding: verdict.finding });
    }
    return verdicts;
  }

  /** @returns {LoadGuards} the guards at the noise margin. */
  static #guards() {
    return new LoadGuards({ noiseMargin: NOISE_MARGIN });
  }

  /**
   * The verdicts of the guards judged against the stored HTTP/2 baseline,
   * on the HTTP/2 + gzip, Fast 4G + 4x CPU, cold cells: the shell boot, the
   * session (boot plus the session's extension loads), and, on the
   * parallel-startup cell, shell + startup extensions (navigation until the
   * five startup extensions have loaded). A cell whose measurement cannot be
   * read is a failed verdict.
   *
   * @param {PlannedStep[]} planned
   * @param {import('./StoredBaselines.mjs').H2Baseline} baseline
   * @returns {Array<{ step: string, guard: string, pass: boolean, finding: string, newMs?: number, baselineMs?: number }>}
   * @private
   */
  #h2GuardVerdicts(planned, baseline) {
    const guards = LoadMatrixRunner.#guards();
    const verdicts = [];
    for (const p of planned) {
      const { cell } = p;
      if (
        cell.protocol !== 'h2' ||
        cell.profile !== 'fast-4g' ||
        cell.compression !== 'gzip' ||
        cell.cacheState !== 'cold'
      ) {
        continue;
      }
      const startup = cell.session === 'shell+5-parallel-startup';
      const measured = this.#measured(p.step);
      if (measured === undefined) {
        for (const guard of ['shell boot', `session ${cell.session}`, ...(startup ? ['shell + startup extensions'] : [])]) {
          verdicts.push({ step: p.step, guard, pass: false, finding: `${guard}: no readable measurement for ${p.step}` });
        }
        continue;
      }
      const common = { profile: cell.profile, protocol: cell.protocol, compression: cell.compression };
      for (const verdict of [
        guards.judgeBoot({ ...common, newMs: measured.boot, baselineMs: baseline.bootMs }),
        guards.judgeSession({
          ...common,
          sessionKind: cell.session,
          newMs: measured.session,
          baselineMs: baseline.sessionMs[cell.session],
        }),
        ...(startup
          ? [guards.judgeStartupExtensions({ ...common, newMs: measured.session, baselineMs: baseline.startupExtensionsMs })]
          : []),
      ]) {
        verdicts.push({
          step: p.step,
          guard: verdict.guard,
          pass: verdict.pass,
          newMs: verdict.newMs,
          baselineMs: verdict.baselineMs,
          finding:
            verdict.finding ??
            `${verdict.guard}: ${verdict.newMs}ms vs stored baseline ${verdict.baselineMs}ms (allowed ${verdict.allowed}ms)`,
        });
      }
    }
    return verdicts;
  }

  /**
   * Builds the StepRunner descriptor for a cell. The command is the
   * playwright invocation of `e2e/load-matrix.spec.ts`; the cell is
   * selected by env vars (E2E_PROTOCOL, E2E_PROFILE, E2E_COMPRESSION,
   * E2E_CACHE_STATE, E2E_SESSION, LOAD_GATE_RUNS).
   *
   * @param {Cell} cell
   * @param {number} n
   * @returns {{ step: string; command: string[]; cwd: string; env: Record<string, string> }}
   * @private
   */
  #stepFor(cell, n) {
    return {
      step: this.#stepName(cell),
      command: ['node', 'node_modules/.bin/playwright', 'test', 'e2e/load-matrix.spec.ts', '--reporter=list'],
      cwd: this.#repoRoot,
      env: {
        E2E_PROTOCOL: cell.protocol === 'h2' ? 'h2' : '',
        E2E_PROFILE: cell.profile,
        E2E_COMPRESSION: cell.compression,
        E2E_CACHE_STATE: cell.cacheState,
        E2E_SESSION: cell.session,
        LOAD_GATE_RUNS: String(n),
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
   * The guards a gate-cells run judges, one line per cell. A cell measured
   * on HTTP/2 + gzip, Fast 4G is judged on boot and session, and the
   * parallel-startup cell also on shell + startup extensions.
   *
   * @param {Cell[]} cells
   * @returns {string[]}
   * @private
   */
  #guardPlan(cells) {
    const lines = [];
    for (const c of cells) {
      if (c.protocol === 'http1') {
        lines.push(`- ${c.profile} HTTP/1.1 cold: shell boot (http1-boot-baseline.json)`);
      } else if (c.protocol === 'h2' && c.profile === 'fast-4g' && c.compression === 'gzip' && c.cacheState === 'cold') {
        const guards = ['shell boot', `session ${c.session}`];
        if (c.session === 'shell+5-parallel-startup') guards.push('shell + startup extensions');
        lines.push(`- fast-4g HTTP/2 gzip cold ${c.session}: ${guards.join(', ')} (h2-baseline.json)`);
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
   * @param {boolean} dryRun
   * @param {Array<{ step: string, pass: boolean, finding: string }>} verdicts
   * @param {Array<{ step: string, pass: boolean, finding: string }>} h2Verdicts
   * @returns {string}
   * @private
   */
  #markdownSummary(cells, planned, n, steps, status, dryRun, verdicts, h2Verdicts) {
    const lines = [
      `# Load matrix — ${this.#mode}`,
      '',
      `Status: ${status}`,
      `Runs per cell: ${n}`,
      `Cells: ${cells.length}`,
      `Planned steps: ${planned.length}`,
      `Steps: ${steps.length} (passed ${steps.filter((s) => s.exitCode === 0).length}, failed ${steps.length - steps.filter((s) => s.exitCode === 0).length})`,
      '',
      '## Planned steps',
      '',
      '| protocol | profile | compression | cache | session |',
      '|---|---|---|---|---|',
    ];
    for (const p of planned) {
      const c = p.cell;
      lines.push(`| ${c.protocol} | ${c.profile} | ${c.compression} | ${c.cacheState} | ${c.session} |`);
    }
    if (this.#mode === 'gate-cells') {
      lines.push('');
      lines.push('## Guards judged against the stored baselines');
      lines.push('');
      lines.push(...this.#guardPlan(cells));
    }
    if (steps.length > 0) {
      lines.push('');
      lines.push('## Steps');
      lines.push('');
      lines.push('| step | exitCode | durationMs | log |');
      lines.push('|---|---|---|---|');
      for (const s of steps) {
        lines.push(`| ${s.step} | ${s.exitCode} | ${s.durationMs} | ${s.log} |`);
      }
    }
    if (verdicts.length > 0) {
      lines.push('');
      lines.push('## HTTP/1.1 boot (stored baseline)');
      lines.push('');
      for (const v of verdicts) lines.push(`- ${v.pass ? 'PASS' : 'FAIL'} ${v.step}: ${v.finding}`);
    }
    if (h2Verdicts.length > 0) {
      lines.push('');
      lines.push('## HTTP/2 guards (stored baseline)');
      lines.push('');
      for (const v of h2Verdicts) lines.push(`- ${v.pass ? 'PASS' : 'FAIL'} ${v.step}: ${v.finding}`);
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
