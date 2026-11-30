import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { StoredBaselines } from './StoredBaselines.mjs';

const fixtureUrl = new URL('./__fixtures__/h2-baseline.json', import.meta.url);
const fixtureText = readFileSync(fixtureUrl, 'utf8');
const fixture = () => JSON.parse(fixtureText);
const readerOf = (data) => () => JSON.stringify(data);

describe('StoredBaselines.readH2 — the HTTP/2 stored baseline file', () => {
  it('reads boot, startup extensions, the three session cells and MFE load-to-mount', () => {
    const b = StoredBaselines.readH2({ file: 'h2.json', readFile: readerOf(fixture()) });
    expect(b.bootMs).toBe(2000);
    expect(b.startupExtensionsMs).toBe(4000);
    expect(b.sessionMs).toEqual({ 'shell+1': 2500, 'shell+5-sequential': 6000, 'shell+5-parallel-startup': 4000 });
    expect(b.mfeLoadToMountMs).toBe(1000);
  });

  it('fails closed, naming the file, when the file is missing', () => {
    const readFile = () => {
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    };
    expect(() => StoredBaselines.readH2({ file: '/x/h2-baseline.json', readFile })).toThrow(/\/x\/h2-baseline\.json.*missing/);
  });

  it('fails closed on a file that is not JSON', () => {
    expect(() => StoredBaselines.readH2({ file: 'h2.json', readFile: () => '{' })).toThrow(/h2\.json.*not valid JSON/);
  });

  it.each([
    ['bootMs', (d) => { d.bootMs = null; }],
    ['startupExtensionsMs', (d) => { d.startupExtensionsMs = 0; }],
    ['mfeLoadToMountMs', (d) => { d.mfeLoadToMountMs = -5; }],
    ['sessionMs.shell+1', (d) => { d.sessionMs['shell+1'] = null; }],
    ['sessionMs.shell+5-sequential', (d) => { delete d.sessionMs['shell+5-sequential']; }],
    ['sessionMs.shell+5-parallel-startup', (d) => { d.sessionMs['shell+5-parallel-startup'] = '4000'; }],
    ['sessionMs', (d) => { delete d.sessionMs; }],
    ['bootMs', (d) => { d.bootMs = Number.NaN; }],
  ])('rejects a placeholder or missing value, naming %s', (name, mutate) => {
    const data = fixture();
    mutate(data);
    expect(() => StoredBaselines.readH2({ file: 'h2.json', readFile: readerOf(data) })).toThrow(
      new RegExp(`"${name.replace(/[+.]/g, '\\$&')}"`),
    );
  });

  it('the shipped h2-baseline.json has the fixture keys and cites the DESIGN constraint', () => {
    const shipped = JSON.parse(readFileSync(new URL('./h2-baseline.json', import.meta.url), 'utf8'));
    expect(Object.keys(shipped).sort()).toEqual(Object.keys(fixture()).sort());
    expect(Object.keys(shipped.sessionMs).sort()).toEqual(Object.keys(fixture().sessionMs).sort());
    expect(Object.keys(shipped.origin).sort()).toEqual(Object.keys(fixture().origin).sort());
    expect(shipped.description).toMatch(/cpt-frontx-workspace-templates-constraint-stored-baseline-gates/);
  });
});
