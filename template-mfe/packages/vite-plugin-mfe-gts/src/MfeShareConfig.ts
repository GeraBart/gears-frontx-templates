/**
 * `MfeShareConfig` — the `share` section of an MFE's `mfe.json`, read
 * and validated once. A file that is not valid JSON, or a `share`
 * field that is not a list of package names, fails the build naming
 * the file and the field.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';

export class MfeShareConfig {
  /** `share.exclude`: packages removed from the shared set. */
  readonly exclude: readonly string[];
  /** `share.barrelRewrite.exclude`: packages kept out of barrel rewriting. */
  readonly barrelRewriteExclude: readonly string[];

  private constructor(exclude: readonly string[], barrelRewriteExclude: readonly string[]) {
    this.exclude = exclude;
    this.barrelRewriteExclude = barrelRewriteExclude;
  }

  /** Reads `<root>/mfe.json`; a missing file declares nothing. */
  static read(root: string): MfeShareConfig {
    const file = path.join(root, 'mfe.json');
    if (!fs.existsSync(file)) return new MfeShareConfig([], []);
    let json: unknown;
    try {
      json = JSON.parse(fs.readFileSync(file, 'utf-8'));
    } catch (error) {
      throw new Error(
        `[vite-plugin-mfe-gts] cannot read ${file}: ` +
          (error instanceof Error ? error.message : String(error))
      );
    }
    const share = MfeShareConfig.field(json, 'share', file);
    const barrel = MfeShareConfig.field(share, 'barrelRewrite', file, 'share.');
    return new MfeShareConfig(
      MfeShareConfig.names(share, 'exclude', file, 'share.'),
      MfeShareConfig.names(barrel, 'exclude', file, 'share.barrelRewrite.')
    );
  }

  private static field(
    parent: unknown,
    key: string,
    file: string,
    prefix = ''
  ): Record<string, unknown> | undefined {
    if (parent === undefined || parent === null || typeof parent !== 'object') return undefined;
    const value = (parent as Record<string, unknown>)[key];
    if (value === undefined) return undefined;
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error(`[vite-plugin-mfe-gts] ${file}: "${prefix}${key}" must be an object.`);
    }
    return value as Record<string, unknown>;
  }

  private static names(
    parent: Record<string, unknown> | undefined,
    key: string,
    file: string,
    prefix: string
  ): string[] {
    const value = parent?.[key];
    if (value === undefined) return [];
    if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
      throw new Error(
        `[vite-plugin-mfe-gts] ${file}: "${prefix}${key}" must be a list of package names, ` +
          `for example ["react"].`
      );
    }
    return value as string[];
  }
}
