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
    manifest: { metaData: { publicPath: 'https://localhost:3099/' } },
    entries: [{ id: 'e.blank', exposeAssets: { js: { sync: ['assets/blank.js'] } } }],
    extensions: [{ id: 'x.blank', domain: 'screen', route: '/blank-home', entry: 'e.blank' }],
  },
  {
    manifest: { metaData: { publicPath: 'https://localhost:3001/' } },
    entries: [{ id: 'e.hello', exposeAssets: { js: { sync: ['assets/hello.js'] } } }],
    extensions: [{ id: 'x.hello', domain: 'screen', route: '/hello-world', entry: 'e.hello' }],
  },
];
const BASE_ENTRIES = [
  { id: 'x.blank', domain: 'screen', url: 'https://localhost:3099/assets/blank.js' },
  { id: 'x.hello', domain: 'screen', url: 'https://localhost:3001/assets/hello.js' },
];
const BASE_RESULT = BASE_ENTRIES;

const AGGREGATE_URL = `${PAGE_URL}${MERGE_BASE_AGGREGATE_FILE}`;
const PACKAGES_URL = `${PAGE_URL}generated-packages.json`;

describe('resolveStartupEntries', () => {
  it('reads the head boot file and fetches the manifest of each startup record from its manifestUrl', async () => {
    const page = fakePage({
      [PACKAGES_URL]: json([
        {
          entries: [{ id: 'e.blank' }],
          extensions: [{ id: 'x.blank', domain: 'screen', route: '/blank-home', entry: 'e.blank' }],
          manifestUrl: 'mfe/blank/mfe-manifest.1a2b3c4d.json',
        },
        {
          entries: [{ id: 'e.hello' }],
          extensions: [{ id: 'x.hello', domain: 'screen', route: '/hello-world', entry: 'e.hello' }],
          manifestUrl: 'mfe/hello/mfe-manifest.5e6f7a8b.json',
        },
      ]),
      [`${PAGE_URL}mfe/blank/mfe-manifest.1a2b3c4d.json`]: json({
        id: 'blank',
        metaData: { publicPath: 'https://localhost:3099/' },
        exposes: { blank: { entries: ['e.blank'], module: 'assets/blank.js' } },
      }),
      // A published dist: a relative publicPath resolves against the boot file's address.
      [`${PAGE_URL}mfe/hello/mfe-manifest.5e6f7a8b.json`]: json({
        id: 'hello',
        metaData: { publicPath: 'mfe/hello/' },
        exposes: { hello: { entries: ['e.hello'], module: 'assets/hello.js' } },
      }),
    });
    expect(await resolveStartupEntries(page, ROUTES)).toEqual([
      { id: 'x.blank', domain: 'screen', url: 'https://localhost:3099/assets/blank.js' },
      { id: 'x.hello', domain: 'screen', url: `${PAGE_URL}mfe/hello/assets/hello.js` },
    ]);
    expect(page.requested).not.toContain(AGGREGATE_URL);
  });

  it('throws when the manifest of a startup record is not served as JSON', async () => {
    const page = fakePage({
      [PACKAGES_URL]: json([
        {
          extensions: [{ id: 'x.hello', domain: 'screen', route: '/hello-world', entry: 'e.hello' }],
          manifestUrl: 'mfe/gone/mfe-manifest.1a2b3c4d.json',
        },
      ]),
    });
    await expect(resolveStartupEntries(page, ['/hello-world'])).rejects.toThrow(
      /mfe\/gone\/mfe-manifest\.1a2b3c4d\.json is not served as JSON/,
    );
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
