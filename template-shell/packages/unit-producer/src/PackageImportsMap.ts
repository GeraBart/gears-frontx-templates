/**
 * `PackageImportsMap` — resolves a `#name` specifier against the
 * `imports` field of the package that holds the importing module, under
 * the bundler's own conditions (`production`, `browser`, `import`,
 * `module`, `default`). A `#` specifier names something inside the
 * importing package: its target is a file of the package (`./lib/x.js`)
 * or another package's specifier.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';

import { ExternalModuleKind } from './ExternalModuleKind';

/** Where a `#name` specifier lands. */
export type ImportsTarget =
  | { kind: 'file'; file: string }
  | { kind: 'package'; specifier: string };

export class PackageImportsMap {
  private readonly maps = new Map<string, Record<string, unknown> | undefined>();

  /**
   * The target of `specifier` in the `imports` field of the package at
   * `packageDir`, or `undefined` when the field does not map it.
   */
  resolve(packageDir: string, specifier: string): ImportsTarget | undefined {
    const map = this.mapOf(packageDir);
    if (map === undefined) return undefined;
    const target = ExternalModuleKind.exportsTarget(map, specifier);
    if (target === undefined) return undefined;
    return target.startsWith('./') || target.startsWith('../')
      ? { kind: 'file', file: path.resolve(packageDir, target) }
      : { kind: 'package', specifier: target };
  }

  private mapOf(packageDir: string): Record<string, unknown> | undefined {
    if (this.maps.has(packageDir)) return this.maps.get(packageDir);
    let map: Record<string, unknown> | undefined;
    try {
      const json = JSON.parse(
        fs.readFileSync(path.join(packageDir, 'package.json'), 'utf-8')
      ) as { imports?: unknown };
      map =
        typeof json.imports === 'object' && json.imports !== null
          ? (json.imports as Record<string, unknown>)
          : undefined;
    } catch {
      map = undefined;
    }
    this.maps.set(packageDir, map);
    return map;
  }
}
