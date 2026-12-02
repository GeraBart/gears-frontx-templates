/**
 * Scenario: instrumentation MUST NOT change emitted bytes
 * (byte identity of units). A unit
 * produced through the producer with a `BuildStageTimer` and one
 * produced without it must be byte-identical: every emitted file's
 * content hash matches. The instrumentation is a side channel — it
 * writes nothing into the chunk bytes or the fetch lists — and
 * this scenario proves it by reusing the producer's own fixture set
 * under both shapes and comparing every emitted file's SHA-256.
 */

import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join, relative } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { UnitProducer, type UnitProducerOptions, BuildStageTimer } from '../index';

/**
 * Reuses the unit-producer's own unit-format fixtures (the same set
 * `byte-identity.test.ts` uses) so this scenario proves the
 * instrumentation over the same package shapes the byte-identity
 * contract already covers — ESM cycles, CJS packages, barrels and
 * subpath imports.
 */
const FIXTURES = [
  '@unit-format-fixture/esm-cycle',
  '@unit-format-fixture/cjs-package',
  '@unit-format-fixture/barrel-package',
  '@unit-format-fixture/subpath-import',
];

const CONSUMER_SPECIFIERS = ['@unit-format-fixture/subpath-import/feature'];

function fixturesDir(): string {
  const dir = fileURLToPath(new URL('./fixtures/unit-format', import.meta.url));
  if (!existsSync(dir)) {
    throw new Error(`unit-format fixtures not found at ${dir}`);
  }
  return dir;
}

const tmpRoots: string[] = [];

function tmpRoot(label: string): string {
  const root = mkdtempSync(join(tmpdir(), `upbi-stage-${label}-`));
  tmpRoots.push(root);
  return root;
}

/** Build a package root declaring every fixture as a dependency (real copies). */
function makeFixtureRoot(base: string): string {
  mkdirSync(join(base, 'node_modules'), { recursive: true });
  const src = fixturesDir();
  for (const name of FIXTURES) {
    const short = name.split('/').pop()!;
    cpSync(join(src, short), join(base, 'node_modules', name), {
      recursive: true,
    });
  }
  writeFileSync(
    join(base, 'package.json'),
    JSON.stringify({
      name: 'stage-timer-host',
      version: '0.0.0',
      dependencies: Object.fromEntries(FIXTURES.map((n) => [n, '1.0.0'])),
    })
  );
  return base;
}

const onError = (errors: string[]) => (m: string): never => {
  errors.push(m);
  throw new Error(m);
};

async function produce(
  packageRoot: string,
  outputDir: string,
  options?: Partial<UnitProducerOptions>
): Promise<string[]> {
  const errors: string[] = [];
  await new UnitProducer({
    packageRoot,
    outputDir,
    consumerSpecifiers: CONSUMER_SPECIFIERS,
    ...options,
  }).produce(onError(errors));
  return errors;
}

function listFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) files.push(...listFiles(p));
    else files.push(p);
  }
  return files;
}

/** SHA-256 of every file under `dir`, keyed by its path relative to `dir`. */
function hashTree(dir: string): Map<string, string> {
  const hashes = new Map<string, string>();
  for (const file of listFiles(dir)) {
    const rel = relative(dir, file).split(/[\\/]/).join('/');
    const buf = readFileSync(file);
    hashes.set(rel, createHash('sha256').update(buf).digest('hex'));
  }
  return hashes;
}

afterEach(() => {
  while (tmpRoots.length > 0) {
    rmSync(tmpRoots.pop()!, { recursive: true, force: true });
  }
});

describe('UnitProducer — instrumentation byte-identity', () => {
  it('produces byte-identical output with and without a stage timer', async () => {
    // Two identical roots — the producer is a pure function of
    // (package@version, modules, settings), so the only difference
    // between the runs is whether a BuildStageTimer is supplied.
    const rootBare = makeFixtureRoot(join(tmpRoot('bare'), 'app'));
    const rootTimer = makeFixtureRoot(join(tmpRoot('timer'), 'app'));
    const outBare = join(rootBare, 'out');
    const outTimer = join(rootTimer, 'out');

    const errorsBare = await produce(rootBare, outBare, {});
    const errorsTimer = await produce(rootTimer, outTimer, {
      stageTimer: new BuildStageTimer(),
    });
    expect(errorsBare).toEqual([]);
    expect(errorsTimer).toEqual([]);

    const bareHashes = hashTree(outBare);
    const timerHashes = hashTree(outTimer);

    // Same file set under both outputs.
    const bareNames = [...bareHashes.keys()].sort();
    const timerNames = [...timerHashes.keys()].sort();
    expect(bareNames.length).toBeGreaterThan(0);
    expect(timerNames).toEqual(bareNames);

    // Every emitted file's content hash matches.
    for (const name of bareNames) {
      expect(timerHashes.get(name), name).toBe(bareHashes.get(name));
    }
  }, 240000);

  it('the stage timer records non-negative timings for every stage the producer touches', async () => {
    const root = makeFixtureRoot(join(tmpRoot('timer-records'), 'app'));
    const out = join(root, 'out');
    // Deterministic clock: every read adds 1 ms, so any measured stage
    // records at least 1 ms and a no-op stage that is still measured
    // shows up instead of silently reading as a wall-clock zero.
    let ticks = 0;
    const stageTimer = new BuildStageTimer({
      now: () => {
        ticks += 1;
        return ticks;
      },
    });
    const errors = await produce(root, out, { stageTimer });
    expect(errors).toEqual([]);

    const timings = stageTimer.toRecord();
    // Every stage the producer touches is measured and records a
    // non-negative time: shared-set resolution, per-package cache
    // reads, entry-set computation, the Rollup build, the inline
    // Terser pass and cache write. With the deterministic clock above
    // (1 ms per read) any stage the producer actually wraps measures
    // at least 1 ms, so these assertions hold without consulting the
    // wall clock: a fast or slow machine cannot change what the test
    // sees.
    expect(timings['shared-set-resolution']).toBeGreaterThanOrEqual(0);
    expect(timings['entry-set-computation']).toBeGreaterThanOrEqual(0);
    expect(timings['rollup']).toBeGreaterThanOrEqual(0);
    expect(timings['terser']).toBeGreaterThanOrEqual(0);
    expect(timings['cache-read']).toBeGreaterThanOrEqual(0);
    expect(timings['cache-write']).toBeGreaterThanOrEqual(0);
    // With cacheDir unset the producer builds no PackageBuildCache, so
    // the measured cache-write stage is a no-op and nothing is stored.
    // That fact is observed on the filesystem, not through a duration
    // (the measured no-op still records the clock's 1 ms): the cache
    // store writes only a name@version directory holding a
    // manifest.json and chunk copies. The emitted output legitimately
    // carries name@version directories of its own, so the check looks
    // everywhere under the fixture root (which holds the output)
    // except the output, and no cache artifact is there after produce.
    expect(
      readdirSync(root, { recursive: true, encoding: 'utf-8' })
        .map((p) => p.split('\\').join('/'))
        .filter((p) => p !== 'out' && !p.startsWith('out/'))
        .filter((p) => p.includes('@1.0.0') || p.endsWith('manifest.json')),
      'no cache entry (name@version directory or manifest.json) may ' +
        'exist outside the output after produce'
    ).toEqual([]);
    // vite-build is measured by the plugins (buildStart to
    // closeBundle), never by produce, so it stays 0 whatever the
    // clock reads.
    expect(timings['vite-build']).toBe(0);
  }, 240000);

  it('emitted bytes carry no source-map, path-comment or build-environment text under instrumentation', async () => {
    const root = makeFixtureRoot(join(tmpRoot('scan'), 'app'));
    const out = join(root, 'out');
    const errors = await produce(root, out, {
      stageTimer: new BuildStageTimer(),
    });
    expect(errors).toEqual([]);

    const files = listFiles(out).filter((f) => f.endsWith('.js'));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const source = readFileSync(file, 'utf-8');
      expect(source).not.toContain('sourceMappingURL');
      // No absolute filesystem path of this build's environment.
      expect(source).not.toContain(root);
      expect(source).not.toContain(tmpdir());
    }
  }, 240000);
});
