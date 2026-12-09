/**
 * Real build of a scratch MFE whose own code makes pattern dynamic imports of
 * every prefix kind. Only a pattern whose fixed prefix is relative to the
 * calling chunk (`./`, `../`) gets a fetch list; an absolute URL, a
 * root-absolute or protocol-relative address, a bare specifier and a pattern
 * marked `@vite-ignore` build as lazy-import calls with none, so the build
 * does not fail for a prefix no emitted chunk can match.
 */

import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';

import { put, readJson } from './helpers/files';
import { scratchMfe, type FixtureRun } from './helpers/fixtureRun';
import { outputOf, runViteBuild } from './helpers/vite';

interface Manifest {
  manifest: {
    lists?: Record<string, { units: string[]; ownChunks: string[]; lazy?: string[]; patterns?: string[] }>;
  };
}

let run: FixtureRun;
let outDir = '';
let lists: NonNullable<Manifest['manifest']['lists']> = {};
let lifecycleText = '';

beforeAll(() => {
  run = scratchMfe({ name: 'pattern-prefix-kinds', exposes: { './lifecycle': './src/lifecycle.js' } });
  put(path.join(run.dir, 'package.json'), JSON.stringify({ name: 'mfe', version: '0.0.0' }));
  put(
    path.join(run.dir, 'src', 'lifecycle.js'),
    [
      "export const known = { a: () => import('./pages/page-a.js') };",
      'export default {',
      '  mount(name) {',
      '    return [',
      '      import(/* @vite-ignore */ `https://cdn.example.com/plugins/${name}.js`),',
      '      import(/* @vite-ignore */ `/plugins/${name}.js`),',
      '      import(/* @vite-ignore */ `//cdn.example.com/plugins/${name}.js`),',
      '      import(/* @vite-ignore */ `plugins/${name}.js`),',
      // A relative pattern the author marked: no list, and its shape is not checked.
      '      import(/* @vite-ignore */ `./pages/${name}/index.js`),',
      '    ];',
      '  },',
      '  unmount() {},',
      '};',
      '',
    ].join('\n')
  );
  put(path.join(run.dir, 'src', 'pages', 'page-a.js'), "export default () => 'a';\n");
  outDir = path.join(run.dir, 'out');
  const result = runViteBuild({ cwd: run.dir, args: ['--outDir', outDir, '--logLevel', 'info'], env: run.env });
  if (result.error || result.status !== 0) {
    throw new Error(`vite build exited with ${result.status ?? result.signal}\n${outputOf(result).slice(-3000)}`);
  }
  lists = readJson<Manifest>(path.join(outDir, 'mfe-manifest.json')).manifest.lists ?? {};
  const lifecycle = Object.keys(lists).find((k) => k.startsWith('assets/lifecycle-'))!;
  lifecycleText = fs.readFileSync(path.join(outDir, lifecycle), 'utf-8');
}, 150_000);

afterAll(() => {
  run?.remove();
});

describe('pattern imports whose prefix names no emitted chunk', () => {
  it('builds each as a lazy-import call with its runtime-computed path', () => {
    for (const prefix of ['https://cdn.example.com/plugins/', '/plugins/', '//cdn.example.com/plugins/', 'plugins/']) {
      expect(lifecycleText).toContain(`__frontx_lazy(\`${prefix}\${`);
    }
    expect(lifecycleText).toContain('__frontx_lazy(`./pages/${');
  });

  it('records no pattern list for any of them', () => {
    for (const list of Object.values(lists)) expect(list.patterns).toBeUndefined();
  });
});
