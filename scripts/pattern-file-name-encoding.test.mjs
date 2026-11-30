// @cpt-dod:cpt-frontx-dod-unit-test-generation-and-agent-verification-standard-test-convention:p1
import crypto from 'node:crypto';
import path from 'node:path';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import { fixtureEvaluationNew } from './size-metric-check.mjs';
import { checkOutputLists } from './shared-unit-reach.mjs';

/** @type {string | undefined} */
let rootDir;

afterEach(async () => {
  if (rootDir) await rm(rootDir, { recursive: true, force: true });
  rootDir = undefined;
});

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

// A list spells a pattern file's location percent-encoded; the file is
// written at the decoded path. The build output of a pattern import over
// `locales/a b.js` and `locales/é.js` has exactly this shape.
const FILES = [
  { encoded: 'lazy-kit@1.0.0/locales/a%20b.js', decoded: 'lazy-kit@1.0.0/locales/a b.js', bytes: "export default 'space';\n" },
  { encoded: 'lazy-kit@1.0.0/locales/%C3%A9.js', decoded: 'lazy-kit@1.0.0/locales/é.js', bytes: "export default 'accent';\n" },
];

async function writeDist(dir) {
  const units = FILES.map((f) => ({ location: f.encoded, contentHash: sha(f.bytes), answers: [], imports: [] }));
  const lists = {
    './lifecycle': { units: [], ownChunks: [], lazy: ['lazy-kit'] },
    'lazy-kit': { units: [], ownChunks: [], patterns: FILES.map((f) => f.encoded) },
  };
  FILES.forEach((f, i) => {
    lists[f.encoded] = { units: [units[i].contentHash], ownChunks: [] };
  });
  const manifest = { id: 'fixture', metaData: { sharedBase: './shared/' }, units, lists };
  await mkdir(path.join(dir, 'assets'), { recursive: true });
  await writeFile(path.join(dir, 'mfe-manifest.json'), JSON.stringify({ manifest }));
  await writeFile(path.join(dir, 'assets', 'remoteEntry.js'), 'own');
  for (const f of FILES) {
    await mkdir(path.dirname(path.join(dir, 'shared', f.decoded)), { recursive: true });
    await writeFile(path.join(dir, 'shared', f.decoded), f.bytes);
  }
}

describe('a pattern file whose name needs percent-encoding', () => {
  it('is found by the size gate and passes the list-completeness output check', async () => {
    rootDir = await mkdtemp(path.join(tmpdir(), 'frontx-pattern-encoding-'));
    await writeDist(rootDir);
    const evaluation = fixtureEvaluationNew(rootDir);
    expect(evaluation.unitFiles.some((u) => u.path.endsWith('a b.js'))).toBe(true);
    expect(evaluation.unitFiles.some((u) => u.path.endsWith('é.js'))).toBe(true);
    expect(checkOutputLists(evaluation.manifest, evaluation.base)).toEqual([]);
  });
});
