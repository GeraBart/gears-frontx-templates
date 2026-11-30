/**
 * Real builds of a scratch MFE whose import through a nested renamed
 * barrel the consumer barrel fallback turns back to the barrel: an own
 * chunk is named after the hash of its final text, a chunk the fallback
 * rewrote included, and every list, import and manifest entry names the
 * emitted file. Two builds of one source — one with the fallback, one
 * without — never give one file name two different texts.
 */

import { createHash } from 'node:crypto';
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

const SOURCE = "import { Button } from 'ui';\nexport default { mount() { return Button(); }, unmount() {} };\n";

const NESTED_BARREL: Record<string, string> = {
  'index.js': "export * from './components/index.js';\n",
  'components/index.js': "export * from './Button/index.js';\n",
  'components/Button/index.js': "export { default as Button } from './Button.js';\n",
  'components/Button/Button.js': 'export default function Button() { return "button"; }\n',
};

/** The same package with the module the rewrite points at exported: the rewrite stands. */
const EXPORTED_PACKAGE = {
  exports: {
    '.': './index.js',
    './components/Button/Button.js': './components/Button/Button.js',
  },
};

interface Built {
  outDir: string;
  texts: Map<string, string>;
}

function build(
  files: Record<string, string>,
  packageJson: Record<string, unknown> = {},
  extraArgs: string[] = []
): Built {
  const run = scratchMfe({ name: 'own-chunk-hash', exposes: { './lifecycle': './src/lifecycle.js' } });
  runs.push(run);
  put(path.join(run.dir, 'package.json'), JSON.stringify({ name: 'mfe', version: '0.0.0', dependencies: { ui: '1.0.0' } }));
  put(path.join(run.dir, 'src', 'lifecycle.js'), SOURCE);
  installPackage(run, 'ui', { sideEffects: false, main: './index.js', ...packageJson }, files);
  const outDir = path.join(run.dir, 'out');
  const result = runViteBuild({ cwd: run.dir, args: ['--outDir', outDir, ...extraArgs], env: run.env });
  expect(result.status, outputOf(result).slice(-3000)).toBe(0);
  const texts = new Map<string, string>();
  for (const file of fs.readdirSync(path.join(outDir, 'assets'))) {
    texts.set(`assets/${file}`, fs.readFileSync(path.join(outDir, 'assets', file), 'utf-8'));
  }
  return { outDir, texts };
}

const hashOf = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 8);

const lifecycleFile = (built: Built): string => {
  const found = [...built.texts.keys()].filter((f) => path.posix.basename(f).startsWith('lifecycle-'));
  expect(found).toHaveLength(1);
  return found[0]!;
};

describe('own chunk file names in a build with the barrel fallback', () => {
  it('renames the source map of a renamed chunk with it, and the map and the chunk name each other', () => {
    const built = build(NESTED_BARREL, {}, ['--sourcemap']);
    const file = [...built.texts.keys()].find((f) => /\/lifecycle-[^/]+\.js$/.test(f))!;
    const mapFile = `${file}.map`;
    const output = path.join(built.outDir, 'assets');
    expect(fs.existsSync(path.join(output, path.posix.basename(mapFile)))).toBe(true);
    expect(built.texts.get(file)).toContain(`//# sourceMappingURL=${path.posix.basename(mapFile)}`);
    for (const f of fs.readdirSync(output).filter((n) => n.endsWith('.js'))) {
      const text = fs.readFileSync(path.join(output, f), 'utf-8');
      const url = /\/\/# sourceMappingURL=(\S+)/.exec(text)?.[1];
      expect(url, f).toBeDefined();
      expect(fs.existsSync(path.join(output, url!)), `${f} -> ${url}`).toBe(true);
      expect(path.posix.basename(readJson<{ file: string }>(path.join(output, url!)).file), url).toBe(f);
    }
  });

  it('names the rewritten chunk after the hash of its final text', () => {
    const built = build(NESTED_BARREL);
    const file = lifecycleFile(built);
    expect(built.texts.get(file)).toMatch(/from\s*["']ui["']/);
    expect(file).toBe(`assets/lifecycle-${hashOf(built.texts.get(file)!)}.js`);
  });

  it('names the final file in the manifest, every list and every importing chunk', () => {
    const built = build(NESTED_BARREL);
    const file = lifecycleFile(built);
    const mf = fs.readFileSync(path.join(built.outDir, 'mf-manifest.json'), 'utf-8');
    expect(JSON.parse(mf).exposes[0].assets.js.sync).toEqual([file]);
    const { manifest } = readJson<{ manifest: { lists: Record<string, { ownChunks: string[] }> } }>(
      path.join(built.outDir, 'mfe-manifest.json')
    );
    const listed = Object.values(manifest.lists).flatMap((l) => l.ownChunks);
    for (const name of [...listed, ...Object.keys(manifest.lists).filter((k) => k.startsWith('assets/'))]) {
      expect(fs.existsSync(path.join(built.outDir, name)), name).toBe(true);
    }
    const stale = [...built.texts.keys()].filter((f) => f.startsWith('assets/lifecycle-') && f !== file);
    expect(stale).toEqual([]);
    const importer = [...built.texts.entries()].find(([, text]) => text.includes(path.posix.basename(file)));
    expect(importer, 'a chunk imports the lifecycle chunk').toBeDefined();
    for (const [name, text] of built.texts) {
      for (const [, ref] of text.matchAll(/["']\.\/([^"']+-[A-Za-z0-9_-]{8}\.js)["']/g)) {
        expect(built.texts.has(`assets/${ref}`), `${name} -> ${ref}`).toBe(true);
      }
    }
  });

  it('never gives one file name two texts across a build with and one without the fallback', () => {
    const withFallback = build(NESTED_BARREL);
    const without = build(NESTED_BARREL, EXPORTED_PACKAGE);
    expect(without.texts.get(lifecycleFile(without))).not.toMatch(/from\s*["']ui["']/);
    for (const [name, text] of withFallback.texts) {
      const other = without.texts.get(name);
      if (other !== undefined) expect(other, name).toBe(text);
    }
  });
});
