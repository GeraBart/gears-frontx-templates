import { screenLabelsSchema } from '../../../src/index';
import { gtsPlugin } from '@gears-frontx/gts-plugin';

const screenLabelsType = (screenLabelsSchema.$id ?? '').replace(/^gts:\/\//, '');

/** A label dictionary as a package record lists it: a language and the address its file is served at. */
export interface LabelDictionaryLocation {
  language: string;
  /** Relative to the boot file, or absolute. */
  url: string;
}

interface LabelSource {
  extensions?: Array<{ id: string }>;
  labelDictionaries?: LabelDictionaryLocation[];
}

interface ScreenLabels {
  type: string;
  language: string;
  labels: Array<{ extension: string; label: string }>;
}

export class MenuLabels {
  private sources: readonly LabelSource[] = [];
  private bootFileUrl = '';
  private readonly cache = new Map<string, Promise<ScreenLabels | null | undefined>>();
  private readonly resolved = new Map<string, Map<string, string>>();
  private generation = 0;

  constructor(private typeSystem: Pick<typeof gtsPlugin, 'register'>) {}

  configure(sources: readonly LabelSource[], bootFileUrl: string, typeSystem = this.typeSystem): void {
    this.typeSystem = typeSystem;
    this.sources = sources;
    this.bootFileUrl = bootFileUrl;
    this.cache.clear();
    this.resolved.clear();
    this.generation += 1;
  }

  peek(language: string): Map<string, string> | undefined {
    return this.resolved.get(language);
  }

  async load(language: string): Promise<Map<string, string>> {
    const generation = this.generation;
    let complete = true;
    const dictionaries = this.sources.flatMap((source) => {
      const owned = new Set((source.extensions ?? []).map(({ id }) => id));
      return (Array.isArray(source.labelDictionaries) ? source.labelDictionaries : [])
        .filter((dictionary) => dictionary?.language === language)
        .map(async (dictionary) => {
          const result = await this.fetchOnce(language, dictionary.url);
          if (result === undefined) complete = false;
          return (result?.labels ?? []).filter(({ extension }) => owned.has(extension));
        });
    });
    const results = await Promise.all(dictionaries);
    const labels = new Map(results.flat().map(({ extension, label }) => [extension, label] as const));
    if (complete && generation === this.generation) this.resolved.set(language, labels);
    return labels;
  }

  /** Loads the dictionary served at `address`, resolved against the boot file's address; one load per resolved URL. */
  private fetchOnce(language: string, address: string): Promise<ScreenLabels | null | undefined> {
    // The address is resolved once: its result (or its failure) is the cache
    // key's URL and the address the request goes to.
    let resolved: { url: string } | { error: unknown };
    try {
      resolved = { url: new URL(address, this.bootFileUrl).href };
    } catch (error) {
      resolved = { error };
    }
    const keyUrl = 'url' in resolved ? resolved.url : address;
    const key = JSON.stringify([language, keyUrl]);
    let pending = this.cache.get(key);
    if (!pending) {
      pending = (async () => {
        let retry = false;
        try {
          if ('error' in resolved) throw resolved.error;
          const response = await fetch(resolved.url, { signal: AbortSignal.timeout(10_000) }).catch((error: unknown) => {
            retry = true;
            throw error;
          });
          if (!response.ok) {
            retry = response.status >= 500;
            throw new Error(`${response.status} ${response.statusText}`);
          }
          const dictionary = (await response.json()) as ScreenLabels;
          if (dictionary.type !== screenLabelsType) throw new Error('unexpected dictionary type');
          if (dictionary.language !== language) throw new Error("dictionary language does not match the record's language");
          const clean = {
            type: dictionary.type,
            language: dictionary.language,
            labels: dictionary.labels.map(({ extension, label }) => ({ extension, label })),
          };
          this.typeSystem.register(clean);
          return clean;
        } catch (error) {
          retry ||= ['TimeoutError', 'AbortError'].includes((error as Error | null)?.name ?? '');
          if (retry && this.cache.get(key) === pending) this.cache.delete(key);
          console.warn(`[Menu labels] Ignoring ${keyUrl}:`, error);
          return retry ? undefined : null;
        }
      })();
      this.cache.set(key, pending);
    }
    return pending;
  }
}

export const menuLabels = new MenuLabels(gtsPlugin);
