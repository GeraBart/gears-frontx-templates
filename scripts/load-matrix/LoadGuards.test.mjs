import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { LoadGuards } from './LoadGuards.mjs';
import { HTTP1_BOOT_BASELINE } from './MatrixProfiles.mjs';

const cell = { profile: 'fast-4g', protocol: 'h2', compression: 'gzip' };

describe('LoadGuards — every guard judges a stored baseline at the noise margin', () => {
  const g = new LoadGuards({ noiseMargin: 0.15 });

  it('judgeBoot: within the noise margin of the stored baseline passes, at the edge included', () => {
    const r = g.judgeBoot({ newMs: 2300, baselineMs: 2000, ...cell });
    expect(r.pass).toBe(true);
    expect(r.allowed).toBe(2300);
    expect(r.baselineMs).toBe(2000);
  });

  it('judgeBoot fails when the measurement exceeds the baseline by more than the noise margin', () => {
    const r = g.judgeBoot({ newMs: 2301, baselineMs: 2000, ...cell });
    expect(r.pass).toBe(false);
    expect(r.finding).toMatch(/shell boot/);
    expect(r.finding).toMatch(/stored baseline 2000ms/);
    expect(r.finding).toMatch(/allowed 2300ms/);
  });

  it('judgeStartupExtensions: own guard, same margin', () => {
    expect(g.judgeStartupExtensions({ newMs: 3450, baselineMs: 3000, ...cell }).pass).toBe(true);
    const r = g.judgeStartupExtensions({ newMs: 3451, baselineMs: 3000, ...cell });
    expect(r.pass).toBe(false);
    expect(r.finding).toMatch(/shell \+ startup extensions/);
  });

  it('judgeSession: each session kind against its own baseline', () => {
    expect(g.judgeSession({ newMs: 2875, baselineMs: 2500, sessionKind: 'shell+1', ...cell }).pass).toBe(true);
    const r = g.judgeSession({ newMs: 6901, baselineMs: 6000, sessionKind: 'shell+5-sequential', ...cell });
    expect(r.pass).toBe(false);
    expect(r.finding).toMatch(/session shell\+5-sequential/);
  });

  it('judgeMfeLoadToMount: within and beyond the noise margin', () => {
    expect(g.judgeMfeLoadToMount({ newMs: 1150, baselineMs: 1000, ...cell }).pass).toBe(true);
    const r = g.judgeMfeLoadToMount({ newMs: 1151, baselineMs: 1000, ...cell });
    expect(r.pass).toBe(false);
    expect(r.finding).toMatch(/MFE load-to-mount/);
  });

  it.each([undefined, null, 0, -1, Number.NaN, '2000'])('fails closed on a baseline that is %s', (baselineMs) => {
    expect(() => g.judgeBoot({ newMs: 1, baselineMs, ...cell })).toThrow(/stored baseline/);
    expect(() => g.judgeHttp1Boot({ profile: 'fast-4g', newMs: 1, baselineMs })).toThrow(/stored baseline/);
  });

  it('judgeHttp1Boot: within the noise margin of the stored baseline passes, for office-LAN and Fast 4G', () => {
    const lan = g.judgeHttp1Boot({ profile: 'office-lan', newMs: 170, baselineMs: 181 });
    expect(lan.pass).toBe(true);
    expect(lan.allowed).toBe(209);
    expect(lan.kind).toBe('http1-boot-reported');
    expect(g.judgeHttp1Boot({ profile: 'fast-4g', newMs: 9187, baselineMs: 9187 }).pass).toBe(true);
  });

  it('judgeHttp1Boot fails when HTTP/1.1 boot regresses from the stored baseline beyond the noise margin', () => {
    const r = g.judgeHttp1Boot({ profile: 'fast-4g', newMs: 10600, baselineMs: 9187 });
    expect(r.pass).toBe(false);
    expect(r.finding).toMatch(/HTTP\/1\.1 fast-4g/);
    expect(r.finding).toMatch(/regressed from the baseline/);
  });

  it('reads the HTTP/1.1 boot baseline from its data file', () => {
    const data = JSON.parse(readFileSync(new URL('./http1-boot-baseline.json', import.meta.url), 'utf8'));
    expect(HTTP1_BOOT_BASELINE).toEqual(data.bootMs);
    for (const ms of Object.values(HTTP1_BOOT_BASELINE)) {
      expect(typeof ms).toBe('number');
      expect(ms).toBeGreaterThan(0);
    }
  });

  it('records the gate cell context in every verdict', () => {
    const r = g.judgeBoot({ newMs: 3000, baselineMs: 2000, ...cell });
    expect(r.cell).toEqual({ protocol: 'h2', profile: 'fast-4g', compression: 'gzip', cacheState: 'cold' });
  });
});
