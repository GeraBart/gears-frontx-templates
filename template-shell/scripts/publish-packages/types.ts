/**
 * Shapes of the package publish step: what is read from each package's
 * enriched `dist/mfe-manifest.json`, and what is written (the bare served
 * manifest and the package record of the package list).
 *
 * The output shapes mirror the SDK `MfManifest` and `MfeEntryMF` types and are
 * kept local so the scripts have no run-time dependency on @gears-frontx
 * packages.
 */

import type { SharedDepFetchList, SharedDepUnit } from '@gears-frontx/mfes/unit-format';

export interface RawMetaData {
  publicPath: string;
  sharedBase?: string;
}

// The contract shapes of the unit table and the per-expose fetch lists are
// taken from the manifest contract itself (type-only import, erased at run
// time, so the scripts still have no runtime dependency on @gears-frontx
// packages).
export type RawUnits = SharedDepUnit[];
export type RawLists = Record<string, SharedDepFetchList>;

export interface RawExpose {
  entries: string[];
  module: string;
  css?: string[];
}

export interface RawEntry {
  id: string;
  requiredProperties: string[];
  optionalProperties?: string[];
  actions: string[];
  domainActions: string[];
}

export interface RawExtension {
  id: string;
  domain: string;
  entry: string;
  presentation?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface RawSchema {
  $id?: string;
  [key: string]: unknown;
}

export interface RawDomain {
  id: string;
  sharedProperties: string[];
  actions: string[];
  extensionsActions: string[];
  defaultActionTimeout: number;
  lifecycleStages: string[];
  extensionsLifecycleStages: string[];
}

export interface RawManifest {
  id: string;
  metaData: RawMetaData;
  exposes: Record<string, RawExpose>;
  units: RawUnits;
  lists: RawLists;
}

/** Enriched mfe-manifest.json shape produced by the vitePluginMfeGts Vite plugin (`@gears-frontx/vite-plugin-mfe-gts`). */
export interface RawEnrichedMfeJson {
  manifest: RawManifest;
  domains?: RawDomain[];
  entries: RawEntry[];
  extensions: RawExtension[];
  schemas?: RawSchema[];
  labelDictionaries?: unknown;
}

/** A label dictionary as its package's `mfe.json` declares it: a language and a file under the package's `public/`. */
export interface DeclaredLabelDictionary {
  language: string;
  file: string;
}

/** A label dictionary as the package list records it: a language and the explicit address where its file is served. */
export interface LabelDictionaryLocation {
  language: string;
  url: string;
}

/** The bare manifest served at a record's `manifestUrl`. */
export interface BareManifest {
  id: string;
  metaData: {
    publicPath: string;
    sharedBase?: string;
  };
  exposes: Record<string, RawExpose>;
  units: RawUnits;
  lists: RawLists;
}

export interface PackageEntry {
  id: string;
  requiredProperties: string[];
  optionalProperties?: string[];
  actions: string[];
  domainActions: string[];
}

/** One package's record in `generated-packages.json`: no manifest, only the address that serves it. */
export interface PackageRecord {
  domains?: RawDomain[];
  entries: PackageEntry[];
  extensions: RawExtension[];
  schemas?: RawSchema[];
  labelDictionaries?: LabelDictionaryLocation[];
  manifestUrl: string;
}
