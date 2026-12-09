/**
 * The `__frontx_lazy` transform: literal imports are renamed, non-static
 * ones error, `@vite-ignore` is left alone, `lazyCallSpecifiers` lists
 * the emitted specifiers.
 */

import { describe, expect, it } from 'vitest';
import { LazyImportTransformer } from '../LazyImportTransformer';

// acorn-compatible parse via vite's own parser is unavailable here; use a
// minimal hand-rolled parse for the literal shapes under test through
// Rollup in integration (the unit tests drive the transformer directly).
const fakeParse = (code: string): unknown => {
  // Minimal ESTree stub: expose every `import(` occurrence as an
  // ImportExpression with a Literal source when followed by a string.
  const body: unknown[] = [];
  const re = /import\s*\(\s*(['"`])([^'"`]+)\1\s*\)/g;
  for (let m = re.exec(code); m !== null; m = re.exec(code)) {
    body.push({
      type: 'ImportExpression',
      start: m.index,
      end: m.index + m[0].length,
      source: { type: 'Literal', start: m.index + m[0].indexOf(m[1]), end: m.index + m[0].length - 1, value: m[2] },
    });
  }
  return { type: 'Program', body };
};

const neverError = (message: string): never => {
  throw new Error(`unexpected error: ${message}`);
};

describe('LazyImportTransformer.transformChunk', () => {
  it('rewrites import( to __frontx_lazy( for literal specifiers', () => {
    const code = `const p = import('./lazy.js');`;
    const result = LazyImportTransformer.transformChunk(
      code,
      fakeParse,
      neverError,
      'entry.js'
    );
    expect(result).not.toBeNull();
    expect(result!.code).toBe(`const p = __frontx_lazy('./lazy.js');`);
    expect(result!.count).toBe(1);
  });

  it('returns null when no dynamic import exists', () => {
    expect(
      LazyImportTransformer.transformChunk(
        `const x = 1;`,
        fakeParse,
        neverError,
        'entry.js'
      )
    ).toBeNull();
  });

  it('leaveAlone keeps predicted-removed CSS-only imports untouched', () => {
    const code = `const p = import('./style-chunk.js');`;
    const result = LazyImportTransformer.transformChunk(
      code,
      fakeParse,
      neverError,
      'entry.js',
      (spec) => spec === './style-chunk.js'
    );
    expect(result).toBeNull();
  });
});

describe('LazyImportTransformer.lazyCallSpecifiers', () => {
  it('collects constant specifiers of __frontx_lazy calls', () => {
    const ast = {
      type: 'Program',
      body: [
        {
          type: 'CallExpression',
          callee: { type: 'Identifier', name: '__frontx_lazy' },
          arguments: [{ type: 'Literal', value: './a.js' }],
        },
        {
          type: 'CallExpression',
          callee: { type: 'Identifier', name: 'somethingElse' },
          arguments: [{ type: 'Literal', value: './b.js' }],
        },
      ],
    };
    expect(LazyImportTransformer.lazyCallSpecifiers(ast)).toEqual(['./a.js']);
  });
});

describe('LazyImportTransformer pattern imports', () => {
  const template = (prefix: string, suffix: string, code: string) => {
    const start = code.indexOf('import');
    const sourceStart = code.indexOf('`');
    return (): unknown => ({
      type: 'Program',
      body: [
        {
          type: 'ImportExpression',
          start,
          end: code.length,
          source: {
            type: 'TemplateLiteral',
            start: sourceStart,
            end: code.length - 1,
            expressions: [{ type: 'Identifier', name: 'n', start: 0, end: 0 }],
            quasis: [
              { type: 'TemplateElement', start: 0, end: 0, value: { cooked: prefix } },
              { type: 'TemplateElement', start: 0, end: 0, value: { cooked: suffix } },
            ],
          },
        },
      ],
    });
  };

  it('rewrites a bounded pattern to __frontx_lazy( keeping the computed path argument', () => {
    const code = 'const p = import(`./locales/${n}.js`);';
    const parse = template('./locales/', '.js', code);
    const result = LazyImportTransformer.transformChunk(
      code,
      parse,
      neverError,
      'entry.js',
      undefined,
      'leave'
    );
    expect(result!.code).toBe('const p = __frontx_lazy(`./locales/${n}.js`);');
    expect(LazyImportTransformer.opaqueImports(code, parse, 'entry.js')).toEqual([]);
  });

  const multi = (quasis: string[], code: string) => (): unknown => ({
    type: 'Program',
    body: [
      {
        type: 'ImportExpression',
        start: code.indexOf('import'),
        end: code.length,
        source: {
          type: 'TemplateLiteral',
          start: code.indexOf('`'),
          end: code.length - 1,
          expressions: quasis.slice(1).map(() => ({ type: 'Identifier', name: 'n', start: 0, end: 0 })),
          quasis: quasis.map((cooked) => ({ type: 'TemplateElement', start: 0, end: 0, value: { cooked } })),
        },
      },
    ],
  });
  const throwing = (message: string): never => {
    throw new Error(message);
  };

  it('fails the build, naming the importer and the pattern, for a pattern with several substitutions', () => {
    const code = 'const p = import(`./${section}/${name}.js`);';
    for (const opaque of ['error', 'leave'] as const) {
      expect(() =>
        LazyImportTransformer.transformChunk(
          code,
          multi(['./', '/', '.js'], code),
          throwing,
          'assets/entry.js',
          undefined,
          opaque
        )
      ).toThrow(/Unsupported pattern import .*\.\/\$\{section\}\/\$\{name\}\.js.* in compiled chunk 'assets\/entry\.js'/);
    }
  });

  it('fails the build for a pattern with a path separator after its substitution', () => {
    const code = 'const p = import(`./pages/${name}/index.js`);';
    expect(() =>
      LazyImportTransformer.transformChunk(code, multi(['./pages/', '/index.js'], code), throwing, 'assets/entry.js')
    ).toThrow(/Unsupported pattern import .* in compiled chunk 'assets\/entry\.js'/);
  });

  it('keeps a template with no fixed text opaque and native', () => {
    const code = 'const p = import(`${n}`);';
    const parse = template('', '', code);
    const result = LazyImportTransformer.transformChunk(
      code,
      parse,
      neverError,
      'entry.js',
      undefined,
      'leave'
    );
    expect(result).toBeNull();
    expect(LazyImportTransformer.opaqueImports(code, parse, 'entry.js')).toEqual([
      { file: 'entry.js', line: 1, expression: code.slice(code.indexOf('`'), code.length - 1) },
    ]);
  });

  it('fails the build on an opaque import unless asked to leave it', () => {
    const code = 'const p = import(`${n}`);';
    expect(() =>
      LazyImportTransformer.transformChunk(
        code,
        template('', '', code),
        (message) => {
          throw new Error(message);
        },
        'entry.js'
      )
    ).toThrow(/Non-statically-resolvable dynamic import in compiled chunk 'entry\.js'/);
  });

  it('fails when the emitted chunk cannot be parsed, instead of reporting no opaque import', () => {
    const code = 'const p = import(n);';
    expect(() =>
      LazyImportTransformer.opaqueImports(
        code,
        () => {
          throw new Error('Unexpected token');
        },
        'assets/entry.js'
      )
    ).toThrow(/cannot parse emitted chunk 'assets\/entry\.js'.*Unexpected token/);
  });
});

describe('a pattern import is a lazy call with no list of its own', () => {
  it('names no constant specifier, so no list is keyed for it, while a literal call names its target', () => {
    const call = (argument: unknown) => ({
      type: 'CallExpression',
      start: 0,
      end: 0,
      callee: { type: 'Identifier', name: '__frontx_lazy', start: 0, end: 0 },
      arguments: [argument],
    });
    const literal = { type: 'Literal', start: 0, end: 0, value: './lazy-abc.js' };
    const pattern = {
      type: 'TemplateLiteral',
      start: 0,
      end: 0,
      expressions: [{ type: 'Identifier', name: 'n', start: 0, end: 0 }],
      quasis: [
        { type: 'TemplateElement', start: 0, end: 0, value: { cooked: './locales/' } },
        { type: 'TemplateElement', start: 0, end: 0, value: { cooked: '.js' } },
      ],
    };
    expect(LazyImportTransformer.lazyCallSpecifiers([call(literal), call(pattern)])).toEqual(['./lazy-abc.js']);
  });
});

describe('which pattern imports get a fetch list', () => {
  /** One `import(<template>)` over a template literal whose substitutions sit between the given quasis. */
  const patternImport = (quasis: string[], comment = '') => {
    const text = quasis.map((q, i) => (i === 0 ? q : `\${n${i}}${q}`)).join('');
    const code = `const p = import(${comment}\`${text}\`);`;
    const sourceStart = code.indexOf('`');
    const callStart = code.indexOf('import');
    const parse = (): unknown => ({
      type: 'Program',
      body: [
        {
          type: 'ImportExpression',
          start: callStart,
          end: code.length,
          source: {
            type: 'TemplateLiteral',
            start: sourceStart,
            end: code.length - 1,
            expressions: quasis.slice(1).map(() => ({ type: 'Identifier', name: 'n', start: 0, end: 0 })),
            quasis: quasis.map((cooked) => ({ type: 'TemplateElement', start: 0, end: 0, value: { cooked } })),
          },
        },
      ],
    });
    return { code, parse };
  };
  const failing = (message: string): never => {
    throw new Error(message);
  };

  // Prefixes that name no file of the build. The shape below (two
  // substitutions) is one a chunk-relative prefix would be refused for.
  const NOT_CHUNK_RELATIVE: Array<[string, string]> = [
    ['an absolute URL', 'https://cdn.example.com/plugins/'],
    ['a root-absolute address', '/plugins/'],
    ['a protocol-relative address', '//cdn.example.com/plugins/'],
    ['a bare specifier', 'plugins/'],
  ];

  for (const [kind, prefix] of NOT_CHUNK_RELATIVE) {
    it(`builds a pattern with ${kind} as its prefix as an ABI call, with no shape check`, () => {
      const { code, parse } = patternImport([prefix, '/', '.js']);
      const result = LazyImportTransformer.transformChunk(code, parse, failing, 'assets/entry.js');
      expect(result!.code).toContain('__frontx_lazy(`');
    });
  }

  it('holds a chunk-relative pattern to the derivable shape', () => {
    for (const prefix of ['./pages/', '../pages/']) {
      const { code, parse } = patternImport([prefix, '/', '.js']);
      expect(() => LazyImportTransformer.transformChunk(code, parse, failing, 'assets/entry.js')).toThrow(
        /Unsupported pattern import/
      );
    }
  });

  it('builds a pattern marked @vite-ignore as an ABI call even when its shape is not derivable', () => {
    const { code, parse } = patternImport(['./pages/', '/', '.js'], '/* @vite-ignore */ ');
    const result = LazyImportTransformer.transformChunk(code, parse, failing, 'assets/entry.js');
    expect(result!.code).toContain('__frontx_lazy(/* @vite-ignore */ `');
    // The mark does not survive minification, so the transform reports the call it excluded.
    expect(result!.ignoredPatterns).toEqual([{ prefix: './pages/', suffix: '.js' }]);
  });

  it('reports no ignored call for a pattern that is not marked', () => {
    const { code, parse } = patternImport(['./pages/', '.js']);
    expect(LazyImportTransformer.transformChunk(code, parse, failing, 'assets/entry.js')!.ignoredPatterns).toEqual([]);
  });

  it('removes one occurrence of each ignored call from the calls a chunk makes', () => {
    const page = { prefix: './pages/', suffix: '.js' };
    const other = { prefix: './other/', suffix: '.js' };
    expect(LazyImportTransformer.withoutIgnored([page, other, page], [page])).toEqual([other, page]);
    expect(LazyImportTransformer.withoutIgnored([page], [])).toEqual([page]);
  });

  it('records a list call for a chunk-relative prefix only', () => {
    const emitted = (quasis: string[]) => {
      const text = quasis.map((q, i) => (i === 0 ? q : `\${n}${q}`)).join('');
      const code = `__frontx_lazy(\`${text}\`)`;
      return {
        code,
        node: {
          type: 'CallExpression',
          start: 0,
          end: code.length,
          callee: { type: 'Identifier', name: '__frontx_lazy', start: 0, end: 13 },
          arguments: [
            {
              type: 'TemplateLiteral',
              start: code.indexOf('`'),
              end: code.length - 1,
              expressions: quasis.slice(1).map(() => ({ type: 'Identifier', name: 'n', start: 0, end: 0 })),
              quasis: quasis.map((cooked) => ({ type: 'TemplateElement', start: 0, end: 0, value: { cooked } })),
            },
          ],
        },
      };
    };
    const callsOf = (...parts: Array<ReturnType<typeof emitted>>) =>
      parts.flatMap((part) => LazyImportTransformer.lazyPatternCalls(part.node));

    expect(callsOf(emitted(['./pages/', '.js']), emitted(['../pages/', '.js']))).toEqual([
      { prefix: './pages/', suffix: '.js' },
      { prefix: '../pages/', suffix: '.js' },
    ]);
    expect(
      callsOf(
        emitted(['https://cdn.example.com/plugins/', '.js']),
        emitted(['/plugins/', '.js']),
        emitted(['//cdn.example.com/plugins/', '.js']),
        emitted(['plugins/', '.js']),
        emitted(['', '.js'])
      )
    ).toEqual([]);
  });
});
