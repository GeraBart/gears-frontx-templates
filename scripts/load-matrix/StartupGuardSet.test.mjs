import { describe, expect, it } from 'vitest';
import { StartupGuardSet } from './StartupGuardSet.mjs';

const A = 'https://localhost:4173/mfe/a/';
const B = 'https://localhost:4173/mfe/b/';
const AB = 'https://localhost:4173/mfe/ab/';
const entries = [
  { id: 'x.a1', url: `${A}assets/a1.js`, packageRoot: A },
  { id: 'x.a2', url: `${A}assets/a2.js`, packageRoot: A },
  { id: 'x.b', url: `${B}assets/b.js`, packageRoot: B },
  { id: 'x.ab', url: `${AB}assets/ab.js`, packageRoot: AB },
];

describe('StartupGuardSet.classify', () => {
  it('marks an entry a first load unless a request under its package root precedes the session', () => {
    const net = [{ url: 'https://localhost:4173/index.js' }, { url: `${A}mfe-manifest.json` }, { url: `${A}assets/screen.js` }];
    const c = StartupGuardSet.classify(net, net.length, entries);
    expect(c.map((e) => [e.id, e.firstLoad])).toEqual([
      ['x.a1', false],
      ['x.a2', false],
      ['x.b', true],
      ['x.ab', true],
    ]);
    expect(StartupGuardSet.guardedUrls(c)).toEqual([`${A}assets/a1.js`, `${A}assets/a2.js`]);
  });

  it('ignores requests issued at or after the session start and the shell cache-fill re-reads', () => {
    const net = [
      { url: `${A}assets/screen.js`, byShellFill: true },
      { url: `${B}mfe-manifest.json` },
    ];
    const c = StartupGuardSet.classify(net, 1, entries);
    expect(c.every((e) => e.firstLoad)).toBe(true);
  });

  it('the rule is the same whatever the address shape (an absolute per-package origin)', () => {
    const base = [{ id: 'x', url: 'https://localhost:3099/assets/m.js', packageRoot: 'https://localhost:3099' }];
    expect(StartupGuardSet.classify([{ url: 'https://localhost:3099/assets/home.js' }], 1, base)[0].firstLoad).toBe(false);
    expect(StartupGuardSet.classify([{ url: 'https://localhost:3099x/other.js' }], 1, base)[0].firstLoad).toBe(true);
  });
});

describe('StartupGuardSet.summarize', () => {
  const run = (flags, guardedStepMs, fullStepMs) => ({
    entries: flags.map((firstLoad, i) => ({ id: `e${i}`, url: `u${i}`, packageRoot: `r${i}`, firstLoad })),
    guardedStepMs,
    fullStepMs,
  });

  it('counts guarded and first-load entries and takes the median steps', () => {
    const s = StartupGuardSet.summarize([run([false, true, true], 100, 300), run([false, true, true], 120, 340), run([false, true, true], 110, 320)]);
    expect(s).toEqual({
      totalEntries: 3,
      guardedEntries: 1,
      firstLoadEntries: 2,
      fallbackToFullStep: false,
      medianGuardedStepMs: 110,
      medianFullStepMs: 320,
    });
  });

  it('reports the fallback when no entry is guarded', () => {
    const s = StartupGuardSet.summarize([run([true, true], 300, 300)]);
    expect(s.fallbackToFullStep).toBe(true);
    expect(s.guardedEntries).toBe(0);
  });
});
