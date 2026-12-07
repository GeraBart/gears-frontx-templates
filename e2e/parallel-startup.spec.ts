import { test, expect } from '@playwright/test';
import { ParallelCaseChecks } from '../scripts/load-matrix/ParallelCaseChecks.mjs';
import { FillRequestWatcher } from '../scripts/load-matrix/FillRequestWatcher.mjs';
import { HELLO_WORLD_EXTENSION_ID } from './extensionIds.mjs';
import { SHELL_PORT } from './ports.mjs';
import { waitForMountedScreen } from './mountedScreen';
import { applyEnvCpuThrottle } from './cpuThrottle';
import { PARALLEL_STARTUP_ROUTES } from './sessionScreens';
import { resolveStartupEntries, dispatchStartupLoads } from './startupDispatch';

const scheme = process.env.E2E_PROTOCOL === 'h2' ? 'https' : 'http';
const SHELL = `${scheme}://localhost:${SHELL_PORT}`;

/** How long every entry request may take to arrive; the bound is CPU-bound issue time, not a network wait. */
const ARRIVAL_TIMEOUT_MS = 30_000;

/**
 * Parallel startup: five startup extensions are loaded together right after
 * the shell's bootstrap, one `load_ext` per extension dispatched in a single
 * turn. The five entry-module responses are held until all five requests have
 * arrived, then released. A runtime that waits for one extension before
 * loading the next never issues the later requests, so the barrier times out
 * and the spec fails; a parallel one releases them however slowly its task
 * issues them, so the check does not depend on CPU speed or response timing.
 * The five declared entry modules must be the ones requested, and no shared
 * file may cross the network twice.
 */
test('parallel startup: the five entry requests are all in flight before any response', async ({ page }) => {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  await applyEnvCpuThrottle(cdp);
  const fill = new FillRequestWatcher(page, `${SHELL}/shared/`);

  await page.goto(`${SHELL}/`, { waitUntil: 'commit' });
  await waitForMountedScreen(page, HELLO_WORLD_EXTENSION_ID, 120_000);
  await fill.settled(60_000);

  const { entries: startup } = await resolveStartupEntries(page, PARALLEL_STARTUP_ROUTES);
  const entryUrls = startup.map((entry) => entry.url);
  expect(entryUrls, 'every startup extension declares its own entry module').toHaveLength(
    new Set(entryUrls).size,
  );

  const sharedUrls: string[] = [];
  const entryRequestIds = new Map<string, string>();
  const finishedEntries = new Set<string>();
  cdp.on('Network.requestWillBeSent', (e: any) => {
    const url: string | undefined = e.request?.url;
    if (typeof url !== 'string') return;
    if (url.includes('/shared/')) sharedUrls.push(url);
    if (entryUrls.includes(url)) entryRequestIds.set(e.requestId, url);
  });
  cdp.on('Network.loadingFinished', (e: any) => {
    const url = entryRequestIds.get(e.requestId);
    if (url !== undefined) finishedEntries.add(url);
  });
  const requestedEntries = new Set<string>();
  const barrier = ParallelCaseChecks.arrivalBarrier({ expected: entryUrls, timeoutMs: ARRIVAL_TIMEOUT_MS });
  await page.route(
    (url) => entryUrls.includes(url.href),
    async (route) => {
      requestedEntries.add(route.request().url());
      try {
        await barrier.arrive(route.request().url());
      } catch {
        await route.abort().catch(() => {});
        return;
      }
      await route.continue();
    },
  );

  await dispatchStartupLoads(page, startup);
  // The barrier rejects at its timeout: a runtime that issued the requests
  // one at a time fails here.
  await barrier.released;
  await expect.poll(() => finishedEntries.size, { timeout: 60_000, intervals: [50] }).toBe(startup.length);

  expect(requestedEntries.size).toBe(startup.length);
  const duplicates = ParallelCaseChecks.duplicateDownloads(
    sharedUrls.map((url) => ({ url, bytes: 0 })),
  );
  expect(duplicates.duplicateCount, `duplicate shared downloads: ${duplicates.paths.join(', ')}`).toBe(0);
});
