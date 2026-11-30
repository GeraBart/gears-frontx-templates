import type { Page } from '@playwright/test';

/** A request the spec tracks: it is settled once it has an `end`. */
export interface TrackedRequest {
  end?: number;
}

const POLL_MS = 50;
/** Consecutive idle polls with no new request that count as quiescent. */
const IDLE_POLLS = 10;

/**
 * Waits for network quiescence: every tracked request has ended and none
 * was issued over `IDLE_POLLS` consecutive polls, then the main thread has
 * drained (two animation frames and a zero-delay timeout), repeating while
 * the drain issued anything new. A slice boundary taken after it cannot
 * split a load whose lazy requests were still on their way.
 */
export async function settle(requests: TrackedRequest[], page: Page, timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    let idle = 0;
    let seen = requests.length;
    while (idle < IDLE_POLLS) {
      if (Date.now() > deadline) {
        throw new Error(`the network did not settle within ${timeoutMs} ms`);
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      const quiet = requests.length === seen && requests.every((r) => r.end !== undefined);
      seen = requests.length;
      idle = quiet ? idle + 1 : 0;
    }
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 0)));
        }),
    );
    if (requests.length === seen && requests.every((r) => r.end !== undefined)) return;
  }
}
