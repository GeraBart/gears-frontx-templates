/**
 * Command line of `packages:publish`:
 *
 *   npm run packages:publish -- [--dist <dir>] [--base-url <url>] [--preview-port <package>=<port> ...]
 *
 * With `--dist <dir>` the command runs on an already-built shell `dist/`.
 * Without it the command is the development mode, writing into `public/`.
 * `--base-url` and `--preview-port` address packages at their preview servers,
 * which only the development mode does.
 */

import { join, resolve } from 'node:path';

import type { DevTarget, DistTarget } from './publish.js';

/** The option's value, or undefined when the option is absent or has no value after it. */
function valueOf(argv: string[], flag: string): string | undefined {
  const idx = argv.indexOf(flag);
  return idx !== -1 && idx + 1 < argv.length ? argv[idx + 1] : undefined;
}

/** `--preview-port <package>=<port>`, once per moved preview (dev:all). */
function parsePreviewPorts(argv: string[]): Map<string, number> {
  const previewPorts = new Map<string, number>();
  argv.forEach((arg, i) => {
    if (arg !== '--preview-port') return;
    const value = argv[i + 1] ?? '';
    // The port follows the last "=": a package directory name may hold one.
    const match = /^(.+)=(\d+)$/.exec(value);
    const port = match ? Number(match[2]) : 0;
    if (!match || port < 1 || port > 65535) {
      throw new Error(`--preview-port expects <package>=<port> with a port between 1 and 65535, got "${value}"`);
    }
    previewPorts.set(match[1], port);
  });
  return previewPorts;
}

/**
 * Where the command writes: the folder given by `--dist`, or `<cwd>/public`.
 * Both are known before the rest of the line is checked, so a refused line
 * still removes the package list an earlier run left there.
 */
export function targetFolder(argv: string[], cwd: string): { mode: 'dev' | 'dist'; dir: string } {
  if (!argv.includes('--dist')) return { mode: 'dev', dir: join(cwd, 'public') };
  const dist = valueOf(argv, '--dist');
  if (dist === undefined || dist.startsWith('--')) {
    throw new Error('--dist expects the dist/ directory of the built shell');
  }
  return { mode: 'dist', dir: resolve(cwd, dist) };
}

const CORRECT_FORMS = '`--dist <dir>`, `--base-url <url>`, `--preview-port <package>=<port>`';

/** Refuse `--flag=value` and any flag the command does not know, naming the accepted forms. */
function assertKnownFlags(argv: string[]): void {
  for (const arg of argv) {
    if (!arg.startsWith('--')) continue;
    if (arg.includes('=') && ['--dist', '--base-url', '--preview-port'].includes(arg.slice(0, arg.indexOf('=')))) {
      throw new Error(`${arg} is not accepted: pass the value as a separate argument. Accepted forms: ${CORRECT_FORMS}`);
    }
    if (!['--dist', '--base-url', '--preview-port'].includes(arg)) {
      throw new Error(`Unknown option ${arg}. Accepted forms: ${CORRECT_FORMS}`);
    }
  }
}

/** The publish target the command line names; throws on a line it refuses. */
export function parseTarget(argv: string[], cwd: string): DevTarget | DistTarget {
  assertKnownFlags(argv);
  const folder = targetFolder(argv, cwd);
  if (folder.mode === 'dist') {
    for (const flag of ['--base-url', '--preview-port']) {
      if (argv.includes(flag)) {
        throw new Error(`${flag} addresses a package at its preview server and cannot be combined with --dist`);
      }
    }
    return { mode: 'dist', distDir: folder.dir };
  }
  return {
    mode: 'dev',
    publicDir: folder.dir,
    baseUrl: valueOf(argv, '--base-url') ?? null,
    previewPorts: parsePreviewPorts(argv),
  };
}
