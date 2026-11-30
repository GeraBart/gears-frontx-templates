/**
 * A real build of a fixture MFE whose lazily imported shared package makes
 * a pattern import (``import(`./locales/${l}.js`)``) over files whose names
 * need percent-encoding (`a b.js`, `é.js`). A list spells such a location
 * encoded and the file is written at the decoded path; everything that
 * joins the shared directory with a list location resolves it the same way:
 * the build report, the size gate's evaluation, and the list-completeness
 * gate's output check.
 *
 * The build runs `vite build` in a child process in a private copy of
 * `fixtures/lazy-shared-package`, as `lazy-shared-package.test.ts` does.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { copyFixture, installPackage, type FixtureRun } from './helpers/fixtureRun';
import { readJson } from './helpers/files';
import { outputOf, runViteBuild } from './helpers/vite';

const scriptsDir = fileURLToPath(new URL('../../../../../scripts/', import.meta.url));

let run: FixtureRun;
let outDir = '';

beforeAll(() => {
  run = copyFixture('lazy-shared-package');
  installPackage(run, 'lazy-kit', { exports: { '.': './index.js' } }, {
    'index.js':
      "export const label = 'lazy-kit';\nexport const load = (l) => import(`./locales/${l}.js`);\n",
    'locales/a b.js': "export default 'space';\n",
    'locales/é.js': "export default 'accent';\n",
  });
  outDir = path.join(run.dir, 'out');
  const result = runViteBuild({
    cwd: run.dir,
    args: ['--outDir', outDir, '--logLevel', 'info'],
    env: run.env,
  });
  if (result.error || result.status !== 0) {
    throw new Error(`vite build exited with ${result.status ?? result.signal}\n${outputOf(result).slice(-3000)}`);
  }
}, 150_000);

afterAll(() => {
  run?.remove();
});

interface Manifest {
  manifest: {
    units?: Array<{ location: string }>;
    lists?: Record<string, { patterns?: string[] }>;
  };
}

describe('a pattern file whose name needs percent-encoding', () => {
  it('is listed at its encoded location and written at the decoded path', () => {
    const { manifest } = readJson<Manifest>(path.join(outDir, 'mfe-manifest.json'));
    const encoded = ['lazy-kit@1.0.0/locales/%C3%A9.js', 'lazy-kit@1.0.0/locales/a%20b.js'];
    expect((manifest.units ?? []).map((u) => u.location).filter((l) => l.includes('/locales/')).sort()).toEqual(encoded);
    expect(Object.keys(manifest.lists ?? {})).toEqual(expect.arrayContaining(encoded));
    expect(manifest.lists?.['lazy-kit']?.patterns).toEqual(encoded);
    const files = walk(outDir);
    expect(files.some((f) => f.endsWith(`${path.sep}lazy-kit@1.0.0${path.sep}locales${path.sep}a b.js`))).toBe(true);
    expect(files.some((f) => f.endsWith(`${path.sep}locales${path.sep}é.js`))).toBe(true);
    expect(files.some((f) => f.includes('%'))).toBe(false);
  });

  it('is counted by the build report', () => {
    const report = readJson<{ packages: Array<{ name: string; reachableBytes: number; reachableChunks: number }> }>(
      path.join(outDir, 'mfe-build-report.json')
    );
    const kit = report.packages.find((p) => p.name === 'lazy-kit');
    expect(kit, JSON.stringify(report.packages)).toBeDefined();
    const patternBytes = ['a b.js', 'é.js']
      .map((f) => fs.statSync(path.join(walkDir(outDir, 'lazy-kit@1.0.0'), 'locales', f)).size)
      .reduce((a, b) => a + b, 0);
    expect(kit!.reachableBytes).toBeGreaterThanOrEqual(patternBytes);
  });

  it('is found by the size gate and passes the list-completeness output check', async () => {
    const { fixtureEvaluationNew } = await import(path.join(scriptsDir, 'size-metric-check.mjs'));
    const { checkOutputLists } = await import(path.join(scriptsDir, 'shared-unit-reach.mjs'));
    const evaluation = fixtureEvaluationNew(outDir);
    expect(evaluation.unitFiles.some((u: { path: string }) => u.path.endsWith('a b.js'))).toBe(true);
    expect(checkOutputLists(evaluation.manifest, evaluation.base)).toEqual([]);
  });
});

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    return e.isDirectory() ? walk(full) : [full];
  });
}

function walkDir(dir: string, name: string): string {
  const found = walk(dir).find((f) => f.includes(`${path.sep}${name}${path.sep}locales${path.sep}`));
  if (found === undefined) throw new Error(`no ${name}/locales under ${dir}`);
  return path.dirname(path.dirname(found));
}
