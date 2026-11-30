import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { UnitLocationPath } from '../UnitLocationPath';

describe('UnitLocationPath', () => {
  it('writes a percent-encoded location at its decoded path', () => {
    expect(UnitLocationPath.relative('ui@1.0.0/locales/a%20b.js')).toBe('ui@1.0.0/locales/a b.js');
    expect(UnitLocationPath.relative('ui@1.0.0/locales/%C3%A9.js')).toBe('ui@1.0.0/locales/\u00e9.js');
    expect(UnitLocationPath.resolve('/out', 'ui@1.0.0/a%20b.js')).toBe(join('/out', 'ui@1.0.0/a b.js'));
  });

  it('leaves a location without encoding as it is', () => {
    expect(UnitLocationPath.relative('ui@1.0.0/index.abc123.js')).toBe('ui@1.0.0/index.abc123.js');
  });

  it('keeps a location that cannot be decoded as spelled', () => {
    expect(UnitLocationPath.decode('ui@1.0.0/100%.js')).toBeUndefined();
    expect(UnitLocationPath.relative('ui@1.0.0/100%.js')).toBe('ui@1.0.0/100%.js');
  });
});
