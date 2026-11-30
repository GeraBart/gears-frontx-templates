/**
 * `OwnChunkContentHash` — names every hashed own chunk the barrel
 * fallback touched after the final text of the chunk, and keeps every
 * reference to it consistent.
 *
 * Rollup hashes a chunk before the fallback runs, and the fallback turns
 * a rewrite no produced unit answers back to its barrel in the written
 * file: the same name could then carry different bytes in two builds,
 * while deployments serve the files `immutable`. A chunk whose text
 * changed, and every chunk reaching it, is therefore renamed to the hash
 * of its final text; each reference in the build output (imports, lazy
 * paths, manifests) is rewritten to the new name.
 *
 * A renamed chunk's source map, `<chunk>.map` next to it, is renamed with
 * it: the map's `file` field and the chunk's `sourceMappingURL` follow the
 * new name.
 *
 * A chunk is named after its text once the chunks it references are
 * final. The members of a reference cycle cannot be named that way; each
 * is named after the texts of the cycle's members with their own names
 * masked, which is still a function of the final text alone.
 */

import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

/** A hashed chunk name: `<stem>-<hash><ext>`, the hash being Vite's `[hash]`. */
const HASHED_NAME = /^(.+)-[A-Za-z0-9_-]{8}(\.m?js)$/;
/** Output files whose text can name a chunk. */
const TEXT_FILE = /\.(?:m?js|json|html)$/;
const MASK = '\u0000';

export interface ChunkRenaming {
  /** Old output-relative file name → new one, for each renamed chunk. */
  readonly renamed: ReadonlyMap<string, string>;
  /** Rewrites every old name `value` holds to the new one. */
  apply(value: string): string;
}

export class OwnChunkContentHash {
  /** The hash of a text: the first 8 hex digits of its sha256. */
  static hashOf(text: string): string {
    return createHash('sha256').update(text).digest('hex').slice(0, 8);
  }

  /** The text hash of each of `files` (output-relative) that exists. */
  static snapshot(distDir: string, files: Iterable<string>): Map<string, string> {
    const out = new Map<string, string>();
    for (const file of files) {
      const full = path.join(distDir, file);
      if (fs.existsSync(full)) {
        out.set(file, OwnChunkContentHash.hashOf(fs.readFileSync(full, 'utf-8')));
      }
    }
    return out;
  }

  /**
   * Renames the chunks of `candidates` (output-relative names) whose text
   * differs from `before`, and every hashed one reaching them, to the
   * hash of their final text. Every text file of `distDir` outside
   * `skipDir` is rewritten to the new names, and the source map of each
   * renamed chunk is renamed along with it.
   */
  // @cpt-begin:cpt-template-mfe-flow-mfe-fetch-list-assembly-assemble:p1:inst-own-chunk-content-hash
  static rename(params: {
    distDir: string;
    skipDir: string;
    candidates: Iterable<string>;
    before: ReadonlyMap<string, string>;
  }): ChunkRenaming {
    const { distDir } = params;
    const texts = OwnChunkContentHash.readTexts(distDir, params.skipDir);
    const chunks = [...params.candidates].filter(
      (f) => texts.has(f) && HASHED_NAME.test(path.posix.basename(f))
    );
    const refs = new Map<string, Set<string>>(
      chunks.map((from) => [
        from,
        new Set(
          chunks.filter(
            (to) => to !== from && texts.get(from)!.includes(path.posix.basename(to))
          )
        ),
      ])
    );
    const dirty = new Set(
      chunks.filter((f) => params.before.has(f) && OwnChunkContentHash.hashOf(texts.get(f)!) !== params.before.get(f))
    );
    for (let grew = true; grew; ) {
      grew = false;
      for (const [from, targets] of refs) {
        if (!dirty.has(from) && [...targets].some((t) => dirty.has(t))) {
          dirty.add(from);
          grew = true;
        }
      }
    }
    const renamed = OwnChunkContentHash.nameChunks(dirty, refs, texts);
    const apply = (value: string): string => {
      let out = value;
      for (const [from, to] of renamed) {
        out = out.split(path.posix.basename(from)).join(path.posix.basename(to));
      }
      return out;
    };
    for (const [file, text] of texts) {
      const next = apply(text);
      const target = renamed.get(file);
      if (target === undefined) {
        if (next !== text) fs.writeFileSync(path.join(distDir, file), next, 'utf-8');
        continue;
      }
      fs.writeFileSync(path.join(distDir, target), next, 'utf-8');
      fs.rmSync(path.join(distDir, file));
      const map = path.join(distDir, `${file}.map`);
      if (fs.existsSync(map)) {
        fs.writeFileSync(path.join(distDir, `${target}.map`), apply(fs.readFileSync(map, 'utf-8')), 'utf-8');
        fs.rmSync(map);
      }
    }
    return { renamed, apply };
  }

  /** The new name of each chunk of `dirty`, in dependency order. */
  private static nameChunks(
    dirty: ReadonlySet<string>,
    refs: ReadonlyMap<string, ReadonlySet<string>>,
    texts: ReadonlyMap<string, string>
  ): Map<string, string> {
    const renamed = new Map<string, string>();
    const finalText = (file: string, masked: ReadonlySet<string> = new Set()): string => {
      let text = texts.get(file)!;
      for (const target of refs.get(file) ?? []) {
        if (!dirty.has(target)) continue;
        const to = masked.has(target) ? undefined : renamed.get(target);
        text = text
          .split(path.posix.basename(target))
          .join(to === undefined ? MASK : path.posix.basename(to));
      }
      return text;
    };
    const nameOf = (file: string, hash: string): string => {
      const base = path.posix.basename(file);
      const stem = base.replace(HASHED_NAME, (_all, s: string, ext: string) => `${s}-${hash}${ext}`);
      return path.posix.join(path.posix.dirname(file), stem);
    };
    let pending = [...dirty].sort();
    while (pending.length > 0) {
      const ready = pending.filter((f) =>
        [...(refs.get(f) ?? [])].every((t) => !dirty.has(t) || renamed.has(t))
      );
      if (ready.length > 0) {
        for (const file of ready) {
          renamed.set(file, nameOf(file, OwnChunkContentHash.hashOf(finalText(file))));
        }
      } else {
        const group = new Set(pending);
        const maskedTexts = pending.map((f) => finalText(f, group));
        for (const file of pending) {
          renamed.set(
            file,
            nameOf(file, OwnChunkContentHash.hashOf([finalText(file, group), ...maskedTexts].join(MASK)))
          );
        }
      }
      pending = pending.filter((f) => !renamed.has(f));
    }
    return renamed;
  }
  // @cpt-end:cpt-template-mfe-flow-mfe-fetch-list-assembly-assemble:p1:inst-own-chunk-content-hash

  /** Output-relative name → text of every text file under `distDir` outside `skipDir`. */
  private static readTexts(distDir: string, skipDir: string): Map<string, string> {
    const out = new Map<string, string>();
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (path.resolve(full) !== path.resolve(skipDir)) walk(full);
        } else if (TEXT_FILE.test(entry.name)) {
          out.set(path.relative(distDir, full).split(path.sep).join('/'), fs.readFileSync(full, 'utf-8'));
        }
      }
    };
    walk(distDir);
    return out;
  }
}
