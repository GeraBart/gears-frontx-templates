/**
 * `UnitLocationPath` — the on-disk path of a list location. A list spells a
 * location as a URL does, percent-encoded (a pattern file named `a b.js` is
 * listed at `a%20b.js`), and the file is written at the decoded path, which
 * the runtime's request reaches. Everything that joins an output directory
 * with a list or unit location resolves it here, so the list and the file
 * agree.
 */

import * as path from 'node:path';

export class UnitLocationPath {
  protected constructor() {}

  /**
   * The location percent-decoded, or `undefined` when it cannot be decoded.
   */
  static decode(location: string): string | undefined {
    try {
      return decodeURIComponent(location);
    } catch {
      return undefined;
    }
  }

  /**
   * The path, relative to the output directory, a location's file is
   * written at: the decoded location, or the location as spelled when it
   * cannot be decoded.
   */
  static relative(location: string): string {
    return UnitLocationPath.decode(location) ?? location;
  }

  /** The absolute path of a location's file under `dir`. */
  static resolve(dir: string, location: string): string {
    return path.join(dir, UnitLocationPath.relative(location));
  }
}
