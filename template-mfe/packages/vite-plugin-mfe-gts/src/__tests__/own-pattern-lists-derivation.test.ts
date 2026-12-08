/**
 * The fetch lists of the own-code pattern imports, derived from a
 * captured chunk graph and composed with the exposed modules' lists: one
 * list per matching own chunk file keyed by its location relative to
 * `publicPath`, named in the `patterns` of the list whose closure makes
 * the call, holding only the own chunks its parent chain has not
 * delivered.
 */

import { describe, expect, it } from 'vitest';

import { ExposeListComposer } from '../ExposeListComposer';
import { SpecifiersDeriver } from '../SpecifiersDeriver';
import type { CapturedChunk } from '../types';

const chunk = (fileName: string, rest: Partial<CapturedChunk> = {}): CapturedChunk => ({
  fileName,
  cssAssets: [],
  imports: [],
  dynamicImports: [],
  cssModules: [],
  ...rest,
});

const exposes = [{ path: './lifecycle', assets: { js: { sync: ['assets/lifecycle-1.js'] } } }];
const fail = (message: string): never => {
  throw new Error(message);
};

function graph(entries: CapturedChunk[]): Map<string, CapturedChunk> {
  return new Map(entries.map((c) => [c.fileName, c]));
}

function derive(chunks: Map<string, CapturedChunk>) {
  return SpecifiersDeriver.ownPatternLists({
    exposes,
    chunks,
    sharedDepNames: new Set<string>(),
    onError: fail,
  });
}

function compose(chunks: Map<string, CapturedChunk>) {
  const sharedDepNames = new Set<string>();
  const patterns = SpecifiersDeriver.ownPatternLists({ exposes, chunks, sharedDepNames, onError: fail });
  const lazyChunkOwnChunks = SpecifiersDeriver.lazyChunkOwnChunks({ chunks, sharedDepNames });
  return {
    patterns,
    composed: ExposeListComposer.compose({
      produced: [],
      exposeSpecifiers: new Map([['./lifecycle', []]]),
      lazyChunkSpecifiers: new Map(
        Object.entries(SpecifiersDeriver.lazyChunkSpecifiers({ chunks, sharedDepNames }))
      ),
      exposeOwnChunks: new Map(Object.entries(SpecifiersDeriver.entryOwnChunks({ exposes, chunks, sharedDepNames }))),
      lazyChunkOwnChunks: new Map(Object.entries(lazyChunkOwnChunks)),
      patternTargets: new Map(Object.entries(patterns.targets)),
      patternCallers: new Map(Object.entries(patterns.callers)),
      onError: fail,
    }),
  };
}

const call = { prefix: './pages/', suffix: '.js' };

describe('own-code pattern import lists', () => {
  it('emits one list per page, each carrying the split-out helper', () => {
    const { composed } = compose(
      graph([
        chunk('assets/lifecycle-1.js', { patternCalls: [call] }),
        chunk('assets/pages/a-1.js', { imports: ['assets/helper-1.js'] }),
        chunk('assets/pages/b-1.js', { imports: ['assets/helper-1.js'] }),
        chunk('assets/helper-1.js'),
        chunk('assets/other-1.js'),
      ])
    );
    const keys = ['assets/pages/a-1.js', 'assets/pages/b-1.js'];
    expect(composed.lists['./lifecycle'].patterns).toEqual(keys);
    for (const key of keys) {
      expect(composed.lists[key]).toMatchObject({ units: [], ownChunks: ['assets/helper-1.js'] });
    }
    expect(composed.lists['assets/other-1.js']).toBeUndefined();
  });

  it('leaves out what the exposed module already delivers', () => {
    const { composed } = compose(
      graph([
        chunk('assets/lifecycle-1.js', { imports: ['assets/helper-1.js'], patternCalls: [call] }),
        chunk('assets/pages/a-1.js', { imports: ['assets/helper-1.js'] }),
        chunk('assets/helper-1.js'),
      ])
    );
    expect(composed.lists['./lifecycle'].ownChunks).toEqual(['assets/helper-1.js']);
    expect(composed.lists['assets/pages/a-1.js'].ownChunks).toEqual([]);
  });

  it('names a pattern list in the list of the lazy chunk that makes the call, holding only its own delta', () => {
    const { composed } = compose(
      graph([
        chunk('assets/lifecycle-1.js', { dynamicImports: ['assets/router-1.js'] }),
        chunk('assets/router-1.js', { imports: ['assets/shell-1.js'], patternCalls: [call] }),
        chunk('assets/shell-1.js'),
        chunk('assets/pages/a-1.js', { imports: ['assets/shell-1.js', 'assets/helper-1.js'] }),
        chunk('assets/helper-1.js'),
      ])
    );
    expect(composed.lists['assets/router-1.js'].patterns).toEqual(['assets/pages/a-1.js']);
    expect(composed.lists['./lifecycle'].patterns).toBeUndefined();
    expect(composed.lists['assets/pages/a-1.js'].ownChunks).toEqual(['assets/helper-1.js']);
  });

  it('chains a pattern file that makes a pattern call itself, cycles included', () => {
    const { composed } = compose(
      graph([
        chunk('assets/lifecycle-1.js', { patternCalls: [call] }),
        chunk('assets/pages/a-1.js', { patternCalls: [{ prefix: './', suffix: '.js' }] }),
        chunk('assets/pages/b-1.js'),
      ])
    );
    expect(composed.lists['assets/pages/a-1.js'].patterns).toEqual(['assets/pages/a-1.js', 'assets/pages/b-1.js']);
  });

  it('keeps what no route has delivered when the lists name each other in a cycle', () => {
    const at = (name: string) => ({ prefix: `./${name}`, suffix: '.js' });
    const { patterns } = compose(
      graph([
        chunk('assets/lifecycle-1.js', { patternCalls: [{ prefix: './pc/A', suffix: '.js' }] }),
        chunk('assets/pc/A.js', { patternCalls: [at('B')] }),
        chunk('assets/pc/B.js', {
          imports: ['assets/g.js', 'assets/h.js'],
          patternCalls: [at('C'), at('D')],
        }),
        chunk('assets/pc/C.js', { imports: ['assets/g.js'], patternCalls: [at('A')] }),
        chunk('assets/pc/D.js', { imports: ['assets/f.js'], patternCalls: [at('A'), at('B')] }),
        chunk('assets/f.js'),
        chunk('assets/g.js'),
        chunk('assets/h.js'),
      ])
    );
    const own = Object.fromEntries(
      Object.entries(patterns.targets).map(([key, list]) => [key, list.ownChunks])
    );
    expect(own).toEqual({
      'assets/pc/A.js': [],
      'assets/pc/B.js': ['assets/g.js', 'assets/h.js'],
      'assets/pc/C.js': [],
      'assets/pc/D.js': ['assets/f.js'],
    });
  });

  it('keeps a list its own chunks when a self-matching pattern puts it among its own parents', () => {
    const at = (name: string) => ({ prefix: `./${name}`, suffix: '.js' });
    const patterns = derive(
      graph([
        chunk('assets/lifecycle-1.js', { patternCalls: [{ prefix: './p/PA', suffix: '.js' }] }),
        chunk('assets/p/PA.js', {
          imports: ['assets/h1.js', 'assets/h3.js', 'assets/h4.js'],
          patternCalls: [at('PA'), at('PC')],
        }),
        chunk('assets/p/PB.js', {
          imports: ['assets/h2.js', 'assets/h4.js'],
          patternCalls: [at('PC')],
        }),
        chunk('assets/p/PC.js', { patternCalls: [at('PA'), at('PB'), at('PC')] }),
        chunk('assets/h1.js'),
        chunk('assets/h2.js'),
        chunk('assets/h3.js'),
        chunk('assets/h4.js'),
      ])
    );
    const own = Object.fromEntries(
      Object.entries(patterns.targets).map(([key, list]) => [key, list.ownChunks])
    );
    expect(patterns.targets['assets/p/PB.js'].ownChunks).toContain('assets/h2.js');
    expect(own).toEqual({
      'assets/p/PA.js': ['assets/h1.js', 'assets/h3.js', 'assets/h4.js'],
      'assets/p/PB.js': ['assets/h2.js'],
      'assets/p/PC.js': [],
    });
  });

  it('derives the lists of many chunks that each call every sibling', () => {
    const count = 16;
    const at = { prefix: './P', suffix: '.js' };
    const pages = Array.from({ length: count }, (_, i) =>
      chunk(`assets/p/P${i}.js`, { imports: [`assets/h${i}.js`], patternCalls: [at] })
    );
    const helpers = Array.from({ length: count }, (_, i) => chunk(`assets/h${i}.js`));
    const patterns = derive(
      graph([
        chunk('assets/lifecycle-1.js', { patternCalls: [{ prefix: './p/P0', suffix: '.js' }] }),
        ...pages,
        ...helpers,
      ])
    );
    expect(Object.keys(patterns.targets)).toHaveLength(count);
    for (let i = 0; i < count; i++) {
      expect(patterns.targets[`assets/p/P${i}.js`].ownChunks).toEqual([`assets/h${i}.js`]);
    }
  });

  it('fails the build for a pattern that names no emitted file', () => {
    expect(() =>
      compose(graph([chunk('assets/lifecycle-1.js', { patternCalls: [call] }), chunk('assets/x-1.js')]))
    ).toThrow(/matches no emitted chunk file/);
  });

  it('matches by the last prefix segment and the suffix', () => {
    const chunks = graph([
      chunk('assets/lifecycle-1.js', { patternCalls: [{ prefix: './page-', suffix: '.js' }] }),
      chunk('assets/page-a-1.js'),
      chunk('assets/other-1.js'),
      chunk('assets/page-b-1.css'),
    ]);
    const { patterns } = compose(chunks);
    expect(Object.keys(patterns.targets)).toEqual(['assets/page-a-1.js']);
  });
});
