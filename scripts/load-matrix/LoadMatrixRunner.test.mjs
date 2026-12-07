import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LoadMatrixRunner } from './LoadMatrixRunner.mjs';

/** The two trees a gate-cells run measures: the merge base first, the tree under test second. */
const TREES = [
  { label: 'base', root: '/base' },
  { label: 'head', root: '/head' },
];

/**
 * The JSON result carries one record per step. `scripts/load-gate-cells.mjs` and
 * `scripts/load-full-matrix.mjs` must each emit `e2e/results/<name>-<ts>.json`
 * with `{status, steps: [{step, command, exitCode, durationMs, log}],
 * summary, ...}` and run each cell/session kind as its own bounded command
 * (the StepRunner enforces the 15-minute limit per step).
 */

/** A fake StepRunner that records every step descriptor and returns a
 * result shaped exactly like the real StepRunner ({step, command, exitCode,
 * durationMs, log}). `exitCodes` lets a test simulate failures/timeouts.
 * `calls()` returns the recorded step descriptors (a function so the
 * test reads as an action, not a property probe). A `null` entry in
 * `exitCodes` is preserved verbatim (the real StepRunner resolves
 * `exitCode: null` on timeout/hang); `??` would collapse it to 0, so
 * the lookup uses an explicit `undefined` check. */
function fakeStepRunner({ exitCodes = [] } = {}) {
  /** @type {any[]} */
  const recorded = [];
  let i = 0;
  const run = async (desc) => {
    recorded.push(desc);
    const exitCode = i < exitCodes.length ? exitCodes[i++] : 0;
    return {
      step: desc.step,
      command: desc.command.join(' '),
      exitCode,
      durationMs: 100,
      log: path.join('/tmp/fake-logs', `${desc.step}.log`),
    };
  };
  const calls = () => recorded;
  return { run, calls };
}

function makeTmpResultsDir() {
  return mkdtempSync(path.join(tmpdir(), 'load-matrix-runner-'));
}

describe('LoadMatrixRunner — JSON step records', () => {
  it('throws when stepRunner is missing (bounded steps via StepRunner are required)', () => {
    expect(() => new LoadMatrixRunner({ mode: 'gate-cells' })).toThrow(/stepRunner is required/);
  });

  it('throws on an unknown mode', () => {
    const sr = fakeStepRunner();
    expect(() => new LoadMatrixRunner({ mode: 'bogus', stepRunner: sr })).toThrow(/unknown mode/);
  });

  it('gate-cells cells(): HTTP/2+gzip Fast 4G cold for shell+1, shell+5-sequential AND shell+5-parallel-startup; HTTP/1.1 office-LAN + Fast 4G guards; no grouping variants (the chunk-grouping option is removed)', () => {
    const sr = fakeStepRunner();
    const r = new LoadMatrixRunner({ mode: 'gate-cells', stepRunner: sr });
    const cells = r.cells();
    // HTTP/2 + gzip + Fast 4G + cold cells (shell+1, shell+5-sequential,
    // shell+5-parallel-startup — the parallel-startup case is part of the group)
    const h2gzip = cells.filter((c) => c.protocol === 'h2' && c.compression === 'gzip' && c.profile === 'fast-4g' && c.cacheState === 'cold');
    expect(h2gzip.map((c) => c.session).sort()).toEqual(['shell+1', 'shell+5-parallel-startup', 'shell+5-sequential']);
    // HTTP/1.1 office-LAN guard
    const http1OfficeLan = cells.find((c) => c.protocol === 'http1' && c.profile === 'office-lan' && c.cacheState === 'cold');
    expect(http1OfficeLan).toBeDefined();
    // HTTP/1.1 Fast 4G reported cell (not a gate)
    const http1Fast4g = cells.find((c) => c.protocol === 'http1' && c.profile === 'fast-4g' && c.cacheState === 'cold');
    expect(http1Fast4g).toBeDefined();
    expect(cells).toHaveLength(5);
    expect(cells.every((c) => !('groupingBytes' in c))).toBe(true);
  });

  it('full-matrix cells(): the full cross product (compression × protocol × profile × cacheState × session)', () => {
    const sr = fakeStepRunner();
    const r = new LoadMatrixRunner({ mode: 'full-matrix', stepRunner: sr });
    const cells = r.cells();
    // 3 compressions × 2 protocols × 2 profiles × 3 cache states × 3 sessions = 108 cells
    expect(cells).toHaveLength(3 * 2 * 2 * 3 * 3);
  });

  it('run({dryRun: true}) does NOT invoke the StepRunner and writes NO result JSON (a dry-run prints the plan only); the in-memory json carries status="dry-run", steps=[], cells, plus a markdown summary', async () => {
    const resultsDir = makeTmpResultsDir();
    try {
      const sr = fakeStepRunner();
      const writeFile = vi.fn();
      const mkdirFn = vi.fn();
      const fixedDate = new Date('2026-11-12T05:00:00.000Z');
      const r = new LoadMatrixRunner({
        mode: 'gate-cells',
        stepRunner: sr,
        resultsDir,
        repoRoot: '/repo',
        now: () => fixedDate,
        writeFile,
        mkdirFn,
      });
      const out = await r.run({ dryRun: true });
      // StepRunner was never called.
      expect(sr.calls()).toHaveLength(0);
      // mkdir + 1 write: the markdown summary ONLY (a dry-run
      // writes NO result JSON — a pass-shaped file with zero steps is
      // the false-positive that bit `--dry-run`).
      expect(mkdirFn).toHaveBeenCalledWith(resultsDir);
      expect(writeFile).toHaveBeenCalledTimes(1);
      // No JSON file was written under the result prefix.
      const jsonPath = path.join(resultsDir, 'load-gate-cells-2026-11-12T05-00-00-000Z.json');
      const jsonArg = writeFile.mock.calls.find((c) => c[0] === jsonPath);
      expect(jsonArg).toBeUndefined();
      // The in-memory json carries the plan with a dry-run status
      // (callers and tests read it without a file).
      expect(out.json.status).toBe('dry-run');
      expect(out.json.steps).toEqual([]);
      expect(out.json.summary.cells).toBeGreaterThan(0);
      expect(out.json.summary.total).toBe(0);
      expect(out.json.summary.passed).toBe(0);
      expect(out.json.summary.failed).toBe(0);
      expect(out.json.mode).toBe('gate-cells');
      expect(out.json.sharedConstants).toBeDefined();
      expect(out.json.sharedConstants.NOISE_MARGIN).toBe(0.15);
      // The cells array is recorded for downstream readers.
      expect(Array.isArray(out.json.cells)).toBe(true);
      expect(out.json.cells.length).toBe(out.results.length);
      // No jsonPath is returned for a dry-run (no file written).
      expect(out.jsonPath).toBeNull();
      // A markdown summary is still written.
      const mdArg = writeFile.mock.calls.find((c) => c[0] === path.join(resultsDir, 'gate-cells-summary.md'));
      expect(mdArg).toBeDefined();
      expect(mdArg[1]).toMatch(/Load matrix — gate-cells/);
      expect(mdArg[1]).toMatch(/Status: dry-run/);
    } finally {
      rmSync(resultsDir, { recursive: true, force: true });
    }
  });

  it('run() invokes the StepRunner once per planned step and tree as a bounded step, base first and head second, and the JSON status reflects the exit codes', async () => {
    const resultsDir = makeTmpResultsDir();
    try {
      // All steps exit 0.
      const sr = fakeStepRunner({ exitCodes: [] });
      const writeFile = vi.fn();
      const fixedDate = new Date('2026-11-12T05:01:00.000Z');
      const r = new LoadMatrixRunner({
        mode: 'gate-cells',
        stepRunner: sr,
        resultsDir,
        repoRoot: '/repo',
        now: () => fixedDate,
        writeFile,
        readFile: () =>
          JSON.stringify({
            medianBoot: 100,
            sessionMedians: [100],
            medianMfe: 100,
            startupSummary: {
              totalEntries: 2,
              guardedEntries: 1,
              firstLoadEntries: 1,
              guardedEntryIds: ['x.a'],
              fallbackToFullStep: false,
              medianGuardedStepMs: 100,
              medianFullStepMs: 150,
            },
          }),
      });
      const out = await r.run({ trees: TREES });
      const cells = r.cells();
      const perTree = cells.length + 1; // the cells plus the MFE load-to-mount step
      expect(sr.calls()).toHaveLength(2 * perTree);
      // Every step descriptor carries a step name, a command array, a cwd, and env vars for the cell and the tree.
      for (let i = 0; i < cells.length; i++) {
        for (const [offset, tree] of [[0, 'base'], [perTree, 'head']]) {
          const desc = sr.calls()[offset + i];
          expect(desc.step).toMatch(new RegExp(`^${tree}-`));
          expect(Array.isArray(desc.command)).toBe(true);
          expect(desc.cwd).toBe('/repo');
          expect(desc.env.E2E_SESSION).toBe(cells[i].session);
          expect(desc.env.E2E_PROTOCOL).toBe(cells[i].protocol === 'h2' ? 'h2' : '');
          expect(desc.env.LOAD_GATE_RUNS).toBe(String(30));
          expect(desc.env.E2E_SERVE_ROOT).toBe(`/${tree}`);
          expect(desc.env.E2E_RESULTS_DIR).toBe(path.join(resultsDir, tree));
        }
      }
      // Every exit code is 0 and every guard passes: both trees measure alike.
      const jsonPath = path.join(resultsDir, 'load-gate-cells-2026-11-12T05-01-00-000Z.json');
      const jsonArg = writeFile.mock.calls.find((c) => c[0] === jsonPath);
      const json = JSON.parse(jsonArg[1]);
      expect(json.status).toBe('pass');
      expect(json.reason).toBeUndefined();
      expect(json.comparison).toBe('head-vs-merge-base');
      expect(json.steps).toHaveLength(2 * perTree);
      // Each step's JSON shape is {step, command, exitCode, durationMs, log, tree}.
      const keys = Object.keys(json.steps[0]).sort();
      expect(keys).toEqual(['command', 'durationMs', 'exitCode', 'log', 'step', 'tree']);
      expect(json.summary.total).toBe(2 * perTree);
      expect(json.summary.passed).toBe(2 * perTree);
      expect(json.summary.failed).toBe(0);
      expect(out.status).toBe('pass');
      expect(out.jsonPath).toBe(jsonPath);
    } finally {
      rmSync(resultsDir, { recursive: true, force: true });
    }
  });

  it('run() reports status="fail" when any step exits non-zero or is killed (exitCode null) — never relaunches in a loop', async () => {
    const resultsDir = makeTmpResultsDir();
    try {
      const cellsCount = 2 * (new LoadMatrixRunner({ mode: 'gate-cells', stepRunner: fakeStepRunner() }).cells().length + 1);
      // First cell exits 1; second cell is killed (exitCode null); rest exit 0.
      const exitCodes = [1, null, ...Array(cellsCount - 2).fill(0)];
      const sr = fakeStepRunner({ exitCodes });
      const writeFile = vi.fn();
      const r = new LoadMatrixRunner({
        mode: 'gate-cells',
        stepRunner: sr,
        resultsDir,
        repoRoot: '/repo',
        now: () => new Date('2026-11-12T05:02:00.000Z'),
        writeFile,
      });
      const out = await r.run({ trees: TREES, reportOnly: true });
      expect(sr.calls()).toHaveLength(cellsCount); // no retries
      expect(out.status).toBe('fail');
      expect(out.json.summary.passed).toBe(cellsCount - 2);
      expect(out.json.summary.failed).toBe(2);
    } finally {
      rmSync(resultsDir, { recursive: true, force: true });
    }
  });

  it('serves the tree of each step: every step env names the tree root and its own results directory, and none carries a variant', async () => {
    const resultsDir = makeTmpResultsDir();
    try {
      const sr = fakeStepRunner();
      const r = new LoadMatrixRunner({
        mode: 'gate-cells',
        stepRunner: sr,
        resultsDir,
        repoRoot: '/repo',
        now: () => new Date('2026-11-12T05:03:00.000Z'),
        writeFile: vi.fn(),
        readFile: () =>
          JSON.stringify({
            medianBoot: 100,
            sessionMedians: [100],
            medianMfe: 100,
            startupSummary: {
              totalEntries: 2,
              guardedEntries: 1,
              firstLoadEntries: 1,
              guardedEntryIds: ['x.a'],
              fallbackToFullStep: false,
              medianGuardedStepMs: 100,
              medianFullStepMs: 150,
            },
          }),
      });
      await r.run({ trees: TREES });
      for (const desc of sr.calls()) {
        expect(Object.keys(desc.env).some((k) => /VARIANT/.test(k))).toBe(false);
        const tree = desc.step.startsWith('base-') ? 'base' : 'head';
        expect(desc.env.E2E_SERVE_ROOT).toBe(`/${tree}`);
      }
      expect(r.cells().every((c) => !('variant' in c))).toBe(true);
    } finally {
      rmSync(resultsDir, { recursive: true, force: true });
    }
  });

  it('each step command is the playwright invocation of its spec: load-matrix for a cell, load-time for MFE load-to-mount (one per bounded command)', async () => {
    const resultsDir = makeTmpResultsDir();
    try {
      const sr = fakeStepRunner();
      const writeFile = vi.fn();
      const r = new LoadMatrixRunner({
        mode: 'gate-cells',
        stepRunner: sr,
        resultsDir,
        repoRoot: '/repo',
        now: () => new Date('2026-11-12T05:04:00.000Z'),
        writeFile,
      });
      await r.run({ trees: TREES });
      for (const desc of sr.calls()) {
        expect(desc.command[0]).toBe('node');
        const mfe = desc.step.endsWith('-mfe-load-to-mount');
        expect(desc.command.slice(1)).toEqual([
          'node_modules/.bin/playwright',
          'test',
          mfe ? 'e2e/load-time.spec.ts' : 'e2e/load-matrix.spec.ts',
          '--reporter=list',
        ]);
      }
    } finally {
      rmSync(resultsDir, { recursive: true, force: true });
    }
  });

  it('full-matrix writes its JSON to load-full-matrix-<ISO>.json with the same step record format', async () => {
    const resultsDir = makeTmpResultsDir();
    try {
      const sr = fakeStepRunner();
      const writeFile = vi.fn();
      const fixedDate = new Date('2026-11-12T05:05:00.000Z');
      const r = new LoadMatrixRunner({
        mode: 'full-matrix',
        stepRunner: sr,
        resultsDir,
        repoRoot: '/repo',
        now: () => fixedDate,
        writeFile,
      });
      await r.run({ runs: 10 });
      const jsonPath = path.join(resultsDir, 'load-full-matrix-2026-11-12T05-05-00-000Z.json');
      const jsonArg = writeFile.mock.calls.find((c) => c[0] === jsonPath);
      expect(jsonArg).toBeDefined();
      const json = JSON.parse(jsonArg[1]);
      expect(json.mode).toBe('full-matrix');
      expect(json.summary.runsPerCell).toBe(10);
      // The full matrix uses 10 runs per cell by default.
      for (const desc of sr.calls()) {
        expect(desc.env.LOAD_GATE_RUNS).toBe('10');
      }
    } finally {
      rmSync(resultsDir, { recursive: true, force: true });
    }
  });

  it('runs the matrix one step at a time (sequential, no parallel cell spawns) — cells run in their declared order', async () => {
    const resultsDir = makeTmpResultsDir();
    try {
      const sr = fakeStepRunner();
      const writeFile = vi.fn();
      const r = new LoadMatrixRunner({
        mode: 'gate-cells',
        stepRunner: sr,
        resultsDir,
        repoRoot: '/repo',
        now: () => new Date('2026-11-12T05:06:00.000Z'),
        writeFile,
      });
      await r.run({ trees: TREES });
      const names = r.cells().map((c) => [c.protocol, c.profile, c.compression, c.cacheState, c.session].join('-'));
      const perTree = [...names, 'http1-fast-4g-mfe-load-to-mount'];
      // The merge base is measured first, the tree under test second, each in the declared cell order.
      expect(sr.calls().map((c) => c.step)).toEqual([
        ...perTree.map((n) => `base-${n}`),
        ...perTree.map((n) => `head-${n}`),
      ]);
    } finally {
      rmSync(resultsDir, { recursive: true, force: true });
    }
  });
});

describe('LoadMatrixRunner — --runs precedence (--runs > LOAD_GATE_RUNS env > default)', () => {
  it('resolveRuns: --runs wins over LOAD_GATE_RUNS env and default', () => {
    expect(LoadMatrixRunner.resolveRuns({ cliRuns: 5, envRuns: 10, defaultRuns: 30 })).toBe(5);
  });
  it('resolveRuns: LOAD_GATE_RUNS env wins over default when --runs is absent', () => {
    expect(LoadMatrixRunner.resolveRuns({ cliRuns: undefined, envRuns: 10, defaultRuns: 30 })).toBe(10);
  });
  it('resolveRuns: default wins when both --runs and env are absent', () => {
    expect(LoadMatrixRunner.resolveRuns({ cliRuns: undefined, envRuns: undefined, defaultRuns: 30 })).toBe(30);
  });
  it('resolveRuns: a non-finite or non-positive cliRuns falls through (the parsing produced NaN for a missing arg)', () => {
    expect(LoadMatrixRunner.resolveRuns({ cliRuns: Number.NaN, envRuns: 10, defaultRuns: 30 })).toBe(10);
    expect(LoadMatrixRunner.resolveRuns({ cliRuns: 0, envRuns: 10, defaultRuns: 30 })).toBe(10);
    expect(LoadMatrixRunner.resolveRuns({ cliRuns: -3, envRuns: 10, defaultRuns: 30 })).toBe(10);
  });
  it('resolveRuns: a non-finite envRuns falls through to default', () => {
    expect(LoadMatrixRunner.resolveRuns({ cliRuns: undefined, envRuns: Number.NaN, defaultRuns: 30 })).toBe(30);
  });
  it('run() honours envRuns (LOAD_GATE_RUNS env) when --runs is not passed', async () => {
    const resultsDir = makeTmpResultsDir();
    try {
      const sr = fakeStepRunner();
      const writeFile = vi.fn();
      const r = new LoadMatrixRunner({
        mode: 'gate-cells',
        stepRunner: sr,
        resultsDir,
        repoRoot: '/repo',
        now: () => new Date('2026-11-12T05:07:00.000Z'),
        writeFile,
      });
      await r.run({ envRuns: 7, trees: TREES });
      for (const desc of sr.calls()) {
        expect(desc.env.LOAD_GATE_RUNS).toBe('7');
      }
    } finally {
      rmSync(resultsDir, { recursive: true, force: true });
    }
  });
  it('run() honours runs (CLI --runs) over envRuns', async () => {
    const resultsDir = makeTmpResultsDir();
    try {
      const sr = fakeStepRunner();
      const writeFile = vi.fn();
      const r = new LoadMatrixRunner({
        mode: 'gate-cells',
        stepRunner: sr,
        resultsDir,
        repoRoot: '/repo',
        now: () => new Date('2026-11-12T05:08:00.000Z'),
        writeFile,
      });
      await r.run({ runs: 4, envRuns: 7, trees: TREES });
      for (const desc of sr.calls()) {
        expect(desc.env.LOAD_GATE_RUNS).toBe('4');
      }
    } finally {
      rmSync(resultsDir, { recursive: true, force: true });
    }
  });
});

describe('LoadMatrixRunner — the chunk-grouping option is removed (no grouping env, label or cell variant)', () => {
  it('no step env carries a grouping variable and no step name carries a grouping suffix', async () => {
    const resultsDir = makeTmpResultsDir();
    try {
      const sr = fakeStepRunner();
      const writeFile = vi.fn();
      const r = new LoadMatrixRunner({
        mode: 'gate-cells',
        stepRunner: sr,
        resultsDir,
        repoRoot: '/repo',
        now: () => new Date('2026-11-12T05:09:00.000Z'),
        writeFile,
      });
      await r.run({ trees: TREES });
      for (const desc of sr.calls()) {
        expect(Object.keys(desc.env).some((k) => /GROUPING/.test(k))).toBe(false);
        expect(desc.step).not.toMatch(/group\d+/);
      }
    } finally {
      rmSync(resultsDir, { recursive: true, force: true });
    }
  });
});

describe('LoadMatrixRunner — dry-run planned list', () => {
  it('run({dryRun: true}) plans one step per cell plus the MFE step, names the guards judged, and needs no built tree', async () => {
    const resultsDir = makeTmpResultsDir();
    try {
      const sr = fakeStepRunner();
      const writeFile = vi.fn();
      const r = new LoadMatrixRunner({
        mode: 'gate-cells',
        stepRunner: sr,
        resultsDir,
        repoRoot: '/repo',
        now: () => new Date('2026-11-12T05:12:00.000Z'),
        writeFile,
      });
      const out = await r.run({ dryRun: true });
      expect(sr.calls()).toHaveLength(0);
      const cells = r.cells();
      expect(out.json.plannedSteps).toHaveLength(cells.length + 1);
      expect(out.json.plannedSteps.every((p) => !('variant' in p))).toBe(true);
      const mdArg = writeFile.mock.calls.find((c) => c[0] === path.join(resultsDir, 'gate-cells-summary.md'));
      expect(mdArg[1]).toMatch(/Planned steps: 6/);
      expect(mdArg[1]).toMatch(/shell\+5-parallel-startup/);
      expect(mdArg[1]).toMatch(/## Guards judged against the merge base/);
      expect(mdArg[1]).toMatch(/shell \+ startup extensions/);
      expect(mdArg[1]).toMatch(/MFE load-to-mount/);
      expect(mdArg[1]).toMatch(/- fast-4g HTTP\/1\.1 cold: MFE load-to-mount \(boot \+ first screen\)/);
      expect(mdArg[1]).toMatch(
        /- fast-4g HTTP\/2 gzip cold shell\+5-parallel-startup: shell boot, session shell\+5-parallel-startup \(startup entries of already loaded packages; the full step when none is guarded\), shell \+ startup extensions \(same entries\)/,
      );
      expect(mdArg[1]).not.toMatch(/variant|stored/i);
    } finally {
      rmSync(resultsDir, { recursive: true, force: true });
    }
  });

  it('run({dryRun: true, runs: 10}) honours --runs — the markdown reports "Runs per cell: 10", not the default 30', async () => {
    const resultsDir = makeTmpResultsDir();
    try {
      const sr = fakeStepRunner();
      const writeFile = vi.fn();
      const r = new LoadMatrixRunner({
        mode: 'gate-cells',
        stepRunner: sr,
        resultsDir,
        repoRoot: '/repo',
        now: () => new Date('2026-11-12T05:14:00.000Z'),
        writeFile,
      });
      const out = await r.run({ dryRun: true, runs: 10 });
      expect(out.json.summary.runsPerCell).toBe(10);
      const mdArg = writeFile.mock.calls.find((c) => c[0] === path.join(resultsDir, 'gate-cells-summary.md'));
      expect(mdArg[1]).toMatch(/Runs per cell: 10/);
    } finally {
      rmSync(resultsDir, { recursive: true, force: true });
    }
  });
});

describe('LoadMatrixRunner — a result with zero executed steps is never "pass" (dry-run writes no result JSON; empty-steps result is fail)', () => {
  it('run({dryRun: true}) writes NO result JSON file at all — only the markdown summary (no pass-shaped file with zero steps)', async () => {
    const resultsDir = makeTmpResultsDir();
    try {
      const sr = fakeStepRunner();
      const writeFile = vi.fn();
      const r = new LoadMatrixRunner({
        mode: 'gate-cells',
        stepRunner: sr,
        resultsDir,
        repoRoot: '/repo',
        now: () => new Date('2026-11-12T05:20:00.000Z'),
        writeFile,
      });
      const out = await r.run({ dryRun: true });
      // No result JSON file is written for a dry-run.
      const jsonPath = path.join(resultsDir, 'load-gate-cells-2026-11-12T05-20-00-000Z.json');
      expect(writeFile.mock.calls.find((c) => c[0] === jsonPath)).toBeUndefined();
      expect(out.jsonPath).toBeNull();
      // The markdown summary is the only write.
      expect(writeFile).toHaveBeenCalledTimes(1);
      const mdArg = writeFile.mock.calls.find((c) => c[0] === path.join(resultsDir, 'gate-cells-summary.md'));
      expect(mdArg).toBeDefined();
      // The in-memory status is "dry-run" (never "pass").
      expect(out.status).toBe('dry-run');
      expect(out.json.status).toBe('dry-run');
    } finally {
      rmSync(resultsDir, { recursive: true, force: true });
    }
  });

  it('run() with no cells to execute (zero executed steps) writes a result JSON with status="fail" and reason="no steps executed" — never "pass"', async () => {
    const resultsDir = makeTmpResultsDir();
    try {
      const sr = fakeStepRunner();
      const writeFile = vi.fn();
      // A runner with no cells: zero steps execute.
      const r = new LoadMatrixRunner({
        mode: 'full-matrix',
        stepRunner: sr,
        resultsDir,
        repoRoot: '/repo',
        now: () => new Date('2026-11-12T05:21:00.000Z'),
        writeFile,
      });
      r.cells = () => [];
      const out = await r.run({});
      // No step was executed — the StepRunner was never called.
      expect(sr.calls()).toHaveLength(0);
      // A result JSON IS written (this is a real run, not a dry-run),
      // but it can never be "pass" with zero executed steps.
      const jsonPath = path.join(resultsDir, 'load-full-matrix-2026-11-12T05-21-00-000Z.json');
      const jsonArg = writeFile.mock.calls.find((c) => c[0] === jsonPath);
      expect(jsonArg).toBeDefined();
      const json = JSON.parse(jsonArg[1]);
      expect(json.status).toBe('fail');
      expect(json.reason).toBe('no steps executed');
      expect(json.steps).toEqual([]);
      expect(json.summary.total).toBe(0);
      expect(json.summary.passed).toBe(0);
      expect(json.summary.failed).toBe(0);
      expect(out.status).toBe('fail');
      expect(out.jsonPath).toBe(jsonPath);
    } finally {
      rmSync(resultsDir, { recursive: true, force: true });
    }
  });
});

describe('LoadMatrixRunner — merge-base verdicts (head judged against base)', () => {
  const H2 = (session) => `h2-fast-4g-gzip-cold-${session}`;
  const HTTP1_LAN = 'http1-office-lan-none-cold-shell+1';
  const HTTP1_4G = 'http1-fast-4g-none-cold-shell+1';
  const MFE = 'mfe-load-to-mount';
  const MFE_STEP = 'http1-fast-4g-mfe-load-to-mount';
  // The guarded startup step is the session's load; the full window is report only.
  const STARTUP_SUMMARY = {
    totalEntries: 5,
    guardedEntries: 3,
    firstLoadEntries: 2,
    guardedEntryIds: ['x.a', 'x.b', 'x.c'],
    fallbackToFullStep: false,
    medianGuardedStepMs: 2000,
    medianFullStepMs: 3500,
  };
  // The base measurements: boot 2000, startup extensions 4000, sessions 2500 / 6000 / 4000, MFE 1000.
  const same = {
    [HTTP1_LAN]: { medianBoot: 160 },
    [HTTP1_4G]: { medianBoot: 9200 },
    [H2('shell+1')]: { medianBoot: 2000, sessionMedians: [500] },
    [H2('shell+5-sequential')]: { medianBoot: 2000, sessionMedians: [800, 800, 800, 800, 800] },
    [H2('shell+5-parallel-startup')]: { medianBoot: 2000, sessionMedians: [2000], startupSummary: STARTUP_SUMMARY },
    [MFE]: { medianBoot: 9200, medianMfe: 1000 },
  };
  const nameOf = (file) => {
    const base = path.basename(file);
    return base === 'load-time-results-fast-4g.json' ? MFE : base.replace('-measurements.json', '');
  };
  /** Runs the gate cells; `head` overrides measurements of the head tree, `base` those of the base tree. */
  const run = async ({ head = {}, base = {}, reportOnly = false, trees = TREES } = {}) => {
    const dir = makeTmpResultsDir();
    const readFile = (file) => {
      const tree = path.basename(path.dirname(file));
      const table = { ...same, ...(tree === 'head' ? head : base) };
      const m = table[nameOf(file)];
      if (m === undefined || m === null) throw new Error('missing');
      return JSON.stringify(m);
    };
    const r = new LoadMatrixRunner({
      mode: 'gate-cells',
      stepRunner: fakeStepRunner(),
      resultsDir: dir,
      readFile,
      writeFile: vi.fn(),
    });
    try {
      return await r.run({ runs: 1, trees, reportOnly });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const verdict = (json, step, guard) => json.verdicts.find((v) => v.step === step && v.guard === guard);

  it('judges every guard of every cell, head against base, and passes when the trees measure alike (ratio 1)', async () => {
    const { json, status } = await run();
    expect(json.verdicts.map((v) => `${v.step} ${v.guard}`)).toEqual([
      `${H2('shell+1')} shell boot`,
      `${H2('shell+1')} session shell+1`,
      `${H2('shell+5-sequential')} shell boot`,
      `${H2('shell+5-sequential')} session shell+5-sequential`,
      `${H2('shell+5-parallel-startup')} shell boot`,
      `${H2('shell+5-parallel-startup')} session shell+5-parallel-startup`,
      `${H2('shell+5-parallel-startup')} shell + startup extensions`,
      `${HTTP1_LAN} HTTP/1.1 office-lan shell boot`,
      `${HTTP1_4G} HTTP/1.1 fast-4g shell boot`,
      'http1-fast-4g-mfe-load-to-mount MFE load-to-mount',
    ]);
    expect(json.verdicts).toHaveLength(10);
    expect(json.verdicts.every((v) => v.pass && v.ratio === 1)).toBe(true);
    expect(status).toBe('pass');
  });

  it('the startup-extensions verdict is produced for the parallel-startup cell only, from boot plus the startup load', async () => {
    const { json } = await run();
    const startup = json.verdicts.filter((v) => v.guard === 'shell + startup extensions');
    expect(startup).toHaveLength(1);
    expect(startup[0].step).toBe(H2('shell+5-parallel-startup'));
    expect(startup[0].headMs).toBe(4000);
    expect(startup[0].baseMs).toBe(4000);
  });

  it('passes a head within the noise margin of the base and fails one beyond it', async () => {
    const within = await run({ head: { [H2('shell+1')]: { medianBoot: 2300, sessionMedians: [0.0001] } } });
    expect(verdict(within.json, H2('shell+1'), 'shell boot').pass).toBe(true);
    const beyond = await run({ head: { [H2('shell+1')]: { medianBoot: 2301, sessionMedians: [0.0001] } } });
    expect(beyond.json.verdicts.filter((v) => !v.pass).map((v) => `${v.step} ${v.guard}`)).toEqual([`${H2('shell+1')} shell boot`]);
    expect(beyond.status).toBe('fail');
  });

  it('fails the run on a session, a startup-extensions, an HTTP/1.1 boot and an MFE breach', async () => {
    const session = await run({ head: { [H2('shell+5-sequential')]: { medianBoot: 2000, sessionMedians: [1000, 1000, 1000, 1000, 1000] } } });
    expect(session.json.verdicts.filter((v) => !v.pass).map((v) => v.guard)).toEqual(['session shell+5-sequential']);
    expect(session.status).toBe('fail');
    const startup = await run({
      head: { [H2('shell+5-parallel-startup')]: { medianBoot: 2000, sessionMedians: [2700], startupSummary: STARTUP_SUMMARY } },
    });
    expect(verdict(startup.json, H2('shell+5-parallel-startup'), 'shell + startup extensions').pass).toBe(false);
    expect(startup.status).toBe('fail');
    const http1 = await run({ head: { [HTTP1_LAN]: { medianBoot: 400 } } });
    expect(http1.json.verdicts.filter((v) => !v.pass)[0].finding).toMatch(/HTTP\/1\.1 office-lan shell boot.*regressed/);
    expect(http1.status).toBe('fail');
    const mfe = await run({ head: { [MFE]: { medianBoot: 9200, medianMfe: 2600 } } });
    expect(mfe.json.verdicts.filter((v) => !v.pass).map((v) => v.guard)).toEqual(['MFE load-to-mount']);
    expect(mfe.status).toBe('fail');
  });

  it('judges the MFE load-to-mount as boot + first screen and reports the sum and both parts', async () => {
    const measured = {
      base: { [MFE]: { medianBoot: 9234, medianMfe: 479 } },
      head: { [MFE]: { medianBoot: 9467, medianMfe: 758 } },
    };
    const { json } = await run(measured);
    const v = verdict(json, MFE_STEP, 'MFE load-to-mount');
    expect(v.pass).toBe(true);
    expect(v.baseMs).toBe(9713);
    expect(v.headMs).toBe(10225);
    expect(v.ratio).toBe(1.053);
    expect(v.finding).toMatch(/head 10225ms vs merge base 9713ms \[boot \+ first screen: head 9467\+758ms, merge base 9234\+479ms; first screen alone, report only: ratio 1\.58, delta 279ms\]/);
    // Each part counts: the sum beyond the margin fails, with both parts in the finding.
    const beyond = await run({ ...measured, head: { [MFE]: { medianBoot: 9467, medianMfe: 1800 } } });
    const failed = verdict(beyond.json, MFE_STEP, 'MFE load-to-mount');
    expect(failed.pass).toBe(false);
    expect(failed.finding).toMatch(/head 11267ms vs merge base 9713ms \[boot \+ first screen: head 9467\+1800ms/);
    expect(beyond.status).toBe('fail');
  });

  it('reports the first screen ratio of the MFE load-to-mount without judging it (base 9000+500, head 9000+1900 passes)', async () => {
    const { json } = await run({
      base: { [MFE]: { medianBoot: 9000, medianMfe: 500 } },
      head: { [MFE]: { medianBoot: 9000, medianMfe: 1900 } },
    });
    const v = verdict(json, MFE_STEP, 'MFE load-to-mount');
    expect(v.pass).toBe(true);
    expect(v.finding).toMatch(/first screen alone, report only: ratio 3\.8, delta 1400ms/);
  });

  it('fails closed when either part of the MFE load-to-mount is missing in either tree', async () => {
    for (const side of ['head', 'base']) {
      for (const part of [{ medianBoot: 9200 }, { medianMfe: 1000 }]) {
        const out = await run({ [side]: { [MFE]: part } });
        const v = verdict(out.json, MFE_STEP, 'MFE load-to-mount');
        expect(v.pass).toBe(false);
        expect(v.finding).toMatch(new RegExp(`${side} measurement.*fails closed`));
        expect(out.status).toBe('fail');
      }
    }
  });

  it('parallel startup: the findings name the guarded set, and the full window and first loads as report only', async () => {
    const { json } = await run();
    for (const guard of ['session shell+5-parallel-startup', 'shell + startup extensions']) {
      const v = verdict(json, H2('shell+5-parallel-startup'), guard);
      expect(v.finding).toMatch(/head: guarded 3\/5 entries, guarded step 2000ms; full window 3500ms and 2 first-load entries are report only/);
      expect(v.finding).toMatch(/merge base: guarded 3\/5 entries/);
    }
    // The shell+1 and sequential sessions carry no startup detail.
    expect(verdict(json, H2('shell+1'), 'session shell+1').finding).not.toMatch(/guarded/);
  });

  it('parallel startup: a long full window with an unchanged guarded step passes, because only the guarded step is the session value', async () => {
    const slowFullWindow = { ...STARTUP_SUMMARY, medianFullStepMs: 9000 };
    const out = await run({
      head: { [H2('shell+5-parallel-startup')]: { medianBoot: 2000, sessionMedians: [2000], startupSummary: slowFullWindow } },
    });
    expect(out.json.verdicts.every((v) => v.pass)).toBe(true);
    expect(verdict(out.json, H2('shell+5-parallel-startup'), 'shell + startup extensions').finding).toMatch(/full window 9000ms/);
  });

  it('parallel startup: no guarded entry in either tree judges the full step and says so', async () => {
    const empty = {
      ...STARTUP_SUMMARY,
      guardedEntries: 0,
      firstLoadEntries: 5,
      guardedEntryIds: [],
      fallbackToFullStep: true,
      medianGuardedStepMs: 3500,
    };
    const cellName = H2('shell+5-parallel-startup');
    const out = await run({
      head: { [cellName]: { medianBoot: 2000, sessionMedians: [3500], startupSummary: empty } },
      base: { [cellName]: { medianBoot: 2000, sessionMedians: [2000], startupSummary: empty } },
    });
    const v = verdict(out.json, cellName, 'session shell+5-parallel-startup');
    expect(v.finding).toMatch(/head: no startup entry's package had loaded before the session, so the full step 3500ms is judged/);
    expect(v.pass).toBe(false);
  });

  describe('parallel startup: the two trees must measure the same guarded set', () => {
    const cellName = H2('shell+5-parallel-startup');
    const withSummary = (startupSummary) => ({ [cellName]: { medianBoot: 2000, sessionMedians: [2000], startupSummary } });
    const failures = (out) => out.json.verdicts.filter((v) => !v.pass).map((v) => v.guard);
    const bothFail = ['session shell+5-parallel-startup', 'shell + startup extensions'];

    it('head guarded 4 entries against a base that fell back to the full step fails', async () => {
      const fallback = {
        ...STARTUP_SUMMARY,
        guardedEntries: 0,
        firstLoadEntries: 5,
        guardedEntryIds: [],
        fallbackToFullStep: true,
        medianGuardedStepMs: 3500,
      };
      const four = { ...STARTUP_SUMMARY, guardedEntries: 4, firstLoadEntries: 1, guardedEntryIds: ['x.a', 'x.b', 'x.c', 'x.d'] };
      const out = await run({ head: withSummary(four), base: withSummary(fallback) });
      expect(failures(out)).toEqual(bothFail);
      expect(verdict(out.json, cellName, bothFail[0]).finding).toMatch(/do not measure the same entries.*fails closed/);
      expect(out.status).toBe('fail');
    });

    it('the same count over different entries fails, and differing fallback flags fail', async () => {
      const other = { ...STARTUP_SUMMARY, guardedEntryIds: ['x.a', 'x.b', 'x.z'] };
      expect(failures(await run({ head: withSummary(other) }))).toEqual(bothFail);
      const flagged = { ...STARTUP_SUMMARY, fallbackToFullStep: true };
      const out = await run({ head: withSummary(flagged) });
      expect(failures(out)).toEqual(bothFail);
    });

    it('a summary missing in either tree fails closed', async () => {
      for (const side of ['head', 'base']) {
        const out = await run({ [side]: { [cellName]: { medianBoot: 2000, sessionMedians: [2000] } } });
        expect(failures(out)).toEqual(bothFail);
        expect(verdict(out.json, cellName, bothFail[0]).finding).toMatch(
          new RegExp(`${side === 'base' ? 'merge base' : 'head'}: no startup summary recorded.*fails closed`),
        );
        expect(out.status).toBe('fail');
      }
    });

    it.each([
      ['a non-finite step', { medianGuardedStepMs: Number.NaN }],
      ['a zero full step', { medianFullStepMs: 0 }],
      ['a string count', { guardedEntries: '3' }],
      ['counts that do not add up', { totalEntries: 9 }],
      ['ids that do not match the count', { guardedEntryIds: ['x.a'] }],
      ['a non-boolean fallback flag', { fallbackToFullStep: 'no' }],
      ['no ids', { guardedEntryIds: undefined }],
    ])('a malformed summary fails closed: %s', async (_name, patch) => {
      for (const side of ['head', 'base']) {
        const out = await run({ [side]: withSummary({ ...STARTUP_SUMMARY, ...patch }) });
        expect(failures(out)).toEqual(bothFail);
        expect(verdict(out.json, cellName, bothFail[0]).finding).toMatch(/startup summary is malformed.*fails closed/);
      }
    });
  });

  it('fails closed when the base has no readable measurement for a guard, and when head has none', async () => {
    const noBase = await run({ base: { [H2('shell+1')]: null } });
    const failed = noBase.json.verdicts.filter((v) => !v.pass);
    expect(failed.map((v) => v.guard)).toEqual(['shell boot', 'session shell+1']);
    expect(failed[0].finding).toMatch(/base measurement.*fails closed/);
    expect(noBase.status).toBe('fail');
    const noHead = await run({ head: { [MFE]: null } });
    expect(noHead.json.verdicts.filter((v) => !v.pass)[0].finding).toMatch(/head measurement/);
    expect(noHead.status).toBe('fail');
  });

  it('fails closed before any step runs when there is no base tree, unless the run is report-only', async () => {
    const sr = fakeStepRunner();
    const r = new LoadMatrixRunner({ mode: 'gate-cells', stepRunner: sr, resultsDir: makeTmpResultsDir(), writeFile: vi.fn() });
    await expect(r.run({ runs: 1, trees: [{ label: 'head', root: '/head' }] })).rejects.toThrow(/merge base and no base tree/);
    expect(sr.calls()).toHaveLength(0);
  });

  it('report-only: a breach is recorded and reported but does not fail the run', async () => {
    const out = await run({ head: { [H2('shell+1')]: { medianBoot: 3000, sessionMedians: [500] } }, reportOnly: true });
    expect(out.json.verdicts.some((v) => !v.pass)).toBe(true);
    expect(out.json.reportOnly).toBe(true);
    expect(out.status).toBe('pass');
    expect(out.markdown).toMatch(/EXCEEDS \(report only\)/);
  });

  it('report-only: a step that fails still fails the run', async () => {
    const sr = fakeStepRunner({ exitCodes: [1] });
    const r = new LoadMatrixRunner({
      mode: 'gate-cells',
      stepRunner: sr,
      resultsDir: makeTmpResultsDir(),
      writeFile: vi.fn(),
      readFile: () =>
          JSON.stringify({
            medianBoot: 100,
            sessionMedians: [100],
            medianMfe: 100,
            startupSummary: {
              totalEntries: 2,
              guardedEntries: 1,
              firstLoadEntries: 1,
              guardedEntryIds: ['x.a'],
              fallbackToFullStep: false,
              medianGuardedStepMs: 100,
              medianFullStepMs: 150,
            },
          }),
    });
    expect((await r.run({ runs: 1, trees: TREES, reportOnly: true })).status).toBe('fail');
  });

  it('report-only without a base tree measures head alone and records no verdicts', async () => {
    const sr = fakeStepRunner();
    const out = await new LoadMatrixRunner({
      mode: 'gate-cells',
      stepRunner: sr,
      resultsDir: makeTmpResultsDir(),
      writeFile: vi.fn(),
      readFile: () =>
          JSON.stringify({
            medianBoot: 100,
            sessionMedians: [100],
            medianMfe: 100,
            startupSummary: {
              totalEntries: 2,
              guardedEntries: 1,
              firstLoadEntries: 1,
              guardedEntryIds: ['x.a'],
              fallbackToFullStep: false,
              medianGuardedStepMs: 100,
              medianFullStepMs: 150,
            },
          }),
    }).run({ runs: 1, trees: [{ label: 'head', root: '/head' }], reportOnly: true });
    expect(sr.calls().every((c) => c.step.startsWith('head-'))).toBe(true);
    expect(out.json.comparison).toBe('head-only');
    expect(out.json.verdicts).toEqual([]);
    expect(out.status).toBe('pass');
  });

  it('the full matrix measures head alone and judges nothing', async () => {
    const out = await new LoadMatrixRunner({
      mode: 'full-matrix',
      stepRunner: fakeStepRunner(),
      resultsDir: makeTmpResultsDir(),
      writeFile: vi.fn(),
    }).run({ runs: 1 });
    expect(out.json.comparison).toBe('none');
    expect(out.json.verdicts).toEqual([]);
    expect(out.status).toBe('pass');
  });

  it('removes the measurements file of a step before it runs, so a stale file from an earlier run is never judged', async () => {
    const dir = makeTmpResultsDir();
    const removed = [];
    const r = new LoadMatrixRunner({
      mode: 'gate-cells',
      stepRunner: fakeStepRunner(),
      resultsDir: dir,
      writeFile: vi.fn(),
      removeFile: (file) => removed.push(path.relative(dir, file)),
      readFile: () =>
          JSON.stringify({
            medianBoot: 100,
            sessionMedians: [100],
            medianMfe: 100,
            startupSummary: {
              totalEntries: 2,
              guardedEntries: 1,
              firstLoadEntries: 1,
              guardedEntryIds: ['x.a'],
              fallbackToFullStep: false,
              medianGuardedStepMs: 100,
              medianFullStepMs: 150,
            },
          }),
    });
    await r.run({ runs: 1, trees: TREES });
    expect(removed).toContain(path.join('base', 'h2-fast-4g-gzip-cold-shell+1-measurements.json'));
    expect(removed).toContain(path.join('head', 'load-time-results-fast-4g.json'));
    expect(removed).toHaveLength(12);
    rmSync(dir, { recursive: true, force: true });
  });
});
