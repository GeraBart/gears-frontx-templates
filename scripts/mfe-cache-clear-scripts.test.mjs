/**
 * The `cache:clear` script of every MFE package removes the unit-producer
 * cache of the workspace the package belongs to, the cache the plugins
 * read and write (`<workspace root>/node_modules/.cache/frontx-unit-producer`),
 * not a folder inside the package.
 */
import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const MFE_PACKAGES = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'template-mfe',
  'src-app',
  'mfe_packages'
);

const scripts = readdirSync(MFE_PACKAGES, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => ({
    name: entry.name,
    script: JSON.parse(readFileSync(path.join(MFE_PACKAGES, entry.name, 'package.json'), 'utf-8'))
      .scripts?.['cache:clear'],
  }))
  .filter((entry) => entry.script !== undefined);

let tmp;

afterEach(() => {
  if (tmp) rmSync(tmp, { recursive: true, force: true });
  tmp = undefined;
});

describe('MFE package cache:clear scripts', () => {
  it('finds the five MFE packages that declare the script', () => {
    expect(scripts.map((entry) => entry.name).sort()).toEqual([
      '_blank-mfe',
      'demo-mfe',
      'lazy-import-fixture',
      'widgets-fixture-a',
      'widgets-fixture-b',
    ]);
  });

  it.each(scripts.map((entry) => [entry.name, entry.script]))(
    '%s removes the workspace-root cache and keeps its siblings',
    (name, script) => {
      tmp = mkdtempSync(path.join(tmpdir(), 'mfe-cache-clear-'));
      const pkgDir = path.join(tmp, 'src-app', 'mfe_packages', name);
      mkdirSync(pkgDir, { recursive: true });
      writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ workspaces: ['src-app/mfe_packages/*'] }));
      writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ name }));
      const cache = path.join(tmp, 'node_modules', '.cache', 'frontx-unit-producer');
      const sibling = path.join(tmp, 'node_modules', '.cache', 'vite');
      mkdirSync(cache, { recursive: true });
      mkdirSync(sibling, { recursive: true });
      writeFileSync(path.join(cache, 'a.js'), '//');
      execSync(script, { cwd: pkgDir, stdio: 'pipe' });
      expect(existsSync(cache)).toBe(false);
      expect(existsSync(sibling)).toBe(true);
    }
  );
});
