import { describe, expect, it } from 'vitest';
import { MERGE_BASE_AGGREGATE_FILE, resolveStartupEntries } from '../../e2e/startupDispatch.ts';

const PAGE_URL = 'https://localhost:4173/';

/**
 * A page whose Node-side request context answers from `files` (address to
 * response description); an address with no description answers 404 HTML,
 * the way the e2e server's SPA fallback does for an unknown path.
 */
function fakePage(files) {
  const requested = [];
  return {
    requested,
    url: () => PAGE_URL,
    request: {
      get: async (url) => {
        requested.push(url);
        const file = files[url] ?? { status: 404, type: 'text/html; charset=utf-8', body: '<html></html>' };
        return {
          ok: () => file.status >= 200 && file.status < 300,
          headers: () => ({ 'content-type': file.type }),
          json: async () => JSON.parse(file.body),
          text: async () => file.body,
        };
      },
    },
  };
}

const json = (value, status = 200) => ({
  status,
  type: 'application/json; charset=utf-8',
  body: JSON.stringify(value),
});

const ROUTES = ['/blank-home', '/hello-world'];

const BASE_AGGREGATE = [
  {
    manifest: { metaData: { publicPath: 'https://localhost:3099/' }, exposes: { blank: { entries: ['e.blank'], module: 'assets/blank.js' } } },
    entries: [{ id: 'e.blank' }],
    extensions: [{ id: 'x.blank', domain: 'screen', route: '/blank-home', entry: 'e.blank' }],
  },
  {
    // The older shape: no `exposes`, the entry module is `exposeAssets.js.sync[0]`.
    manifest: { metaData: { publicPath: 'https://localhost:3001/' } },
    entries: [{ id: 'e.hello', exposeAssets: { js: { sync: ['assets/hello.js'] } } }],
    extensions: [{ id: 'x.hello', domain: 'screen', route: '/hello-world', entry: 'e.hello' }],
  },
];
const BASE_ENTRIES = [
  { id: 'x.blank', domain: 'screen', url: 'https://localhost:3099/assets/blank.js', packageRoot: 'https://localhost:3099/' },
  { id: 'x.hello', domain: 'screen', url: 'https://localhost:3001/assets/hello.js', packageRoot: 'https://localhost:3001/' },
];
const BASE_PACKAGES = [
  { packageRoot: 'https://localhost:3099/', files: ['https://localhost:3099/assets/blank.js'] },
  { packageRoot: 'https://localhost:3001/', files: ['https://localhost:3001/assets/hello.js'] },
];
const BASE_RESULT = { entries: BASE_ENTRIES, packages: BASE_PACKAGES };

const AGGREGATE_URL = `${PAGE_URL}${MERGE_BASE_AGGREGATE_FILE}`;
const PACKAGES_URL = `${PAGE_URL}generated-packages.json`;

describe('resolveStartupEntries', () => {
  it('reads the head boot file and fetches every record manifest from its manifestUrl', async () => {
    const page = fakePage({
      [PACKAGES_URL]: json([
        {
          entries: [{ id: 'e.blank' }],
          extensions: [{ id: 'x.blank', domain: 'screen', route: '/blank-home', entry: 'e.blank' }],
          manifestUrl: 'mfe/blank/mfe-manifest.json',
        },
        {
          entries: [{ id: 'e.hello' }],
          extensions: [{ id: 'x.hello', domain: 'screen', route: '/hello-world', entry: 'e.hello' }],
          manifestUrl: 'mfe/hello/mfe-manifest.json',
        },
        {
          // Not a startup record: its files are still named.
          entries: [{ id: 'e.other' }],
          extensions: [{ id: 'x.other', domain: 'screen', route: '/other', entry: 'e.other' }],
          manifestUrl: 'mfe/other/mfe-manifest.json',
        },
      ]),
      [`${PAGE_URL}mfe/blank/mfe-manifest.json`]: json({
        id: 'blank',
        metaData: { publicPath: 'https://localhost:3099/' },
        exposes: { blank: { entries: ['e.blank'], module: 'assets/blank.js' } },
      }),
      // A published dist: a relative publicPath resolves against the boot file's address.
      [`${PAGE_URL}mfe/hello/mfe-manifest.json`]: json({
        id: 'hello',
        metaData: { publicPath: 'mfe/hello/' },
        exposes: { hello: { entries: ['e.hello'], module: 'assets/hello.js' } },
      }),
      [`${PAGE_URL}mfe/other/mfe-manifest.json`]: json({
        id: 'other',
        metaData: { publicPath: 'mfe/other/' },
        exposes: { other: { entries: ['e.other'], module: 'assets/other.js' } },
      }),
    });
    const { entries, packages } = await resolveStartupEntries(page, ROUTES);
    expect(entries).toEqual([
      { id: 'x.blank', domain: 'screen', url: 'https://localhost:3099/assets/blank.js', packageRoot: 'https://localhost:3099/' },
      { id: 'x.hello', domain: 'screen', url: `${PAGE_URL}mfe/hello/assets/hello.js`, packageRoot: `${PAGE_URL}mfe/hello/` },
    ]);
    expect(packages.map((p) => p.packageRoot)).toEqual([
      'https://localhost:3099/',
      `${PAGE_URL}mfe/hello/`,
      `${PAGE_URL}mfe/other/`,
    ]);
    expect(packages[2].files).toEqual([`${PAGE_URL}mfe/other/assets/other.js`]);
    expect(page.requested).not.toContain(AGGREGATE_URL);
  });

  it('names the expose modules and stylesheets, the list own chunks and the unit files, each resolved the way the runtime resolves it', async () => {
    const page = fakePage({
      [PACKAGES_URL]: json([
        {
          extensions: [{ id: 'x.hello', domain: 'screen', route: '/hello-world', entry: 'e.hello' }],
          manifestUrl: 'mfe/hello/mfe-manifest.json',
        },
      ]),
      [`${PAGE_URL}mfe/hello/mfe-manifest.json`]: json({
        id: 'hello',
        metaData: { publicPath: 'mfe/hello?v=1#h', sharedBase: '../shared' },
        exposes: { hello: { entries: ['e.hello'], module: 'assets/hello.js', css: ['assets/hello.css'] } },
        units: [
          { location: 'react@19/react.abc.js' },
          { location: 'https://cdn.example/lib.js' },
          { location: 'p@1/u.js#frag' },
        ],
        lists: {
          'assets/hello.js': { units: [], ownChunks: ['assets/chunk-1.js', 'https://cdn.example/own.js'] },
          'pkg/sub': { units: [] },
        },
      }),
    });
    const { entries, packages } = await resolveStartupEntries(page, ['/hello-world']);
    expect(entries[0].packageRoot).toBe(`${PAGE_URL}mfe/hello/`);
    expect(packages).toEqual([
      {
        packageRoot: `${PAGE_URL}mfe/hello/`,
        files: [
          `${PAGE_URL}mfe/hello/assets/hello.js`,
          `${PAGE_URL}mfe/hello/assets/hello.css`,
          `${PAGE_URL}mfe/hello/assets/chunk-1.js`,
          'https://cdn.example/own.js',
          // sharedBase `../shared` resolves against the package address, as a directory.
          `${PAGE_URL}mfe/shared/react@19/react.abc.js`,
          'https://cdn.example/lib.js',
          `${PAGE_URL}mfe/shared/p@1/u.js`,
        ],
      },
    ]);
  });

  it('throws when a package record manifest is not served as JSON', async () => {
    const page = fakePage({
      [PACKAGES_URL]: json([
        { extensions: [{ id: 'x.hello', domain: 'screen', route: '/hello-world', entry: 'e.hello' }], manifestUrl: 'mfe/hello/mfe-manifest.json' },
        { extensions: [], manifestUrl: 'mfe/gone/mfe-manifest.json' },
      ]),
      [`${PAGE_URL}mfe/hello/mfe-manifest.json`]: json({
        id: 'hello',
        metaData: { publicPath: 'mfe/hello/' },
        exposes: { hello: { entries: ['e.hello'], module: 'assets/hello.js' } },
      }),
    });
    await expect(resolveStartupEntries(page, ['/hello-world'])).rejects.toThrow(/mfe\/gone\/mfe-manifest\.json is not served as JSON/);
  });

  it('resolves a relative aggregate publicPath against the aggregate address, in the entry and in the package address', async () => {
    const page = fakePage({
      [AGGREGATE_URL]: json([
        {
          manifest: {
            metaData: { publicPath: 'mfe/blank' },
            exposes: { blank: { entries: ['e.blank'], module: 'assets/blank.js' } },
            lists: { 'assets/blank.js': { units: [], ownChunks: ['assets/c.js'] } },
          },
          entries: [{ id: 'e.blank' }],
          extensions: [{ id: 'x.blank', domain: 'screen', route: '/blank-home', entry: 'e.blank' }],
        },
      ]),
    });
    expect(await resolveStartupEntries(page, ['/blank-home'])).toEqual({
      entries: [
        { id: 'x.blank', domain: 'screen', url: `${PAGE_URL}mfe/blank/assets/blank.js`, packageRoot: `${PAGE_URL}mfe/blank/` },
      ],
      packages: [{ packageRoot: `${PAGE_URL}mfe/blank/`, files: [`${PAGE_URL}mfe/blank/assets/blank.js`, `${PAGE_URL}mfe/blank/assets/c.js`] }],
    });
  });

  it('names the exposeAssets files of an older aggregate manifest that carries no exposes', async () => {
    const page = fakePage({
      [AGGREGATE_URL]: json([
        {
          manifest: { metaData: { publicPath: 'https://localhost:3001/' } },
          entries: [{ id: 'e.hello', exposeAssets: { js: { sync: ['assets/hello.js'], async: ['assets/lazy.js'] }, css: { sync: ['assets/hello.css'] } } }],
          extensions: [{ id: 'x.hello', domain: 'screen', route: '/hello-world', entry: 'e.hello' }],
        },
      ]),
    });
    const { packages } = await resolveStartupEntries(page, ['/hello-world']);
    expect(packages[0].files).toEqual([
      'https://localhost:3001/assets/hello.js',
      'https://localhost:3001/assets/lazy.js',
      'https://localhost:3001/assets/hello.css',
    ]);
  });

  it('falls back to the merge-base aggregate when the first request is not ok', async () => {
    const page = fakePage({ [AGGREGATE_URL]: json(BASE_AGGREGATE) });
    expect(await resolveStartupEntries(page, ROUTES)).toEqual(BASE_RESULT);
    expect(page.requested).toEqual([PACKAGES_URL, AGGREGATE_URL]);
  });

  it('falls back to the merge-base aggregate when the first request is ok but not JSON', async () => {
    const page = fakePage({
      [PACKAGES_URL]: { status: 200, type: 'text/html; charset=utf-8', body: '<!doctype html>' },
      [AGGREGATE_URL]: json(BASE_AGGREGATE),
    });
    expect(await resolveStartupEntries(page, ROUTES)).toEqual(BASE_RESULT);
    expect(page.requested).toEqual([PACKAGES_URL, AGGREGATE_URL]);
  });

  it('throws when neither file is served', async () => {
    const page = fakePage({});
    await expect(resolveStartupEntries(page, ROUTES)).rejects.toThrow(/generated-packages\.json/);
  });

  it('throws when a route has no startup extension', async () => {
    const page = fakePage({ [AGGREGATE_URL]: json(BASE_AGGREGATE) });
    await expect(resolveStartupEntries(page, ['/nowhere'])).rejects.toThrow(/no startup extension on route \/nowhere/);
  });
});
