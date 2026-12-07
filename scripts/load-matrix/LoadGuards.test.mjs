import { describe, expect, it } from 'vitest';
import { LoadGuards } from './LoadGuards.mjs';

const cell = { profile: 'fast-4g', protocol: 'h2', compression: 'gzip' };

describe('LoadGuards — every guard judges head against the merge base at the noise margin', () => {
  const g = new LoadGuards({ noiseMargin: 0.15 });

  it('judgeBoot: head within the noise margin of the base passes, at the edge included', () => {
    const r = g.judgeBoot({ headMs: 2300, baseMs: 2000, ...cell });
    expect(r.pass).toBe(true);
    expect(r.allowed).toBe(2300);
    expect(r.baseMs).toBe(2000);
    expect(r.ratio).toBeCloseTo(1.15);
  });

  it('judgeBoot: head faster than the base passes', () => {
    expect(g.judgeBoot({ headMs: 1500, baseMs: 2000, ...cell }).pass).toBe(true);
  });

  it('judgeBoot fails when head exceeds the base by more than the noise margin', () => {
    const r = g.judgeBoot({ headMs: 2301, baseMs: 2000, ...cell });
    expect(r.pass).toBe(false);
    expect(r.finding).toMatch(/shell boot/);
    expect(r.finding).toMatch(/merge base 2000ms/);
    expect(r.finding).toMatch(/allowed 2300ms/);
  });

  it('judgeStartupExtensions: own guard, same margin', () => {
    expect(g.judgeStartupExtensions({ headMs: 3450, baseMs: 3000, ...cell }).pass).toBe(true);
    const r = g.judgeStartupExtensions({ headMs: 3451, baseMs: 3000, ...cell });
    expect(r.pass).toBe(false);
    expect(r.finding).toMatch(/shell \+ startup extensions/);
  });

  it('judgeSession: each session kind against its own base', () => {
    expect(g.judgeSession({ headMs: 2875, baseMs: 2500, sessionKind: 'shell+1', ...cell }).pass).toBe(true);
    const r = g.judgeSession({ headMs: 6901, baseMs: 6000, sessionKind: 'shell+5-sequential', ...cell });
    expect(r.pass).toBe(false);
    expect(r.finding).toMatch(/session shell\+5-sequential/);
  });

  it('judgeMfeLoadToMount: judges boot + first screen, within and beyond the noise margin', () => {
    const parts = (headBootMs, headMfeMs) => ({ headBootMs, headMfeMs, baseBootMs: 9000, baseMfeMs: 1000, ...cell });
    const within = g.judgeMfeLoadToMount(parts(9500, 1650));
    expect(within.pass).toBe(true);
    expect(within.baseMs).toBe(10000);
    expect(within.headMs).toBe(11150);
    expect(within.allowed).toBe(11500);
    const edge = g.judgeMfeLoadToMount(parts(9500, 2000));
    expect(edge.pass).toBe(true);
    const r = g.judgeMfeLoadToMount(parts(9500, 2001));
    expect(r.pass).toBe(false);
    expect(r.finding).toMatch(/MFE load-to-mount: head 11501ms vs merge base 10000ms \[boot \+ first screen: head 9500\+2001ms, merge base 9000\+1000ms; first screen alone, report only: ratio 2, delta 1001ms]/);
  });

  it('judgeMfeLoadToMount: the control measurement passes (base 9234+479, head 9467+758)', () => {
    const r = g.judgeMfeLoadToMount({ headBootMs: 9467, headMfeMs: 758, baseBootMs: 9234, baseMfeMs: 479, ...cell });
    expect(r.pass).toBe(true);
    expect(r.baseMs).toBe(9713);
    expect(r.headMs).toBe(10225);
    expect(r.ratio).toBeCloseTo(1.053, 3);
    expect(r.detail).toBe(
      'boot + first screen: head 9467+758ms, merge base 9234+479ms; first screen alone, report only: ratio 1.58, delta 279ms',
    );
  });

  it('judgeMfeLoadToMount: a first screen 3.8 times the base passes on the sum and the finding reports its ratio', () => {
    const r = g.judgeMfeLoadToMount({ headBootMs: 9000, headMfeMs: 1900, baseBootMs: 9000, baseMfeMs: 500, ...cell });
    expect(r.pass).toBe(true);
    expect(r.detail).toMatch(/first screen alone, report only: ratio 3\.8, delta 1400ms/);
  });

  it('judgeMfeLoadToMount: names the part that is missing', () => {
    expect(() => g.judgeMfeLoadToMount({ headBootMs: 1, headMfeMs: 1, baseBootMs: 1, baseMfeMs: 0, ...cell })).toThrow(
      /MFE load-to-mount first screen: the base measurement/,
    );
    expect(() => g.judgeMfeLoadToMount({ headBootMs: 0, headMfeMs: 1, baseBootMs: 1, baseMfeMs: 1, ...cell })).toThrow(
      /MFE load-to-mount boot: the head measurement/,
    );
  });

  it('describeComparison is the opening of the failing finding', () => {
    const args = { guard: 'session shell+1', headMs: 3000, baseMs: 2000, detail: 'd' };
    expect(LoadGuards.describeComparison(args)).toBe('session shell+1: head 3000ms vs merge base 2000ms [d]');
    expect(LoadGuards.describeComparison({ ...args, detail: undefined })).toBe('session shell+1: head 3000ms vs merge base 2000ms');
    const r = g.judgeSession({ headMs: 3000, baseMs: 2000, sessionKind: 'shell+1', detail: 'd', ...cell });
    expect(r.finding.startsWith(LoadGuards.describeComparison({ ...args, guard: 'session shell+1' }))).toBe(true);
  });

  it('judgeSession carries the detail it is given into a failing finding', () => {
    const r = g.judgeSession({ headMs: 2301, baseMs: 2000, sessionKind: 'shell+5-parallel-startup', detail: 'guarded 3/5 entries', ...cell });
    expect(r.pass).toBe(false);
    expect(r.detail).toBe('guarded 3/5 entries');
    expect(r.finding).toMatch(/\[guarded 3\/5 entries\]/);
  });

  it('judgeHttp1Boot: office-LAN and Fast 4G, within and beyond the margin', () => {
    const lan = g.judgeHttp1Boot({ profile: 'office-lan', headMs: 170, baseMs: 181 });
    expect(lan.pass).toBe(true);
    expect(lan.allowed).toBe(209);
    expect(g.judgeHttp1Boot({ profile: 'fast-4g', headMs: 9187, baseMs: 9187 }).pass).toBe(true);
    const r = g.judgeHttp1Boot({ profile: 'fast-4g', headMs: 10600, baseMs: 9187 });
    expect(r.pass).toBe(false);
    expect(r.finding).toMatch(/HTTP\/1\.1 fast-4g shell boot/);
  });

  it.each([undefined, null, 0, -1, Number.NaN, '2000'])('fails closed on a base measurement that is %s', (baseMs) => {
    expect(() => g.judgeBoot({ headMs: 1, baseMs, ...cell })).toThrow(/base measurement/);
    expect(() => g.judgeHttp1Boot({ profile: 'fast-4g', headMs: 1, baseMs })).toThrow(/base measurement/);
    expect(() => g.judgeMfeLoadToMount({ headBootMs: 1, headMfeMs: 1, baseBootMs: baseMs, baseMfeMs: 1, ...cell })).toThrow(/base measurement/);
    expect(() => g.judgeMfeLoadToMount({ headBootMs: 1, headMfeMs: 1, baseBootMs: 1, baseMfeMs: baseMs, ...cell })).toThrow(/base measurement/);
  });

  it.each([undefined, null, 0, Number.NaN])('fails closed on a head measurement that is %s', (headMs) => {
    expect(() => g.judgeBoot({ headMs, baseMs: 1000, ...cell })).toThrow(/head measurement/);
    const mfe = { baseBootMs: 1000, baseMfeMs: 1000, ...cell };
    expect(() => g.judgeMfeLoadToMount({ headBootMs: headMs, headMfeMs: 1, ...mfe })).toThrow(/head measurement/);
    expect(() => g.judgeMfeLoadToMount({ headBootMs: 1, headMfeMs: headMs, ...mfe })).toThrow(/head measurement/);
  });

  it('records the gate cell context in every verdict', () => {
    const r = g.judgeBoot({ headMs: 3000, baseMs: 2000, ...cell });
    expect(r.cell).toEqual({ protocol: 'h2', profile: 'fast-4g', compression: 'gzip', cacheState: 'cold' });
  });
});
