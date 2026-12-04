/**
 * Validation of the menu-label dictionaries a package declares in its
 * `mfe.json` as `{ language, file }`. A missing or non-conforming file fails
 * the run; the conversion to the `{ language, url }` the package list records
 * is done by the publish target, which knows where the file is served.
 */

import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';

import languageCodeSchema from '../../src/gts/schemas/language_code.v1.json';
import screenLabelsSchema from '../../src/gts/schemas/screen_labels.v1.json';

import type { DeclaredLabelDictionary, RawEnrichedMfeJson } from './types.js';

const screenExtensionRef = screenLabelsSchema.properties.labels.items.properties.extension['x-gts-instance-ref'];
if (!screenExtensionRef.endsWith('~*')) {
  throw new Error(`screen_labels.v1 extension x-gts-instance-ref must end with "~*", got: ${screenExtensionRef}`);
}
const screenExtensionPrefix = screenExtensionRef.slice(0, -1);
const screenLabelsType = screenLabelsSchema.$id.replace(/^gts:\/\//, '');

/**
 * The package's declared label dictionaries, validated: the files exist under
 * the package's `public/`, parse, and carry labels only for extensions the
 * package owns. Undefined when the package declares none.
 */
export function validateLabelDictionaries(
  mfeJson: RawEnrichedMfeJson,
  pkgPath: string,
  packageDir: string,
  mfeManifestPath: string,
): DeclaredLabelDictionary[] | undefined {
  const declared = mfeJson.labelDictionaries;
  if (declared === undefined) return undefined;
  const fail = (detail: string): never => {
    throw new Error(`[${packageDir}] ${mfeManifestPath} labelDictionaries ${detail}`);
  };
  if (!Array.isArray(declared)) return fail('must be an array');
  if (declared.length === 0) return [];
  const languages = new Set<string>();
  const owned = new Set(mfeJson.extensions.map(({ id }) => id));
  const publicDir = join(pkgPath, 'public');
  if (!existsSync(publicDir)) return fail('requires a public/ directory, which is missing');
  const publicRoot = realpathSync(publicDir);
  if (!publicRoot.startsWith(`${realpathSync(pkgPath)}${sep}`)) return fail('public/ must be inside the package');
  return declared.map((item: unknown, index: number) => {
    const field = `[${index}]`;
    if (!item || typeof item !== 'object' || Array.isArray(item)) return fail(`${field} must be an object`);
    const { language, file } = item as Record<string, unknown>;
    if (typeof language !== 'string' || typeof file !== 'string' || Object.keys(item).length !== 2) {
      return fail(`${field} requires only string language and file`);
    }
    if (!languageCodeSchema.enum.includes(language)) return fail(`${field} has unsupported language ${language}`);
    if (languages.has(language)) return fail(`${field} repeats language ${language}`);
    languages.add(language);
    if (!/^[A-Za-z0-9._\-/]+$/.test(file) || file.startsWith('/') || file.split('/').some((segment) => segment === '.' || segment === '..')) {
      return fail(`${field} file must be a relative path inside public/`);
    }
    const path = join(publicRoot, file);
    if (!existsSync(path) || !realpathSync(path).startsWith(`${publicRoot}${sep}`) || !statSync(path).isFile()) {
      return fail(`${field} file not found under public/: ${file}`);
    }
    let dictionary: unknown;
    try {
      dictionary = JSON.parse(readFileSync(path, 'utf-8'));
    } catch {
      return fail(`${field} file is not valid JSON: ${file}`);
    }
    if (!dictionary || typeof dictionary !== 'object' || Array.isArray(dictionary)) {
      return fail(`${field} file is not a screen labels dictionary: ${file}`);
    }
    const content = dictionary as Record<string, unknown>;
    if (content.type !== screenLabelsType) return fail(`${field} file has wrong type: ${file}`);
    if (content.language !== language) return fail(`${field} file language does not match ${language}: ${file}`);
    if (!Array.isArray(content.labels)) return fail(`${field} file labels must be an array: ${file}`);
    const extensions = new Set<string>();
    for (const [labelIndex, entry] of content.labels.entries()) {
      const at = `${field} file labels[${labelIndex}]`;
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return fail(`${at} must be an object`);
      const { extension, label } = entry as Record<string, unknown>;
      if (typeof extension !== 'string') return fail(`${at}.extension must be a string`);
      if (typeof label !== 'string' || !label) return fail(`${at}.label must be a non-empty string`);
      if (!extension.startsWith(screenExtensionPrefix)) return fail(`${at}.extension is not a screen extension`);
      if (!owned.has(extension)) return fail(`${at}.extension is not owned by this package`);
      if (extensions.has(extension)) return fail(`${at} repeats extension ${extension}`);
      extensions.add(extension);
    }
    return { language, file };
  });
}
