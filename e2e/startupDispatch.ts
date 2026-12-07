import type { Page } from '@playwright/test';

/**
 * A startup extension, the entry module its manifest declares and the address
 * its package is served under (the manifest's `publicPath`, resolved). The
 * package address is how the load gate tells whether the package had already
 * loaded before the session (`scripts/load-matrix/StartupGuardSet.mjs`); it
 * is derived the same way in both boot-file shapes.
 */
export interface StartupEntry {
  id: string;
  domain: string;
  url: string;
  packageRoot: string;
}

/** The wrapper of a merge-base package entry: the manifest sits inside it. */
interface BasePackage {
  manifest: { metaData: { publicPath: string }; exposes?: Record<string, { entries: string[]; module: string }> };
  entries?: Array<{ id: string; exposeAssets?: { js?: { sync?: string[] } } }>;
  extensions?: Array<{ id: string; domain: string; route?: string; entry?: string }>;
}

/** A package record of the head's boot file: no manifest, the address that serves it. */
interface HeadRecord {
  extensions?: Array<{ id: string; domain: string; route?: string; entry?: string }>;
  manifestUrl: string;
}

/** The bare manifest served at a record's `manifestUrl`. */
interface BareManifest {
  metaData: { publicPath: string };
  exposes?: Record<string, { entries: string[]; module: string }>;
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

/**
 * Resolves the startup extensions on the given routes, and each one's entry
 * module (the `module` of the `exposes` record of its manifest that names its
 * entry, resolved against the manifest's publicPath), from the shell's boot
 * file.
 *
 * Every request is made from Node (`page.request`), never from the page: the
 * page's network log, which the measurements read, records none of them, and
 * the page issues no manifest request of its own before the dispatch. Callers
 * resolve before the measured window opens.
 *
 * The head's boot file is `generated-packages.json`: a record carries no
 * manifest, so each startup extension's package manifest is fetched from the
 * record's `manifestUrl`, and a relative `publicPath` (a published dist's
 * `mfe/<package>/`) resolves against the boot file's address. When that file is not served as ok JSON, the
 * tree is the merge base, whose `generated-mfe-manifests.json` holds each
 * manifest inline (including the older shape with no `exposes`, whose entry
 * module is the entry's `exposeAssets.js.sync[0]`).
 */
export async function resolveStartupEntries(page: Page, routes: readonly string[]): Promise<StartupEntry[]> {
  const base = new URL('.', page.url());
  const bootFileUrl = new URL('generated-packages.json', base).href;
  const records = await readJson(page, bootFileUrl);
  if (records !== undefined) return resolveFromRecords(page, routes, bootFileUrl, records as HeadRecord[]);

  const aggregate = await readJson(page, new URL(MERGE_BASE_AGGREGATE_FILE, base).href);
  if (aggregate === undefined) {
    throw new Error(`neither generated-packages.json nor generated-mfe-manifests.json is served under ${base.href}`);
  }
  return resolveFromAggregate(routes, aggregate as BasePackage[]);
}

async function resolveFromRecords(
  page: Page,
  routes: readonly string[],
  bootFileUrl: string,
  records: readonly HeadRecord[],
): Promise<StartupEntry[]> {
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
  const startup: StartupEntry[] = [];
  for (const route of routes) {
    const record = records.find((r) => (r.extensions ?? []).some((e) => e.route === route));
    const found = record?.extensions?.find((e) => e.route === route);
    if (record === undefined || found === undefined) throw new Error(`no startup extension on route ${route}`);
    const manifestUrl = new URL(record.manifestUrl, bootFileUrl).href;
    const manifest = await manifestOf(manifestUrl);
    const expose = Object.values(manifest.exposes ?? {}).find((e) => e.entries.includes(found.entry ?? ''));
    if (expose === undefined) throw new Error(`extension ${found.id} declares no entry module`);
    const publicPath = new URL(manifest.metaData.publicPath, bootFileUrl);
    startup.push({
      id: found.id,
      domain: found.domain,
      url: new URL(expose.module, publicPath).href,
      packageRoot: publicPath.href,
    });
  }
  return startup;
}

function resolveFromAggregate(routes: readonly string[], aggregate: readonly BasePackage[]): StartupEntry[] {
  return routes.map((route) => {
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
      return {
        id: found.id,
        domain: found.domain,
        url: new URL(file, config.manifest.metaData.publicPath).href,
        packageRoot: new URL(config.manifest.metaData.publicPath).href,
      };
    }
    throw new Error(`no startup extension on route ${route}`);
  });
}

/**
 * Dispatches one `load_ext` per startup extension through the shell's own
 * registry in a single turn, so every load is in flight at once, none
 * waiting for another. (A mount requested at registration finds no root
 * attached, and an exclusive domain admits at most two queued mounts, so
 * the dispatch is a load, which no domain gates.)
 */
export async function dispatchStartupLoads(page: Page, startup: readonly StartupEntry[]): Promise<void> {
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
