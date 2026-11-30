import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { TreeBuild } from './TreeBuild.mjs';

/** @type {string[]} */
const roots = [];
const makeRoot = () => {
  const root = mkdtempSync(path.join(tmpdir(), 'tree-build-'));
  roots.push(root);
  for (const name of ['_blank-mfe', 'demo-mfe']) {
    mkdirSync(path.join(root, 'template-mfe', 'src-app', 'mfe_packages', name), { recursive: true });
    writeFileSync(path.join(root, 'template-mfe', 'src-app', 'mfe_packages', name, 'mfe.json'), '{}');
  }
  mkdirSync(path.join(root, 'template-mfe', 'src-app', 'mfe_packages', 'shared'), { recursive: true });
  return root;
};

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('TreeBuild — the one build both trees of a comparison share', () => {
  it('installs, builds the shell packages, the menu icons and the shell, then the plugin and each fixture, with the template examples on', () => {
    const root = makeRoot();
    const steps = TreeBuild.steps(root, 'b');
    expect(steps.map((s) => s.step)).toEqual([
      'b-shell-install',
      'b-shell-packages',
      'b-shell-menu-icons',
      'b-shell-vite',
      'b-mfe-install',
      'b-mfe-plugin',
      'b-mfe-_blank-mfe',
      'b-mfe-demo-mfe',
    ]);
    expect(steps.every((s) => s.env.FRONTX_INCLUDE_TEMPLATE_EXAMPLES === '1')).toBe(true);
    expect(steps.find((s) => s.step === 'b-mfe-demo-mfe').cwd).toBe(path.join(root, 'template-mfe', 'src-app', 'mfe_packages', 'demo-mfe'));
  });

  it('installs only where node_modules is absent', () => {
    const root = makeRoot();
    mkdirSync(path.join(root, 'template-shell', 'node_modules'), { recursive: true });
    const names = TreeBuild.steps(root).map((s) => s.step);
    expect(names).not.toContain('build-shell-install');
    expect(names).toContain('build-mfe-install');
  });

  it('two trees with the same layout get the same steps', () => {
    const strip = (root) => TreeBuild.steps(root).map((s) => [s.step, s.command.join(' '), path.relative(root, s.cwd)]);
    expect(strip(makeRoot())).toEqual(strip(makeRoot()));
  });

  it('knows whether the shell is built', () => {
    const root = makeRoot();
    expect(TreeBuild.isBuilt(root)).toBe(false);
    mkdirSync(path.join(root, 'template-shell', 'dist'), { recursive: true });
    writeFileSync(path.join(root, 'template-shell', 'dist', 'index.html'), '');
    expect(TreeBuild.isBuilt(root)).toBe(true);
  });
});
