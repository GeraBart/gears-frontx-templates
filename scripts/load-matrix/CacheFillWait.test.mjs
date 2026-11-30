import { describe, expect, it } from 'vitest';
import { awaitCacheFill } from './CacheFillWait.mjs';
import { FillRequestWatcher } from './FillRequestWatcher.mjs';

/** The wait returns once the shell's fill requests finish and fails when they do not. */

/** A watcher whose fill never finishes; it rejects after the timeout. */
function watcherThatNeverSettles() {
  return {
    settled: (timeoutMs) =>
      new Promise((_resolve, reject) => {
        setTimeout(() => reject(new Error(`Timeout ${timeoutMs}ms exceeded`)), timeoutMs);
      }),
  };
}

/** A watcher whose fill has already finished. */
function watcherThatSettlesImmediately() {
  return { settled: async () => undefined };
}

describe('awaitCacheFill - wait for the shell fill requests', () => {
  it('waits for the fill requests to finish', async () => {
    const r = await awaitCacheFill(watcherThatSettlesImmediately(), { timeoutMs: 60_000 });
    expect(r.waited).toBe(true);
  });

  it('fails when the fill never settles within the bound', async () => {
    await expect(awaitCacheFill(watcherThatNeverSettles(), { timeoutMs: 150 })).rejects.toThrow(
      /Timeout 150ms exceeded/,
    );
  });

  it('fails when the fill issues no request within the bound', async () => {
    const page = { on: () => undefined };
    const watcher = new FillRequestWatcher(page, 'http://localhost:4173/shared/');
    await expect(awaitCacheFill(watcher, { timeoutMs: 50 })).rejects.toThrow(
      /issued no request within 50ms/,
    );
  });

  it('throws when the watcher is missing (contract guard, not a silent no-op)', async () => {
    await expect(awaitCacheFill({}, {})).rejects.toThrow(/watcher\.settled is required/);
    await expect(awaitCacheFill(undefined, {})).rejects.toThrow(/watcher\.settled is required/);
  });

  it('records elapsedMs for the wait', async () => {
    const r = await awaitCacheFill(watcherThatSettlesImmediately(), { timeoutMs: 60_000 });
    expect(typeof r.elapsedMs).toBe('number');
    expect(r.elapsedMs).toBeGreaterThanOrEqual(0);
  });
});
