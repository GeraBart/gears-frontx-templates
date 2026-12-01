/**
 * `ReachedUnits` — the units a host's page can request: the ones its boot
 * names (the preloads and the fill data), the ones its import map answers
 * the host chunks' own bare imports with, and every unit those reach
 * through their import edges. A unit's bare edge is answered by the import
 * map scope of the unit's package directory; an intra-package edge names
 * the unit by content identity. A unit of a lazy-target or pattern-import
 * list nested in a list that holds a reached unit is reached with it: the
 * reached unit imports the target by its own location.
 *
 * The producer writes a unit for every package edge its chunks carry, and
 * the lists name the package's whole universe; a unit nothing above names
 * is never requested.
 */

import type { SharedDepUnit } from '@gears-frontx/mfes/unit-format';
import type { ProducedFetchList, ReferencedUnit } from '@gears-frontx/unit-producer';

import type { ComposedImportMap } from './ImportMapComposer';

export class ReachedUnits {
  protected constructor() {}

  /**
   * @param unitsBaseUrl the URL prefix the import map's values and scope
   *   keys carry before a unit's location.
   * @param lists every list the producer returned, keyed by specifier.
   * @param importMap the composed import map.
   * @param bootUnits the units the preloads and the fill data name.
   */
  static of(options: {
    unitsBaseUrl: string;
    lists: Record<string, ProducedFetchList>;
    importMap: Pick<ComposedImportMap, 'imports' | 'scopes'>;
    bootUnits: readonly SharedDepUnit[];
  }): ReferencedUnit[] {
    const { unitsBaseUrl, lists, importMap, bootUnits } = options;
    const locationOf = (url: string): string =>
      url.startsWith(unitsBaseUrl) ? url.slice(unitsBaseUrl.length) : url;

    // Every unit by location, with the lists that hold it, and by content identity.
    const unitAt = new Map<string, SharedDepUnit>();
    const docsOf = new Map<string, ProducedFetchList[]>();
    const nestedOf = new Map<ProducedFetchList, ProducedFetchList[]>();
    const keysOf = new Map<ProducedFetchList, string[]>();
    const byHash = new Map<string, string[]>();
    const walk = (list: ProducedFetchList): void => {
      const nested = [
        ...Object.entries(list.lazy ?? {}),
        ...Object.entries(list.patterns ?? {}),
      ];
      nestedOf.set(list, nested.map(([, doc]) => doc));
      keysOf.set(list, nested.map(([key]) => key));
      for (const item of list.items ?? []) {
        unitAt.set(item.location, item);
        docsOf.set(item.location, [...(docsOf.get(item.location) ?? []), list]);
        const sameHash = byHash.get(item.contentHash) ?? [];
        if (!sameHash.includes(item.location)) byHash.set(item.contentHash, [...sameHash, item.location]);
      }
      for (const doc of nested.map(([, d]) => d)) walk(doc);
    };
    for (const list of Object.values(lists)) walk(list);

    const reached = new Set<string>();
    const queue: string[] = [];
    const reach = (location: string | undefined): void => {
      if (location === undefined || reached.has(location)) return;
      reached.add(location);
      queue.push(location);
    };

    for (const url of Object.values(importMap.imports)) reach(locationOf(url));
    for (const unit of bootUnits) reach(unit.location);

    while (queue.length > 0) {
      const location = queue.pop()!;
      const unit = unitAt.get(location);
      if (unit === undefined) continue;
      const docs = docsOf.get(location) ?? [];
      const scope =
        importMap.scopes[`${unitsBaseUrl}${location.slice(0, location.lastIndexOf('/') + 1)}`] ?? {};
      for (const edge of unit.imports ?? []) {
        if (typeof edge === 'string') {
          const url = scope[edge];
          if (url !== undefined) reach(locationOf(url));
          continue;
        }
        const named = byHash.get(edge.unit) ?? [];
        const inDocs = named.filter((n) => docs.some((d) => d.items.some((i) => i.location === n)));
        for (const n of inDocs.length > 0 ? inDocs : named) reach(n);
      }
      for (const doc of docs) {
        keysOf.get(doc)?.forEach((key) => reach(key));
        for (const nested of nestedOf.get(doc) ?? []) {
          for (const item of nested.items ?? []) reach(item.location);
        }
      }
    }
    return [...reached].sort().map((location) => ({ location }));
  }
}
