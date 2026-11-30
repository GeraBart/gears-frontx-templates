/**
 * `MergeBaseTree` — the merge base of the tree under test with `main`, and
 * the temporary `git worktree` that holds it. The load gates and the
 * download-size gate compare the tree under test with this tree, both built
 * and measured in the same job
 * (`cpt-frontx-workspace-templates-constraint-merge-base-gates`,
 * architecture/workspace-templates/DESIGN.md). The base is always the
 * current `main`, never a pinned commit.
 *
 * The main ref follows the base-ref convention of
 * `scripts/version-bump-on-change-check.mjs`: an explicit ref (`--base-ref`),
 * else `origin/${GITHUB_BASE_REF}` on a pull request, else `origin/main`,
 * falling back to `upstream/main` when `origin/main` does not exist.
 *
 * One class per file (OOP). Git is injectable so a unit test can use a
 * temporary repository or a fake.
 */

import { execFileSync } from 'node:child_process';

/**
 * @typedef {(args: string[], cwd: string) => string} GitRunner  returns trimmed stdout, throws on a non-zero exit
 */

/** @type {GitRunner} */
const runGit = (args, cwd) =>
  execFileSync('git', args, { cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

export class MergeBaseTree {
  /** @type {string} */
  #repoRoot;
  /** @type {GitRunner} */
  #git;

  /**
   * @param {Object} opts
   * @param {string} opts.repoRoot the tree under test (a git work tree)
   * @param {GitRunner} [opts.git]
   */
  constructor({ repoRoot, git = runGit }) {
    this.#repoRoot = repoRoot;
    this.#git = git;
  }

  /**
   * @param {string} ref
   * @returns {boolean}
   * @private
   */
  #exists(ref) {
    try {
      this.#git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], this.#repoRoot);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * The ref of `main`: `explicitRef` when given (it must resolve), else the
   * first existing of `origin/${GITHUB_BASE_REF}`, `origin/main`,
   * `upstream/main`.
   *
   * @param {Object} [opts]
   * @param {string} [opts.explicitRef] `--base-ref`
   * @param {Record<string, string | undefined>} [opts.env]
   * @returns {string}
   */
  resolveMainRef({ explicitRef, env = {} } = {}) {
    if (explicitRef !== undefined && explicitRef !== '') {
      if (!this.#exists(explicitRef)) {
        throw new Error(`[merge-base] --base-ref "${explicitRef}" does not resolve to a commit`);
      }
      return explicitRef;
    }
    const candidates = [
      ...(env.GITHUB_BASE_REF ? [`origin/${env.GITHUB_BASE_REF}`] : []),
      'origin/main',
      'upstream/main',
    ];
    const found = candidates.find((ref) => this.#exists(ref));
    if (found === undefined) {
      throw new Error(
        `[merge-base] none of ${candidates.join(', ')} exists; fetch main or pass --base-ref <ref> so the merge base can be resolved`,
      );
    }
    return found;
  }

  /**
   * The merge base of HEAD with `mainRef`, as a full sha.
   *
   * @param {string} mainRef
   * @returns {string}
   */
  mergeBase(mainRef) {
    try {
      const sha = this.#git(['merge-base', mainRef, 'HEAD'], this.#repoRoot);
      if (sha === '') throw new Error('empty output');
      return sha;
    } catch (error) {
      throw new Error(
        `[merge-base] cannot resolve a merge base of HEAD with "${mainRef}" (${error instanceof Error ? error.message.split('\n')[0] : String(error)}); the checkout needs the full history (fetch-depth: 0)`,
      );
    }
  }

  /**
   * Checks the commit out into a detached worktree at `dir`.
   *
   * @param {string} sha
   * @param {string} dir must not exist or be empty
   */
  addWorktree(sha, dir) {
    this.#git(['worktree', 'add', '--detach', dir, sha], this.#repoRoot);
  }

  /**
   * Removes the worktree at `dir`; a worktree that is already gone is not an error.
   *
   * @param {string} dir
   */
  removeWorktree(dir) {
    try {
      this.#git(['worktree', 'remove', '--force', dir], this.#repoRoot);
    } catch {
      try {
        this.#git(['worktree', 'prune'], this.#repoRoot);
      } catch {
        // Nothing left to clean.
      }
    }
  }
}
