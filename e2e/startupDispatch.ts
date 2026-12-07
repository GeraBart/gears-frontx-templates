import type { Page } from '@playwright/test';

/**
 * A startup extension, the entry module its manifest declares and the address
 * its package is served under (the manifest's `publicPath`, resolved to a
 * directory). The package address identifies the package among the package
 * records (`PackageFiles.packageRoot`); it is derived the same way in both
 * boot-file shapes.
 */
export interface StartupEntry {
  id: string;
  domain: string;
  url: string;
  packageRoot: string;
}

/**
 * One package record of the boot file and the files its manifest names, each
 * an absolute address resolved the way the runtime resolves it: the exposed
 * entry modules and their stylesheets, the own chunks of every fetch list
 * (against the package address), and the unit files (against the shared
 * base). The load gate decides from these files whether the package had
 * already loaded before the session (`scripts/load-matrix/StartupGuardSet.mjs`).
 */
export interface PackageFiles {
  packageRoot: string;
  files: string[];
}

/** The startup extensions and the named files of every package record of the boot file. */
export interface StartupResolution {
  entries: StartupEntry[];
  packages: PackageFiles[];
}

/** The wrapper of a merge-base package entry: the manifest sits inside it. */
interface BasePackage {
  manifest: BareManifest;
  entries?: Array<{ id: string; exposeAssets?: { js?: AssetNames; css?: AssetNames } }>;
  extensions?: Array<{ id: string; domain: string; route?: string; entry?: string }>;
}

/** The asset names an older producer writes per entry. */
interface AssetNames {
  sync?: string[];
  async?: string[];
}

/** A package record of the head's boot file: no manifest, the address that serves it. */
interface HeadRecord {
  extensions?: Array<{ id: string; domain: string; route?: string; entry?: string }>;
  manifestUrl: string;
}

/** The bare manifest served at a record's `manifestUrl`. */
interface BareManifest {
  metaData: { publicPath: string; sharedBase?: string };
  exposes?: Record<string, { entries: string[]; module: string; css?: string[] }>;
  units?: Array<{ location?: string }>;
  lists?: Record<string, { ownChunks?: string[] }>;
}

/**
 * The JSON a Node-side request answers, or `undefined` when the answer is not
 * ok JSON. The status alone does not tell a file from the server's fallback
 * (an unknown path answers `index.html` or 404), so the answer must be ok and
 * carry a JSON content type.
 */
async function readJson(page: Page, url: string): Promise<unknown | undefined> {
  const response = await page.request.get(url);
  if (!response.ok()) return undefined;
  if (!/\bjson\b/i.test(response.headers()['content-type'] ?? '')) return undefined;
  return response.json();
}

/** The merge base's boot file: every package manifest inline. */
export const MERGE_BASE_AGGREGATE_FILE = 'generated-mfe-manifests.json';

/** `value` resolved against `base`, or `undefined` where the constructor would throw. */
function parseUrl(value: unknown, base: string | URL): URL | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    return new URL(value, base);
  } catch {
    return undefined;
  }
}

/** `url` as a directory address: the path ends with '/', no query, no hash (the runtime's base form). */
function directoryOf(url: URL): URL {
  const dir = new URL(url.href);
  if (!dir.pathname.endsWith('/')) dir.pathname += '/';
  dir.search = '';
  dir.hash = '';
  return dir;
}

/**
 * The package address of a manifest: `metaData.publicPath` (the empty string
 * names the directory, as the runtime reads it) resolved against `against`,
 * the address of the boot file the manifest was read through, as a directory.
 */
function packageRootOf(manifest: BareManifest, against: string): URL {
  const publicPath = manifest.metaData.publicPath;
  return directoryOf(new URL(publicPath === '' ? './' : publicPath, against));
}

/**
 * Every file the manifest names, as an absolute address with no fragment, each
 * resolved the way the runtime resolves it:
 * - the `module` and `css` of every `exposes` record, and the `ownChunks` of
 *   every `lists` entry, against the package address (`publicPath`);
 * - the `location` of every `units` entry against the shared base
 *   (`metaData.sharedBase` resolved against the package address, as a
 *   directory; the package address when there is none); an absolute address
 *   names itself.
 * A manifest of an older producer that carries no `exposes` names its entries'
 * `exposeAssets` files instead.
 */
function namedFiles(manifest: BareManifest, root: URL, entries?: BasePackage['entries']): string[] {
  const files = new Set<string>();
  const add = (location: unknown, base: URL) => {
    const url = parseUrl(location, base);
    if (url === undefined) return;
    url.hash = '';
    files.add(url.href);
  };
  for (const expose of Object.values(manifest.exposes ?? {})) {
    add(expose.module, root);
    for (const css of expose.css ?? []) add(css, root);
  }
  if (manifest.exposes === undefined) {
    for (const entry of entries ?? []) {
      for (const names of [entry.exposeAssets?.js, entry.exposeAssets?.css]) {
        for (const name of [...(names?.sync ?? []), ...(names?.async ?? [])]) add(name, root);
      }
    }
  }
  for (const list of Object.values(manifest.lists ?? {})) {
    for (const chunk of list.ownChunks ?? []) add(chunk, root);
  }
  const sharedBase = manifest.metaData.sharedBase;
  const sharedRoot = sharedBase === undefined ? root : directoryOf(parseUrl(sharedBase, root) ?? root);
  for (const unit of manifest.units ?? []) add(unit.location, sharedRoot);
  return [...files];
}

/**
 * Resolves the startup extensions on the given routes, and each one's entry
 * module (the `module` of the `exposes` record of its manifest that names its
 * entry, resolved against the manifest's publicPath), from the shell's boot
 * file, together with the files every package record's manifest names.
 *
 * Every request is made from Node (`page.request`), never from the page: the
 * page's network log, which the measurements read, records none of them, and
 * the page issues no manifest request of its own before the dispatch. Callers
 * resolve before the measured window opens.
 *
 * The head's boot file is `generated-packages.json`: a record carries no
 * manifest, so each record's package manifest is fetched from the record's
 * `manifestUrl` (relative to the boot file), and a relative `publicPath` (a
 * published dist's `mfe/<package>/`) resolves against the boot file's
 * address. When that file is not served as ok JSON, the tree is the merge
 * base, whose `generated-mfe-manifests.json` holds each manifest inline
 * (including the older shape with no `exposes`, whose entry module is the
 * entry's `exposeAssets.js.sync[0]`); its `publicPath` resolves against the
 * aggregate's address.
 */
export async function resolveStartupEntries(page: Page, routes: readonly string[]): Promise<StartupResolution> {
  const base = new URL('.', page.url());
  const bootFileUrl = new URL('generated-packages.json', base).href;
  const records = await readJson(page, bootFileUrl);
  if (records !== undefined) return resolveFromRecords(page, routes, bootFileUrl, records as HeadRecord[]);

  const aggregateUrl = new URL(MERGE_BASE_AGGREGATE_FILE, base).href;
  const aggregate = await readJson(page, aggregateUrl);
  if (aggregate === undefined) {
    throw new Error(`neither generated-packages.json nor generated-mfe-manifests.json is served under ${base.href}`);
  }
  return resolveFromAggregate(routes, aggregateUrl, aggregate as BasePackage[]);
}

async function resolveFromRecords(
  page: Page,
  routes: readonly string[],
  bootFileUrl: string,
  records: readonly HeadRecord[],
): Promise<StartupResolution> {
  const manifests = new Map<string, Promise<BareManifest>>();
  const manifestOf = (manifestUrl: string): Promise<BareManifest> => {
    let held = manifests.get(manifestUrl);
    if (held === undefined) {
      held = readJson(page, manifestUrl).then((manifest) => {
        if (manifest === undefined) throw new Error(`the manifest at ${manifestUrl} is not served as JSON`);
        return manifest as BareManifest;
      });
      manifests.set(manifestUrl, held);
    }
    return held;
  };
  const resolved = await Promise.all(
    records.map(async (record) => {
      const manifest = await manifestOf(new URL(record.manifestUrl, bootFileUrl).href);
      const root = packageRootOf(manifest, bootFileUrl);
      return { record, manifest, root };
    }),
  );
  const entries: StartupEntry[] = [];
  for (const route of routes) {
    const holder = resolved.find(({ record }) => (record.extensions ?? []).some((e) => e.route === route));
    const found = holder?.record.extensions?.find((e) => e.route === route);
    if (holder === undefined || found === undefined) throw new Error(`no startup extension on route ${route}`);
    const expose = Object.values(holder.manifest.exposes ?? {}).find((e) => e.entries.includes(found.entry ?? ''));
    if (expose === undefined) throw new Error(`extension ${found.id} declares no entry module`);
    entries.push({
      id: found.id,
      domain: found.domain,
      url: new URL(expose.module, holder.root).href,
      packageRoot: holder.root.href,
    });
  }
  return {
    entries,
    packages: resolved.map(({ manifest, root }) => ({ packageRoot: root.href, files: namedFiles(manifest, root) })),
  };
}

function resolveFromAggregate(
  routes: readonly string[],
  aggregateUrl: string,
  aggregate: readonly BasePackage[],
): StartupResolution {
  const entries = routes.map((route): StartupEntry => {
    for (const config of aggregate) {
      const found = (config.extensions ?? []).find((e) => e.route === route);
      if (found === undefined) continue;
      const expose = Object.values(config.manifest.exposes ?? {}).find((e) => e.entries.includes(found.entry ?? ''));
      const file =
        expose?.module ??
        (config.manifest.exposes === undefined
          ? (config.entries ?? []).find((e) => e.id === found.entry)?.exposeAssets?.js?.sync?.[0]
          : undefined);
      if (file === undefined) throw new Error(`extension ${found.id} declares no entry module`);
      const root = packageRootOf(config.manifest, aggregateUrl);
      return {
        id: found.id,
        domain: found.domain,
        url: new URL(file, root).href,
        packageRoot: root.href,
      };
    }
    throw new Error(`no startup extension on route ${route}`);
  });
  return {
    entries,
    packages: aggregate.map((config) => {
      const root = packageRootOf(config.manifest, aggregateUrl);
      return { packageRoot: root.href, files: namedFiles(config.manifest, root, config.entries) };
    }),
  };
}

/**
 * Dispatches one `load_ext` per startup extension through the shell's own
 * registry in a single turn, so every load is in flight at once, none
 * waiting for another. (A mount requested at registration finds no root
 * attached, and an exclusive domain admits at most two queued mounts, so
 * the dispatch is a load, which no domain gates.)
 */
export async function dispatchStartupLoads(
  page: Page,
  startup: readonly Pick<StartupEntry, 'id' | 'domain'>[],
): Promise<void> {
  await page.evaluate(async (startup) => {
    const LOAD_EXT = 'gts.frontx.mfes.comm.action.v1~frontx.mfes.ext.load_ext.v1~';
    // The shell's registry, read from the React tree the way a component reads it.
    type Fiber = { memoizedProps?: any; child?: Fiber; sibling?: Fiber };
    const root = document.getElementById('root') as any;
    const key = Object.keys(root).find((k) => k.startsWith('__reactContainer$'));
    if (!key) throw new Error('no React container on #root');
    let registry: any;
    const stack: Fiber[] = [root[key]];
    while (stack.length > 0 && registry === undefined) {
      const fiber = stack.pop()!;
      const props = fiber.memoizedProps;
      registry = props?.app?.mfeRegistry ?? props?.value?.mfeRegistry ?? props?.value?.app?.mfeRegistry;
      if (fiber.sibling) stack.push(fiber.sibling);
      if (fiber.child) stack.push(fiber.child);
    }
    if (!registry) throw new Error('the shell registry was not found in the React tree');
    for (const { id, domain } of startup) {
      void registry.executeActionsChain({
        action: { type: LOAD_EXT, target: domain, payload: { subject: id } },
      });
    }
  }, startup);
}
