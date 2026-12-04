/**
 * The GTS identifier gate of the package publish step.
 */

import { join } from 'node:path';

import { Gts } from '@globaltypesystem/gts-ts';

import type { RawEnrichedMfeJson } from './types.js';

/**
 * Refuse a package whose enriched manifest carries an identifier GTS cannot
 * parse.
 *
 * Without this gate every command stays green: an id one dot-token short of
 * the grammar compiles, type-checks, builds and lands in the package list, and
 * the only thing that rejects it is the host's bootstrap, which reports it as
 * a console error and leaves an empty navigation menu behind. Nothing then
 * names the file to edit, so the cost of the typo is a runtime hunt rather
 * than a failed build.
 *
 * The check runs through the same parser the runtime registry parses ids
 * with, so this gate cannot come to disagree with the runtime about what a
 * valid id is: a grammar restated here would start rejecting ids GTS accepts
 * the first time the id grammar moves.
 *
 * Validating here does not widen anyone's ownership of id syntax
 * (ADR 0005 keeps that in GTS): the plugin exposes no id-syntax surface to
 * call instead, this step is the last point that sees every package's
 * ids at once, and it is a build script rather than runtime, so the
 * confinement holds.
 *
 * Every invalid id in the package is reported together. Stopping at the first
 * would turn a manifest that carries several into one rebuild per typo.
 */
export function assertGtsIdsAreValid(
  mfeJson: RawEnrichedMfeJson,
  pkgPath: string,
  packageDir: string,
  mfeManifestPath: string,
): void {
  const invalid = collectGtsIds(mfeJson)
    .map(({ field, id }) => ({ field, id, result: Gts.validateGtsID(id) }))
    .filter(({ result }) => !result.ok);

  if (invalid.length === 0) {
    return;
  }

  const detail = invalid
    .map(({ field, id, result }) => `  - ${field}: "${id}"\n      ${result.error}`)
    .join('\n');

  throw new Error(
    `[${packageDir}] ${invalid.length} invalid GTS identifier(s) in ${mfeManifestPath}:\n` +
      `${detail}\n` +
      `An id chains at least two '~'-delimited segments. The first carries the ` +
      `'gts.' prefix ahead of its five dot-tokens ` +
      `(gts.vendor.package.namespace.type.vN), every later segment carries the ` +
      `five alone, and any segment may end in a minor version. For example: ` +
      `gts.frontx.mfes.ext.extension.v1~my_org.my_app.screens.home.v1\n` +
      `Fix the ids in ${join(pkgPath, 'mfe.json')} and rebuild the package.`
  );
}

/** One identifier from the enriched manifest, with the path that produced it. */
interface LocatedGtsId {
  field: string;
  id: string;
}

/**
 * Collect every GTS identifier the package list and its manifests carry, each paired with its
 * position in the enriched manifest.
 *
 * The position travels with the id because the value alone does not say where
 * to edit: the same manifest id is repeated on every entry, so reporting only
 * the string sends a reader looking through the whole file for it.
 *
 * The `schemas` documents are deliberately left out. Their `$id` and
 * `x-gts-type-ref` and `x-gts-instance-ref` values are URI-prefixed and nested at arbitrary depth, and the
 * schema loader in @gears-frontx/gts-plugin already parses them on its own
 * terms; a second traversal here would be a second opinion about a document
 * this script otherwise copies through untouched.
 */
function collectGtsIds(mfeJson: RawEnrichedMfeJson): LocatedGtsId[] {
  const ids: LocatedGtsId[] = [];

  const add = (field: string, id: string): void => {
    ids.push({ field, id });
  };
  const addEach = (field: string, values: string[] | undefined): void => {
    values?.forEach((id, index) => add(`${field}[${index}]`, id));
  };

  add('manifest.id', mfeJson.manifest.id);
  Object.entries(mfeJson.manifest.exposes ?? {}).forEach(([key, expose]) => {
    addEach(`manifest.exposes[${key}].entries`, expose.entries);
  });

  mfeJson.domains?.forEach((domain, index) => {
    const at = `domains[${index}]`;
    add(`${at}.id`, domain.id);
    addEach(`${at}.sharedProperties`, domain.sharedProperties);
    addEach(`${at}.actions`, domain.actions);
    addEach(`${at}.extensionsActions`, domain.extensionsActions);
    addEach(`${at}.lifecycleStages`, domain.lifecycleStages);
    addEach(`${at}.extensionsLifecycleStages`, domain.extensionsLifecycleStages);
  });

  // `entries` and `extensions` are read without a guard because
  // `assertRequiredCollectionsArePresent` has already refused a manifest missing
  // either. Optional-chaining them here would turn absence into a silent pass
  // and hand the package list back with a collection quietly unvalidated, which is
  // the failure that check exists to make loud. `domains` is genuinely optional.
  mfeJson.entries.forEach((entry, index) => {
    const at = `entries[${index}]`;
    add(`${at}.id`, entry.id);
    addEach(`${at}.requiredProperties`, entry.requiredProperties);
    addEach(`${at}.optionalProperties`, entry.optionalProperties);
    addEach(`${at}.actions`, entry.actions);
    addEach(`${at}.domainActions`, entry.domainActions);
  });

  mfeJson.extensions.forEach((extension, index) => {
    const at = `extensions[${index}]`;
    add(`${at}.id`, extension.id);
    add(`${at}.domain`, extension.domain);
    add(`${at}.entry`, extension.entry);
  });

  return ids;
}
