/**
 * `InlineSteps` — runs a step descriptor in the foreground with the parent's
 * stdio (CI logs and `scripts/build-tree.mjs`), resolving a result shaped
 * like the `StepRunner`'s `{step, command, exitCode, durationMs, log}` so
 * the same callers take either. No timeout of its own: the calling job's
 * limit applies.
 *
 * One class per file (OOP).
 */

import { spawn } from 'node:child_process';

export class InlineSteps {
  /**
   * @param {{ step: string, command: string[], cwd: string, env?: Record<string, string> }} desc
   * @returns {Promise<{ step: string, command: string, exitCode: number | null, durationMs: number, log: string }>}
   */
  run(desc) {
    const started = Date.now();
    console.log(`==> ${desc.step}: ${desc.command.join(' ')} (in ${desc.cwd})`);
    return new Promise((resolve) => {
      const [bin, ...args] = desc.command;
      const child = spawn(bin, args, {
        cwd: desc.cwd,
        env: { ...process.env, ...(desc.env ?? {}) },
        stdio: ['ignore', 'inherit', 'inherit'],
      });
      const done = (exitCode) =>
        resolve({ step: desc.step, command: desc.command.join(' '), exitCode, durationMs: Date.now() - started, log: '' });
      child.on('error', () => done(null));
      child.on('close', (code) => done(code));
    });
  }
}
