import { describe, expect, it } from 'vitest';

import { BarrelRewritePolicy } from '../BarrelRewritePolicy';

const free = (sideEffects: string[], file: string): boolean =>
  BarrelRewritePolicy.declaresSideEffectFreedom(sideEffects, file);

describe('sideEffects patterns follow the bundler glob semantics', () => {
  it('a pattern without a slash matches the file name in any directory', () => {
    expect(free(['*.css'], 'dist/index.css')).toBe(false);
    expect(free(['*.css'], 'index.css')).toBe(false);
    expect(free(['setup.js'], 'dist/setup.js')).toBe(false);
    expect(free(['setup.js'], 'setup.js')).toBe(false);
    expect(free(['*.css'], 'dist/button.js')).toBe(true);
  });

  it('a pattern with a slash is anchored at the package root', () => {
    expect(free(['./dist/setup.js'], 'dist/setup.js')).toBe(false);
    expect(free(['dist/setup.js'], 'lib/dist/setup.js')).toBe(true);
    expect(free(['dist/*.css'], 'dist/a.css')).toBe(false);
    expect(free(['dist/*.css'], 'dist/sub/a.css')).toBe(true);
  });

  it('`**/` matches zero or more directories', () => {
    expect(free(['**/*.css'], 'a.css')).toBe(false);
    expect(free(['**/*.css'], 'dist/deep/a.css')).toBe(false);
    expect(free(['dist/**/polyfill.js'], 'dist/polyfill.js')).toBe(false);
    expect(free(['dist/**/polyfill.js'], 'dist/x/y/polyfill.js')).toBe(false);
  });

  it('`{a,b}` matches either alternative', () => {
    expect(free(['*.{css,scss}'], 'dist/index.css')).toBe(false);
    expect(free(['*.{css,scss}'], 'dist/index.scss')).toBe(false);
    expect(free(['*.{css,scss}'], 'dist/index.js')).toBe(true);
    expect(free(['dist/{a,b}.js'], 'dist/b.js')).toBe(false);
    expect(free(['dist/{a,b}.js'], 'dist/c.js')).toBe(true);
    expect(free(['dist/{a,b}.js'], 'dist/{a,b}.js')).toBe(true);
  });

  it('`?` matches exactly one character within a segment', () => {
    expect(free(['setup?.js'], 'dist/setup1.js')).toBe(false);
    expect(free(['setup?.js'], 'dist/setup.js')).toBe(true);
    expect(free(['setup?.js'], 'dist/setup12.js')).toBe(true);
    expect(free(['dist/?.js'], 'dist/a/b.js')).toBe(true);
  });

  it('asset-only declarations read brace and `?` extensions as the glob does', () => {
    const only = (sideEffects: string[]): boolean =>
      BarrelRewritePolicy.declaresOnlyAssetSideEffects(sideEffects);
    expect(only(['*.{css,scss}'])).toBe(true);
    expect(only(['*.{css,js}'])).toBe(false);
    expect(only(['setup.?s'])).toBe(false);
    expect(only(['*.css'])).toBe(true);
  });
});
