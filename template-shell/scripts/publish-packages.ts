#!/usr/bin/env node

/**
 * Package publish command (`npm run packages:publish`).
 *
 * Writes the package list the shell reads, `generated-packages.json`, and each
 * package's bare manifest at `mfe/<package>/mfe-manifest.<hash>.json`, named by
 * the content hash of its bytes. A record of the
 * list carries a package's `domains`, `entries`, `extensions`, `schemas`,
 * `labelDictionaries` (`{ language, url }`) and `manifestUrl`; the manifest is
 * served at that address and fetched when one of the package's entries is first
 * mounted or loaded.
 *
 * Usage:
 *   npm run packages:publish -- --dist <shell dist>
 *       Runs on an already-built shell `dist/`: replaces its `mfe/` and package
 *       list with the packages present and built in this checkout (every package
 *       the `dist/` should serve must be present and built here), copying each
 *       under `mfe/<package>/`, writing its bare manifest with `publicPath`
 *       `mfe/<package>/`, and writing `generated-packages.json` into that
 *       `dist/`. No shell build is needed, so a package built later is added to
 *       a built shell by running it again. `npm run build` runs it.
 *   npm run packages:publish [-- --base-url <url>] [--preview-port <package>=<port> ...]
 *       Development mode: writes `public/generated-packages.json` and
 *       `public/mfe/<package>/mfe-manifest.<hash>.json` with `publicPath` the
 *       package's preview address. `dev` and `dev:all` run it once per start,
 *       after the MFE builds.
 *
 * Each package's enriched `dist/mfe-manifest.json` (written by the
 * vitePluginMfeGts plugin, `@gears-frontx/vite-plugin-mfe-gts`) holds all the
 * data: the run is refused when a package lacks it, when an identifier in it is
 * not a parseable GTS id, when a label dictionary file is missing or does not
 * conform, or when two packages declare one manifest id.
 *
 * When `--base-url` is omitted in development, publicPath comes from
 * manifest.metaData.publicPath in the enriched manifest. When that is Module
 * Federation's "auto" placeholder, the package is addressed at the origin of
 * the authored `manifest.remoteEntry` in its own mfe.json (an authoring input;
 * the served manifest never carries it), else at "/".
 *
 * Menu icons are a separate step (`npm run generate:menu-icons`).
 */

import { join } from 'node:path';

import { isProcessEntryPoint } from './lib/entry-point.js';
import { parseTarget, targetFolder } from './publish-packages/args.js';
import { BOOT_FILE, ENRICHED_MANIFEST_FILE, PACKAGE_DIST, discardPackageList, publishPackages } from './publish-packages/publish.js';

export {
  BOOT_FILE,
  ENRICHED_MANIFEST_FILE,
  MFE_DIR,
  MANIFEST_HASH_LENGTH,
  distPublicPath,
  manifestTextOf,
  manifestUrlFor,
  publishPackages,
  servedManifestFile,
  type DevTarget,
  type DistTarget,
  type PublishOptions,
} from './publish-packages/publish.js';
export type { BareManifest, PackageRecord } from './publish-packages/types.js';

const MFE_MANIFEST_PATH = `${PACKAGE_DIST}/${ENRICHED_MANIFEST_FILE}`;

// Publishing is what running this file does, and only running it: a test that
// imports `publishPackages` must not also rewrite the real project's
// `public/generated-packages.json` as a side effect of the import.
if (isProcessEntryPoint(import.meta.url)) {
  const argv = process.argv.slice(2);
  try {
    const mfePackagesDir = join(process.cwd(), 'src-app/mfe_packages');
    try {
      publishPackages({
        mfePackagesDir,
        mfeManifestPath: MFE_MANIFEST_PATH,
        target: parseTarget(argv, process.cwd()),
      });
    } catch (err) {
      // A refused command line fails the run like a refusal inside the run: a
      // refused development run does not leave the package list of an earlier
      // run behind, and a refused run on a shell `dist/` leaves it untouched.
      const folder = targetFolder(argv, process.cwd());
      if (folder.mode === 'dev') discardPackageList(join(folder.dir, BOOT_FILE));
      throw err;
    }
  } catch (err) {
    console.error('Error publishing MFE packages:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
