/**
 * The release recovery: what the shell does when a screen fails to load
 * because the site was released over the one the tab holds.
 *
 * A tab opened before a release registers the extensions of the boot file it
 * fetched at boot and holds that file's text. When the site is published over
 * (the earlier files kept) the tab keeps working; when the published folder is
 * replaced, the next screen it opens asks for a chunk that is gone, the
 * loader's retries fail, and the screen domain reports a failed mount. Retry
 * cannot help: it repeats the same request against the boot file still in memory.
 *
 * The container calls `checkReleaseAfterLoadFailure` once that failure is
 * terminal. The check fetches the boot file again from the URL the boot
 * fetched it from (`rememberReleaseList`, which `bootstrap.ts` hands the
 * fetched text to), and the manifest of the failed screen's package when the
 * page obtained one (`rememberReleaseManifest`, which `provideManifest` hands
 * each manifest's text to, keyed by the record's `manifestUrl`). Either one
 * differing from the text this page holds means a new release. A manifest is
 * named by the hash of its bytes, so a republished package changes its
 * `manifestUrl` and with it the boot file, which the boot file comparison
 * detects; the manifest comparison covers a manifest served under an address
 * that does not carry a content hash. A screen
 * whose manifest was never obtained (its fetch failed) compares the boot file
 * only. Until the check answers, the container renders no card at all, so the
 * visit never sees one the answer replaces; the wait is bounded by the
 * check's own time limit (`CHECK_TIMEOUT_MS` below). An unchanged boot file, a
 * failed request and an unreadable one all resolve
 * `'unchanged'` and the visit keeps today's load-failed card. A changed boot file
 * means the site was released, and then:
 *
 * - mode `'reload'` (the default): the tab reloads itself once, straight onto
 *   the screen the visitor asked for (`location.replace(targetUrl)`), and the
 *   check resolves `'reloading'`, so the container keeps showing no card
 *   instead of flashing the failure card. The navigation can still not happen
 *   (a `beforeunload` prompt the visitor cancels, a blocked navigation), so
 *   the container starts a grace timer on this answer and puts the
 *   new-version card up when it fires. One reload per tab: the
 *   latch below is written before the navigation and never cleared by this
 *   module, so every later detection in the same tab resolves
 *   `'new-version'`.
 * - otherwise: `'new-version'`, and the container offers a card with "A new
 *   version is available" and a Reload control that navigates onto the
 *   requested screen's address, loading a document
 *   (`navigateLoadingDocument` below).
 *
 * The boot file is never re-registered into the running shell: the reload is the
 * only way this module brings a tab onto the new release, and a fresh page
 * bootstraps from the new boot file on its own.
 *
 * Relation to the sign-in chain's reload guard (`automaticReload.ts`): both
 * reload the page by themselves, so they can fire one after the other in one
 * tab - a `refresh_page` fallback reload, then a screen whose files a release
 * removed, or the other way round. Inside that guard's window
 * (`AUTOMATIC_RELOAD_WINDOW_MS`) the release recovery does not reload by
 * itself and offers the card instead; and the other way round, the recovery
 * stamps the guard's record before its own navigation, so a fallback that
 * follows the release reload inside the window is refused and a tab never
 * takes two automatic reloads in a row. The record is never cleared here.
 */

import { AUTOMATIC_RELOAD_WINDOW_MS } from './automaticReload';
import { screenDomain } from '../../../src/index';

/**
 * What one check resolved to. `'reloading'` means the navigation has already
 * been asked for: the container shows no card for it, and only its own grace
 * timer brings a card back, when the navigation does not happen.
 */
export type ReleaseRecoveryOutcome = 'unchanged' | 'reloading' | 'new-version';

/** How the shell recovers onto a released site. */
export type ReleaseRecoveryMode = 'reload' | 'prompt';

/**
 * The shell's release-recovery configuration. The shell keeps no
 * configuration object a project sets options in - its options are the
 * build's (`vite.config.ts`) and the app wiring's (`main.tsx`) - so the mode
 * is the one field of this exported object, next to `bootstrap.ts`: a project
 * that wants the card instead of the automatic reload sets the field at its
 * entry, before the first render
 * (`releaseRecoveryConfig.mode = 'prompt'`).
 */
export interface ReleaseRecoveryConfig {
  mode: ReleaseRecoveryMode;
}

export const releaseRecoveryConfig: ReleaseRecoveryConfig = { mode: 'reload' };

/**
 * The event the shell dispatches on `window` before it reloads for a new
 * release, cancelable, with the address it would reload to in `detail.url`.
 * An app that holds unsaved input calls `preventDefault()` and the shell
 * offers the card instead of navigating away.
 */
export const RELEASE_RELOAD_EVENT = 'frontx:release-reload';

/**
 * How long the check waits for the boot file before it gives up and resolves
 * `'unchanged'`: the check sits behind a load failure the visitor is already
 * looking at, and a slow answer must not hold the card hostage.
 */
const CHECK_TIMEOUT_MS = 5000;

/**
 * The sessionStorage record the one self-reload of a tab is latched under,
 * per deployment base, JSON `{ at, url }`. Written before the navigation and
 * never cleared here - not on a successful mount, not on a timer - so the
 * record's whole life is the tab's: one reload by itself, at most once.
 */
const LATCH_KEY_PREFIX = 'frontx:release-recovery:v1:';

/**
 * The sessionStorage key the sign-in chain's guard stamps its last allowed
 * reload under (`automaticReload.ts`). The key lives privately there, so it
 * is repeated here; a change on either side must move the other. The
 * recovery reads the record for the window check below and writes it before
 * its own navigation, so the guard counts that navigation as the tab's
 * recent automatic reload; the guard exports no way to record a reload
 * without its refusal side effects, so the write repeats the guard's own
 * format (the epoch as a decimal string, `writeStamp` there).
 */
const AUTOMATIC_RELOAD_STAMP_KEY = 'frontx.sign-in-chain.automatic-reload-at';

/**
 * The boot file the page fetched: its URL, and its exact text. The text is kept
 * verbatim, not parsed, so the comparison below is the bytes against the
 * bytes, and the routes the boot registered this page's extensions from stay
 * readable (`screenTargetUrl`).
 */
let rememberedUrl = '';
let rememberedText: string | undefined;

/**
 * The manifests this page registered, keyed by the `manifestUrl` of the
 * record that names each one: the address it was fetched from and its exact
 * text. The text is kept only to be compared; the manifest itself is not kept.
 * The first text remembered for a `manifestUrl` is kept for the page's life:
 * the runtime registers a provided manifest without replacing one it holds,
 * so the first registered manifest is the one the page runs, and a later
 * fetch of the same address does not change it.
 */
const rememberedManifests = new Map<string, { url: string; text: string }>();

/**
 * One shared check per package while it runs: concurrent callers for screens
 * of one package make one request, and the fetch-and-compare half of the
 * answer is the same for all of them. The key is the `manifestUrl` of the
 * failed screen's package, or the empty string (the boot file alone is
 * compared) when the address names no package. `'changed'` is only the
 * verdict on the boot file and manifest; what a caller does with it is
 * decided per call below.
 */
type ListCheck = 'unchanged' | 'changed';
const inFlightChecks = new Map<string, Promise<ListCheck>>();

/**
 * The target of the latest call. A check that resolves after the visitor has
 * navigated to another screen must not reload for the screen they left: every
 * call re-stamps this, and a call that is no longer the latest resolves
 * `'unchanged'` without reloading, whatever the verdict was.
 */
let latestTargetUrl: string | undefined;

/**
 * Remembers the boot file the page fetched, before it is parsed. The single fetch
 * stays single: `bootstrap.ts` reads the response as text once, hands the
 * text over here, then parses the same text for the walk.
 *
 * @param url - The address the boot file was fetched from
 * @param text - The response's exact text
 */
export function rememberReleaseList(url: string, text: string): void {
  rememberedUrl = url;
  rememberedText = text;
}

/**
 * Remembers the text of a manifest `provideManifest` handed to the runtime,
 * for the comparison a later load failure runs.
 *
 * The first text for a `manifestUrl` stays; later calls for it are ignored.
 *
 * @param manifestUrl - The `manifestUrl` of the record that names the manifest
 * @param url - The address the manifest was fetched from
 * @param text - The response's exact text
 */
export function rememberReleaseManifest(manifestUrl: string, url: string, text: string): void {
  if (!rememberedManifests.has(manifestUrl)) rememberedManifests.set(manifestUrl, { url, text });
}

/**
 * The release check the container runs when a screen's load has failed
 * terminally, after the loader's own retries. Concurrent calls share one
 * in-flight check, and only the latest call's target is ever reloaded to
 * (the rule on `latestTargetUrl`). Never rejects: every failure of the check
 * itself resolves `'unchanged'`, which keeps today's card.
 *
 * @param targetUrl - The address of the screen the visitor asked for, built
 *   by the container from the failed extension (`screenTargetUrl`)
 */
export function checkReleaseAfterLoadFailure({ targetUrl }: { targetUrl: string }): Promise<ReleaseRecoveryOutcome> {
  latestTargetUrl = targetUrl;
  const packageKey = manifestUrlOfScreen(targetUrl) ?? '';
  let check = inFlightChecks.get(packageKey);
  if (check === undefined) {
    check = checkList(packageKey);
    inFlightChecks.set(packageKey, check);
  }
  const shared = check;
  return shared
    .then((verdict) => {
      if (inFlightChecks.get(packageKey) === shared) inFlightChecks.delete(packageKey);
      // Superseded while the check ran: the visitor has navigated elsewhere.
      if (verdict === 'unchanged' || latestTargetUrl !== targetUrl) return 'unchanged';
      return offerReload(targetUrl);
    })
    .catch(() => {
      // A decision that threw (an event constructor the page's realm
      // refuses, say) is not news about the release: the visit keeps
      // today's card, and the check never rejects into the container.
      return 'unchanged';
    });
}

/**
 * Supersedes the pending check for `targetUrl`: when it is the latest call's
 * target, its name is dropped, so a check still in flight for it resolves
 * `'unchanged'` without offering anything - no navigation, no latch, no guard
 * stamp, no card. The caller is the container's effect cleanup, when the
 * failure the check belongs to is gone before the fetch answered (a new
 * mount clears the failure, Back, a Retry that succeeds): the visitor has
 * left the screen the check would reload onto. A check for another target is
 * untouched.
 *
 * @param targetUrl - The address the check to supersede was started with
 */
export function cancelReleaseCheck(targetUrl: string): void {
  if (latestTargetUrl === targetUrl) latestTargetUrl = undefined;
}

/**
 * Fetches the boot file again, and the manifest of the screen's package when
 * the page obtained one, and compares each against the remembered text.
 */
async function checkList(packageKey: string): Promise<ListCheck> {
  if (rememberedText === undefined || rememberedUrl === '') return 'unchanged';
  const manifest = rememberedManifests.get(packageKey);
  const [text, manifestText] = await Promise.all([
    fetchText(rememberedUrl),
    manifest === undefined ? undefined : fetchText(manifest.url),
  ]);
  if (text === undefined) return 'unchanged';
  // The answer counts as a new release only when it is a boot file the page
  // could have registered extensions from: an array of packages. Anything
  // else - a body that does not parse, a null, an error object or a bare
  // string served with HTTP 200 - cannot confirm a release, and reloading
  // onto it would fail the reloaded page's bootstrap the same way.
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return 'unchanged';
  }
  if (!Array.isArray(parsed)) return 'unchanged';
  if (text !== rememberedText) return 'changed';
  // The boot file is the one the page holds; the package's manifest may still
  // have been republished under it. A manifest that cannot be read says
  // nothing about the release, like a boot file that cannot be read.
  if (manifest !== undefined && manifestText !== undefined && isJsonObject(manifestText)) {
    return manifestText !== manifest.text ? 'changed' : 'unchanged';
  }
  return 'unchanged';
}

/** Whether `text` is a JSON object, the shape a manifest is served in. */
function isJsonObject(text: string): boolean {
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed);
  } catch {
    return false;
  }
}

/** A revalidated, uncached fetch of `url`'s text, bounded by the check's time limit. */
async function fetchText(url: string): Promise<string | undefined> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS);
  try {
    const response = await fetch(url, { cache: 'no-cache', signal: controller.signal });
    if (!response.ok) return undefined;
    return await response.text();
  } catch {
    // A network failure or the time limit's abort: the check says nothing
    // about the release, and the visit keeps today's card.
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The reload-or-ask decision for the latest call, on a boot file or manifest the check found
 * changed. Every path that does not end in the navigation resolves
 * `'new-version'`: the card is always available, the self-reload is the one
 * outcome with conditions.
 */
function offerReload(targetUrl: string): ReleaseRecoveryOutcome {
  if (releaseRecoveryConfig.mode !== 'reload') return 'new-version';
  let latched = false;
  try {
    latched = sessionStorage.getItem(latchKey()) !== null;
  } catch {
    // Storage unreadable: the latch cannot be honoured or written, so no
    // automatic reload - any storage error means the card instead.
    return 'new-version';
  }
  if (latched) return 'new-version';
  // The sign-in chain's guard may have reloaded the page moments ago (its
  // `refresh_page` fallback); a release reload inside that window would take
  // a second automatic reload in a row, so the card is offered instead.
  if (insideAutomaticReloadWindow()) return 'new-version';
  const event = new CustomEvent(RELEASE_RELOAD_EVENT, { cancelable: true, detail: { url: targetUrl } });
  if (!window.dispatchEvent(event)) return 'new-version';
  try {
    sessionStorage.setItem(latchKey(), JSON.stringify({ at: Date.now(), url: targetUrl }));
  } catch {
    // The latch is what keeps a tab from reloading itself over and over; a
    // write that fails must not start a reload it cannot record.
    return 'new-version';
  }
  // The navigation below is this tab's automatic reload, and the guard must
  // count it: a `refresh_page` fallback that follows it inside the window
  // would otherwise take a second reload in a row. The guard keeps its key
  // private and exports no side-effect-free way to record a reload
  // (`claimAutomaticReload` also refuses and logs when the window is spent),
  // so the stamp is written here directly, in the guard's own format
  // (`automaticReload.ts`, `writeStamp`): the epoch as a decimal string.
  try {
    sessionStorage.setItem(AUTOMATIC_RELOAD_STAMP_KEY, String(Date.now()));
  } catch {
    // Storage unwritable: the stamp's whole reach is across the reload below,
    // and the guard already cannot reach across a reload on a page whose
    // storage is blocked, so there is nothing left for this write to add.
  }
  // A replace onto the current address with a fragment only moves the
  // fragment: no document is fetched. That is the fallback target of a screen
  // whose route gives no address, so the document is reloaded instead.
  navigateLoadingDocument(targetUrl, 'replace');
  return 'reloading';
}

/**
 * Navigates to the target, loading a document: a target that names the
 * current document apart from its fragment makes `assign` and `replace` move
 * the fragment only, so the document is reloaded instead; any other target
 * takes the navigation the caller asks for. The automatic release reload
 * calls it with `'replace'`, the new-version card's Reload control with
 * `'assign'`, and the document rule lives here once.
 *
 * @param targetUrl - The address to navigate to
 * @param method - The navigation the caller asks for on another document
 */
export function navigateLoadingDocument(targetUrl: string, method: 'replace' | 'assign'): void {
  if (sameDocument(targetUrl, window.location.href)) window.location.reload();
  else window.location[method](targetUrl);
}

/** Whether two addresses name one document: equal apart from their fragments. */
function sameDocument(a: string, b: string): boolean {
  const strip = (href: string) => href.split('#', 1)[0];
  return a.includes('#') && strip(a) === strip(b);
}

/** Whether the sign-in chain's guard recorded a reload inside its window. */
function insideAutomaticReloadWindow(): boolean {
  try {
    const stored = Number(sessionStorage.getItem(AUTOMATIC_RELOAD_STAMP_KEY));
    if (!Number.isFinite(stored) || stored <= 0) return false;
    // A stamp from the future counts as stale, the way the guard itself
    // reads it: a clock correction must not block every reload until the
    // clock catches up.
    const elapsed = Date.now() - stored;
    return elapsed >= 0 && elapsed < AUTOMATIC_RELOAD_WINDOW_MS;
  } catch {
    // Storage unreadable: the record cannot be checked, so no automatic
    // reload.
    return true;
  }
}

/** The latch key of this deployment: one record per site base URL. */
function latchKey(): string {
  return `${LATCH_KEY_PREFIX}${new URL('.', rememberedUrl).href}`;
}

/**
 * The address of the screen `extensionId` names, as a page load accepts it
 * (`?screen=<token>`): the failed extension's route from the remembered boot file
 * - the exact text the boot registered this page's extensions from - turned
 * into the token the router itself derives from a route by dropping its
 * leading slash, set under the screen domain's route key on the live
 * address.
 *
 * The registry's reads carry no `route` (only the injected router receives
 * it), so the remembered boot file is the one source the shell has for the failed
 * extension's route. Returns `undefined` when no token can be derived - the
 * boot file was never remembered, the extension is not in it, its route is
 * missing or yields no valid name - and the caller falls back to the live
 * address, which a failed mount has left at the bare base.
 *
 * @param extensionId - The extension the failed mount named
 */
export function screenTargetUrl(extensionId: string): string | undefined {
  const routeKey = screenDomain.route;
  const token = extensionTokenOf(extensionId);
  if (!routeKey || token === undefined) return undefined;
  const url = new URL(window.location.href);
  // A failed mount leaves the address at the bare base, so the domain's own
  // entries are gone already; any the address still carries are dropped, and
  // every other query parameter (a foreign segment the router keeps verbatim)
  // travels along.
  const kept: Array<[string, string]> = [];
  url.searchParams.forEach((value, key) => {
    if (key !== routeKey) kept.push([key, value]);
  });
  url.search = new URLSearchParams([...kept, [routeKey, token]]).toString();
  return url.href;
}

/**
 * The token the address carries for `extensionId`, read from the remembered
 * boot file, or `undefined` when none can be derived. Ids are unique across the
 * page (the registry keys on them), so the first extension that matches is
 * the one the boot registered.
 */
function extensionTokenOf(extensionId: string): string | undefined {
  if (rememberedText === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(rememberedText);
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed)) return undefined;
  for (const pkg of parsed) {
    const extensions = (pkg as { extensions?: unknown } | null)?.extensions;
    if (!Array.isArray(extensions)) continue;
    for (const extension of extensions as Array<{ id?: unknown; route?: unknown }>) {
      if (extension?.id !== extensionId) continue;
      if (typeof extension.route !== 'string') return undefined;
      // The router's own name rule: the route without its leading slash, a
      // lowercase name of letters, digits and dashes.
      const token = extension.route.startsWith('/') ? extension.route.slice(1) : extension.route;
      return /^[a-z][a-z0-9-]*$/.test(token) ? token : undefined;
    }
  }
  return undefined;
}

/**
 * The `manifestUrl` of the package that serves the screen `targetUrl` names,
 * read from the remembered boot file: the screen token in the address (the
 * one `screenTargetUrl` writes) names an extension by its route, the
 * extension names its entry, and the record whose entries include that entry
 * names the manifest. `undefined` when the address names no screen (the
 * live-address fallback) or the boot file does not lead to a record.
 */
function manifestUrlOfScreen(targetUrl: string): string | undefined {
  const routeKey = screenDomain.route;
  if (!routeKey || rememberedText === undefined) return undefined;
  let token: string | null;
  let parsed: unknown;
  try {
    token = new URL(targetUrl).searchParams.get(routeKey);
    parsed = JSON.parse(rememberedText);
  } catch {
    return undefined;
  }
  if (token === null || !Array.isArray(parsed)) return undefined;
  const records = parsed as Array<{
    entries?: Array<{ id?: unknown }>;
    extensions?: Array<{ route?: unknown; entry?: unknown }>;
    manifestUrl?: unknown;
  } | null>;
  const entryId = records
    .flatMap((record) => (Array.isArray(record?.extensions) ? record.extensions : []))
    .find((extension) => typeof extension?.route === 'string' && extension.route.replace(/^\//, '') === token)?.entry;
  if (entryId === undefined) return undefined;
  const owner = records.find(
    (record) => Array.isArray(record?.entries) && record.entries.some((entry) => entry?.id === entryId),
  );
  return typeof owner?.manifestUrl === 'string' ? owner.manifestUrl : undefined;
}
