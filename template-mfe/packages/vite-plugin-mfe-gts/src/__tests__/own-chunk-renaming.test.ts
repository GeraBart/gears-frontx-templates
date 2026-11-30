/**
 * `OwnChunkContentHash.rename` over hand-written output directories: a
 * rewritten chunk and the chunks reaching it take the hash of their final
 * text, an unhashed file keeps its name with its references rewritten,
 * and a reference cycle is named deterministically.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { OwnChunkContentHash } from '../OwnChunkContentHash';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function output(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'own-chunk-renaming-'));
  dirs.push(dir);
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }
  return dir;
}

const run = (dir: string, files: string[], rewrite: Record<string, string>) => {
  const before = OwnChunkContentHash.snapshot(dir, files);
  for (const [file, text] of Object.entries(rewrite)) fs.writeFileSync(path.join(dir, file), text);
  return OwnChunkContentHash.rename({
    distDir: dir,
    skipDir: path.join(dir, 'shared'),
    candidates: files,
    before,
  });
};

describe('OwnChunkContentHash.rename', () => {
  it('names a rewritten chunk and its importers after their final text and rewrites every reference', () => {
    const dir = output({
      'assets/leaf-AAAAAAAA.js': 'import "ui/x";',
      'assets/mid-BBBBBBBB.js': 'import "./leaf-AAAAAAAA.js";',
      'assets/other-CCCCCCCC.js': 'export {};',
      'remoteEntry.js': 'import("./assets/mid-BBBBBBBB.js");import("./assets/other-CCCCCCCC.js");',
      'mf-manifest.json': '{"sync":["assets/leaf-AAAAAAAA.js"]}',
    });
    const files = ['assets/leaf-AAAAAAAA.js', 'assets/mid-BBBBBBBB.js', 'assets/other-CCCCCCCC.js'];
    const { renamed } = run(dir, files, { 'assets/leaf-AAAAAAAA.js': 'import "ui";' });
    const leaf = renamed.get('assets/leaf-AAAAAAAA.js')!;
    const mid = renamed.get('assets/mid-BBBBBBBB.js')!;
    expect(renamed.has('assets/other-CCCCCCCC.js')).toBe(false);
    expect(leaf).toBe(`assets/leaf-${OwnChunkContentHash.hashOf('import "ui";')}.js`);
    const midText = fs.readFileSync(path.join(dir, mid), 'utf-8');
    expect(midText).toBe(`import "./${path.posix.basename(leaf)}";`);
    expect(mid).toBe(`assets/mid-${OwnChunkContentHash.hashOf(midText)}.js`);
    expect(fs.existsSync(path.join(dir, 'assets/leaf-AAAAAAAA.js'))).toBe(false);
    expect(fs.readFileSync(path.join(dir, 'remoteEntry.js'), 'utf-8')).toBe(
      `import("./${mid}");import("./assets/other-CCCCCCCC.js");`
    );
    expect(fs.readFileSync(path.join(dir, 'mf-manifest.json'), 'utf-8')).toBe(`{"sync":["${leaf}"]}`);
  });

  it('renames nothing when no chunk text changed', () => {
    const dir = output({ 'assets/a-AAAAAAAA.js': 'export {};' });
    expect(run(dir, ['assets/a-AAAAAAAA.js'], {}).renamed.size).toBe(0);
  });

  it('names the members of a reference cycle the same way from the same final text', () => {
    const build = (): Map<string, string> => {
      const dir = output({
        'assets/a-AAAAAAAA.js': 'import "./b-BBBBBBBB.js";import "ui/x";',
        'assets/b-BBBBBBBB.js': 'import "./a-AAAAAAAA.js";',
      });
      return new Map(
        run(dir, ['assets/a-AAAAAAAA.js', 'assets/b-BBBBBBBB.js'], {
          'assets/a-AAAAAAAA.js': 'import "./b-BBBBBBBB.js";import "ui";',
        }).renamed
      );
    };
    const first = build();
    expect(first.size).toBe(2);
    expect(first.get('assets/a-AAAAAAAA.js')).not.toBe('assets/a-AAAAAAAA.js');
    expect([...build()]).toEqual([...first]);
  });
});
