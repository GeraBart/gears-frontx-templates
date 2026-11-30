// @cpt-dod:cpt-frontx-dod-unit-test-generation-and-agent-verification-standard-test-convention:p1
import fs from 'node:fs';
import path from 'node:path';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import {
  SHELL_ITEM,
  ownChunksItem,
  evaluate,
  measurePage,
  fixtureEvaluationNew,
  measureOwnChunks,
  runCli,
  measureTree,
} from './size-metric-check.mjs';

/** @type {string | undefined} */
let rootDir;

afterEach(async () => {
  if (rootDir) await rm(rootDir, { recursive: true, force: true });
  rootDir = undefined;
});

async function makeRoot() {
  rootDir = await mkdtemp(path.join(tmpdir(), 'frontx-sizemetric-'));
  return rootDir;
}

async function write(filePath, content) {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, content);
}

/** @param {string} root @param {string[]} [argv] */
function run(root, argv = []) {
  /** @type {string[]} */
  const lines = [];
  const capture = (/** @type {string} */ line) => {
    lines.push(line);
  };
  const exitCode = runCli({ rootDir: root, argv, log: capture, logError: capture });
  return { exitCode, output: lines.join('\n') };
}

const REACT_UNIT = 'export const react = 1; // identical unit bytes everywhere\n';
const FW_UNIT = 'export const fw = 2;\n';
const FW_EXTRA_UNIT = 'export const fwExtra = 3;\n';

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const REACT_LOC = `react@19.0.0/index.${sha(REACT_UNIT).slice(0, 12)}.js`;
const FW_LOC = `fw@1.0.0/index.${sha(FW_UNIT).slice(0, 12)}.js`;
const FW_EXTRA_LOC = `fw@1.0.0/extra.${sha(FW_EXTRA_UNIT).slice(0, 12)}.js`;

const item = (location, bytes) => ({
  location,
  contentHash: sha(bytes),
  answers: [],
  imports: [],
});

// The one entry list the fixture's lifecycle entry names: it lists react's
// unit and fw's index unit — fw's extra unit is emitted but NOT on the
// list, so no page load fetches it.
const ENTRY_UNITS = [item(REACT_LOC, REACT_UNIT), item(FW_LOC, FW_UNIT)];

/**
 * One fixture dist: a manifest holding the unit table and the entry list,
 * own chunks, and a shared dir holding the two listed units and the
 * unlisted fw extra unit (which no page load fetches).
 */
async function writeFixtureDist(dir, { own = 'own-chunk-code', extraUnit = true } = {}) {
  const manifest = {
    id: path.basename(dir),
    metaData: { sharedBase: './shared/' },
    units: ENTRY_UNITS,
    lists: { './lifecycle': { units: ENTRY_UNITS.map((unit) => unit.contentHash), ownChunks: [] } },
  };
  await write(path.join(dir, 'mfe-manifest.json'), JSON.stringify({ manifest }));
  await write(path.join(dir, 'assets', 'remoteEntry.js'), own);
  await write(path.join(dir, 'shared', REACT_LOC), REACT_UNIT);
  await write(path.join(dir, 'shared', FW_LOC), FW_UNIT);
  if (extraUnit) await write(path.join(dir, 'shared', FW_EXTRA_LOC), FW_EXTRA_UNIT);
}

/**
 * One shell dist: a boot chunk embedding the inline boot data
 * (`.run({unitsBase, units, list})`) plus the shared chunk the boot
 * list names.
 */
async function writeShellDist(dir, { unit = REACT_UNIT, unitsBase = './shared/' } = {}) {
  const boot = `x.run(${JSON.stringify({
    unitsBase,
    units: [item(REACT_LOC, REACT_UNIT)],
    list: { units: [sha(REACT_UNIT)], ownChunks: [] },
  })});`;
  await write(path.join(dir, 'assets', 'frontx-shell-boot-AAA.js'), boot);
  await write(path.join(dir, 'assets', 'index-BBB.js'), 'shell app chunk');
  await write(path.join(dir, 'shared', REACT_LOC), unit);
  return boot;
}

/** Bytes of a fixture dist's manifest file. */
const manifestSize = (dist) =>
  Buffer.byteLength(JSON.stringify(JSON.parse(fs.readFileSync(path.join(dist, 'mfe-manifest.json'), 'utf-8')).manifest));

describe('measureOwnChunks', () => {
  it('counts js/css outside the shared dir only', async () => {
    const root = await makeRoot();
    const dist = path.join(root, 'dist');
    await writeFixtureDist(dist);
    expect(measureOwnChunks(dist, 'shared')).toBe(Buffer.byteLength('own-chunk-code'));
  });
});

describe('fixtureEvaluation', () => {
  it('counts own chunks + the listed units only', async () => {
    const root = await makeRoot();
    const dist = path.join(root, 'dist');
    await writeFixtureDist(dist);
    const m = fixtureEvaluationNew(dist);
    // listed: fw index + react index. fw extra NOT listed.
    expect(m.sharedBytes).toBe(Buffer.byteLength(REACT_UNIT) + Buffer.byteLength(FW_UNIT));
    // The manifest, which holds the unit table and the lists, is download bytes.
    expect(m.manifestBytes).toBe(manifestSize(dist));
    expect(m.manifestBytes).toBeGreaterThan(0);
    expect(m.totalBytes).toBe(m.ownChunkBytes + m.manifestBytes + m.sharedBytes);
    expect(m.packages.get('react')).toBe(Buffer.byteLength(REACT_UNIT));
    expect(m.packages.get('fw')).toBe(Buffer.byteLength(FW_UNIT));
  });
});

describe('measurePage', () => {
  it('dedups identical unit bytes across shell and fixtures by content identity', async () => {
    const root = await makeRoot();
    const shell = path.join(root, 'shell-dist');
    const f1 = path.join(root, 'f1');
    const f2 = path.join(root, 'f2');
    const boot = await writeShellDist(shell);
    await writeFixtureDist(f1, { own: 'own-f1' });
    await writeFixtureDist(f2, { own: 'own-f2' });
    const page = measurePage({
      shellDist: shell,
      fixtures: [
        { name: 'f1', distDir: f1 },
        { name: 'f2', distDir: f2 },
      ],
    });
    // The react unit is byte-identical across shell and both fixtures:
    // counted once. fw's unlisted extra unit is not in the set.
    const expected =
      Buffer.byteLength(boot) +
      Buffer.byteLength('shell app chunk') +
      Buffer.byteLength(REACT_UNIT) +
      Buffer.byteLength(FW_UNIT) +
      Buffer.byteLength('own-f1') +
      Buffer.byteLength('own-f2') +
      manifestSize(f1) +
      manifestSize(f2);
    expect(page.totalUniqueBytes).toBe(expected);
    expect(page.items.get('react')).toBe(Buffer.byteLength(REACT_UNIT));
    expect(page.items.get('fw')).toBe(Buffer.byteLength(FW_UNIT));
    expect(page.items.get(SHELL_ITEM)).toBe(Buffer.byteLength(boot) + Buffer.byteLength('shell app chunk'));
    expect(page.items.get(ownChunksItem('f1'))).toBe(Buffer.byteLength('own-f1') + manifestSize(f1));
    expect(page.items.get(ownChunksItem('f2'))).toBe(Buffer.byteLength('own-f2') + manifestSize(f2));
  });
});

describe('measurePage unitsBase shapes', () => {
  for (const unitsBase of ['./shared/', '/shared/', '/app/shared/', 'https://cdn.example/x/shared/']) {
    it(`finds the units directory for unitsBase ${unitsBase}`, async () => {
      const root = await makeRoot();
      const shell = path.join(root, 'shell-dist');
      const boot = await writeShellDist(shell, { unitsBase });
      const page = measurePage({ shellDist: shell, fixtures: [] });
      expect(page.items.get(SHELL_ITEM)).toBe(Buffer.byteLength(boot) + Buffer.byteLength('shell app chunk'));
      expect(page.items.get('react')).toBe(Buffer.byteLength(REACT_UNIT));
    });
  }
});

// One tree: items summing to 1000 bytes, one fixture.
const TREE = (items = { react: 400, fw: 300, [SHELL_ITEM]: 200, 'f1 (own chunks)': 100 }, evalBytes = 900) => ({
  page: { totalUniqueBytes: Object.values(items).reduce((a, b) => a + b, 0), items },
  fixtures: new Map([['f1', { evalBytes }]]),
});

describe('evaluate — head against the merge base at the noise margin', () => {
  it('passes on shrink, equal and growth within the margin', () => {
    const base = TREE();
    expect(evaluate({ base, exceptions: {}, head: TREE({ react: 300, fw: 300, [SHELL_ITEM]: 100, 'f1 (own chunks)': 100 }) }).failures).toEqual([]);
    expect(evaluate({ base, exceptions: {}, head: TREE() }).failures).toEqual([]);
    const grown = evaluate({ base, exceptions: {}, head: TREE({ react: 460, fw: 300, [SHELL_ITEM]: 200, 'f1 (own chunks)': 100 }) });
    expect(grown.failures).toEqual([]); // react +15% exactly, total +6%
    expect(grown.rows.page.status).toMatch(/within the 15% noise margin/);
  });

  it('fails an item that exceeds the base by more than the margin when no exception names it', () => {
    const { failures, rows } = evaluate({
      base: TREE(),
      exceptions: {},
      head: TREE({ react: 461, fw: 300, [SHELL_ITEM]: 200, 'f1 (own chunks)': 100 }),
    });
    expect(failures.join('\n')).toMatch(/react \(400 -> 461, allowed 460\)/);
    expect(rows.page.status).toMatch(/FAIL/);
  });

  it('fails a new item (base 0) with no exception, and passes it with a reason', () => {
    const head = TREE({ react: 400, fw: 300, [SHELL_ITEM]: 200, 'f1 (own chunks)': 100, extra: 10 });
    expect(evaluate({ base: TREE(), exceptions: {}, head }).failures.join('\n')).toMatch(/extra \(0 -> 10/);
    const ok = evaluate({ base: TREE(), exceptions: { extra: 'new dependency' }, head });
    expect(ok.failures).toEqual([]);
    expect(ok.rows.page.status).toMatch(/exempted/);
  });

  it('passes growth beyond the margin when every item over it carries a reason', () => {
    const { failures, rows } = evaluate({
      base: TREE(),
      exceptions: { react: 'bigger jsx runtime' },
      head: TREE({ react: 800, fw: 300, [SHELL_ITEM]: 200, 'f1 (own chunks)': 100 }),
    });
    expect(failures).toEqual([]);
    expect(rows.page.status).toMatch(/exempted/);
  });

  it('an exception with an empty reason covers nothing', () => {
    const { failures } = evaluate({
      base: TREE(),
      exceptions: { react: '  ' },
      head: TREE({ react: 800, fw: 300, [SHELL_ITEM]: 200, 'f1 (own chunks)': 100 }),
    });
    expect(failures).toHaveLength(1);
  });

  it('reports evaluation per extension with no pass/fail', () => {
    const { failures, rows } = evaluate({ base: TREE(), exceptions: {}, head: TREE(undefined, 3000) });
    expect(failures).toEqual([]);
    expect(rows.fixtures[0]).toMatchObject({ name: 'f1', base: 900, head: 3000 });
  });
});

describe('runCli', () => {
  /** Writes one built tree (shell + fixture f1) under `root`; `unit` changes the shared unit's bytes. */
  async function writeTree(root, { own = 'own-chunk-code', extraShell } = {}) {
    const mfeBase = path.join(root, 'template-mfe', 'src-app', 'mfe_packages');
    await write(path.join(mfeBase, 'f1', 'mfe.json'), '{}');
    await writeFixtureDist(path.join(mfeBase, 'f1', 'dist'), { own });
    const shellDist = path.join(root, 'template-shell', 'dist');
    await writeShellDist(shellDist);
    if (extraShell !== undefined) await write(path.join(shellDist, 'assets', 'more-CCC.js'), extraShell);
  }

  it('measures a tree: page incl. shell, items and per-fixture evaluation', async () => {
    const root = await makeRoot();
    await writeTree(root);
    const measured = measureTree(root);
    expect(measured.page.totalUniqueBytes).toBeGreaterThan(0);
    expect(measured.page.items[SHELL_ITEM]).toBeGreaterThan(0);
    expect(measured.page.items.react).toBeGreaterThan(0);
    expect(measured.fixtures.get('f1').evalBytes).toBeGreaterThan(0);
    expect(Object.values(measured.page.items).reduce((a, b) => a + b, 0)).toBe(measured.page.totalUniqueBytes);
  });

  it('fails when the shell build carries no inline boot data', async () => {
    const root = await makeRoot();
    await write(path.join(root, 'template-shell', 'dist', 'assets', 'index-BBB.js'), 'shell app chunk');
    const base = await mkdtemp(path.join(tmpdir(), 'frontx-sizemetric-base-'));
    try {
      const out = run(root, ['--base-root', base]);
      expect(out.exitCode).toBe(1);
      expect(out.output).toMatch(/no inline boot data/);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it('passes when base and head are the same build (ratio 1), and prints both trees', async () => {
    const root = await makeRoot();
    await writeTree(root);
    const out = run(root, ['--base-root', root]);
    expect(out.exitCode).toBe(0);
    expect(out.output).toMatch(/PASS/);
    expect(out.output).toMatch(/head: page download/);
    expect(out.output).toMatch(/base: page download/);
    expect(out.output).toMatch(/eval f1/i);
  });

  describe('growth against a separate base tree', () => {
    /** @type {string} */
    let base;
    afterEach(async () => {
      if (base) await rm(base, { recursive: true, force: true });
    });
    const growthRun = async (extra, argv = [], exceptions) => {
      const root = await makeRoot();
      base = await mkdtemp(path.join(tmpdir(), 'frontx-sizemetric-base-'));
      await writeTree(base);
      await writeTree(root, { extraShell: extra });
      if (exceptions) await write(path.join(root, 'template-mfe', 'size-gate-exceptions.json'), JSON.stringify(exceptions));
      return run(root, ['--base-root', base, ...argv]);
    };

    it('fails growth beyond the margin that no exception names', async () => {
      const out = await growthRun('x'.repeat(5000));
      expect(out.exitCode).toBe(1);
      expect(out.output).toMatch(/FAIL/);
      expect(out.output).toMatch(new RegExp(SHELL_ITEM));
    });

    it('passes growth within the margin', async () => {
      const out = await growthRun('x');
      expect(out.exitCode).toBe(0);
    });

    it('passes growth beyond the margin that an exception names with a reason', async () => {
      const out = await growthRun('x'.repeat(5000), [], { [SHELL_ITEM]: 'new shell feature' });
      expect(out.exitCode).toBe(0);
      expect(out.output).toMatch(/exempted/i);
    });

    it('report-only reports the growth and exits 0', async () => {
      const out = await growthRun('x'.repeat(5000), ['--report-only']);
      expect(out.exitCode).toBe(0);
      expect(out.output).toMatch(/EXCEEDS \(report only\)/);
    });
  });

  it('fails closed with a message naming the override when no base tree is given, and reports head alone under report-only', async () => {
    const root = await makeRoot();
    await writeTree(root);
    const failed = run(root, []);
    expect(failed.exitCode).toBe(1);
    expect(failed.output).toMatch(/no merge base tree.*loading-model-change/s);
    const reported = run(root, ['--report-only']);
    expect(reported.exitCode).toBe(0);
    expect(reported.output).toMatch(/head alone is reported/);
  });

  it('fails naming the override when the base tree cannot be measured, and reports head alone under report-only', async () => {
    const root = await makeRoot();
    await writeTree(root);
    const base = await mkdtemp(path.join(tmpdir(), 'frontx-sizemetric-base-'));
    try {
      const failed = run(root, ['--base-root', base]);
      expect(failed.exitCode).toBe(1);
      expect(failed.output).toMatch(/cannot be measured.*loading-model-change/s);
      expect(run(root, ['--base-root', base, '--report-only']).exitCode).toBe(0);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
});
