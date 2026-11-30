/**
 * `UnreferencedUnitPruner` — removes, from a build's shared output
 * directory, the files the build's own production wrote that no unit of
 * the build's lists names. The producer writes a unit for every package
 * edge a built chunk carries, while a consumer's lists reach only part
 * of them; a file of the output is a unit some list references.
 *
 * Only a file absent from the directory's snapshot taken before the
 * production is a candidate, so a file the build did not write stays,
 * referenced or not. The walk lists regular files and directories only,
 * never follows a symlink, and every candidate is checked to resolve
 * inside the directory before it is removed.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';

import { UnitLocationPath } from './UnitLocationPath';

/** The part of a unit the pruner reads. */
export interface ReferencedUnit {
  /** Location relative to the output directory, as the list spells it. */
  location: string;
}

export class UnreferencedUnitPruner {
  protected constructor() {}

  /** Every regular file under `dir` as a `dir`-relative path with `/` separators. */
  static snapshot(dir: string): Set<string> {
    const found = new Set<string>();
    const walk = (current: string): void => {
      if (!fs.existsSync(current)) return;
      for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
        const full = path.join(current, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.isFile()) {
          found.add(path.relative(dir, full).split(path.sep).join('/'));
        }
      }
    };
    walk(dir);
    return found;
  }

  /**
   * Removes the files under `outputDir` that are not in `before` and that
   * no unit of `units` names, then the directories that held only such
   * files. A unit's location is matched as the list spells it and
   * percent-decoded, the path a pattern file is written at. Returns the
   * removed files, sorted.
   */
  // @cpt-begin:cpt-template-shell-algo-unit-producer-output-emit-fetch-lists:p1:inst-include-referenced-chunks
  static prune(params: {
    outputDir: string;
    before: ReadonlySet<string>;
    units: readonly ReferencedUnit[];
  }): string[] {
    const root = path.resolve(params.outputDir);
    const referenced = new Set<string>();
    for (const { location } of params.units) {
      // An undecodable location names the file only as spelled.
      referenced.add(location);
      referenced.add(UnitLocationPath.relative(location));
    }
    const removed: string[] = [];
    for (const file of UnreferencedUnitPruner.snapshot(root)) {
      if (params.before.has(file) || referenced.has(file)) continue;
      const full = path.resolve(root, file);
      if (!full.startsWith(`${root}${path.sep}`)) continue;
      fs.rmSync(full, { force: true });
      removed.push(file);
      UnreferencedUnitPruner.removeEmptyParents(path.dirname(full), root);
    }
    return removed.sort();
  }
  // @cpt-end:cpt-template-shell-algo-unit-producer-output-emit-fetch-lists:p1:inst-include-referenced-chunks

  /** Removes `dir` and each parent below `root` while it is empty. */
  private static removeEmptyParents(dir: string, root: string): void {
    for (let cur = dir; cur.startsWith(`${root}${path.sep}`); cur = path.dirname(cur)) {
      if (fs.readdirSync(cur).length > 0) return;
      fs.rmdirSync(cur);
    }
  }
}
