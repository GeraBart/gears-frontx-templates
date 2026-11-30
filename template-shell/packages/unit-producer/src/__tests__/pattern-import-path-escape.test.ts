import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { PatternImportMatcher } from '../PatternImportMatcher';

const roots: string[] = [];

function write(file: string, content: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

const fail = (m: string): never => {
  throw new Error(m);
};

function fixture(): { root: string; out: string; dep: { name: string; version: string; packageDir: string } } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'pattern-escape-')));
  roots.push(root);
  const packageDir = join(root, 'pkg');
  write(join(packageDir, 'dist/caller.js'), 'export const f = (l) => import(`./locales/${l}.js`);\n');
  write(join(packageDir, 'dist/locales/en.js'), 'export default 1;\n');
  mkdirSync(join(root, 'out'), { recursive: true });
  return { root, out: join(root, 'out'), dep: { name: 'pkg', version: '1.0.0', packageDir } };
}

const caller = { location: 'pkg@1.0.0/index.h.js', modulePaths: ['dist/caller.js'] };
const run = (out: string, dep: ReturnType<typeof fixture>['dep']) =>
  new PatternImportMatcher(out).match(dep, caller, './locales/', '.js', fail);

afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

describe('PatternImportMatcher — pattern path escape', () => {
  it('pattern: rejects a %2F..%2F file name, naming the file, and writes nothing outside the key directory', () => {
    const { root, out, dep } = fixture();
    write(join(dep.packageDir, 'dist/locales/a%2F..%2Fevil.js'), 'export default 2;\n');
    expect(() => run(out, dep)).toThrow(/a%2F\.\.%2Fevil\.js/);
    expect(existsSync(join(out, 'evil.js'))).toBe(false);
    expect(existsSync(join(out, 'pkg@1.0.0/evil.js'))).toBe(false);
    expect(readdirSync(root).sort()).toEqual(['out', 'pkg']);
  });

  it('pattern: rejects a bare % file name with an error naming the file', () => {
    const { out, dep } = fixture();
    write(join(dep.packageDir, 'dist/locales/100%.js'), 'export default 2;\n');
    expect(() => run(out, dep)).toThrow(/"dist\/locales\/100%\.js"/);
  });

  it('pattern: rejects %5C and %00 file names', () => {
    for (const name of ['a%5Cb.js', 'a%00b.js']) {
      const { out, dep } = fixture();
      write(join(dep.packageDir, 'dist/locales', name), 'export default 2;\n');
      expect(() => run(out, dep)).toThrow(new RegExp(name));
    }
  });

  it('pattern: rejects a symlink pointing outside the package', () => {
    const { root, out, dep } = fixture();
    write(join(root, 'secret.js'), 'export default "secret";\n');
    symlinkSync(join(root, 'secret.js'), join(dep.packageDir, 'dist/locales/leak.js'));
    expect(() => run(out, dep)).toThrow(/leak\.js.*outside the package/);
    expect(existsSync(join(out, 'pkg@1.0.0/locales/leak.js'))).toBe(false);
  });

  it('pattern: still publishes a normal file', () => {
    const { out, dep } = fixture();
    const matched = run(out, dep);
    expect(matched.map((m) => m.location)).toEqual(['pkg@1.0.0/locales/en.js']);
    expect(existsSync(join(out, 'pkg@1.0.0/locales/en.js'))).toBe(true);
  });
});
