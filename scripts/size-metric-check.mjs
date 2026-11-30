/**
 * MFE size metric. Two numbers:
 *
 * The gate compares the build under test (head) with the build of its merge
 * base with `main` (base), both built by the same steps and measured by the
 * same method in the same job (contract:
 * `cpt-frontx-workspace-templates-constraint-merge-base-gates`,
 * architecture/workspace-templates/DESIGN.md). No size baseline is stored.
 *
 * 1. **Download per page (GATING)** — the unique bytes a page fetch costs (each fixture's manifest, which holds the unit table and the lists, included):
 *    the shell build's loaded files plus every fixture MFE's fetched bytes,
 *    deduplicated by content identity (SHA-256): a unit the shell and three
 *    MFEs all ship identical bytes for counts once. Each fixture fetches its
 *    own chunks plus every item on its manifest's entry lists. An item (and
 *    the total) that exceeds the base by more than the noise margin
 *    (`NOISE_MARGIN`, 15%, the one margin of every load and size gate) fails
 *    unless `template-mfe/size-gate-exceptions.json` names EVERY such item —
 *    `{ "<item>": "<reason>" }`, where an item is a package name,
 *    `template-shell`, or `<fixture> (own chunks)` — with a non-empty
 *    reason.
 *
 * 2. **Evaluation per extension (REPORT ONLY)** — the bytes each MFE load
 *    evaluates: its own chunks plus its reached shared units, per fixture,
 *    reported for head against base. No pass/fail.
 *
 * A base that is missing or cannot be measured (it predates the build
 * steps) fails the gate with a message naming the owner override; under
 * `--report-only` head alone is reported. A head that cannot be measured
 * always fails.
 *
 * Byte attribution: files under a `shared/`
 * directory belong to the package the first path segments name
 * (`<pkg>@<ver>/<file>`; `@scope/name@<ver>` for scoped packages);
 * everything else under the shell dist belongs to `template-shell`, and a
 * fixture's own chunks belong to `<fixture> (own chunks)`. Identical
 * content claimed by several owners is attributed to the first package
 * owner (packages before shell/own-chunks, then by name) — deterministic
 * across base and head.
 *
 * CLI:
 *   node scripts/size-metric-check.mjs --base-root <dir> [--shell-dist <dir>] [--report-only]
 *
 * `--base-root` is a built merge-base tree (`scripts/prepare-base-tree.mjs`).
 * `--report-only` is the owner override: the comparison is reported and never
 * fails. `--shell-dist` is relative to each measured root (default
 * `template-shell/dist`).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { locationOnDisk, packageOfLocation, readEntryLists, sharedDir, unitsDirOf } from './shared-unit-reach.mjs';
import { OVERRIDE_HINT } from './load-matrix/GateTrees.mjs';
import { NOISE_MARGIN } from './load-matrix/MatrixProfiles.mjs';

const EXCEPTIONS_REL = path.join('template-mfe', 'size-gate-exceptions.json');
const MFE_PACKAGES_REL = path.join('template-mfe', 'src-app', 'mfe_packages');
const MANIFEST_REL = path.join('dist', 'mfe-manifest.json');
const DEFAULT_SHELL_DIST = path.join('template-shell', 'dist');

/** Item owner name for the shell build's own emitted files. */
export const SHELL_ITEM = 'template-shell';
/** Item owner name for one fixture's own emitted chunks. */
export const ownChunksItem = (fixture) => `${fixture} (own chunks)`;
const UNATTRIBUTED = '(unattributed shared)';
const LOADED_CODE = /\.(m?js|css)$/;
const FETCHED_PAGE_FILES = /\.(m?js|css|json)$/;
const SOURCE_MAP = /\.map$/;

function readJson(filePath, what) {
  let source;
  try {
    source = fs.readFileSync(filePath, 'utf-8');
  } catch {
    throw new Error(`cannot read ${what} at ${filePath}`);
  }
  try {
    return JSON.parse(source);
  } catch (error) {
    throw new Error(`cannot parse ${what} at ${filePath}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function* walkFiles(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* walkFiles(full);
    else if (entry.isFile()) yield full;
  }
}

function readManifest(distDir) {
  const manifestPath = path.join(distDir, 'mfe-manifest.json');
  const manifest = readJson(manifestPath, 'emitted manifest').manifest;
  if (typeof manifest !== 'object' || manifest === null) {
    throw new Error(`emitted manifest at ${manifestPath} has no "manifest" object`);
  }
  return manifest;
}

/**
 * Bytes of the JS and CSS the MFE serves itself: every `.js` / `.mjs` /
 * `.css` file under `distDir` outside `sharedDirRel`.
 *
 * @param {string} distDir
 * @param {string} sharedDirRel shared directory, relative to `distDir`
 */
export function measureOwnChunks(distDir, sharedDirRel) {
  const shared = path.resolve(distDir, sharedDirRel);
  let total = 0;
  for (const file of walkFiles(distDir)) {
    if (file === shared || file.startsWith(shared + path.sep)) continue;
    if (LOADED_CODE.test(file)) total += fs.statSync(file).size;
  }
  return total;
}

/**
 * Evaluation of one built fixture: own chunks plus every unit
 * on the manifest's per-entry lists (the nested `lazy`/`patterns` lists
 * included) — the bytes a load of that fixture can evaluate.
 *
 * @param {string} distDir
 * @returns {{ mfe: string, ownChunkBytes: number, manifestBytes: number, sharedBytes: number, totalBytes: number, packages: Map<string, number>, unitFiles: Array<{ path: string, owner: string }> }}
 */
export function fixtureEvaluationNew(distDir) {
  const { manifest, base, entries } = readEntryLists(distDir);
  const packages = new Map();
  const unitFiles = [];
  let sharedBytes = 0;
  const counted = new Set();
  const size = (file, what) => {
    try {
      return fs.statSync(file).size;
    } catch {
      throw new Error(`${what} at ${file} is missing`);
    }
  };
  for (const { doc } of entries.flatMap((e) => e.docs)) {
    for (const item of doc.items) {
      const file = path.join(base, locationOnDisk(item.location));
      if (counted.has(file)) continue;
      counted.add(file);
      const name = packageOfLocation(item.location) ?? UNATTRIBUTED;
      const bytes = size(file, `listed chunk ${item.location} of ${name}`);
      packages.set(name, (packages.get(name) ?? 0) + bytes);
      unitFiles.push({ path: file, owner: name });
      sharedBytes += bytes;
    }
  }
  const ownChunkBytes = measureOwnChunks(distDir, path.relative(distDir, base));
  // The manifest holds the unit table and every list, so its bytes — the
  // compact JSON a load registers — are download bytes of the page.
  const manifestBytes = Buffer.byteLength(JSON.stringify(manifest));
  return {
    mfe: String(manifest.id ?? ''),
    ownChunkBytes,
    manifestBytes,
    sharedBytes,
    totalBytes: ownChunkBytes + manifestBytes + sharedBytes,
    packages,
    unitFiles,
    manifest,
    base,
  };
}

/**
 * Download-per-page measurement: collects the files a page fetch costs
 * and dedups them by content identity (SHA-256).
 *
 * The shell contributes every fetched file in its dist (`js`/`css`/`json`,
 * source maps excluded): files under its shared directory are attributed
 * to the owning package, the rest to `template-shell`. Each fixture
 * contributes its own chunks (`<fixture> (own chunks)`) plus the units its
 * fetch lists reach.
 *
 * @param {{
 *   shellDist: string;
 *   fixtures: Array<{ name: string, distDir: string }>;
 *   reach?: (roots: unknown, graphs: Map<string, unknown>, options?: object) => { reachedUnits: Map<string, Set<{ location: string }>> };
 * }} input
 * @returns {{ totalUniqueBytes: number, items: Map<string, number>, files: Array<{ path?: string, content?: Buffer, owner: string }> }}
 */
export function measurePage({ shellDist, fixtures }) {
  const files = [];
  // The shell's downloaded bytes: its own emitted files (entry and fill
  // chunks, non-shared assets) plus what the native boot fetches — every
  // item on the inline fill list.
  const pushShell = (distDir) => {
    if (!fs.existsSync(distDir)) throw new Error(`expected build output at ${distDir}`);
    let boot = null;
    for (const file of walkFiles(distDir)) {
      if (!/frontx-shell-(?:boot|fill)-[^/]*\.js$/.test(file)) continue;
      const text = fs.readFileSync(file, 'utf-8');
      const runAt = text.indexOf('.run({');
      if (runAt === -1) continue;
      let depth = 0;
      let end = -1;
      for (let i = text.indexOf('{', runAt); i < text.length; i += 1) {
        if (text[i] === '{') depth += 1;
        else if (text[i] === '}') {
          depth -= 1;
          if (depth === 0) {
            end = i;
            break;
          }
        }
      }
      if (end !== -1) {
        try {
          boot = JSON.parse(text.slice(text.indexOf('{', runAt), end + 1));
        } catch {
          boot = null;
        }
      }
      break;
    }
    if (boot === null || typeof boot.unitsBase !== 'string') {
      throw new Error(`the shell build at ${distDir} carries no inline boot data (units base and boot list)`);
    }
    const sharedAbs = path.resolve(distDir, unitsDirOf(boot.unitsBase));
    for (const file of walkFiles(distDir)) {
      if (SOURCE_MAP.test(file) || !FETCHED_PAGE_FILES.test(file)) continue;
      if (file === sharedAbs || file.startsWith(sharedAbs + path.sep)) continue;
      files.push({ path: file, owner: SHELL_ITEM });
    }
    // The inline fill data — every unit the realm-cache
    // fill fetches: the units the boot list names, through the data's unit
    // table.
    const byHash = new Map((boot.units ?? []).map((unit) => [unit.contentHash, unit]));
    const pushUnits = (list) => {
      for (const hash of list?.units ?? []) {
        const item = byHash.get(hash);
        if (item === undefined) continue;
        files.push({
          path: path.join(sharedAbs, locationOnDisk(item.location)),
          owner: packageOfLocation(item.location) ?? UNATTRIBUTED,
        });
      }
    };
    pushUnits(boot.list);
  };
  pushShell(shellDist);
  for (const fixture of fixtures) {
    const evaluation = fixtureEvaluationNew(fixture.distDir);
    const base = evaluation.base;
    const sharedAbs = path.resolve(fixture.distDir, path.relative(fixture.distDir, base));
    for (const file of walkFiles(fixture.distDir)) {
      if (file === sharedAbs || file.startsWith(sharedAbs + path.sep)) continue;
      if (LOADED_CODE.test(file) && !SOURCE_MAP.test(file)) {
        files.push({ path: file, owner: ownChunksItem(fixture.name) });
      }
    }
    for (const unit of evaluation.unitFiles) files.push(unit);
    files.push({ content: Buffer.from(JSON.stringify(evaluation.manifest)), owner: ownChunksItem(fixture.name) });
  }

  // Dedup by content identity. An identical byte string claimed by
  // several owners is attributed once: packages win over shell/own-chunks
  // (the byte IS the package's unit), then the lowest name.
  const byHash = new Map();
  for (const file of files) {
    const content = file.content ?? fs.readFileSync(file.path);
    const hash = crypto.createHash('sha256').update(content).digest('hex');
    let entry = byHash.get(hash);
    if (entry === undefined) {
      entry = { size: content.length, owners: new Set() };
      byHash.set(hash, entry);
    }
    entry.owners.add(file.owner);
  }
  const isPackageOwner = (owner) => owner !== SHELL_ITEM && owner !== UNATTRIBUTED && !owner.endsWith(' (own chunks)');
  const items = new Map();
  let totalUniqueBytes = 0;
  for (const { size, owners } of byHash.values()) {
    totalUniqueBytes += size;
    const list = [...owners];
    const packages = list.filter(isPackageOwner).sort();
    const owner = packages.length > 0 ? packages[0] : list.sort()[0];
    items.set(owner, (items.get(owner) ?? 0) + size);
  }
  return { totalUniqueBytes, items, files };
}

/**
 * Fixture dirs (with `mfe.json` and a built dist) under `<root>`'s
 * `template-mfe/src-app/mfe_packages`.
 *
 * @param {string} root
 */
export function findFixtures(root) {
  const base = path.join(root, MFE_PACKAGES_REL);
  if (!fs.existsSync(base)) return [];
  return fs
    .readdirSync(base, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith('.') && e.name !== 'shared')
    .map((e) => e.name)
    .filter((name) => fs.existsSync(path.join(base, name, 'mfe.json')))
    .sort((a, b) => a.localeCompare(b));
}

/**
 * The measurement of one built tree: the deduplicated download-per-page bytes
 * including the shell build, plus each fixture's evaluation breakdown for the
 * report-only number. Head and base are measured by this one function.
 *
 * @param {string} root build root
 * @param {{ shellDistRel?: string }} [options]
 * @returns {{ page: { totalUniqueBytes: number, items: Record<string, number> }, fixtures: Map<string, { evalBytes: number, ownChunkBytes: number, sharedBytes: number, packages: Record<string, number> }> }}
 */
export function measureTree(root, { shellDistRel = DEFAULT_SHELL_DIST } = {}) {
  const fixtures = findFixtures(root).map((name) => ({
    name,
    distDir: path.join(root, MFE_PACKAGES_REL, name, 'dist'),
  }));
  const page = measurePage({ shellDist: path.join(root, shellDistRel), fixtures });
  const out = {
    page: {
      totalUniqueBytes: page.totalUniqueBytes,
      items: Object.fromEntries([...page.items].sort(([a], [b]) => a.localeCompare(b))),
    },
    fixtures: new Map(),
  };
  for (const fixture of fixtures) {
    const m = fixtureEvaluationNew(fixture.distDir);
    out.fixtures.set(fixture.name, {
      evalBytes: m.totalBytes,
      ownChunkBytes: m.ownChunkBytes,
      sharedBytes: m.sharedBytes,
      packages: Object.fromEntries([...m.packages].sort(([a], [b]) => a.localeCompare(b))),
    });
  }
  return out;
}

/** The most bytes `baseBytes` may grow to at the noise margin. */
const allowedBytes = (baseBytes, noiseMargin) => Math.ceil(baseBytes * (1 + noiseMargin));

/**
 * Judges head against base: every item, and the total, that exceeds the base
 * by more than the noise margin fails unless an exception names it with a
 * reason.
 *
 * @param {{
 *   base: { page: { totalUniqueBytes: number, items: Record<string, number> }, fixtures: Map<string, { evalBytes: number }> };
 *   exceptions: Record<string, unknown>;
 *   head: { page: { totalUniqueBytes: number, items: Record<string, number> }, fixtures: Map<string, { evalBytes: number }> };
 *   noiseMargin?: number;
 * }} input
 */
export function evaluate({ base, exceptions, head, noiseMargin = NOISE_MARGIN }) {
  const failures = [];
  const baseItems = base.page.items;
  const headItems = head.page.items;
  const excepted = (name) => typeof exceptions[name] === 'string' && exceptions[name].trim().length > 0;

  const items = [...new Set([...Object.keys(headItems), ...Object.keys(baseItems)])].sort().map((name) => {
    const baseBytes = baseItems[name] ?? 0;
    const current = headItems[name] ?? 0;
    return {
      name,
      base: baseBytes,
      head: current,
      grown: current > baseBytes,
      over: current > allowedBytes(baseBytes, noiseMargin),
    };
  });
  const over = items.filter((item) => item.over);
  const uncovered = over.filter((item) => !excepted(item.name));
  const totalAllowed = allowedBytes(base.page.totalUniqueBytes, noiseMargin);
  const totalOver = head.page.totalUniqueBytes > totalAllowed;
  const delta = head.page.totalUniqueBytes - base.page.totalUniqueBytes;
  const margin = `${Math.round(noiseMargin * 100)}% noise margin`;

  let status = 'ok';
  if (uncovered.length > 0 || (totalOver && over.length === 0)) {
    status = `FAIL (${delta >= 0 ? '+' : ''}${delta}B over the merge base)`;
    failures.push(
      `page: download ${base.page.totalUniqueBytes} -> ${head.page.totalUniqueBytes} (${delta >= 0 ? '+' : ''}${delta}B; ` +
        `allowed ${totalAllowed}B at the ${margin}); ` +
        (uncovered.length > 0
          ? `no exception in ${EXCEPTIONS_REL} names the item(s) over the margin with a reason: ` +
            uncovered.map((item) => `${item.name} (${item.base} -> ${item.head}, allowed ${allowedBytes(item.base, noiseMargin)})`).join(', ')
          : 'no single item accounts for it'),
    );
  } else if (over.length > 0) {
    status = `exempted (${delta >= 0 ? '+' : ''}${delta}B): every item over the margin is named with a reason`;
  } else if (delta > 0) {
    status = `within the ${margin} (+${delta}B)`;
  }

  const fixtureRows = [];
  for (const dir of [...new Set([...base.fixtures.keys(), ...head.fixtures.keys()])].sort()) {
    fixtureRows.push({
      name: dir,
      base: base.fixtures.get(dir)?.evalBytes ?? 0,
      head: head.fixtures.get(dir)?.evalBytes ?? 0,
    });
  }
  return { failures, rows: { page: { status, items }, fixtures: fixtureRows } };
}

/**
 * Version drift across runtimes: every `<pkg>@<version>` directory the
 * shell and the fixture dists deliver, grouped by package name. A
 * package two runtimes carry at differing versions is drift — allowed
 * by the sharing model (each runtime loads exactly what it was built
 * with) and reported here.
 *
 * @param {string} rootDir
 * @param {string} shellDistRel
 * @param {string[]} fixtureDists
 * @returns {{ versions: Map<string, Set<string>> }}
 */
export function versionDrift(rootDir, shellDistRel, fixtureDists) {
  const versions = new Map();
  const scan = (distDir) => {
    let manifest = {};
    try {
      manifest = readManifest(distDir);
    } catch {
      // No manifest (the shell) — the shared dir convention still holds.
    }
    const base = sharedDir(distDir, manifest);
    if (!fs.existsSync(base)) return;
    const scanDir = (dir, scoped) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        if (scoped) {
          const match = /^(.*?)@([^@]+)$/.exec(entry.name);
          if (match) {
            const name = `${path.basename(dir)}/${match[1]}`;
            (versions.get(name) ?? versions.set(name, new Set()).get(name)).add(match[2]);
          }
          continue;
        }
        if (entry.name.startsWith('@')) {
          scanDir(path.join(dir, entry.name), true);
          continue;
        }
        const match = /^(.*?)@([^@]+)$/.exec(entry.name);
        if (match) {
          (versions.get(match[1]) ?? versions.set(match[1], new Set()).get(match[1])).add(match[2]);
        }
      }
    };
    scanDir(base, false);
  };
  scan(path.resolve(rootDir, shellDistRel));
  for (const distDir of fixtureDists) scan(distDir);
  return { versions };
}

/**
 * Logs one tree's page download and evaluation numbers.
 */
function logTree(log, label, measured) {
  log(`[size-metric] ${label}: page download ${measured.page.totalUniqueBytes}B`);
  for (const [name, bytes] of Object.entries(measured.page.items)) log(`[size-metric]   ${label} ${name}: ${bytes}B`);
  for (const [name, f] of measured.fixtures) log(`[size-metric]   ${label} eval ${name}: ${f.evalBytes}B (report only)`);
}

function check({ rootDir, baseRoot, shellDistRel, reportOnly, log, logError }) {
  const exceptionsPath = path.join(rootDir, EXCEPTIONS_REL);
  const exceptions = fs.existsSync(exceptionsPath) ? readJson(exceptionsPath, 'size-gate exceptions') : {};

  // The tree under test must always be measurable.
  let head;
  try {
    head = measureTree(rootDir, { shellDistRel });
  } catch (error) {
    logError(`[size-metric] FAIL: page: head not measured - ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }

  // The merge base is measured by the same function; one that is missing or
  // cannot be measured fails the gate, naming the owner override.
  let base;
  let baseProblem;
  if (baseRoot === undefined) {
    baseProblem = 'no merge base tree was given (--base-root <dir>; scripts/prepare-base-tree.mjs builds one)';
  } else {
    try {
      base = measureTree(baseRoot, { shellDistRel });
    } catch (error) {
      baseProblem = `the merge base tree at ${baseRoot} cannot be measured: ${error instanceof Error ? error.message : String(error)}`;
    }
  }
  logTree(log, 'head', head);
  if (base === undefined) {
    if (reportOnly) {
      log(`[size-metric] report-only: ${baseProblem}; head alone is reported`);
      return 0;
    }
    logError(`[size-metric] FAIL: ${baseProblem}. ${OVERRIDE_HINT}`);
    return 1;
  }
  logTree(log, 'base', base);

  const { failures, rows } = evaluate({ base, exceptions, head });
  log(
    `[size-metric] page download: base=${base.page.totalUniqueBytes}B head=${head.page.totalUniqueBytes}B ${rows.page.status}`,
  );
  for (const item of rows.page.items) {
    if (item.head === 0 && item.base === 0) continue;
    const reason = exceptions[item.name];
    log(
      `[size-metric]   ${item.name}: base=${item.base}B head=${item.head}B` +
        `${item.over ? (typeof reason === 'string' && reason.trim() ? ` over the margin, excepted: ${reason.trim()}` : ' OVER THE MARGIN') : ''}`,
    );
  }
  // Number 2 — evaluation per extension (report only).
  for (const row of rows.fixtures) {
    log(`[size-metric]   eval ${row.name}: base=${row.base}B head=${row.head}B (report only)`);
  }
  // Version drift (report only): every
  // `package@version` the runtimes deliver, naming any package two or
  // more runtimes carry at differing versions.
  const drift = versionDrift(
    rootDir,
    shellDistRel,
    findFixtures(rootDir).map((name) => path.join(rootDir, MFE_PACKAGES_REL, name, 'dist')),
  );
  for (const [name, versions] of drift.versions) {
    if (versions.size > 1) {
      log(`[size-metric]   version drift: ${name} delivered at ${[...versions].sort().join(', ')}`);
    }
  }
  if (drift.versions.size > 0 && [...drift.versions.values()].every((v) => v.size === 1)) {
    log('[size-metric]   version drift: none — every delivered package@version agrees across runtimes');
  }
  if (failures.length > 0) {
    for (const failure of failures) {
      if (reportOnly) log(`[size-metric] EXCEEDS (report only): ${failure}`);
      else logError(`[size-metric] FAIL: ${failure}`);
    }
    return reportOnly ? 0 : 1;
  }
  log('[size-metric] PASS: page download within the noise margin of the merge base, or every item over it covered by a recorded exception');
  return 0;
}

/**
 * @param {{
 *   rootDir?: string;
 *   argv?: string[];
 *   log?: (line: string) => void;
 *   logError?: (line: string) => void;
 * }} [options]
 * @returns {number} 0 on success, 1 on failure.
 */
export function runCli(options = {}) {
  const rootDir = options.rootDir ?? process.cwd();
  const argv = options.argv ?? [];
  const log = options.log ?? console.log;
  const logError = options.logError ?? console.error;

  try {
    const flag = (name) => {
      const i = argv.indexOf(name);
      if (i === -1) return undefined;
      const value = argv[i + 1];
      if (value === undefined) throw new Error(`${name} needs a value`);
      return value;
    };
    const baseRoot = flag('--base-root');
    return check({
      rootDir,
      baseRoot: baseRoot === undefined ? undefined : path.resolve(baseRoot),
      shellDistRel: flag('--shell-dist') ?? DEFAULT_SHELL_DIST,
      reportOnly: argv.includes('--report-only'),
      log,
      logError,
    });
  } catch (error) {
    logError(`[size-metric] FAIL: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

const isEntryPoint = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntryPoint) {
  process.exitCode = runCli({ argv: process.argv.slice(2) });
}
