import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { UnitProducer } from '../UnitProducer';
import { declaredDependencies } from './support/declaredDependencies';

/**
 * A package's own `imports` map (`#name` specifiers) resolves inside
 * that package. A `#` specifier is never a bare package specifier: the
 * unit keeps the resolved file's content, not a `#name` import a
 * browser cannot resolve, and a non-relative import that is neither
 * delivered nor native fails the build with the specifier named.
 */
const roots: string[] = [];

function write(file: string, content: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function makeRoot(files: Record<string, string>, imports: object = {
  '#minpath': { node: './lib/minpath.js', default: './lib/minpath.browser.js' },
}): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'unit-producer-imports-')));
  roots.push(root);
  write(join(root, 'package.json'), JSON.stringify({ name: 'host', version: '0.0.0', dependencies: { vf: '1.0.0' } }));
  const dir = join(root, 'node_modules/vf');
  write(
    join(dir, 'package.json'),
    JSON.stringify({ name: 'vf', version: '1.0.0', type: 'module', sideEffects: false, exports: { '.': './index.js' }, imports })
  );
  write(join(dir, 'lib/minpath.js'), "export const minpath = () => 'NODE-MINPATH';\n");
  write(join(dir, 'lib/minpath.browser.js'), "export const minpath = () => 'BROWSER-MINPATH';\n");
  for (const [rel, content] of Object.entries(files)) write(join(dir, rel), content);
  return root;
}

const produce = (root: string) =>
  new UnitProducer({
    packageRoot: root,
    outputDir: join(root, 'out'),
    consumerSpecifiers: declaredDependencies(root),
  }).produce((m) => {
    throw new Error(m);
  });

const emitted = (root: string): string =>
  readdirSync(join(root, 'out'), { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith('.js'))
    .map((e) => readFileSync(join(e.parentPath, e.name), 'utf-8'))
    .join('\n');

afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

describe('a package `imports` specifier resolves inside its package', () => {
  it('a static import from the entry is bundled from the mapped file', async () => {
    const root = makeRoot({ 'index.js': "import { minpath } from '#minpath';\nexport const run = () => minpath();\n" });
    await produce(root);
    const text = emitted(root);
    expect(text).not.toContain('#minpath');
    expect(text).toContain('BROWSER-MINPATH');
  }, 120_000);

  it('a dynamic import in the entry is bundled from the mapped file', async () => {
    const root = makeRoot({ 'index.js': "export const load = () => import('#minpath');\n" });
    await produce(root);
    const text = emitted(root);
    expect(text).not.toContain('#minpath');
    expect(text).toContain('BROWSER-MINPATH');
  }, 120_000);

  it('a static import inside a lazily loaded internal module is bundled from the mapped file', async () => {
    const root = makeRoot({
      'index.js': "export const load = () => import('./lazy.js');\n",
      'lazy.js': "import { minpath } from '#minpath';\nexport const lazy = () => minpath();\n",
    });
    await produce(root);
    const text = emitted(root);
    expect(text).not.toContain('#minpath');
    expect(text).toContain('BROWSER-MINPATH');
  }, 120_000);

  it('an `imports` target that is a package is delivered or fails naming the specifier', async () => {
    const root = makeRoot(
      { 'index.js': "import { x } from '#dep';\nexport const run = () => x();\n" },
      { '#dep': 'not-installed-anywhere' }
    );
    await expect(produce(root)).rejects.toThrow(/not-installed-anywhere/);
  }, 120_000);

  it('an unmapped `#` specifier in a static entry import fails naming it', async () => {
    const root = makeRoot({ 'index.js': "import { x } from '#nope';\nexport const run = () => x();\n" });
    await expect(produce(root)).rejects.toThrow(/"#nope" does not resolve through the "imports" field of "vf"/);
  }, 120_000);

  it('an unmapped `#` specifier in a lazy import fails naming it', async () => {
    const root = makeRoot({ 'index.js': "export const load = () => import('#nope');\n" });
    await expect(produce(root)).rejects.toThrow(/"#nope".*"imports" field of "vf"/);
  }, 120_000);

  it('a `#` pattern key maps a subpath into the package', async () => {
    const root = makeRoot(
      { 'index.js': "import { minpath } from '#lib/minpath.browser.js';\nexport const run = () => minpath();\n" },
      { '#lib/*': './lib/*' }
    );
    await produce(root);
    const text = emitted(root);
    expect(text).not.toContain('#lib');
    expect(text).toContain('BROWSER-MINPATH');
  }, 120_000);
});
