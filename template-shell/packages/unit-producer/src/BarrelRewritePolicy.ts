/**
 * `BarrelRewritePolicy` — reads a package's `sideEffects` declaration:
 * whether `moduleRelPath` (posix path relative to the package root) is
 * free of side effects — the precondition for rewriting imports away from
 * a barrel.
 *  - `sideEffects: false` — every module is side-effect free.
 *  - `sideEffects: [...]` — every module except the listed files; entries
 *    support an optional `./` prefix and webpack/minimatch wildcards:
 *    `*` matches within a path segment, `**` across zero or more
 *    segments, `?` one character within a segment, `{a,b}` either
 *    alternative, and an entry without a slash matches the file name
 *    in any directory.
 *  - absent or `true` — the package declares no freedom.
 */

export class BarrelRewritePolicy {
  static declaresSideEffectFreedom(
    sideEffects: boolean | string[] | undefined,
    moduleRelPath: string
  ): boolean {
    if (sideEffects === false) return true;
    if (sideEffects === undefined || sideEffects === true) return false;
    const normalize = (p: string): string => p.replace(/^\.\//, '');
    const target = normalize(moduleRelPath);
    for (const entry of sideEffects) {
      // A pattern without a slash matches the file name in any
      // directory, as the bundlers read it (`*.css` is `**/*.css`).
      const written = normalize(entry);
      const pattern = written.includes('/') ? written : `**/${written}`;
      const regex = new RegExp(`^${BarrelRewritePolicy.globSource(pattern)}$`);
      if (regex.test(target)) return false;
    }
    return true;
  }

  /**
   * The regular-expression source of a glob: `**` + `/` zero or more
   * directories, `**` any run, `*` a run within a segment, `?` one
   * character within a segment, `{a,b}` either alternative (which may
   * hold wildcards). A `{` with no closing `}` and a `,` outside braces
   * stand for themselves.
   */
  private static globSource(glob: string): string {
    let out = '';
    let i = 0;
    // Each open brace: where its alternatives' output starts.
    const open: number[] = [];
    const alternatives: string[][] = [];
    while (i < glob.length) {
      const c = glob[i];
      if (c === '*' && glob[i + 1] === '*') {
        if (glob[i + 2] === '/') {
          out += '(?:.*/)?';
          i += 3;
        } else {
          out += '.*';
          i += 2;
        }
      } else if (c === '*') {
        out += '[^/]*';
        i += 1;
      } else if (c === '?') {
        out += '[^/]';
        i += 1;
      } else if (c === '{' && BarrelRewritePolicy.closesBrace(glob, i)) {
        open.push(out.length);
        alternatives.push([]);
        i += 1;
      } else if (c === ',' && open.length > 0) {
        const start = open[open.length - 1];
        alternatives[alternatives.length - 1].push(out.slice(start));
        out = out.slice(0, start);
        i += 1;
      } else if (c === '}' && open.length > 0) {
        const start = open.pop()!;
        const list = alternatives.pop()!;
        list.push(out.slice(start));
        out = `${out.slice(0, start)}(?:${list.join('|')})`;
        i += 1;
      } else {
        out += c.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
        i += 1;
      }
    }
    return out;
  }

  /** Whether the `{` at `at` has a matching `}` later in `glob`. */
  private static closesBrace(glob: string, at: number): boolean {
    let depth = 0;
    for (let i = at; i < glob.length; i++) {
      if (glob[i] === '{') depth += 1;
      else if (glob[i] === '}' && --depth === 0) return true;
    }
    return false;
  }

  /**
   * Whether the package's `sideEffects` declaration guarantees a
   * side-effect-only import (`import 'pkg'`) can have no JavaScript
   * effect: `sideEffects: false` (nothing has effects), or a file list
   * whose every entry names a non-JavaScript asset by extension
   * (`**`/`*.css`, `*.scss`, `assets/*.svg`). An extensionless or
   * JS-extension entry — or the declaration being absent/`true` — leaves
   * the possibility of JS side effects, so the import stands.
   */
  static declaresOnlyAssetSideEffects(
    sideEffects: boolean | string[] | undefined
  ): boolean {
    if (sideEffects === false) return true;
    if (!Array.isArray(sideEffects) || sideEffects.length === 0) return false;
    const JS_EXTENSIONS = new Set([
      'js', 'mjs', 'cjs', 'jsx', 'ts', 'mts', 'cts', 'tsx',
    ]);
    return sideEffects.every((entry) => {
      const file = entry.replace(/^\.\//, '').split('/').pop() ?? '';
      const dot = file.lastIndexOf('.');
      if (dot < 0) return false;
      const ext = file.slice(dot + 1).toLowerCase();
      // `{a,b}` names several extensions; each must be an asset.
      const braces = /^\{([^{}]*)\}$/.exec(ext);
      const extensions = braces !== null ? braces[1].split(',') : [ext];
      // A wildcard extension (`*`, `*.*`, `?s`) can match JavaScript.
      return extensions.every(
        (e) => e !== '' && !/[*?{}]/.test(e) && !JS_EXTENSIONS.has(e)
      );
    });
  }
}
