import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MergeBaseTree } from './MergeBaseTree.mjs';

/** @type {string} */
let repo;

const git = (...args) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], {
    cwd: repo,
    encoding: 'utf-8',
  }).trim();

const commit = (file, text) => {
  writeFileSync(path.join(repo, file), text);
  git('add', '.');
  git('commit', '-q', '-m', `change ${file}`);
  return git('rev-parse', 'HEAD');
};

beforeEach(() => {
  repo = mkdtempSync(path.join(tmpdir(), 'merge-base-tree-'));
  git('init', '-q', '-b', 'main');
});

afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
});

describe('MergeBaseTree — the merge base with main', () => {
  it('resolves the merge base of HEAD with the main ref, not main\'s tip', () => {
    const fork = commit('a.txt', 'a');
    git('checkout', '-q', '-b', 'feature');
    commit('b.txt', 'b');
    git('checkout', '-q', 'main');
    const tip = commit('c.txt', 'c');
    git('checkout', '-q', 'feature');
    git('update-ref', 'refs/remotes/origin/main', tip);
    const tree = new MergeBaseTree({ repoRoot: repo });
    const mainRef = tree.resolveMainRef();
    expect(mainRef).toBe('origin/main');
    expect(tree.mergeBase(mainRef)).toBe(fork);
  });

  it('the merge base of a branch with a main that has not moved is the branch point; with HEAD on main it is HEAD', () => {
    const tip = commit('a.txt', 'a');
    git('update-ref', 'refs/remotes/origin/main', tip);
    expect(new MergeBaseTree({ repoRoot: repo }).mergeBase('origin/main')).toBe(tip);
  });

  it('prefers an explicit --base-ref, and fails when it does not resolve', () => {
    const sha = commit('a.txt', 'a');
    git('update-ref', 'refs/remotes/origin/main', sha);
    const tree = new MergeBaseTree({ repoRoot: repo });
    expect(tree.resolveMainRef({ explicitRef: sha })).toBe(sha);
    expect(() => tree.resolveMainRef({ explicitRef: 'no-such-ref' })).toThrow(/does not resolve/);
  });

  it('falls back from origin/main to upstream/main when origin/main is missing', () => {
    const sha = commit('a.txt', 'a');
    git('update-ref', 'refs/remotes/upstream/main', sha);
    expect(new MergeBaseTree({ repoRoot: repo }).resolveMainRef()).toBe('upstream/main');
    git('update-ref', 'refs/remotes/origin/main', sha);
    expect(new MergeBaseTree({ repoRoot: repo }).resolveMainRef()).toBe('origin/main');
  });

  it('reads the pull request base from GITHUB_BASE_REF before origin/main', () => {
    const sha = commit('a.txt', 'a');
    git('update-ref', 'refs/remotes/origin/main', sha);
    git('update-ref', 'refs/remotes/origin/release', sha);
    expect(new MergeBaseTree({ repoRoot: repo }).resolveMainRef({ env: { GITHUB_BASE_REF: 'release' } })).toBe('origin/release');
  });

  it('fails with a message naming the refs tried when no main ref exists', () => {
    commit('a.txt', 'a');
    expect(() => new MergeBaseTree({ repoRoot: repo }).resolveMainRef()).toThrow(/origin\/main, upstream\/main.*--base-ref/);
  });

  it('fails naming the history when no merge base exists', () => {
    const tip = commit('a.txt', 'a');
    git('checkout', '-q', '--orphan', 'unrelated');
    commit('b.txt', 'b');
    git('update-ref', 'refs/remotes/origin/main', tip);
    expect(() => new MergeBaseTree({ repoRoot: repo }).mergeBase('origin/main')).toThrow(/fetch-depth: 0/);
  });

  it('checks the merge base out into a detached worktree and removes it again', () => {
    const fork = commit('a.txt', 'a');
    git('checkout', '-q', '-b', 'feature');
    commit('b.txt', 'b');
    const dir = path.join(mkdtempSync(path.join(tmpdir(), 'merge-base-wt-')), 'base');
    const tree = new MergeBaseTree({ repoRoot: repo });
    tree.addWorktree(fork, dir);
    expect(existsSync(path.join(dir, 'a.txt'))).toBe(true);
    expect(existsSync(path.join(dir, 'b.txt'))).toBe(false);
    tree.removeWorktree(dir);
    expect(existsSync(dir)).toBe(false);
    // removing again is not an error
    expect(() => tree.removeWorktree(dir)).not.toThrow();
    rmSync(path.dirname(dir), { recursive: true, force: true });
  });
});
