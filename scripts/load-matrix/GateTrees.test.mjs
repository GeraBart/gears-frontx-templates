import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GateTrees, OVERRIDE_HINT } from './GateTrees.mjs';

/** @type {string[]} */
const dirs = [];
const tmp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'gate-trees-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const builtRoot = () => {
  const root = tmp();
  mkdirSync(path.join(root, 'template-shell', 'dist'), { recursive: true });
  writeFileSync(path.join(root, 'template-shell', 'dist', 'index.html'), '');
  return root;
};

/** A step runner that records every step and fails the steps `failOn` matches. */
const fakeRunner = (failOn = () => false) => {
  const steps = [];
  return {
    steps,
    run: async (desc) => {
      steps.push(desc);
      return { step: desc.step, exitCode: failOn(desc) ? 1 : 0 };
    },
  };
};

const fakeMergeBase = (over = {}) => ({
  resolveMainRef: vi.fn(() => 'origin/main'),
  mergeBase: vi.fn(() => 'abc123'),
  addWorktree: vi.fn(),
  removeWorktree: vi.fn(),
  ...over,
});

const make = ({ runner = fakeRunner(), mergeBase = fakeMergeBase(), repoRoot = tmp(), baseDir = tmp() } = {}) => ({
  runner,
  mergeBase,
  trees: new GateTrees({ repoRoot, stepRunner: runner, mergeBase, makeTmpDir: () => baseDir, log: () => {} }),
  repoRoot,
  baseDir,
});

describe('GateTrees — head and its merge base, built by the same steps', () => {
  it('builds head, then checks the merge base out and builds it, and returns base then head', async () => {
    const { trees, runner, mergeBase, repoRoot, baseDir } = make();
    const prepared = await trees.prepare({ explicitRef: 'origin/main' });
    expect(prepared.trees).toEqual([
      { label: 'base', root: baseDir },
      { label: 'head', root: repoRoot },
    ]);
    expect(prepared.mergeBase).toBe('abc123');
    expect(mergeBase.addWorktree).toHaveBeenCalledWith('abc123', baseDir);
    const head = runner.steps.filter((s) => s.step.startsWith('build-head-'));
    const base = runner.steps.filter((s) => s.step.startsWith('build-base-'));
    expect(head.length).toBeGreaterThan(0);
    expect(base.map((s) => s.step.replace('build-base-', ''))).toEqual(head.map((s) => s.step.replace('build-head-', '')));
    expect(runner.steps.indexOf(head[0])).toBeLessThan(runner.steps.indexOf(base[0]));
    prepared.cleanup();
    expect(mergeBase.removeWorktree).toHaveBeenCalledWith(baseDir);
  });

  it('takes an already built base tree as is, builds only head, and leaves the base tree to its owner', async () => {
    const baseRoot = builtRoot();
    const { trees, runner, mergeBase, repoRoot } = make();
    const prepared = await trees.prepare({ baseRoot });
    expect(prepared.trees.map((t) => t.root)).toEqual([baseRoot, repoRoot]);
    expect(runner.steps.every((s) => s.step.startsWith('build-head-'))).toBe(true);
    expect(mergeBase.addWorktree).not.toHaveBeenCalled();
    prepared.cleanup();
    expect(mergeBase.removeWorktree).not.toHaveBeenCalled();
  });

  it('skip-build builds nothing', async () => {
    const baseRoot = builtRoot();
    const { trees, runner } = make();
    await trees.prepare({ baseRoot, skipBuild: true });
    expect(runner.steps).toEqual([]);
  });

  it('fails naming the owner override when the base cannot be built, and removes the worktree', async () => {
    const { trees, mergeBase } = make({ runner: fakeRunner((s) => s.step.startsWith('build-base-')) });
    await expect(trees.prepare({})).rejects.toThrow(/merge base tree is unavailable.*loading-model-change.*--report-only/s);
    expect(mergeBase.removeWorktree).toHaveBeenCalled();
    expect(OVERRIDE_HINT).toMatch(/loading-model-change/);
  });

  it('fails naming the override when the merge base cannot be resolved', async () => {
    const { trees } = make({
      mergeBase: fakeMergeBase({
        resolveMainRef: () => {
          throw new Error('none of origin/main exists');
        },
      }),
    });
    await expect(trees.prepare({})).rejects.toThrow(/origin\/main.*loading-model-change/s);
  });

  it('fails when a handed-in base tree is not built', async () => {
    const { trees } = make();
    await expect(trees.prepare({ baseRoot: tmp() })).rejects.toThrow(/no built shell.*loading-model-change/s);
  });

  it('report-only: an unavailable base leaves head alone, with the reason', async () => {
    const { trees, repoRoot } = make({ runner: fakeRunner((s) => s.step.startsWith('build-base-')) });
    const prepared = await trees.prepare({ reportOnly: true });
    expect(prepared.trees).toEqual([{ label: 'head', root: repoRoot }]);
    expect(prepared.baseUnavailable).toMatch(/build-base-/);
  });

  it('a head build that fails always fails, report-only included', async () => {
    const { trees } = make({ runner: fakeRunner((s) => s.step.startsWith('build-head-')) });
    await expect(trees.prepare({ reportOnly: true })).rejects.toThrow(/head tree build step/);
  });
});
