import type { CDPSession } from '@playwright/test';

/**
 * Applies the CPU slowdown `E2E_CPU_THROTTLE` names, when it is set to a
 * rate above 1. Unset, a spec keeps whatever throttle it applies itself.
 * Call it after the spec's own throttle so the env value wins.
 */
export async function applyEnvCpuThrottle(cdp: CDPSession): Promise<void> {
  const rate = Number(process.env.E2E_CPU_THROTTLE ?? '');
  if (Number.isFinite(rate) && rate > 1) {
    await cdp.send('Emulation.setCPUThrottlingRate', { rate });
  }
}
