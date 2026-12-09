/**
 * Tests for the shell `dist/` target of the publish step (`packages:publish --dist`),
 * the last step of `npm run build`.
 *
 * Each case builds a project tree on disk the way the builds leave it: built
 * screen packages under `src-app/mfe_packages/` and the shell's `dist/`. The
 * real publish step then lays the packages out in `dist/mfe/<package>/` and
 * writes `dist/generated-packages.json`, so the cases check its real output
 * rather than a restatement of the record shape.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { BOOT_FILE, publishPackages } from '../scripts/publish-packages';

const MANIFEST_TYPE = 'gts.frontx.mfes.mfe.mf_manifest.v1';
const ENTRY_TYPE = 'gts.frontx.mfes.mfe.entry.v1~frontx.mfes.mfe.entry_mf.v1';
const EXTENSION_TYPE = 'gts.frontx.mfes.ext.extension.v1~frontx.screensets.layout.screen.v1';
const SCREEN_DOMAIN = 'gts.frontx.mfes.ext.domain.v1~frontx.screensets.layout.screen.v1';

let project: string;
let packagesDir: string;

function token(name: string): string {
  return name.replace(/[^a-z0-9]/g, '_');
}

function manifestIdFor(name: string): string {
  return `${MANIFEST_TYPE}~fixture.${token(name)}.mfe.manifest.v1`;
}

/** A built screen package: its scripts, its `mfe.json`, and the `dist/` its `vite build` writes. */
function builtPackage(name: string, port: number, manifestId: string = manifestIdFor(name)): void {
  const dir = join(packagesDir, name);
  const dist = join(dir, 'dist');
  mkdirSync(join(dist, 'assets'), { recursive: true });
  mkdirSync(join(dist, 'shared'), { recursive: true });
  mkdirSync(join(dist, '@mf-types'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, scripts: { preview: `vite preview --port ${port}` } }));
  writeFileSync(join(dir, 'mfe.json'), '{ "entries": [], "extensions": [] }');

  writeFileSync(join(dist, 'remoteEntry.js'), `// ${name} remote entry`);
  writeFileSync(join(dist, 'mf-manifest.json'), '{}');
  writeFileSync(join(dist, 'assets', 'lifecycle-abc123.js'), `// ${name} lifecycle`);
  writeFileSync(join(dist, 'shared', 'react.js'), '// shared react');
  writeFileSync(join(dist, 'index.html'), '<!doctype html>');
  writeFileSync(join(dist, 'mf-stats.json'), '{}');
  writeFileSync(join(dist, '@mf-types', 'index.d.ts'), '');
  writeFileSync(join(dist, '@mf-types.zip'), '');
  writeFileSync(join(dist, '@mf-types.d.ts'), '');
  writeFileSync(join(dist, '@mf-types-extra.json'), '');

  const entryId = `${ENTRY_TYPE}~fixture.${token(name)}.mfe.home.v1`;
  writeFileSync(
    join(dist, 'mfe-manifest.json'),
    JSON.stringify({
      manifest: {
        id: manifestId,
        metaData: {
          publicPath: `http://localhost:${port}/`,
        },
        exposes: { './lifecycle': { entries: [entryId], module: 'assets/lifecycle-abc123.js', css: [] } },
        units: [],
        lists: { './lifecycle': { units: [], ownChunks: [] } },
      },
      entries: [
        {
          id: entryId,
          requiredProperties: [],
          actions: [],
          domainActions: [],
        },
      ],
      extensions: [{ id: `${EXTENSION_TYPE}~fixture.${token(name)}.screens.home.v1`, domain: SCREEN_DOMAIN, entry: entryId }],
    }),
  );
}


/** Declares an `en` label dictionary for a built package: authored under `public/`, copied by `vite build` to the dist root. */
function declareDictionary(name: string, contents?: unknown): void {
  const dir = join(packagesDir, name);
  const dictionary = JSON.stringify(
    contents ?? {
      type: 'gts.frontx.i18n.dict.screen_labels.v1~',
      language: 'en',
      labels: [{ extension: `${EXTENSION_TYPE}~fixture.${token(name)}.screens.home.v1`, label: 'Home' }],
    },
  );
  for (const root of [join(dir, 'public'), join(dir, 'dist')]) {
    mkdirSync(join(root, 'labels'), { recursive: true });
    writeFileSync(join(root, 'labels', 'en.json'), dictionary);
  }
  const built = JSON.parse(readFileSync(join(dir, 'dist', 'mfe-manifest.json'), 'utf-8')) as Record<string, unknown>;
  writeFileSync(
    join(dir, 'dist', 'mfe-manifest.json'),
    JSON.stringify({ ...built, labelDictionaries: [{ language: 'en', file: 'labels/en.json' }] }),
  );
}

/** What `vite build` leaves: a shell dist/ with its page. */
function builtShell(): void {
  mkdirSync(join(project, 'dist'), { recursive: true });
  writeFileSync(join(project, 'dist', 'index.html'), '<!doctype html>');
}

/** The command `npm run packages:publish -- --dist dist` runs, over the fixture project. */
function publishToDist(): string[] {
  return publishPackages({
    mfePackagesDir: packagesDir,
    mfeManifestPath: 'dist/mfe-manifest.json',
    target: { mode: 'dist', distDir: join(project, 'dist') },
  });
}

/** The same run in the development mode, which writes into `public/`. */
function publishToPublic(): void {
  mkdirSync(join(project, 'public'), { recursive: true });
  publishPackages({
    mfePackagesDir: packagesDir,
    mfeManifestPath: 'dist/mfe-manifest.json',
    target: { mode: 'dev', publicDir: join(project, 'public'), baseUrl: null, previewPorts: new Map() },
  });
}

interface PackageListRecord {
  entries: Array<{ id: string }>;
  manifestUrl: string;
  labelDictionaries?: Array<Record<string, unknown>>;
}

function readRecords(...segments: string[]): PackageListRecord[] {
  return JSON.parse(readFileSync(join(project, ...segments, BOOT_FILE), 'utf-8')) as PackageListRecord[];
}

function readServed(folder: string, record: PackageListRecord): { id: string; metaData: { publicPath: string } } {
  return JSON.parse(readFileSync(join(project, folder, record.manifestUrl), 'utf-8')) as never;
}

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), 'publish-dist-'));
  packagesDir = join(project, 'src-app', 'mfe_packages');
  mkdirSync(packagesDir, { recursive: true });
  builtShell();
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
});

describe('publishing to a shell dist', () => {
  it('copies every screen into dist/mfe/<package>/ without the files the shell never reads', () => {
    builtPackage('orders-mfe', 3010);
    builtPackage('billing-mfe', 3011);

    const laidOut = publishToDist();

    expect([...laidOut].sort()).toEqual(['billing-mfe', 'orders-mfe']);
    for (const name of laidOut) {
      const copied = join(project, 'dist', 'mfe', name);
      expect(readdirSync(copied).sort()).toEqual([
        'assets',
        'mf-manifest.json',
        expect.stringMatching(/^mfe-manifest\.[0-9a-f]{8}\.json$/),
        'remoteEntry.js',
        'shared',
      ]);
      expect(readFileSync(join(copied, 'assets', 'lifecycle-abc123.js'), 'utf-8')).toBe(`// ${name} lifecycle`);
      expect(existsSync(join(copied, 'shared', 'react.js'))).toBe(true);
    }
  });

  it('writes one record per package with manifestUrl mfe/<package>/mfe-manifest.<hash>.json and no manifest or manifest id', () => {
    builtPackage('orders-mfe', 3010);
    builtPackage('billing-mfe', 3011);

    publishToDist();

    const records = readRecords('dist');
    expect(records.map((record) => record.manifestUrl).sort()).toEqual([
      expect.stringMatching(/^mfe\/billing-mfe\/mfe-manifest\.[0-9a-f]{8}\.json$/),
      expect.stringMatching(/^mfe\/orders-mfe\/mfe-manifest\.[0-9a-f]{8}\.json$/),
    ]);
    for (const record of records) {
      expect(Object.keys(record).sort()).toEqual(['entries', 'extensions', 'manifestUrl']);
      expect('manifest' in record).toBe(false);
      expect('manifestId' in record).toBe(false);
    }
  });

  it('serves each package\'s bare manifest at its manifestUrl with publicPath mfe/<package>/', () => {
    builtPackage('orders-mfe', 3010);

    publishToDist();

    const [record] = readRecords('dist');
    const served = readServed('dist', record);
    expect(Object.keys(served).sort()).toEqual(['exposes', 'id', 'lists', 'metaData', 'units']);
    expect(served.id).toBe(manifestIdFor('orders-mfe'));
    expect(served.metaData.publicPath).toBe('mfe/orders-mfe/');
  });

  it('writes the bare manifest after the copy, so a wrapped manifest in the package or the dist never reaches the served file', () => {
    builtPackage('orders-mfe', 3010);
    // The package's own dist/mfe-manifest.json is the wrapped, enriched file; a
    // stale wrapped file in the shell dist's package folder is the other way one
    // could reach the served path.
    const stale = join(project, 'dist', 'mfe', 'orders-mfe');
    mkdirSync(stale, { recursive: true });
    writeFileSync(join(stale, 'mfe-manifest.json'), JSON.stringify({ manifest: { id: 'stale' }, entries: [], extensions: [] }));

    publishToDist();

    const [record] = readRecords('dist');
    const served = JSON.parse(readFileSync(join(project, 'dist', record.manifestUrl), 'utf-8')) as Record<string, unknown>;
    for (const wrapper of ['manifest', 'entries', 'extensions', 'domains']) {
      expect(wrapper in served, wrapper).toBe(false);
    }
    expect((served.metaData as { publicPath: string }).publicPath).toBe('mfe/orders-mfe/');
  });

  it('records each label dictionary as a language and the address its file is served at, relative to the package list', () => {
    builtPackage('orders-mfe', 3010);
    declareDictionary('orders-mfe');

    publishToDist();

    const [record] = readRecords('dist');
    expect(record.labelDictionaries).toEqual([{ language: 'en', url: 'mfe/orders-mfe/labels/en.json' }]);
    expect('file' in record.labelDictionaries![0]).toBe(false);
    // The file is served from the package copy: nothing is copied for it separately.
    expect(existsSync(join(project, 'dist', record.labelDictionaries![0].url as string))).toBe(true);
  });

  it('still refuses a label dictionary file that does not conform, writing no layout', () => {
    builtPackage('orders-mfe', 3010);
    declareDictionary('orders-mfe', { type: 'gts.frontx.i18n.dict.screen_labels.v1~', language: 'de', labels: [] });

    expect(() => publishToDist()).toThrow(/file language does not match en/);
    expect(existsSync(join(project, 'dist', 'mfe'))).toBe(false);
    expect(existsSync(join(project, 'dist', BOOT_FILE))).toBe(false);
  });

  it('leaves the development package list in public/ on the preview ports', () => {
    builtPackage('orders-mfe', 3010);
    publishToPublic();

    publishToDist();

    const [record] = readRecords('public');
    expect(readServed('public', record).metaData.publicPath).toBe('http://localhost:3010/');
  });

  it('leaves one manifest per package in public/ when a development run is repeated after a change', () => {
    builtPackage('orders-mfe', 3010);
    publishToPublic();
    const [first] = readRecords('public');

    const enrichedPath = join(packagesDir, 'orders-mfe', 'dist', 'mfe-manifest.json');
    const enriched = JSON.parse(readFileSync(enrichedPath, 'utf-8')) as { manifest: { id: string } };
    enriched.manifest.id = manifestIdFor('orders-mfe').replace(/\.v1$/, '.v2');
    writeFileSync(enrichedPath, JSON.stringify(enriched));
    publishToPublic();

    const [second] = readRecords('public');
    expect(second.manifestUrl).not.toBe(first.manifestUrl);
    const served = readdirSync(join(project, 'public', 'mfe', 'orders-mfe'));
    expect(served).toEqual([second.manifestUrl.split('/').pop()]);
  });

  it('replaces a layout an earlier build left behind', () => {
    builtPackage('orders-mfe', 3010);
    mkdirSync(join(project, 'dist', 'mfe', 'removed-mfe'), { recursive: true });

    publishToDist();

    expect(readdirSync(join(project, 'dist', 'mfe'))).toEqual(['orders-mfe']);
  });

  it('refuses a package that was never built, writing nothing', () => {
    builtPackage('orders-mfe', 3010);
    rmSync(join(packagesDir, 'orders-mfe', 'dist', 'mfe-manifest.json'));

    expect(() => publishToDist()).toThrow(/\[orders-mfe\] dist\/mfe-manifest\.json not found/);
    expect(existsSync(join(project, 'dist', 'mfe'))).toBe(false);
    expect(existsSync(join(project, 'dist', BOOT_FILE))).toBe(false);
  });

  it('publishes a package even when its scripts declare no preview port', () => {
    builtPackage('orders-mfe', 3010);
    writeFileSync(join(packagesDir, 'orders-mfe', 'package.json'), JSON.stringify({ name: 'orders-mfe', scripts: {} }));

    expect(publishToDist()).toEqual(['orders-mfe']);
  });

  it('refuses a manifest id two packages declare, naming both, before writing anything', () => {
    const shared = manifestIdFor('orders-mfe');
    builtPackage('orders-mfe', 3010, shared);
    builtPackage('orders-copy-mfe', 3011, shared);

    expect(() => publishToDist()).toThrow(/declared by more than one package: (orders-mfe, orders-copy-mfe|orders-copy-mfe, orders-mfe)/);
    expect(existsSync(join(project, 'dist', BOOT_FILE))).toBe(false);
    expect(existsSync(join(project, 'dist', 'mfe'))).toBe(false);
  });

  it('names the package file it cannot parse', () => {
    builtPackage('orders-mfe', 3010);
    writeFileSync(join(packagesDir, 'orders-mfe', 'dist', 'mfe-manifest.json'), '{ "manifest": ');

    expect(() => publishToDist()).toThrow(/\[orders-mfe\] Cannot parse dist\/mfe-manifest\.json/);
  });

  it('refuses a dist that does not exist', () => {
    rmSync(join(project, 'dist'), { recursive: true });

    expect(() => publishToDist()).toThrow(/dist does not exist/);
  });

  it('publishes nothing for a shell with no screen packages', () => {
    rmSync(packagesDir, { recursive: true });

    expect(publishToDist()).toEqual([]);
    expect(readRecords('dist')).toEqual([]);
  });
});
