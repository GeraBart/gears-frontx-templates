/**
 * `StoredBaselines` — loader of the stored load baseline file
 * (`load-baseline.json`): the numbers the shell boot, shell + startup
 * extensions, session and MFE load-to-mount guards judge against. Each value
 * is stored for the cell its guard measures; the file's description names them.
 *
 * The contract is `cpt-frontx-workspace-templates-constraint-stored-baseline-gates`
 * (architecture/workspace-templates/DESIGN.md). Fail closed: a missing or
 * unreadable file, a missing key, and a placeholder (anything that is not a
 * positive finite number) each throw an error that names the file and the
 * key, so no guard ever judges against an absent value.
 *
 * One class per file (OOP). Static, no state; the reader is injectable so a
 * unit test passes a fixture.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { SESSION_KINDS } from './MatrixProfiles.mjs';

/** The shipped load baseline file. */
export const LOAD_BASELINE_FILE = fileURLToPath(new URL('./load-baseline.json', import.meta.url));

/**
 * @typedef {Object} LoadBaseline
 * @property {number} bootMs                 HTTP/2 + gzip shell boot, Fast 4G + 4x CPU, cold
 * @property {number} startupExtensionsMs    shell + startup extensions, same cell
 * @property {Record<string, number>} sessionMs  per session kind (shell+1, shell+5-sequential, shell+5-parallel-startup)
 * @property {number} mfeLoadToMountMs       MFE load-to-mount (menu click to mounted screen), measured on the CI timing spec's cell
 */

export class StoredBaselines {
  /**
   * @param {Object} [opts]
   * @param {string} [opts.file]
   * @param {(file: string) => string} [opts.readFile]
   * @returns {LoadBaseline}
   */
  static read({ file = LOAD_BASELINE_FILE, readFile = (f) => readFileSync(f, 'utf-8') } = {}) {
    let text;
    try {
      text = readFile(file);
    } catch (error) {
      throw new Error(
        `[load-matrix] stored baseline file ${file} is missing or unreadable (${error instanceof Error ? error.message : String(error)}); the guards fail closed`,
      );
    }
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error(`[load-matrix] stored baseline file ${file} is not valid JSON; the guards fail closed`);
    }
    const positive = (value, key) => {
      if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
        throw new Error(
          `[load-matrix] stored baseline "${key}" in ${file} is absent or a placeholder (${JSON.stringify(value)}), not a positive number; take the baselines before running the guards`,
        );
      }
      return value;
    };
    const sessions = data?.sessionMs;
    if (sessions === null || typeof sessions !== 'object') {
      throw new Error(`[load-matrix] stored baseline "sessionMs" in ${file} is absent; the guards fail closed`);
    }
    return Object.freeze({
      bootMs: positive(data.bootMs, 'bootMs'),
      startupExtensionsMs: positive(data.startupExtensionsMs, 'startupExtensionsMs'),
      sessionMs: Object.freeze(
        Object.fromEntries(SESSION_KINDS.map((kind) => [kind, positive(sessions[kind], `sessionMs.${kind}`)])),
      ),
      mfeLoadToMountMs: positive(data.mfeLoadToMountMs, 'mfeLoadToMountMs'),
    });
  }
}
