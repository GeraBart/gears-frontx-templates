import { describe, expect, it } from 'vitest';
import { StartupGuardSet } from './StartupGuardSet.mjs';

const SHELL = 'https://localhost:4173/';
const A = 'https://localhost:4173/mfe/a/';
const B = 'https://localhost:4173/mfe/b/';
const AB = 'https://localhost:4173/mfe/ab/';
const entries = [
  { id: 'x.a1', url: `${A}assets/a1.js`, packageRoot: A },
  { id: 'x.a2', url: `${A}assets/a2.js`, packageRoot: A },
  { id: 'x.b', url: `${B}assets/b.js`, packageRoot: B },
  { id: 'x.ab', url: `${AB}assets/ab.js`, packageRoot: AB },
];
/** The files each package's manifest names (module, an own chunk, a unit). */
const packages = [A, B, AB].map((root) => ({
  packageRoot: root,
  files: [`${root}assets/${root.split('/').at(-2)}.js`, `${root}assets/chunk.js`, `${root}shared/unit.js`],
}));
packages[0].files.push(`${A}assets/a1.js`, `${A}assets/a2.js`);

const ok = (url, extra = {}) => ({ url, end: 1, status: 200, ...extra });

describe('StartupGuardSet.classify', () => {
  it('marks an entry a first load unless a successful request for a file its manifest names precedes the session', () => {
    const net = [ok('https://localhost:4173/index.js'), ok(`${A}assets/chunk.js`)];
    const c = StartupGuardSet.classify(net, net.length, entries, packages, { shellRoot: SHELL });
    expect(c.map((e) => [e.id, e.firstLoad])).toEqual([
      ['x.a1', false],
      ['x.a2', false],
      ['x.b', true],
      ['x.ab', true],
    ]);
    expect(StartupGuardSet.guardedUrls(c)).toEqual([`${A}assets/a1.js`, `${A}assets/a2.js`]);
  });

  it('a request under the package root for a file its manifest does not name is not a load (a label dictionary)', () => {
    const net = [ok(`${A}labels/en.json`), ok(`${B}mfe-manifest.json`), ok(`${A}`)];
    const c = StartupGuardSet.classify(net, net.length, entries, packages, { shellRoot: SHELL });
    expect(c.every((e) => e.firstLoad)).toBe(true);
  });

  it.each([
    ['a failed request', { failed: true }],
    ['a request still in flight', { end: undefined }],
    ['a non-2xx response', { status: 404 }],
  ])('%s for a named file does not count', (_name, patch) => {
    const net = [ok(`${A}assets/chunk.js`, patch)];
    const c = StartupGuardSet.classify(net, 1, entries, packages, { shellRoot: SHELL });
    expect(c.find((e) => e.id === 'x.a1').firstLoad).toBe(true);
  });

  it('a request that recorded no status counts when it finished', () => {
    const net = [{ url: `${A}assets/chunk.js`, end: 1 }];
    expect(StartupGuardSet.classify(net, 1, entries, packages, { shellRoot: SHELL })[0].firstLoad).toBe(false);
  });

  it('ignores requests issued at or after the session start, the shell cache-fill re-reads and a fragment on the address', () => {
    const net = [ok(`${A}assets/chunk.js`, { byShellFill: true }), ok(`${B}assets/chunk.js`)];
    expect(StartupGuardSet.classify(net, 1, entries, packages, { shellRoot: SHELL }).every((e) => e.firstLoad)).toBe(true);
    const hashed = [ok(`${A}assets/chunk.js#frag`)];
    expect(StartupGuardSet.classify(hashed, 1, entries, packages, { shellRoot: SHELL })[0].firstLoad).toBe(false);
  });

  it('a file that the manifests of two packages both name decides for neither', () => {
    const shared = `https://localhost:4173/shared/unit.js`;
    const pk = [
      { packageRoot: A, files: [`${A}assets/a1.js`, shared] },
      { packageRoot: B, files: [`${B}assets/b.js`, shared] },
    ];
    const two = [entries[0], entries[2]];
    const c = StartupGuardSet.classify([ok(shared)], 1, two, pk, { shellRoot: SHELL });
    expect(c.every((e) => e.firstLoad)).toBe(true);
    const own = StartupGuardSet.classify([ok(`${B}assets/b.js`)], 1, two, pk, { shellRoot: SHELL });
    expect(own.map((e) => e.firstLoad)).toEqual([true, false]);
  });

  it('the rule is the same whatever the address shape (an absolute per-package origin)', () => {
    const root = 'https://localhost:3099/';
    const one = [{ id: 'x', url: `${root}assets/m.js`, packageRoot: root }];
    const pk = [{ packageRoot: root, files: [`${root}assets/m.js`, `${root}assets/home.js`] }];
    expect(StartupGuardSet.classify([ok(`${root}assets/home.js`)], 1, one, pk)[0].firstLoad).toBe(false);
    expect(StartupGuardSet.classify([ok('https://localhost:3099x/assets/home.js')], 1, one, pk)[0].firstLoad).toBe(true);
  });

  it('an unslashed package address and one carrying a query or hash name the same package directory', () => {
    const pk = [{ packageRoot: A, files: [`${A}assets/chunk.js`] }];
    for (const spelled of ['https://localhost:4173/mfe/a', 'https://localhost:4173/mfe/a?v=1#h']) {
      const one = [{ id: 'x', url: `${A}assets/chunk.js`, packageRoot: spelled }];
      expect(StartupGuardSet.classify([ok(`${A}assets/chunk.js`)], 1, one, pk)[0].firstLoad).toBe(false);
    }
  });

  it('fails closed when package addresses overlap, when one is the shell root, or when no record names an entry package', () => {
    const outer = { id: 'o', url: `${A}o.js`, packageRoot: A };
    const inner = { id: 'i', url: `${A}inner/i.js`, packageRoot: `${A}inner/` };
    expect(() => StartupGuardSet.classify([], 0, [outer, inner], packages, { shellRoot: SHELL })).toThrow(/contains the package address/);
    const atRoot = { id: 'r', url: `${SHELL}r.js`, packageRoot: 'https://localhost:4173' };
    expect(() => StartupGuardSet.classify([], 0, [atRoot], packages, { shellRoot: SHELL })).toThrow(/shell origin root/);
    expect(() => StartupGuardSet.classify([], 0, [entries[0]], [], { shellRoot: SHELL })).toThrow(/no package record names/);
  });

  it('two entries of one package are not an overlap', () => {
    expect(() => StartupGuardSet.classify([], 0, [entries[0], entries[1]], packages, { shellRoot: SHELL })).not.toThrow();
  });
});

describe('StartupGuardSet.measure', () => {
  /** A clock the test advances, and a waitFor that applies the scripted network events at each tick. */
  const setup = ({ script, classified }) => {
    let clock = 1000;
    let tick = 0;
    const net = [];
    const waitFor = async (condition) => {
      for (let i = 0; i < 20; i++) {
        if (condition()) return;
        clock += 50;
        script[tick++]?.(net, clock);
      }
      throw new Error('timeout');
    };
    return { net, waitFor, now: () => clock, classified };
  };
  const entry = (id, firstLoad) => ({ id, url: `https://h/${id}.js`, packageRoot: 'https://h/', firstLoad });
  const issue = (net, ...ids) => ids.forEach((id) => net.push({ url: `https://h/${id}.js`, end: undefined }));
  const finish = (net, id, extra = {}) => Object.assign([...net].reverse().find((r) => r.url === `https://h/${id}.js`), { end: 1, status: 200, ...extra });

  it('the guarded step ends before a slower first-load entry, so it is shorter than the full step', async () => {
    const classified = [entry('g1', false), entry('g2', false), entry('f', true)];
    const s = setup({
      classified,
      script: [
        (net) => finish(net, 'g1'),
        (net) => finish(net, 'g2'),
        () => {},
        (net) => finish(net, 'f'),
      ],
    });
    issue(s.net, 'g1', 'g2', 'f');
    const run = await StartupGuardSet.measure({ net: s.net, sessionStart: 0, entries: classified, t0: 1000, now: s.now, waitFor: s.waitFor });
    expect(run.guardedStepMs).toBe(100);
    expect(run.fullStepMs).toBe(200);
    expect(run.guardedStepMs).toBeLessThan(run.fullStepMs);
    expect(run.entries).toEqual(classified);
  });

  it('with no guarded entry the guarded step is the full step', async () => {
    const classified = [entry('f1', true), entry('f2', true)];
    const s = setup({ classified, script: [(net) => finish(net, 'f1'), (net) => finish(net, 'f2')] });
    issue(s.net, 'f1', 'f2');
    const run = await StartupGuardSet.measure({ net: s.net, sessionStart: 0, entries: classified, t0: 1000, now: s.now, waitFor: s.waitFor });
    expect(run.guardedStepMs).toBe(run.fullStepMs);
    expect(StartupGuardSet.summarize([run]).fallbackToFullStep).toBe(true);
  });

  it('a first-load entry that never finishes throws', async () => {
    const classified = [entry('g', false), entry('f', true)];
    const s = setup({ classified, script: [(net) => finish(net, 'g')] });
    issue(s.net, 'g', 'f');
    await expect(
      StartupGuardSet.measure({ net: s.net, sessionStart: 0, entries: classified, t0: 1000, now: s.now, waitFor: s.waitFor }),
    ).rejects.toThrow('timeout');
  });

  it('a failed entry request is an error, and so is a non-2xx answer', async () => {
    const classified = [entry('g', false), entry('f', true)];
    const failed = setup({ classified, script: [(net) => finish(net, 'g'), (net) => finish(net, 'f', { failed: true, status: undefined })] });
    issue(failed.net, 'g', 'f');
    await expect(
      StartupGuardSet.measure({ net: failed.net, sessionStart: 0, entries: classified, t0: 1000, now: failed.now, waitFor: failed.waitFor }),
    ).rejects.toThrow(/https:\/\/h\/f\.js failed/);
    const notFound = setup({ classified, script: [(net) => finish(net, 'g', { status: 404 }), (net) => finish(net, 'f')] });
    issue(notFound.net, 'g', 'f');
    await expect(
      StartupGuardSet.measure({ net: notFound.net, sessionStart: 0, entries: classified, t0: 1000, now: notFound.now, waitFor: notFound.waitFor }),
    ).rejects.toThrow(/answered 404/);
  });

  it('counts only requests issued after the session start', async () => {
    const classified = [entry('g', false)];
    const s = setup({ classified, script: [(net) => finish(net, 'g')] });
    s.net.push({ url: 'https://h/g.js', end: 1, status: 200 }); // before the session: not counted
    issue(s.net, 'g');
    const sessionStart = 1;
    const run = await StartupGuardSet.measure({ net: s.net, sessionStart, entries: classified, t0: 1000, now: s.now, waitFor: s.waitFor });
    expect(run.fullStepMs).toBe(50);
  });
});

describe('StartupGuardSet.summarize', () => {
  const run = (flags, guardedStepMs, fullStepMs) => ({
    entries: flags.map((firstLoad, i) => ({ id: `e${i}`, url: `u${i}`, packageRoot: `r${i}`, firstLoad })),
    guardedStepMs,
    fullStepMs,
  });

  it('counts guarded and first-load entries, names the guarded set and takes the median steps', () => {
    const s = StartupGuardSet.summarize([run([false, true, true], 100, 300), run([false, true, true], 120, 340), run([false, true, true], 110, 320)]);
    expect(s).toEqual({
      totalEntries: 3,
      guardedEntries: 1,
      firstLoadEntries: 2,
      guardedEntryIds: ['e0'],
      fallbackToFullStep: false,
      medianGuardedStepMs: 110,
      medianFullStepMs: 320,
    });
  });

  it('reports the fallback when no entry is guarded', () => {
    const s = StartupGuardSet.summarize([run([true, true], 300, 300)]);
    expect(s.fallbackToFullStep).toBe(true);
    expect(s.guardedEntries).toBe(0);
    expect(s.guardedEntryIds).toEqual([]);
  });

  it('fails closed when the runs of a cell classify different sets', () => {
    expect(() => StartupGuardSet.summarize([run([false, true], 100, 300), run([true, true], 300, 300)])).toThrow(/run 2 guarded.*fails closed/);
    expect(() => StartupGuardSet.summarize([run([false, true], 100, 300), run([true, false], 100, 300)])).toThrow(/fails closed/);
    expect(() => StartupGuardSet.summarize([])).toThrow(/no startup run/);
  });
});
