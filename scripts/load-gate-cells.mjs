#!/usr/bin/env node
/**
 * `scripts/load-gate-cells.mjs` — gate cells (run on every phase and fix).
 *
 * Gate cells = HTTP/2 + gzip, Fast 4G + 4x CPU, cold, shell+1,
 * shell+5-sequential and shell+5-parallel-startup, plus the HTTP/1.1 office-LAN and Fast 4G boot cells and the MFE
 * load-to-mount step. Each cell runs as its
 * own bounded StepRunner step (15-minute hard timeout per step, kill
 * on timeout, mark failed, never retry). Writes a JSON result of
 * one record per step
 * `{status, steps: [{step, command, exitCode, durationMs, log}], summary, ...}`
 * under `e2e/results/load-gate-cells-<ISO>.json` and a markdown summary.
 * The cells are judged against the merge base with `main`
 * (`cpt-frontx-workspace-templates-constraint-merge-base-gates`): the merge
 * base is checked out into a temporary `git worktree`, both trees are built
 * by the same steps (`scripts/load-matrix/TreeBuild.mjs`), and every cell is
 * measured on the base and then on the tree under test, in this one run on
 * this machine. A guard fails when head exceeds the base by more than the
 * noise margin (exit 1). A package's first load in a page fetches its
 * manifest before its files, an accepted cost: the MFE load-to-mount guard
 * judges boot + first screen, and the parallel-startup guards judge the
 * startup entries whose package had already loaded before the session
 * (`scripts/load-matrix/StartupGuardSet.mjs`), reporting the full window
 * without judging it. A base that cannot be built or resolved fails the
 * run with a message naming the owner override.
 *
 * CLI: `node scripts/load-gate-cells.mjs [--runs N] [--dry-run] [--report-only]
 *       [--base-ref <ref>] [--base-root <dir>] [--skip-build]`
 *   --base-ref     the ref of `main` (default `origin/main`, else `upstream/main`)
 *   --base-root    an already built base tree (`scripts/prepare-base-tree.mjs`); CI builds it once per job
 *   --skip-build   build neither tree (they are already built)
 *   --report-only  the owner override: verdicts are reported, never failing; with an
 *                  unavailable base, head alone is measured
 *
 * Coordinator script — runs detached with stdin closed (`nohup node … < /dev/null > <log> 2>&1 &`);
 * every step inside it carries its own 15-minute limit enforced by the
 * StepRunner; the caller polls the log and the JSON.
 */
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import process from 'node:process';

import { StepRunner, DEFAULT_TIMEOUT_MS } from './verify/StepRunner.mjs';
import { LoadMatrixRunner } from './load-matrix/LoadMatrixRunner.mjs';
import { GateTrees } from './load-matrix/GateTrees.mjs';
import { MergeBaseTree } from './load-matrix/MergeBaseTree.mjs';

const REPO_ROOT = path.resolve(fileURLToPath(import.meta.url), '..', '..');
const RESULTS_DIR = path.join(REPO_ROOT, 'e2e', 'results');
const LOGS_DIR = path.join(RESULTS_DIR, 'logs');

const args = process.argv.slice(2);
/** @type {Record<string, string | boolean>} */
const opts = {};
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--dry-run') opts.dryRun = true;
  else if (a === '--report-only') opts.reportOnly = true;
  else if (a === '--skip-build') opts.skipBuild = true;
  else if (a === '--runs') opts.runs = Number(args[++i]);
  else if (a === '--base-ref') opts.baseRef = args[++i];
  else if (a === '--base-root') opts.baseRoot = path.resolve(args[++i]);
  else if (a === '--help' || a === '-h') {
    console.log(
      'Usage: load-gate-cells.mjs [--runs N] [--dry-run] [--report-only] [--base-ref <ref>] [--base-root <dir>] [--skip-build]',
    );
    process.exit(0);
  }
}

const isEntryPoint =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntryPoint) {
  const stepRunner = new StepRunner({ logDir: LOGS_DIR, timeoutMs: DEFAULT_TIMEOUT_MS });
  // --runs > LOAD_GATE_RUNS env > default. The script resolves
  // envRuns from the environment and passes it; the runner applies
  // the precedence via LoadMatrixRunner.resolveRuns.
  const cliRuns = typeof opts.runs === 'number' && !Number.isNaN(opts.runs) ? opts.runs : undefined;
  const envRuns =
    process.env.LOAD_GATE_RUNS !== undefined && process.env.LOAD_GATE_RUNS !== ''
      ? Number(process.env.LOAD_GATE_RUNS)
      : undefined;
  const runner = new LoadMatrixRunner({
    mode: 'gate-cells',
    stepRunner,
    resultsDir: RESULTS_DIR,
    repoRoot: REPO_ROOT,
  });
  const trees = new GateTrees({
    repoRoot: REPO_ROOT,
    stepRunner,
    mergeBase: new MergeBaseTree({ repoRoot: REPO_ROOT }),
  });
  let cleanup = () => {};
  (async () => {
    /** @type {import('./load-matrix/LoadMatrixRunner.mjs').Tree[] | undefined} */
    let measured;
    if (opts.dryRun !== true) {
      const prepared = await trees.prepare({
        baseRoot: opts.baseRoot,
        explicitRef: opts.baseRef,
        env: process.env,
        skipBuild: opts.skipBuild === true,
        reportOnly: opts.reportOnly === true,
      });
      cleanup = prepared.cleanup;
      measured = prepared.trees;
      if (prepared.mergeBase) console.log(`[load-gate-cells] merge base ${prepared.mergeBase}`);
    }
    return runner.run({
      runs: cliRuns,
      envRuns,
      dryRun: opts.dryRun === true,
      trees: measured,
      reportOnly: opts.reportOnly === true,
    });
  })()
    .then(({ markdown, jsonPath, status, results }) => {
      console.log(markdown);
      // A dry-run prints the plan and writes NO result JSON
      // (jsonPath is null); it exits 0 because the plan was printed.
      // A real run exits 0 on pass, 1 on fail.
      if (jsonPath) {
        console.log(`\nload-gate-cells: status=${status} → ${jsonPath}`);
        console.log(`Wrote ${results.length} gate-cell results to e2e/results/`);
      } else {
        console.log(`\nload-gate-cells: status=${status} (dry-run: no result JSON written)`);
      }
      process.exitCode = status === 'pass' || status === 'dry-run' ? 0 : 1;
    })
    .catch((error) => {
      console.error(`[load-gate-cells] FAIL: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    })
    .finally(() => cleanup());
}

export { LoadMatrixRunner, StepRunner, DEFAULT_TIMEOUT_MS };
