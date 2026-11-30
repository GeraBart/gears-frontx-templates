#!/usr/bin/env node
/**
 * `scripts/build-tree.mjs` — builds one tree for the load and size gates
 * with the steps both trees of a merge-base comparison share
 * (`scripts/load-matrix/TreeBuild.mjs`). CI builds the tree under test with
 * it; `scripts/prepare-base-tree.mjs` and `scripts/load-gate-cells.mjs` build
 * the merge base with the same steps.
 *
 * CLI: `node scripts/build-tree.mjs [--root <dir>]` (default: this repository).
 */
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import process from 'node:process';

import { GateTrees } from './load-matrix/GateTrees.mjs';
import { InlineSteps } from './load-matrix/InlineSteps.mjs';
import { MergeBaseTree } from './load-matrix/MergeBaseTree.mjs';

const REPO_ROOT = path.resolve(fileURLToPath(import.meta.url), '..', '..');

const isEntryPoint =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntryPoint) {
  const args = process.argv.slice(2);
  const at = args.indexOf('--root');
  const root = path.resolve(at === -1 ? REPO_ROOT : (args[at + 1] ?? REPO_ROOT));
  const trees = new GateTrees({
    repoRoot: root,
    stepRunner: new InlineSteps(),
    mergeBase: new MergeBaseTree({ repoRoot: root }),
  });
  trees
    .build(root, 'tree')
    .then(() => console.log(`[build-tree] built ${root}`))
    .catch((error) => {
      console.error(`[build-tree] FAIL: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    });
}
