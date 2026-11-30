#!/usr/bin/env node
/**
 * `scripts/prepare-base-tree.mjs` — checks the merge base of HEAD with
 * `main` out into a temporary `git worktree` and builds it with the steps
 * the tree under test is built with (`scripts/load-matrix/TreeBuild.mjs`).
 * CI builds the base once per job with it; `scripts/load-gate-cells.mjs
 * --base-root <dir>` and `scripts/size-metric-check.mjs --base-root <dir>`
 * then compare the tree under test with it
 * (`cpt-frontx-workspace-templates-constraint-merge-base-gates`).
 *
 * A base that cannot be prepared (no `main` ref or history, or a build that
 * fails because the base predates the build steps) fails with a message naming
 * the owner override. With `--report-only` the failure is a warning, the
 * directory is left absent, and the gates then report head alone.
 *
 * CLI: `node scripts/prepare-base-tree.mjs --dir <dir> [--base-ref <ref>] [--report-only]`
 * `--base-ref` is the ref of `main` (CI passes the PR's base sha); the
 * default is `origin/${GITHUB_BASE_REF}`, then `origin/main`, then `upstream/main`.
 */
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import process from 'node:process';

import { GateTrees, OVERRIDE_HINT } from './load-matrix/GateTrees.mjs';
import { InlineSteps } from './load-matrix/InlineSteps.mjs';
import { MergeBaseTree } from './load-matrix/MergeBaseTree.mjs';

const REPO_ROOT = path.resolve(fileURLToPath(import.meta.url), '..', '..');

const isEntryPoint =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntryPoint) {
  const args = process.argv.slice(2);
  const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const dir = flag('--dir');
  const reportOnly = args.includes('--report-only');
  if (dir === undefined) {
    console.error('Usage: prepare-base-tree.mjs --dir <dir> [--base-ref <ref>] [--report-only]');
    process.exit(2);
  }
  const trees = new GateTrees({
    repoRoot: REPO_ROOT,
    stepRunner: new InlineSteps(),
    mergeBase: new MergeBaseTree({ repoRoot: REPO_ROOT }),
  });
  trees
    .prepareBase({ dir: path.resolve(dir), explicitRef: flag('--base-ref'), env: process.env })
    .then((sha) => console.log(`[prepare-base-tree] merge base ${sha} built at ${path.resolve(dir)}`))
    .catch((error) => {
      const reason = error instanceof Error ? error.message : String(error);
      if (reportOnly) {
        console.log(`::warning::[prepare-base-tree] report-only: the merge base tree is unavailable (${reason}); the gates report the tree under test alone`);
        return;
      }
      console.error(`[prepare-base-tree] FAIL: ${reason}. ${OVERRIDE_HINT}`);
      process.exitCode = 1;
    });
}
