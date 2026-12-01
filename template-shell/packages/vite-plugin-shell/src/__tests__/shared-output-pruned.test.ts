/**
 * Real build of a scratch host whose shared package carries a second
 * entry that imports another package: the producer builds both and the
 * lists name them, but nothing the page can request imports that entry. The shared directory
 * holds the units the page can request — the lazy target a reached unit
 * imports included — and every unit the import map answers the host
 * chunks with is there.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { build } from 'vite';
import { afterEach, describe, expect, it } from 'vitest';

import { vitePluginShell } from '../index';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function put(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

const filesUnder = (dir: string, base = dir): string[] =>
  fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((e) =>
      e.isDirectory() ? filesUnder(path.join(dir, e.name), base) : [path.relative(base, path.join(dir, e.name))]
    )
    .sort();

function installPackage(
  root: string,
  name: string,
  manifest: Record<string, unknown>,
  files: Record<string, string>
): void {
  const dir = path.join(root, 'node_modules', name);
  put(path.join(dir, 'package.json'), JSON.stringify({ name, version: '1.0.0', type: 'module', ...manifest }));
  for (const [file, text] of Object.entries(files)) put(path.join(dir, file), text);
}

describe('the shared output of a real host build', () => {
  it('holds exactly the units the host lists reference', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'shell-pruned-')));
    dirs.push(root);
    put(
      path.join(root, 'package.json'),
      JSON.stringify({ name: 'host', version: '0.0.0', type: 'module', dependencies: { ui: '1.0.0' } })
    );
    put(
      path.join(root, 'index.html'),
      '<!doctype html><html><head></head><body><script type="module" src="/src/main.js"></script></body></html>\n'
    );
    put(path.join(root, 'src', 'main.js'), "import { A, loadLazy } from 'ui';\nconsole.log(A, loadLazy);\n");
    installPackage(
      root,
      'ui',
      { sideEffects: false, dependencies: { heavy: '1.0.0' }, exports: { '.': './index.js', './extra': './extra.js' } },
      {
        'index.js': "export const A = 1;\nexport const loadLazy = () => import('./lazy.js');\n",
        'lazy.js': 'export const L = 2;\n',
        'extra.js': "import { H } from 'heavy';\nexport const X = H;\n",
      }
    );
    installPackage(root, 'heavy', { main: './index.js' }, { 'index.js': 'export const H = 3;\n' });

    await build({
      root,
      logLevel: 'silent',
      plugins: [vitePluginShell({ cacheDir: path.join(root, '.cache') })],
      build: { outDir: 'dist', emptyOutDir: true },
    });

    const dist = path.join(root, 'dist');
    const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf-8');
    const map = JSON.parse(html.match(/<script type="importmap"[^>]*>(.*?)<\/script>/)![1]) as {
      imports: Record<string, string>;
      scopes?: Record<string, Record<string, string>>;
    };
    const shared = filesUnder(path.join(dist, 'shared')).map((f) => f.split(path.sep).join('/'));

    // Every unit the import map points at, scopes included, is there.
    const urls = [...Object.values(map.imports), ...Object.values(map.scopes ?? {}).flatMap((s) => Object.values(s))];
    for (const url of urls) {
      expect(shared).toContain(decodeURIComponent(url.replace(/^.*?shared\//, '')));
    }
    // The lazy target a reached unit imports stays; a unit nothing reaches is gone.
    expect(shared.some((f) => f.startsWith('ui@') && f.includes('lazy'))).toBe(true);
    expect(shared.some((f) => f.startsWith('heavy@'))).toBe(false);
    expect(shared.some((f) => f.includes('extra'))).toBe(false);
  });
});
