/**
 * Tests for `npm run packages:publish -- --dist <shell dist>` as a standalone
 * command: it runs on an already-built shell `dist/`, so a screen package built
 * after the shell is added to that `dist/` with a correct record and bare
 * manifest, without the shell's build running.
 *
 * Each case runs the real script as a process in a fixture project, the way
 * the npm script does, over a `dist/` the fixture builds by hand: the shell
 * build is never run, and the page it would have written is checked to be
 * untouched.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { parseTarget } from '../scripts/publish-packages/args';
import { publishPackages } from '../scripts/publish-packages';

let afterCopy: ((to: string) => void) | null = null;

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    cpSync: (...args: Parameters<typeof actual.cpSync>) => {
      actual.cpSync(...args);
      afterCopy?.(String(args[1]));
    },
  };
});

const SHELL_DIR = resolve(__dirname, '..');
const TSX_LOADER = pathToFileURL(join(SHELL_DIR, 'node_modules', 'tsx', 'dist', 'loader.mjs')).href;
const PAGE = '<!doctype html><title>the shell as built</title>';

const MANIFEST_TYPE = 'gts.frontx.mfes.mfe.mf_manifest.v1';
const ENTRY_TYPE = 'gts.frontx.mfes.mfe.entry.v1~frontx.mfes.mfe.entry_mf.v1';
const EXTENSION_TYPE = 'gts.frontx.mfes.ext.extension.v1~frontx.screensets.layout.screen.v1';
const SCREEN_DOMAIN = 'gts.frontx.mfes.ext.domain.v1~frontx.screensets.layout.screen.v1';

let project: string;
let packagesDir: string;
let distDir: string;

function token(name: string): string {
  return name.replace(/[^a-z0-9]/g, '_');
}

/** A built screen package: its `mfe.json` and the `dist/` its `vite build` writes. */
function builtPackage(name: string): void {
  const dir = join(packagesDir, name);
  const dist = join(dir, 'dist');
  mkdirSync(join(dist, 'assets'), { recursive: true });
  writeFileSync(join(dir, 'mfe.json'), '{ "entries": [], "extensions": [] }');
  writeFileSync(join(dist, 'remoteEntry.js'), `// ${name} remote entry`);
  writeFileSync(join(dist, 'assets', 'lifecycle-abc123.js'), `// ${name} lifecycle`);

  const entryId = `${ENTRY_TYPE}~fixture.${token(name)}.mfe.home.v1`;
  writeFileSync(
    join(dist, 'mfe-manifest.json'),
    JSON.stringify({
      manifest: {
        id: `${MANIFEST_TYPE}~fixture.${token(name)}.mfe.manifest.v1`,
        metaData: { publicPath: 'auto' },
        exposes: { './lifecycle': { entries: [entryId], module: 'assets/lifecycle-abc123.js', css: [] } },
        units: [],
        lists: { './lifecycle': { units: [], ownChunks: [] } },
      },
      entries: [{ id: entryId, requiredProperties: [], actions: [], domainActions: [] }],
      extensions: [{ id: `${EXTENSION_TYPE}~fixture.${token(name)}.screens.home.v1`, domain: SCREEN_DOMAIN, entry: entryId }],
    }),
  );
}

/** The real script, run in the fixture project the way `npm run packages:publish -- ...` runs it. */
function publish(...args: string[]) {
  const env = { ...process.env };
  delete env.FRONTX_INCLUDE_TEMPLATE_EXAMPLES;
  // spawnSync blocks the worker, so a stalled run is bounded here, not by the
  // test timeout. tsx's loader runs the script in this one process.
  const result = spawnSync(
    process.execPath,
    ['--import', TSX_LOADER, join(SHELL_DIR, 'scripts', 'publish-packages.ts'), ...args],
    { cwd: project, encoding: 'utf-8', env, timeout: 30_000, killSignal: 'SIGKILL' },
  );
  if (result.error) throw result.error;
  return result;
}

interface PackageListRecord {
  entries: Array<{ id: string }>;
  manifestUrl: string;
}

/** A served manifest's address: `mfe/<package>/mfe-manifest.<8 hex of its content hash>.json`. */
const SERVED_ADDRESS = (packageDir: string): RegExp => new RegExp(`^mfe/${packageDir}/mfe-manifest\\.[0-9a-f]{8}\\.json$`);

/** The address the list gives a package's manifest, read from its record. */
function manifestUrlOf(packageDir: string): string {
  const record = readRecords().find(({ manifestUrl }) => manifestUrl.startsWith(`mfe/${packageDir}/`));
  if (record === undefined) throw new Error(`no record of ${packageDir}`);
  return record.manifestUrl;
}

function readRecords(): PackageListRecord[] {
  return JSON.parse(readFileSync(join(distDir, 'generated-packages.json'), 'utf-8')) as PackageListRecord[];
}

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), 'publish-packages-dist-'));
  packagesDir = join(project, 'src-app', 'mfe_packages');
  distDir = join(project, 'dist');
  mkdirSync(packagesDir, { recursive: true });
  // The shell as `vite build` left it. Nothing in these cases rebuilds it.
  mkdirSync(distDir, { recursive: true });
  writeFileSync(join(distDir, 'index.html'), PAGE);
});

afterEach(() => {
  afterCopy = null;
  rmSync(project, { recursive: true, force: true });
});

describe('packages:publish --dist on an already-built shell dist', () => {
  it('adds a package built after the shell, with its record and bare manifest, without a shell build', () => {
    builtPackage('orders-mfe');
    expect(publish('--dist', 'dist').status).toBe(0);
    expect(readRecords().map((record) => record.manifestUrl)).toEqual([expect.stringMatching(SERVED_ADDRESS('orders-mfe'))]);

    // The package built later: only it is new, and the command is all that runs.
    builtPackage('billing-mfe');
    const run = publish('--dist', 'dist');

    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
    const records = readRecords();
    expect(records.map((record) => record.manifestUrl).sort()).toEqual([
      expect.stringMatching(SERVED_ADDRESS('billing-mfe')),
      expect.stringMatching(SERVED_ADDRESS('orders-mfe')),
    ]);
    const billing = records.find((record) => record.manifestUrl.includes('billing-mfe'))!;
    expect(billing.entries.map(({ id }) => id)).toEqual([`${ENTRY_TYPE}~fixture.billing_mfe.mfe.home.v1`]);
    expect('manifest' in billing).toBe(false);

    // Its bare manifest is served at the recorded address, with its folder as publicPath ...
    const served = JSON.parse(readFileSync(join(distDir, billing.manifestUrl), 'utf-8')) as Record<string, unknown>;
    expect(Object.keys(served).sort()).toEqual(['exposes', 'id', 'lists', 'metaData', 'units']);
    expect(served.metaData).toEqual({ publicPath: 'mfe/billing-mfe/' });
    // ... next to the package's files, which the manifest's publicPath addresses.
    expect(readFileSync(join(distDir, 'mfe', 'billing-mfe', 'assets', 'lifecycle-abc123.js'), 'utf-8')).toBe(
      '// billing-mfe lifecycle',
    );
    // The shell's own build output is exactly as it was.
    expect(readFileSync(join(distDir, 'index.html'), 'utf-8')).toBe(PAGE);
    expect(existsSync(join(project, 'public'))).toBe(false);
  });

  it('updates a package already in the dist from its new build', () => {
    builtPackage('orders-mfe');
    publish('--dist', 'dist');
    writeFileSync(join(packagesDir, 'orders-mfe', 'dist', 'assets', 'lifecycle-abc123.js'), '// orders rebuilt');

    expect(publish('--dist', 'dist').status).toBe(0);

    expect(readFileSync(join(distDir, 'mfe', 'orders-mfe', 'assets', 'lifecycle-abc123.js'), 'utf-8')).toBe(
      '// orders rebuilt',
    );
  });

  it('refuses a missing value for --dist, naming it', () => {
    const run = publish('--dist');

    expect(run.status).toBe(1);
    expect(run.stderr).toContain('--dist expects the dist/ directory of the built shell');
  });

  it.each([
    ['--base-url', 'http://localhost:3000'],
    ['--preview-port', 'orders-mfe=3010'],
  ])('refuses %s together with --dist, which addresses no preview server', (flag, value) => {
    builtPackage('orders-mfe');

    const run = publish('--dist', 'dist', flag, value);

    expect(run.status).toBe(1);
    expect(run.stderr).toContain(`${flag} addresses a package at its preview server and cannot be combined with --dist`);
    expect(existsSync(join(distDir, 'mfe'))).toBe(false);
  });

  it('leaves the dist as it was when the run is refused, so its list and mfe/ still describe what it served', () => {
    builtPackage('orders-mfe');
    publish('--dist', 'dist');
    const list = readFileSync(join(distDir, 'generated-packages.json'), 'utf-8');
    const servedAddress = manifestUrlOf('orders-mfe');
    expect(existsSync(join(distDir, servedAddress))).toBe(true);
    rmSync(join(packagesDir, 'orders-mfe', 'dist', 'mfe-manifest.json'));

    const run = publish('--dist', 'dist');

    expect(run.status).toBe(1);
    expect(run.stderr).toContain('[orders-mfe] dist/mfe-manifest.json not found');
    expect(readFileSync(join(distDir, 'generated-packages.json'), 'utf-8')).toBe(list);
    expect(existsSync(join(distDir, servedAddress))).toBe(true);
  });

  it('names a served manifest by the hash of its exact bytes, so the same build gives the same name and a changed manifest another', () => {
    builtPackage('orders-mfe');
    publish('--dist', 'dist');
    const first = manifestUrlOf('orders-mfe');
    const bytes = readFileSync(join(distDir, first));
    expect(first).toBe(`mfe/orders-mfe/mfe-manifest.${createHash('sha256').update(bytes).digest('hex').slice(0, 8)}.json`);

    publish('--dist', 'dist');
    expect(manifestUrlOf('orders-mfe')).toBe(first);

    const enrichedPath = join(packagesDir, 'orders-mfe', 'dist', 'mfe-manifest.json');
    const enriched = JSON.parse(readFileSync(enrichedPath, 'utf-8')) as { manifest: { id: string } };
    enriched.manifest.id = `${MANIFEST_TYPE}~fixture.orders_mfe.mfe.manifest.v2`;
    writeFileSync(enrichedPath, JSON.stringify(enriched));
    publish('--dist', 'dist');
    expect(manifestUrlOf('orders-mfe')).not.toBe(first);
    expect(existsSync(join(distDir, manifestUrlOf('orders-mfe')))).toBe(true);
  });

  describe('the copy and the bare manifest', () => {
    const DICTIONARY_FILE = 'labels-en.json';

    /** A built package that declares one label dictionary, present in its `public/` as authored. */
    function packageWithDictionary(name: string): string {
      builtPackage(name);
      const dir = join(packagesDir, name);
      const extensionId = `${EXTENSION_TYPE}~fixture.${token(name)}.screens.home.v1`;
      const enrichedPath = join(dir, 'dist', 'mfe-manifest.json');
      const enriched = JSON.parse(readFileSync(enrichedPath, 'utf-8')) as Record<string, unknown>;
      writeFileSync(
        enrichedPath,
        JSON.stringify({ ...enriched, labelDictionaries: [{ language: 'en', file: DICTIONARY_FILE }] }),
      );
      mkdirSync(join(dir, 'public'), { recursive: true });
      writeFileSync(
        join(dir, 'public', DICTIONARY_FILE),
        JSON.stringify({
          type: 'gts.frontx.i18n.dict.screen_labels.v1~',
          language: 'en',
          labels: [{ extension: extensionId, label: 'Home' }],
        }),
      );
      return dir;
    }

    function publishToDist() {
      return publishPackages({
        mfePackagesDir: packagesDir,
        mfeManifestPath: 'dist/mfe-manifest.json',
        target: { mode: 'dist', distDir },
      });
    }

    it('refuses a package whose build left out a declared dictionary, leaving the dist\'s list and mfe/ as they were', () => {
      builtPackage('alpha-mfe');
      const dir = packageWithDictionary('orders-mfe');
      writeFileSync(join(dir, 'dist', DICTIONARY_FILE), '{}');
      publishToDist();
      const list = readFileSync(join(distDir, 'generated-packages.json'), 'utf-8');
      const servedAddress = manifestUrlOf('orders-mfe');
      const served = readFileSync(join(distDir, servedAddress), 'utf-8');
      rmSync(join(dir, 'dist', DICTIONARY_FILE));
      // A package that sorts before the broken one: its copy must not start either.
      writeFileSync(join(packagesDir, 'alpha-mfe', 'dist', 'assets', 'new-chunk.js'), '// rebuilt');

      expect(() => publishToDist()).toThrow(/\[orders-mfe\] label dictionary labels-en\.json/);

      expect(readFileSync(join(distDir, 'generated-packages.json'), 'utf-8')).toBe(list);
      expect(readFileSync(join(distDir, servedAddress), 'utf-8')).toBe(served);
      expect(existsSync(join(distDir, 'mfe', 'orders-mfe', DICTIONARY_FILE))).toBe(true);
      expect(existsSync(join(distDir, 'mfe', 'alpha-mfe', 'assets', 'new-chunk.js'))).toBe(false);
    });

    it('writes the bare manifest after the copy, so a copy that brings a manifest of its own does not stay served', () => {
      builtPackage('orders-mfe');
      // The filter keeps the package's own manifest out, so no file content can
      // reach the served path; the copy is made to bring one, standing for
      // "whatever the copy brought".
      afterCopy = (to) => writeFileSync(join(to, 'mfe-manifest.json'), '{"enriched":true}');

      publishToDist();

      const served = JSON.parse(readFileSync(join(distDir, manifestUrlOf('orders-mfe')), 'utf-8')) as Record<string, unknown>;
      expect(Object.keys(served).sort()).toEqual(['exposes', 'id', 'lists', 'metaData', 'units']);
    });
  });

  describe('the command line', () => {
    it('refuses --dist=<dir>, naming the form with a separate value', () => {
      expect(() => parseTarget(['--dist=dist'], project)).toThrow(/--dist <dir>/);
    });

    it('refuses an unknown flag, naming the accepted forms', () => {
      expect(() => parseTarget(['--distt', 'dist'], project)).toThrow(/Unknown option --distt.*--base-url <url>.*--preview-port/);
    });

    it('refuses an argument that is no flag and no flag value, naming the form with the double dash', () => {
      expect(() => parseTarget(['dist'], project)).toThrow(
        /Unexpected argument "dist".*npm run packages:publish -- --dist <dir>/,
      );
      expect(() => parseTarget(['--dist', 'dist', 'extra'], project)).toThrow(/Unexpected argument "extra"/);
    });

    it('refuses --base-url without a value, naming it', () => {
      expect(() => parseTarget(['--base-url'], project)).toThrow(/--base-url expects/);
      expect(() => parseTarget(['--base-url', '--preview-port', 'a=3010'], project)).toThrow(/--base-url expects/);
    });

    it('refuses --base-url=<url> and --preview-port=<x>', () => {
      expect(() => parseTarget(['--base-url=http://x'], project)).toThrow(/--base-url <url>/);
      expect(() => parseTarget(['--preview-port=a=1'], project)).toThrow(/--preview-port/);
    });
  });
});
