import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { UnitProducer, type ProducedSharedPackage } from '../UnitProducer';

/**
 * The build-cache key covers the packages the computation reads, not
 * only the declared dependencies: a package reached through another
 * package's re-export is read by the member respell, and a change to it
 * must miss the entry of the package that reached it.
 */
const roots: string[] = [];

function write(file: string, content: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function pkg(root: string, name: string, version: string, json: object, files: Record<string, string>): void {
  const dir = join(root, 'node_modules', name);
  write(join(dir, 'package.json'), JSON.stringify({ name, version, type: 'module', sideEffects: false, ...json }));
  for (const [rel, content] of Object.entries(files)) write(join(dir, rel), content);
}

/** a imports { x } from b; b re-exports x from c; a declares only b. */
function makeRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'unit-producer-readset-')));
  roots.push(root);
  write(join(root, 'package.json'), JSON.stringify({ name: 'host', version: '0.0.0', dependencies: { a: '1.0.0' } }));
  pkg(root, 'a', '1.0.0', { exports: { '.': './index.js' }, dependencies: { b: '1.0.0' } }, {
    'index.js': "import { x } from 'b';\nexport const a = () => x();\n",
  });
  pkg(root, 'b', '1.0.0', { exports: { '.': './index.js' }, dependencies: { c: '1.0.0' } }, {
    'index.js': "export { x } from 'c';\n",
  });
  pkg(root, 'c', '1.0.0', { exports: { '.': './index.js', './x.js': './x.js' } }, {
    'index.js': "export { x } from './x.js';\n",
    'x.js': "export const x = () => 'X';\n",
  });
  return root;
}

function moveX(root: string): void {
  rmSync(join(root, 'node_modules/c/x.js'));
  pkg(root, 'c', '1.0.1', { exports: { '.': './index.js', './moved/x2.js': './moved/x2.js' } }, {
    'index.js': "export { x } from './moved/x2.js';\n",
    'moved/x2.js': "export const x = () => 'X';\n",
  });
}

afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

const run = async (root: string, cacheDir: string | undefined) => {
  const producer = new UnitProducer({
    packageRoot: root,
    outputDir: join(root, `out-${Math.random().toString(36).slice(2)}`),
    consumerSpecifiers: ['a'],
    ...(cacheDir !== undefined ? { cacheDir } : {}),
  });
  const produced = await producer.produce((m) => {
    throw new Error(m);
  });
  return { produced, outcomes: producer.cacheOutcomes().packages };
};

const texts = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith('.js'))
    .map((e) => readFileSync(join(e.parentPath, e.name), 'utf-8'));

const shape = (produced: ProducedSharedPackage[]) =>
  produced.map((p) => ({ name: p.name, units: p.units.map((u) => u.location).sort() }));

describe('build-cache key: packages the computation reads', () => {
  it('a package reached only through a re-export misses the entry that reached it', async () => {
    const root = makeRoot();
    const cacheDir = join(root, 'cache');
    const cold = await run(root, cacheDir);
    expect(cold.outcomes.every((p) => p.outcome === 'miss')).toBe(true);

    moveX(root);
    const warm = await run(root, cacheDir);
    expect(warm.outcomes.find((p) => p.name === 'a')?.outcome).toBe('miss');

    const fresh = await run(root, undefined);
    expect(shape(warm.produced)).toEqual(shape(fresh.produced));
    expect(texts(join(root, 'cache')).join('\n')).toContain('c/moved/x2.js');

    const again = await run(root, cacheDir);
    expect(again.outcomes.every((p) => p.outcome === 'hit')).toBe(true);
  }, 180_000);

  it('an unchanged tree still hits every entry', async () => {
    const root = makeRoot();
    const cacheDir = join(root, 'cache');
    await run(root, cacheDir);
    const warm = await run(root, cacheDir);
    expect(warm.outcomes.every((p) => p.outcome === 'hit')).toBe(true);
  }, 180_000);
});
