// A pack's dashboard or saved search, resolved for one team.
//
// This is a NEW file - it does not modify any upstream HyperDX files.

import {
  validateDashboardFilterModes,
  validateDashboardFilterOptionUniqueness,
  validateDashboardFilterVariableNames,
  validateDashboardVariableReferences,
} from '@hyperdx/common-utils/dist/dashboardValidation';
import {
  DashboardWithoutId,
  DashboardWithoutIdSchema,
  SavedSearchSchema,
} from '@hyperdx/common-utils/dist/types';
import { createHash } from 'crypto';
import { cloneDeep, pick } from 'lodash';
import { z } from 'zod/v3';

import type { PackObjectKind, PackObjectSpec } from '@/dfe/models/dfe-pack';
import { resolveDashboardRefs } from '@/tasks/provisionDashboards';

// What a user can change on each kind, and so what an edit is judged on.
const DASHBOARD_FIELDS = [
  'name',
  'tiles',
  'tags',
  'filters',
  'savedQuery',
  'savedQueryLanguage',
  'savedFilterValues',
  'savedDateRange',
  'containers',
];
const SEARCH_FIELDS = [
  'name',
  'select',
  'where',
  'whereLanguage',
  'orderBy',
  'source',
  'tags',
  'filters',
];

/** What a team resolves a pack's references with. */
export interface TeamRefs {
  sources: { id: string; name: string }[];
  connection: string;
}

/** A source the team does not hold, which it may by the next push. */
export class UnresolvedRefError extends Error {}

const dashboardSchema = DashboardWithoutIdSchema.superRefine((data, ctx) => {
  const filters = data.filters ?? [];
  validateDashboardFilterVariableNames(filters, ctx);
  validateDashboardFilterModes(filters, ctx);
  validateDashboardFilterOptionUniqueness(filters, ctx);
  validateDashboardVariableReferences(data.tiles, filters, ctx);
});

const searchSchema = SavedSearchSchema.omit({ id: true, alerts: true }).extend({
  name: z.string().trim().min(1),
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

/** Parse the dashboard with each SQL query on `connection` and no tile alert, as alerts are the engine's. */
function parseDashboard(
  spec: Record<string, unknown>,
  connection: string,
): DashboardWithoutId {
  const dashboard = cloneDeep(spec);
  for (const { config } of records(dashboard.tiles)) {
    if (isRecord(config)) {
      delete config.alert;
      if (config.configType === 'sql') {
        config.connection = connection;
      }
    }
  }
  for (const filter of records(dashboard.filters)) {
    if (filter.type === 'SQL_QUERY') {
      filter.connection = connection;
    }
  }
  return dashboardSchema.parse({ tags: [], ...dashboard });
}

function parseSearch(spec: Record<string, unknown>) {
  return searchSchema.parse({ tags: [], ...spec });
}

/** Why the console would refuse the object, or null. */
export function packObjectProblem({
  kind,
  spec,
}: Pick<PackObjectSpec, 'kind' | 'spec'>): string | null {
  try {
    if (kind === 'dashboard') {
      parseDashboard(spec, 'any');
    } else {
      parseSearch(spec);
    }
    return null;
  } catch (err) {
    if (!(err instanceof z.ZodError)) {
      throw err;
    }
    return err.issues
      .slice(0, 5)
      .map(({ path, message }) => `${path.join('.')}: ${message}`)
      .join('; ');
  }
}

/**
 * The object's content on one team, every field present so a write clears what
 * the pack leaves out.
 *
 * Throws UnresolvedRefError when it reads a source the team does not hold.
 */
export function contentForTeam(
  { kind, spec }: Pick<PackObjectSpec, 'kind' | 'spec'>,
  { sources, connection }: TeamRefs,
): Record<string, unknown> {
  if (kind === 'search') {
    const search = parseSearch(spec);
    const wanted = search.source.toLowerCase();
    const source = sources.find(({ name }) => name.toLowerCase() === wanted);
    if (!source) {
      throw new UnresolvedRefError(
        `the team does not hold the source '${search.source}'`,
      );
    }
    return {
      ...search,
      source: source.id,
      orderBy: search.orderBy ?? '',
      filters: search.filters ?? [],
    };
  }
  const resolved = resolveDashboardRefs(
    parseDashboard(spec, connection),
    sources,
    [{ id: connection, name: connection }],
    true,
  );
  if (!resolved) {
    throw new UnresolvedRefError('the team does not hold a source it reads');
  }
  return {
    ...resolved,
    filters: resolved.filters ?? [],
    savedQuery: resolved.savedQuery ?? null,
    savedQueryLanguage: resolved.savedQueryLanguage ?? null,
    savedFilterValues: resolved.savedFilterValues ?? [],
    savedDateRange: resolved.savedDateRange ?? null,
    containers: resolved.containers ?? [],
  };
}

// Sorted keys and nothing empty, since the store and the editor each pad an object with empties.
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.length > 0 ? value.map(item => canonical(item)) : undefined;
  }
  if (!isRecord(value)) {
    return value === '' || value === null ? undefined : value;
  }
  const entries = Object.entries(value)
    .map(([key, child]) => [key, canonical(child)] as const)
    .filter(([, child]) => child !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : 1));
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

/** Hash what a user can change on an object, however the store orders or pads it. */
export function contentHash(
  kind: PackObjectKind,
  content: Record<string, unknown>,
): string {
  const fields = kind === 'dashboard' ? DASHBOARD_FIELDS : SEARCH_FIELDS;
  // Through JSON first, which makes an ObjectId its string.
  const plain: unknown = JSON.parse(JSON.stringify(pick(content, fields)));
  return createHash('sha256')
    .update(JSON.stringify(canonical(plain) ?? null))
    .digest('hex');
}
