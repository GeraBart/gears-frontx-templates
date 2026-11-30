/**
 * `TreeBuild` — the build of one tree for the load and size gates. The tree
 * under test and its merge base are built by exactly these steps, so a
 * difference between their measurements is a difference in the sources
 * (`cpt-frontx-workspace-templates-constraint-merge-base-gates`).
 *
 * The steps mirror what the browser job needs on disk: the shell's packages
 * and app (with the menu icons the shell fetches at run time), then the
 * `template-mfe` plugin and each fixture MFE. `FRONTX_INCLUDE_TEMPLATE_EXAMPLES=1`
 * is set on the builds: every fixture ships with `"templateExample": true`,
 * so without the opt-in the scanners skip them and nothing is measured.
 * Dependencies are installed (`npm ci`) only where a package has no
 * `node_modules` yet.
 *
 * `steps()` returns plain step descriptors; a caller runs them as bounded
 * steps (`scripts/load-gate-cells.mjs`) or in sequence (`scripts/build-tree.mjs`).
 *
 * One class per file (OOP). Reads the tree's file system only.
 */

import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';

/**
 * @typedef {Object} BuildStep
 * @property {string} step
 * @property {string[]} command
 * @property {string} cwd
 * @property {Record<string, string>} env
 */

const ENV = Object.freeze({ FRONTX_INCLUDE_TEMPLATE_EXAMPLES: '1' });

export class TreeBuild {
  /** Whether the tree carries the built shell the e2e server serves. */
  static isBuilt(root) {
    return existsSync(path.join(root, 'template-shell', 'dist', 'index.html'));
  }

  /**
   * The build steps of the tree at `root`, in order.
   *
   * @param {string} root
   * @param {string} [prefix] prepended to every step name (the tree's label)
   * @returns {BuildStep[]}
   */
  static steps(root, prefix = 'build') {
    const shell = path.join(root, 'template-shell');
    const mfe = path.join(root, 'template-mfe');
    /** @type {BuildStep[]} */
    const steps = [];
    const add = (name, command, cwd) => steps.push({ step: `${prefix}-${name}`, command, cwd, env: { ...ENV } });
    if (!existsSync(path.join(shell, 'node_modules'))) add('shell-install', ['npm', 'ci'], shell);
    add('shell-packages', ['npm', 'run', 'build:packages'], shell);
    add('shell-menu-icons', ['npx', 'tsx', 'scripts/generate-menu-icons.ts'], shell);
    add('shell-vite', ['npx', 'vite', 'build'], shell);
    if (!existsSync(path.join(mfe, 'node_modules'))) add('mfe-install', ['npm', 'ci'], mfe);
    add('mfe-plugin', ['npm', 'run', 'build', '--workspace=@gears-frontx/vite-plugin-mfe-gts'], mfe);
    for (const name of TreeBuild.fixtures(root)) {
      add(`mfe-${name}`, ['npx', 'vite', 'build'], path.join(mfe, 'src-app', 'mfe_packages', name));
    }
    return steps;
  }

  /**
   * Fixture MFE directories (those with an `mfe.json`) of the tree.
   *
   * @param {string} root
   * @returns {string[]}
   */
  static fixtures(root) {
    const dir = path.join(root, 'template-mfe', 'src-app', 'mfe_packages');
    if (!existsSync(dir)) return [];
    return readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && existsSync(path.join(dir, e.name, 'mfe.json')))
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b));
  }
}
