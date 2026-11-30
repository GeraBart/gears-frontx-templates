/**
 * `GateTrees` — the two trees a merge-base gate compares: the tree under
 * test (head) and its merge base with `main` (base), both built by the
 * same `TreeBuild` steps
 * (`cpt-frontx-workspace-templates-constraint-merge-base-gates`).
 *
 * `prepare()` builds head, then makes the base available — an already built
 * tree handed in (`baseRoot`), or a temporary `git worktree` of the merge
 * base, built here. A base that cannot be made available (no `main` ref, no
 * history, a build that fails: the base predates the build steps) fails the
 * gate with a message naming the owner override, unless the run is
 * report-only, in which case head alone is measured and the missing
 * comparison is reported.
 *
 * One class per file (OOP). The step runner, the merge-base resolver and the
 * temporary directory are injected so a unit test passes fakes.
 */

import { mkdtempSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { TreeBuild } from './TreeBuild.mjs';

/** The one-time owner override of the merge-base gates (a pull-request label in CI, a flag locally). */
export const OVERRIDE_HINT =
  'A change that deliberately alters the loading model passes through the owner override: ' +
  'label the pull request "loading-model-change" in CI, or run with --report-only locally.';

/**
 * @typedef {Object} Tree
 * @property {'base' | 'head'} label
 * @property {string} root
 */

/**
 * @typedef {Object} Prepared
 * @property {Tree[]} trees head last; head only when the base is unavailable under report-only
 * @property {string | undefined} baseUnavailable why the comparison is unavailable
 * @property {string | undefined} mergeBase the merge-base sha
 * @property {() => void} cleanup removes the temporary worktree, if this call made one
 */

export class GateTrees {
  /** @type {string} */
  #repoRoot;
  /** @type {{ run: (desc: object) => Promise<{ exitCode: number | null, step: string }> }} */
  #stepRunner;
  /** @type {import('./MergeBaseTree.mjs').MergeBaseTree} */
  #mergeBase;
  /** @type {() => string} */
  #makeTmpDir;
  /** @type {(line: string) => void} */
  #log;

  /**
   * @param {Object} opts
   * @param {string} opts.repoRoot the tree under test
   * @param {{ run: (desc: object) => Promise<{ exitCode: number | null, step: string }> }} opts.stepRunner
   * @param {import('./MergeBaseTree.mjs').MergeBaseTree} opts.mergeBase
   * @param {() => string} [opts.makeTmpDir]
   * @param {(line: string) => void} [opts.log]
   */
  constructor({
    repoRoot,
    stepRunner,
    mergeBase,
    makeTmpDir = () => mkdtempSync(path.join(tmpdir(), 'frontx-merge-base-')),
    log = (line) => console.log(line),
  }) {
    this.#repoRoot = repoRoot;
    this.#stepRunner = stepRunner;
    this.#mergeBase = mergeBase;
    this.#makeTmpDir = makeTmpDir;
    this.#log = log;
  }

  /**
   * Builds the tree at `root` by the shared steps; throws naming the failed step.
   *
   * @param {string} root
   * @param {string} label
   * @returns {Promise<void>}
   */
  async build(root, label) {
    for (const desc of TreeBuild.steps(root, `build-${label}`)) {
      const result = await this.#stepRunner.run(desc);
      if (result.exitCode !== 0) {
        throw new Error(`the ${label} tree build step "${desc.step}" failed (exit ${result.exitCode}) in ${desc.cwd}`);
      }
    }
  }

  /**
   * Checks the merge base out into a worktree at `dir` and builds it.
   * Returns the merge-base sha; removes the worktree again when it fails.
   *
   * @param {Object} opts
   * @param {string} opts.dir
   * @param {string} [opts.explicitRef]
   * @param {Record<string, string | undefined>} [opts.env]
   * @param {boolean} [opts.skipBuild]
   * @returns {Promise<string>}
   */
  async prepareBase({ dir, explicitRef, env = {}, skipBuild = false }) {
    const mainRef = this.#mergeBase.resolveMainRef({ explicitRef, env });
    const sha = this.#mergeBase.mergeBase(mainRef);
    this.#log(`[merge-base] ${mainRef} -> merge base ${sha}`);
    this.#mergeBase.addWorktree(sha, dir);
    if (!skipBuild) {
      try {
        await this.build(dir, 'base');
      } catch (error) {
        this.#mergeBase.removeWorktree(dir);
        throw error;
      }
    }
    return sha;
  }

  /**
   * @param {Object} [opts]
   * @param {string} [opts.baseRoot] an already built base tree (the caller owns it)
   * @param {string} [opts.explicitRef] `--base-ref`
   * @param {Record<string, string | undefined>} [opts.env]
   * @param {boolean} [opts.skipBuild] both trees are already built
   * @param {boolean} [opts.reportOnly]
   * @returns {Promise<Prepared>}
   */
  async prepare({ baseRoot, explicitRef, env = {}, skipBuild = false, reportOnly = false } = {}) {
    if (!skipBuild) await this.build(this.#repoRoot, 'head');
    /** @type {Tree} */
    const head = { label: 'head', root: this.#repoRoot };
    let worktree;
    try {
      /** @type {string | undefined} */
      let sha;
      let root = baseRoot;
      if (root !== undefined) {
        if (!TreeBuild.isBuilt(root)) throw new Error(`the base tree at ${root} carries no built shell (template-shell/dist/index.html)`);
      } else {
        worktree = this.#makeTmpDir();
        sha = await this.prepareBase({ dir: worktree, explicitRef, env, skipBuild });
        root = worktree;
      }
      const owned = worktree;
      return {
        trees: [{ label: 'base', root }, head],
        baseUnavailable: undefined,
        mergeBase: sha,
        cleanup: () => {
          if (owned !== undefined) {
            this.#mergeBase.removeWorktree(owned);
            rmSync(owned, { recursive: true, force: true });
          }
        },
      };
    } catch (error) {
      if (worktree !== undefined) {
        this.#mergeBase.removeWorktree(worktree);
        if (existsSync(worktree)) rmSync(worktree, { recursive: true, force: true });
      }
      const reason = error instanceof Error ? error.message : String(error);
      if (!reportOnly) {
        throw new Error(`[merge-base] the merge base tree is unavailable: ${reason}. ${OVERRIDE_HINT}`);
      }
      this.#log(`[merge-base] report-only: the merge base tree is unavailable (${reason}); head alone is measured`);
      return { trees: [head], baseUnavailable: reason, mergeBase: undefined, cleanup: () => {} };
    }
  }
}
