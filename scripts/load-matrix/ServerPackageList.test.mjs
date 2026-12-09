import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { buildBareManifest, buildPackageList } from '../../e2e/server.mjs';

const ORIGIN = `${process.env.E2E_PROTOCOL === 'h2' ? 'https' : 'http'}://localhost:3777`;

const fixture = {
  dist: '/work/mfe_packages/sample-mfe/dist',
  port: 3777,
  manifest: {
    manifest: {
      id: 'sample',
      metaData: { name: 'sample', version: '1.0.0', publicPath: 'auto' },
      exposes: { './lifecycle': 'assets/lifecycle.js' },
      units: [{ id: 'u' }],
      lists: [],
    },
    entries: [{ id: 'entry' }],
    extensions: [{ id: 'ext', domain: 'dom' }],
    labelDictionaries: [{ language: 'en', file: 'i18n/en.json' }],
  },
};

describe('the e2e server package list', () => {
  it('records each label dictionary as an absolute address and names the manifest by manifestUrl', () => {
    const [record] = JSON.parse(buildPackageList([fixture]));
    expect(record.labelDictionaries).toEqual([{ language: 'en', url: `${ORIGIN}/i18n/en.json` }]);
    const hash = createHash('sha256').update(buildBareManifest(fixture)).digest('hex').slice(0, 8);
    expect(record.manifestUrl).toBe(`mfe/sample-mfe/mfe-manifest.${hash}.json`);
    expect(record).not.toHaveProperty('manifest');
    expect(record.entries).toEqual([{ id: 'entry' }]);
    expect(record.extensions).toEqual([{ id: 'ext', domain: 'dom' }]);
  });

  it('serves a bare manifest with no wrapper keys and the fixture origin as publicPath', () => {
    const bare = JSON.parse(buildBareManifest(fixture));
    expect(Object.keys(bare).sort()).toEqual(['exposes', 'id', 'lists', 'metaData', 'units']);
    expect(bare.metaData.publicPath).toBe(`${ORIGIN}/`);
    expect(bare).not.toHaveProperty('manifest');
    expect(bare).not.toHaveProperty('entries');
  });
});
