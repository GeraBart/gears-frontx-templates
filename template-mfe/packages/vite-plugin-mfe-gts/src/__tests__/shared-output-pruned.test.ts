/**
 * Real build of a scratch MFE whose shared package carries a second
 * entry that imports another package: the producer builds both, but the
 * expose reaches only the first entry, so the manifest's lists reference
 * the first package's units alone. The shared directory holds exactly the
 * units the manifest names — lazy-list units and pattern files included —
 * and every unit the manifest names is there.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { put, readJson } from './helpers/files';
import { installPackage, scratchMfe, type FixtureRun } from './helpers/fixtureRun';
import { outputOf, runViteBuild } from './helpers/vite';

const runs: FixtureRun[] = [];
afterEach(() => {
  for (const run of runs.splice(0)) run.remove();
});

const filesUnder = (dir: string, base = dir): string[] =>
  fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((e) =>
      e.isDirectory() ? filesUnder(path.join(dir, e.name), base) : [path.relative(base, path.join(dir, e.name))]
    )
    .sort();

describe('the shared output of a real build', () => {
  it('holds exactly the units the manifest lists reference', () => {
    const run = scratchMfe({ name: 'shared-pruned', exposes: { './lifecycle': './src/lifecycle.js' } });
    runs.push(run);
    put(path.join(run.dir, 'package.json'), JSON.stringify({ name: 'mfe', version: '0.0.0', dependencies: { ui: '1.0.0' } }));
    put(
      path.join(run.dir, 'src', 'lifecycle.js'),
      "import { A, loadLazy, loadLocale } from 'ui';\nexport default { mount() { return [A, loadLazy, loadLocale]; }, unmount() {} };\n"
    );
    installPackage(
      run,
      'ui',
      {
        sideEffects: false,
        dependencies: { heavy: '1.0.0' },
        exports: { '.': './index.js', './extra': './extra.js' },
      },
      {
        'index.js':
          "export const A = 1;\nexport const loadLazy = () => import('./lazy.js');\n" +
          'export const loadLocale = (l) => import(`./locales/${l}.js`);\n',
        'lazy.js': 'export const L = 2;\n',
        'locales/en.js': 'export default "en";\n',
        'extra.js': "import { H } from 'heavy';\nexport const X = H;\n",
      }
    );
    installPackage(run, 'heavy', { main: './index.js' }, { 'index.js': 'export const H = 3;\n' });

    const outDir = path.join(run.dir, 'out');
    const result = runViteBuild({ cwd: run.dir, args: ['--outDir', outDir, '--logLevel', 'info'], env: run.env });
    expect(result.status, outputOf(result).slice(-3000)).toBe(0);

    const { manifest } = readJson<{ manifest: { units?: Array<{ location: string }> } }>(
      path.join(outDir, 'mfe-manifest.json')
    );
    const referenced = (manifest.units ?? []).map((u) => decodeURIComponent(u.location)).sort();
    expect(referenced.some((l) => l.startsWith('ui@'))).toBe(true);
    expect(referenced.some((l) => l.includes('lazy'))).toBe(true);
    expect(referenced.some((l) => l.includes('locales/en'))).toBe(true);
    expect(filesUnder(path.join(outDir, 'shared'))).toEqual(referenced);
  });
});
