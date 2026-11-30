import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { UnreferencedUnitPruner } from '../UnreferencedUnitPruner';

const roots: string[] = [];

function scratch(): { root: string; out: string } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'unit-pruner-')));
  roots.push(root);
  const out = join(root, 'shared');
  mkdirSync(out, { recursive: true });
  return { root, out };
}

function write(file: string, content = 'x'): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

const files = (dir: string, base = dir): string[] =>
  readdirSync(dir, { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? files(join(dir, e.name), base) : [join(dir, e.name).slice(base.length + 1)]))
    .sort();

afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

describe('UnreferencedUnitPruner', () => {
  it('removes a file the build wrote that no unit references, and keeps every referenced one', () => {
    const { out } = scratch();
    const before = UnreferencedUnitPruner.snapshot(out);
    write(join(out, 'ui@1.0.0/index.aaa.js'));
    write(join(out, 'ui@1.0.0/lazy.bbb.js'));
    write(join(out, 'ui@1.0.0/alias.js'));
    write(join(out, 'ui@1.0.0/locales/en.js'));
    write(join(out, 'heavy@1.0.0/index.ccc.js'));
    const removed = UnreferencedUnitPruner.prune({
      outputDir: out,
      before,
      units: [
        { location: 'ui@1.0.0/index.aaa.js' },
        { location: 'ui@1.0.0/lazy.bbb.js' },
        { location: 'ui@1.0.0/alias.js' },
        { location: 'ui@1.0.0/locales/en.js' },
      ],
    });
    expect(removed).toEqual(['heavy@1.0.0/index.ccc.js']);
    expect(files(out)).toEqual([
      'ui@1.0.0/alias.js',
      'ui@1.0.0/index.aaa.js',
      'ui@1.0.0/lazy.bbb.js',
      'ui@1.0.0/locales/en.js',
    ]);
    expect(existsSync(join(out, 'heavy@1.0.0'))).toBe(false);
  });

  it('keeps a pattern file whose list holds its percent-encoded location', () => {
    const { out } = scratch();
    const before = UnreferencedUnitPruner.snapshot(out);
    write(join(out, 'ui@1.0.0/locales/a b.js'));
    write(join(out, 'ui@1.0.0/locales/stale.js'));
    UnreferencedUnitPruner.prune({
      outputDir: out,
      before,
      units: [{ location: 'ui@1.0.0/locales/a%20b.js' }],
    });
    expect(files(out)).toEqual(['ui@1.0.0/locales/a b.js']);
  });

  it('leaves a file the build did not write, referenced or not', () => {
    const { out } = scratch();
    write(join(out, 'other/keep.txt'));
    write(join(out, 'ui@1.0.0/old.js'));
    const before = UnreferencedUnitPruner.snapshot(out);
    write(join(out, 'ui@1.0.0/new.js'));
    UnreferencedUnitPruner.prune({ outputDir: out, before, units: [] });
    expect(files(out)).toEqual(['other/keep.txt', 'ui@1.0.0/old.js']);
  });

  it('never follows a symlink out of the output directory', () => {
    const { root, out } = scratch();
    write(join(root, 'outside/precious.js'));
    const before = UnreferencedUnitPruner.snapshot(out);
    symlinkSync(join(root, 'outside'), join(out, 'link'));
    write(join(out, 'ui@1.0.0/gone.js'));
    UnreferencedUnitPruner.prune({ outputDir: out, before, units: [] });
    expect(existsSync(join(root, 'outside/precious.js'))).toBe(true);
    expect(existsSync(join(out, 'ui@1.0.0/gone.js'))).toBe(false);
  });

  it('keeps a directory that still holds a referenced file', () => {
    const { out } = scratch();
    const before = UnreferencedUnitPruner.snapshot(out);
    write(join(out, 'ui@1.0.0/a.js'));
    write(join(out, 'ui@1.0.0/b.js'));
    UnreferencedUnitPruner.prune({ outputDir: out, before, units: [{ location: 'ui@1.0.0/a.js' }] });
    expect(files(out)).toEqual(['ui@1.0.0/a.js']);
  });
});
