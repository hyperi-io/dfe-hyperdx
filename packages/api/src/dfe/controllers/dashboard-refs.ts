// The sources and connections a pack's or a provisioned dashboard names.

import { displayTypeRequiresSource } from '@hyperdx/common-utils/dist/guards';
import { parseVariableReference } from '@hyperdx/common-utils/dist/referenceVariables';
import type { DashboardWithoutId } from '@hyperdx/common-utils/dist/types';
import { isString } from 'lodash';

export interface NamedId {
  id: string;
  name: string;
}

export const isVariable = (ref: unknown) =>
  isString(ref) && parseVariableReference(ref) != null;

/** The id an id or a name stands for: the exact name first, then any case. */
export function findId(ref: string, held: NamedId[]): string | undefined {
  const wanted = ref.toLowerCase();
  const found =
    held.find(({ id }) => id === ref) ??
    held.find(({ name }) => name === ref) ??
    held.find(({ name }) => name.toLowerCase() === wanted);
  return found?.id;
}

/**
 * Replace, in place, every source and connection named, except a variable.
 * `idFor` answers for one the dashboard needs.
 */
export function replaceRefs(
  { tiles, filters }: Pick<DashboardWithoutId, 'tiles' | 'filters'>,
  sources: NamedId[],
  idFor: (kind: 'source' | 'connection', ref: string) => string,
): void {
  const source = (ref: string) =>
    isVariable(ref) ? ref : idFor('source', ref);
  const connection = (ref: string) =>
    isVariable(ref) ? ref : idFor('connection', ref);

  for (const { config } of tiles) {
    if ('source' in config && config.source) {
      // A markdown tile reads none, though an export can name one.
      config.source = displayTypeRequiresSource(config.displayType)
        ? source(config.source)
        : '';
    }
    if ('connection' in config && config.connection) {
      config.connection = connection(config.connection);
    }
    if ('exemplarTraceSourceId' in config && config.exemplarTraceSourceId) {
      const ref = config.exemplarTraceSourceId;
      const id = isVariable(ref) ? ref : findId(ref, sources);
      if (id) {
        config.exemplarTraceSourceId = id;
      } else {
        // The chart then reads its own source's trace source.
        delete config.exemplarTraceSourceId;
      }
    }
  }
  for (const filter of filters ?? []) {
    if ('source' in filter && filter.source) {
      filter.source = source(filter.source);
    }
    if ('connection' in filter && filter.connection) {
      filter.connection = connection(filter.connection);
    }
    if ('sources' in filter) {
      filter.sources = filter.sources.map(source);
    }
    if ('appliesToSourceIds' in filter) {
      filter.appliesToSourceIds = filter.appliesToSourceIds?.map(source);
    }
  }
}
