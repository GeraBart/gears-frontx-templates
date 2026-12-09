import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import {
  BLANK_HOME_EXTENSION_ID,
  HELLO_WORLD_EXTENSION_ID,
  LAZY_IMPORT_EXTENSION_ID,
  PROFILE_EXTENSION_ID,
  CURRENT_THEME_EXTENSION_ID,
  WIDGETS_HOST_EXTENSION_ID,
  menuItemTestId,
} from './extensionIds.mjs';
import { SHELL_PORT } from './ports.mjs';
import { waitForMountedScreen } from './mountedScreen';
import { dispatchStartupLoads } from './startupDispatch';

/**
 * On-demand manifests: the shell fetches the package list `generated-packages.json`
 * once at boot, and a package's manifest is fetched, from the `manifestUrl` of its
 * record, only when one of its entries first mounts or is loaded (`load_ext`).
 *
 * What is observable on the wire: the boot file (records, no manifest), the bare
 * manifest files `mfe/<package>/mfe-manifest.<hash>.json` on the shell origin, and each
 * microfrontend's own origin. Cases:
 *
 *   1. the boot fetch carries no manifests
 *   2. nothing of an MFE (its manifest included) is requested before its mount or `load_ext`
 *   3. the manifest is the MFE's first request
 *   4. concurrent entries of one package make one manifest fetch
 *   5. `load_ext` fetches the manifest, then the files; nothing before the action
 *   6. a mount after `load_ext` requests nothing more
 *   7. a nested widget host fetches only its widgets' package manifests
 *
 * and the file served at a `manifestUrl` is the bare manifest.
 */

const scheme = process.env.E2E_PROTOCOL === 'h2' ? 'https' : 'http';
const SHELL = `${scheme}://localhost:${SHELL_PORT}`;
const BOOT_FILE = `${SHELL}/generated-packages.json`;
const MFE_PACKAGES = resolve(import.meta.dirname, '..', 'template-mfe', 'src-app', 'mfe_packages');

/** The port a fixture MFE is served from: its package's `preview --port`. */
function fixturePort(packageName: string): number {
  const pkg = JSON.parse(readFileSync(resolve(MFE_PACKAGES, packageName, 'package.json'), 'utf-8'));
  const match = /--port\s+(\d+)/.exec(pkg.scripts?.preview ?? '');
  if (match === null) throw new Error(`${packageName}: scripts.preview names no --port`);
  return Number(match[1]);
}

const originOf = (packageName: string) => `${scheme}://localhost:${fixturePort(packageName)}`;
const BLANK_ORIGIN = originOf('_blank-mfe');
const DEMO_ORIGIN = originOf('demo-mfe');
const LAZY_ORIGIN = originOf('lazy-import-fixture');

/** A package record of the boot file. */
interface PackageRecord {
  extensions?: Array<{ id: string; domain: string }>;
  labelDictionaries?: Array<{ language: string; url: string }>;
  manifestUrl: string;
  [key: string]: unknown;
}

/** The path of a served manifest: `.../mfe-manifest.<hash>.json`, named by the hash of its bytes. */
const SERVED_MANIFEST = /\/mfe-manifest\.[0-9a-f]{8}\.json$/;

/** The package name a record's `manifestUrl` (`mfe/<package>/mfe-manifest.<hash>.json`) names. */
const packageOf = (manifestUrl: string): string => manifestUrl.split('/')[1];

/** What one page puts on the wire, in order, as it happens. */
function watch(page: Page) {
  /** The manifest and fixture-origin requests, in the order the page made them. */
  const order: string[] = [];
  const bootFetches: string[] = [];
  const manifests: string[] = [];
  /** Every request of the page, of any origin, in order. */
  const all: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    all.push(request.url());
    if (request.url() === BOOT_FILE) {
      bootFetches.push(request.url());
    } else if (SERVED_MANIFEST.test(url.pathname) && request.url().startsWith(SHELL)) {
      manifests.push(url.pathname);
      order.push(request.url());
    } else if (!request.url().startsWith(SHELL)) {
      order.push(request.url());
    }
  });
  const on = (origin: string) => order.filter((url) => url.startsWith(origin));
  return {
    bootFetches,
    all,
    /** The paths of the manifest files requested so far, in order. */
    manifests,
    /** Requests to one fixture origin. */
    on,
    /** The requests for one package's own lifecycle chunk. */
    lifecycleChunks: (origin: string) =>
      on(origin).filter((url) => /\/assets\/lifecycle-[^/]*\.js$/.test(new URL(url).pathname)),
    /** One package's manifest and origin requests, in the order they were made. */
    requestsOf: (manifestUrl: string, origin: string) =>
      order.filter((url) => url.startsWith(origin) || url === `${SHELL}/${manifestUrl}`),
  };
}

/** Boots the shell to its first screen and returns the boot file the page fetched. */
async function boot(page: Page, address = '/'): Promise<PackageRecord[]> {
  const bootResponse = page.waitForResponse((response) => response.url() === BOOT_FILE);
  await page.goto(`${SHELL}${address}`);
  await expect(page.locator('#root')).not.toBeEmpty({ timeout: 60_000 });
  const records = (await (await bootResponse).json()) as PackageRecord[];
  await page.getByTestId(menuItemTestId(HELLO_WORLD_EXTENSION_ID)).waitFor({ timeout: 60_000 });
  return records;
}

/** The record that holds an extension. */
function recordOf(records: readonly PackageRecord[], extensionId: string): PackageRecord {
  const record = records.find((r) => (r.extensions ?? []).some((e) => e.id === extensionId));
  if (record === undefined) throw new Error(`the boot file names no record for ${extensionId}`);
  return record;
}

/** One `load_ext` per extension, dispatched in one turn through the shell's own registry. */
function loadExtensions(page: Page, records: readonly PackageRecord[], extensionIds: readonly string[]) {
  return dispatchStartupLoads(
    page,
    extensionIds.map((id) => {
      const domain = recordOf(records, id).extensions!.find((e) => e.id === id)!.domain;
      return { id, domain };
    }),
  );
}

test('1 the boot fetch carries no manifests and names each package by its manifestUrl', async ({ page }) => {
  const wire = watch(page);
  const records = await boot(page);

  expect(wire.bootFetches).toHaveLength(1);
  expect(Array.isArray(records) && records.length > 0).toBe(true);
  for (const record of records) {
    expect(Object.keys(record)).not.toContain('manifest');
    expect(record.manifestUrl).toMatch(new RegExp(`^mfe/${packageOf(record.manifestUrl)}/mfe-manifest\\.[0-9a-f]{8}\\.json$`));
  }
});

test('2 nothing of an MFE is requested before its mount or load_ext, its manifest included', async ({ page }) => {
  const wire = watch(page);
  const records = await boot(page);
  await waitForMountedScreen(page, HELLO_WORLD_EXTENSION_ID, 60_000);

  // Boot mounted the shell's first screen, so its package alone has been asked for.
  expect(wire.manifests).toEqual([`/${recordOf(records, HELLO_WORLD_EXTENSION_ID).manifestUrl}`]);
  for (const packageName of ['_blank-mfe', 'lazy-import-fixture', 'widgets-fixture-a', 'widgets-fixture-b']) {
    expect(wire.on(originOf(packageName)), `${packageName} was requested at boot`).toEqual([]);
  }
});

test('3 the manifest is the first request of the MFE: its first mount asks for it before anything else of the MFE', async ({
  page,
}) => {
  const wire = watch(page);
  const records = await boot(page);
  const blank = recordOf(records, BLANK_HOME_EXTENSION_ID);
  expect(wire.requestsOf(blank.manifestUrl, BLANK_ORIGIN)).toEqual([]);

  await page.getByTestId(menuItemTestId(BLANK_HOME_EXTENSION_ID)).click();
  await waitForMountedScreen(page, BLANK_HOME_EXTENSION_ID, 60_000);

  const requests = wire.requestsOf(blank.manifestUrl, BLANK_ORIGIN);
  expect(requests[0]).toBe(`${SHELL}/${blank.manifestUrl}`);
  expect(requests.filter((url) => url === `${SHELL}/${blank.manifestUrl}`)).toHaveLength(1);
  expect(wire.lifecycleChunks(BLANK_ORIGIN)).toHaveLength(1);
});

test('4a concurrent mounts of one entry fetch its manifest and load it once', async ({ page }) => {
  const wire = watch(page);
  const records = await boot(page);
  const blank = recordOf(records, BLANK_HOME_EXTENSION_ID);

  // Two mounts of the same screen in the same task, before either settles.
  await page.getByTestId(menuItemTestId(BLANK_HOME_EXTENSION_ID)).evaluate((item) => {
    (item as HTMLElement).click();
    (item as HTMLElement).click();
  });
  await waitForMountedScreen(page, BLANK_HOME_EXTENSION_ID, 60_000);

  expect(wire.manifests.filter((path) => path === `/${blank.manifestUrl}`)).toHaveLength(1);
  expect(wire.lifecycleChunks(BLANK_ORIGIN)).toHaveLength(1);
});

test('4b concurrent entries of one package fetch its manifest once', async ({ page }) => {
  const wire = watch(page);
  // The shell opens on another package's screen, so the demo package is still
  // untouched when two of its entries are loaded together.
  const records = await boot(page, '/?screen=blank-home');
  await waitForMountedScreen(page, BLANK_HOME_EXTENSION_ID, 60_000);
  const demo = recordOf(records, PROFILE_EXTENSION_ID);
  expect(recordOf(records, CURRENT_THEME_EXTENSION_ID)).toBe(demo);
  expect(wire.manifests).not.toContain(`/${demo.manifestUrl}`);
  expect(wire.on(DEMO_ORIGIN)).toEqual([]);

  await loadExtensions(page, records, [PROFILE_EXTENSION_ID, CURRENT_THEME_EXTENSION_ID]);
  await expect.poll(() => wire.lifecycleChunks(DEMO_ORIGIN).length, { timeout: 60_000 }).toBe(2);
  await page.waitForLoadState('networkidle');

  expect(wire.manifests.filter((path) => path === `/${demo.manifestUrl}`)).toHaveLength(1);
});

test('5 load_ext fetches the manifest first, then the files, and nothing before the action', async ({ page }) => {
  const wire = watch(page);
  const records = await boot(page);
  const lazy = recordOf(records, LAZY_IMPORT_EXTENSION_ID);
  await page.waitForLoadState('networkidle');
  expect(wire.requestsOf(lazy.manifestUrl, LAZY_ORIGIN)).toEqual([]);

  await loadExtensions(page, records, [LAZY_IMPORT_EXTENSION_ID]);
  await expect.poll(() => wire.lifecycleChunks(LAZY_ORIGIN).length, { timeout: 60_000 }).toBe(1);

  const requests = wire.requestsOf(lazy.manifestUrl, LAZY_ORIGIN);
  expect(requests[0]).toBe(`${SHELL}/${lazy.manifestUrl}`);
  expect(requests.filter((url) => url.startsWith(LAZY_ORIGIN)).length).toBeGreaterThan(0);
  expect(requests.filter((url) => url === `${SHELL}/${lazy.manifestUrl}`)).toHaveLength(1);
});

test('6 a mount after load_ext requests nothing more', async ({ page }) => {
  const wire = watch(page);
  const records = await boot(page);
  const blank = recordOf(records, BLANK_HOME_EXTENSION_ID);

  await loadExtensions(page, records, [BLANK_HOME_EXTENSION_ID]);
  await expect.poll(() => wire.lifecycleChunks(BLANK_ORIGIN).length, { timeout: 60_000 }).toBe(1);
  await page.waitForLoadState('networkidle');
  const manifestsBefore = wire.manifests.length;
  const blankBefore = wire.on(BLANK_ORIGIN);
  const allBefore = wire.all.length;
  expect(wire.manifests.filter((path) => path === `/${blank.manifestUrl}`)).toHaveLength(1);

  await page.getByTestId(menuItemTestId(BLANK_HOME_EXTENSION_ID)).click();
  await waitForMountedScreen(page, BLANK_HOME_EXTENSION_ID, 60_000);
  await page.waitForLoadState('networkidle');

  // The mount supplies no manifest and loads no entry again. What lands after
  // it is the screen's own lazy chunks (its locale and stylesheet), which
  // belong to rendering, not to loading the entry.
  expect(wire.manifests).toHaveLength(manifestsBefore);
  expect(wire.lifecycleChunks(BLANK_ORIGIN)).toHaveLength(1);
  const added = wire.on(BLANK_ORIGIN).slice(blankBefore.length);
  expect(added.filter((url) => /\/assets\/lifecycle-[^/]*\.js$/.test(url))).toEqual([]);
  // After the mount no manifest is requested from any origin, and the entry
  // module and remote entry are not requested again; the only requests the
  // screen adds are its locale files and stylesheets (an explicit allow-list).
  const afterMount = wire.all.slice(allBefore);
  expect(afterMount.filter((url) => SERVED_MANIFEST.test(new URL(url).pathname))).toEqual([]);
  const allowed = [
    /\/assets\/[a-z]{2}(?:-[A-Za-z]+)?-[\w-]{8}\.js$/, // a locale chunk: `assets/<language>-<hash>.js`
    /\.css$/, // a stylesheet
  ];
  const unexpected = afterMount.filter(
    (url) => url.startsWith(BLANK_ORIGIN) && !allowed.some((pattern) => pattern.test(new URL(url).pathname)),
  );
  expect(unexpected).toEqual([]);
});

test('7 a nested widget host fetches only the manifests of the widgets it mounts', async ({ page }) => {
  const wire = watch(page);
  const records = await boot(page);
  // Each widget package's manifest address is the one its record gives.
  const widgetManifests = ['widgets-fixture-a', 'widgets-fixture-b'].map((name) => {
    const record = records.find((r) => packageOf(r.manifestUrl) === name);
    if (record === undefined) throw new Error(`no record of ${name}`);
    return `/${record.manifestUrl}`;
  });
  for (const path of widgetManifests) expect(wire.manifests).not.toContain(path);

  await waitForMountedScreen(page, HELLO_WORLD_EXTENSION_ID, 60_000);
  await page.waitForLoadState('networkidle');
  const before = wire.manifests.length;
  await page.getByTestId(menuItemTestId(WIDGETS_HOST_EXTENSION_ID)).click();
  await waitForMountedScreen(page, WIDGETS_HOST_EXTENSION_ID, 60_000);
  await expect(page.getByTestId('widget-a-instance').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('[data-fixture-id="widgets-fixture-b"]').first()).toBeVisible({ timeout: 30_000 });
  await page.waitForLoadState('networkidle');

  // The host's own package was supplied by the shell at boot; the nested app
  // asks for the widget packages' manifests and for nothing else.
  const asked = wire.manifests.slice(before);
  expect(new Set(asked)).toEqual(new Set(widgetManifests));
  for (const path of widgetManifests) expect(asked.filter((p) => p === path)).toHaveLength(1);
  expect(asked).not.toContain(`/${recordOf(records, WIDGETS_HOST_EXTENSION_ID).manifestUrl}`);
});

test('the file served at a manifestUrl is the bare manifest, with the fixture origin as publicPath', async ({
  request,
}) => {
  const records = (await (await request.get(BOOT_FILE)).json()) as PackageRecord[];
  expect(records.length).toBeGreaterThan(0);
  const WRAPPER_KEYS = ['manifest', 'entries', 'extensions', 'domains', 'schemas', 'labelDictionaries'];
  for (const record of records) {
    const response = await request.get(`${SHELL}/${record.manifestUrl}`);
    expect(response.ok(), record.manifestUrl).toBe(true);
    const served = (await response.json()) as Record<string, unknown> & { metaData: { publicPath: string } };
    for (const key of WRAPPER_KEYS) {
      expect(Object.keys(served), `${record.manifestUrl} carries ${key}`).not.toContain(key);
    }
    expect(Object.keys(served)).toEqual(expect.arrayContaining(['id', 'metaData', 'exposes', 'units', 'lists']));
    const origin = originOf(packageOf(record.manifestUrl));
    expect(served.metaData.publicPath).toBe(`${origin}/`);
    for (const dictionary of record.labelDictionaries ?? []) {
      expect(Object.keys(dictionary).sort()).toEqual(['language', 'url']);
      expect(dictionary.url.startsWith(`${origin}/`)).toBe(true);
    }
  }
});
