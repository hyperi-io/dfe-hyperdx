// A pack's dashboard or saved search, resolved for one team.
//
// This is a NEW file - it does not modify any upstream HyperDX files.

import {
  validateDashboardFilterModes,
  validateDashboardFilterOptionUniqueness,
  validateDashboardFilterVariableNames,
  validateDashboardVariableReferences,
} from '@hyperdx/common-utils/dist/dashboardValidation';
import { isAdhocFilter } from '@hyperdx/common-utils/dist/filters';
import { displayTypeRequiresSource } from '@hyperdx/common-utils/dist/guards';
import { parseVariableReference } from '@hyperdx/common-utils/dist/referenceVariables';
import {
  addDuplicateTileIdIssues,
  DashboardFilter,
  DashboardWithoutId,
  DashboardWithoutIdSchema,
  resolveChartPaletteToken,
  SavedSearchSchema,
  SourceKind,
  walkRawDashboardTileColors,
} from '@hyperdx/common-utils/dist/types';
import { createHash } from 'crypto';
import { cloneDeep, isString, pick } from 'lodash';
import { z } from 'zod/v3';

import type { PackObjectKind, PackObjectSpec } from '@/dfe/models/dfe-pack';
import {
  getChangedFilterSourceRefs,
  getFilterSourceRefError,
} from '@/utils/filterSources';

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

interface NamedId {
  id: string;
  name: string;
}

/** What a team resolves a pack's references with. */
export interface TeamRefs {
  sources: (NamedId & { kind: SourceKind; connection: string })[];
  // The pack's own first, as a dashboard links to the copy that came with it.
  dashboards: NamedId[];
  connection: string;
}

/** A reference the team can't satisfy, which it may by the next push. */
export class UnresolvedRefError extends Error {}

// The console's grid.
const GRID_COLUMNS = 24;

const overlaps = (a: number, aSize: number, b: number, bSize: number) =>
  a < b + bSize && b < a + aSize;

/**
 * Refuse a tile the console would move. It closes gaps and parts overlaps when a
 * dashboard is opened, and saves the result, which would count as a user's edit.
 */
function addLayoutIssues(
  { tiles, containers = [] }: Pick<DashboardWithoutId, 'tiles' | 'containers'>,
  ctx: z.RefinementCtx,
) {
  // Each group is a grid of its own, and each tab where a group has several.
  const placed = tiles.map(tile => {
    const group = containers.find(({ id }) => id === tile.containerId);
    const tab = (group?.tabs?.length ?? 0) >= 2 ? tile.tabId : undefined;
    return { ...tile, grid: JSON.stringify([group?.id, tab]) };
  });
  placed.forEach(({ id, x, y, w, h, grid }, i) => {
    const inColumn = placed.filter(
      (other, j) =>
        j !== i && other.grid === grid && overlaps(x, w, other.x, other.w),
    );
    let problem: string | undefined;
    if (![x, y, w, h].every(Number.isInteger) || Math.min(x, y) < 0) {
      problem = 'is not on a whole row and column';
    } else if (Math.min(w, h) < 1) {
      problem = 'has no size';
    } else if (x + w > GRID_COLUMNS) {
      problem = `runs past column ${GRID_COLUMNS}`;
    } else if (inColumn.some(o => overlaps(y, h, o.y, o.h))) {
      problem = 'overlaps another';
    } else if (y > 0 && !inColumn.some(o => o.y + o.h === y)) {
      problem = 'has a gap above it';
    }
    if (problem) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `tile '${id}' ${problem}, so opening the dashboard would move it`,
        path: ['tiles', i],
      });
    }
  });
}

const dashboardSchema = DashboardWithoutIdSchema.superRefine((data, ctx) => {
  const filters = data.filters ?? [];
  validateDashboardFilterVariableNames(filters, ctx);
  validateDashboardFilterModes(filters, ctx);
  validateDashboardFilterOptionUniqueness(filters, ctx);
  validateDashboardVariableReferences(data.tiles, filters, ctx);
});

// What only the pack can put right, so it is asked once and not per team.
const packDashboardSchema = DashboardWithoutIdSchema.extend({
  tiles: DashboardWithoutIdSchema.shape.tiles.superRefine(
    addDuplicateTileIdIssues,
  ),
}).superRefine(addLayoutIssues);

const searchSchema = SavedSearchSchema.omit({ id: true, alerts: true }).extend({
  name: z.string().trim().min(1),
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

const isVariable = (ref: unknown) =>
  isString(ref) && parseVariableReference(ref) != null;

/**
 * Parse the dashboard with no tile alert, as alerts are the engine's, and with
 * `connection` wherever one is named, as a team holds just the one.
 */
function parseDashboard(
  spec: Record<string, unknown>,
  connection: string,
): DashboardWithoutId {
  // A colour the console has renamed since is read as the console reads it.
  const dashboard = walkRawDashboardTileColors(
    cloneDeep({ tags: [], ...spec }),
    color => resolveChartPaletteToken(color) ?? color,
  );
  if (isRecord(dashboard)) {
    for (const { config } of records(dashboard.tiles)) {
      if (isRecord(config)) {
        delete config.alert;
        const isQuery =
          config.configType === 'sql' || config.configType === 'promql';
        if (isQuery && !isVariable(config.connection)) {
          config.connection = connection;
        }
      }
    }
    for (const filter of records(dashboard.filters)) {
      const named =
        filter.type === 'SQL_QUERY' ||
        (filter.type === 'DATA_SOURCE' && filter.connection !== undefined);
      if (named && !isVariable(filter.connection)) {
        filter.connection = connection;
      }
    }
  }
  return dashboardSchema.parse(dashboard);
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
      packDashboardSchema.parse(parseDashboard(spec, 'any'));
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

/** Whether the dashboard links to another by name, whose id the team supplies. */
export function linksToDashboard(spec: Record<string, unknown>): boolean {
  return records(spec.tiles).some(
    ({ config }) =>
      isRecord(config) &&
      isRecord(config.onClick) &&
      config.onClick.type === 'dashboard' &&
      isRecord(config.onClick.target) &&
      config.onClick.target.mode === 'id',
  );
}

/** The id a name stands for, matched as the console's import matches one. */
function idOf(what: string, ref: string, held: NamedId[]): string {
  const wanted = ref.toLowerCase();
  const found =
    held.find(({ id }) => id === ref) ??
    held.find(({ name }) => name.toLowerCase() === wanted);
  if (!found) {
    throw new UnresolvedRefError(`the team does not hold the ${what} '${ref}'`);
  }
  return found.id;
}

/** Turn each reference the console's export writes by name into the team's id. */
function resolveRefs(dashboard: DashboardWithoutId, refs: TeamRefs) {
  const sourceId = (ref: string) =>
    isVariable(ref) ? ref : idOf('source', ref, refs.sources);

  for (const { config } of dashboard.tiles) {
    if ('source' in config && config.source) {
      // A markdown tile reads none, though an export can name one.
      config.source = displayTypeRequiresSource(config.displayType)
        ? sourceId(config.source)
        : '';
    }
    const { onClick } = config;
    if (
      onClick &&
      onClick.type !== 'external' &&
      onClick.target.mode === 'id'
    ) {
      // The console reads no variable in a link.
      const { target } = onClick;
      target.id =
        onClick.type === 'search'
          ? idOf('source', target.id, refs.sources)
          : idOf('dashboard', target.id, refs.dashboards);
    }
  }
  for (const filter of dashboard.filters ?? []) {
    if ('source' in filter && filter.source) {
      filter.source = sourceId(filter.source);
    }
    if (isAdhocFilter(filter)) {
      filter.sources = filter.sources.map(sourceId);
    }
    if ('appliesToSourceIds' in filter) {
      filter.appliesToSourceIds = filter.appliesToSourceIds?.map(sourceId);
    }
  }
}

/** Refuse a filter on a kind of source it can't read, as the console does on a save. */
function checkFilterSources(
  filters: DashboardFilter[] | undefined,
  { sources }: TeamRefs,
) {
  const problem = getFilterSourceRefError(
    getChangedFilterSourceRefs(filters).filter(({ id }) => !isVariable(id)),
    sources.map(({ id, kind, connection }) => ({ _id: id, kind, connection })),
  );
  if (problem) {
    throw new UnresolvedRefError(problem);
  }
}

/**
 * The object's content on one team, every field present so a write clears what
 * the pack leaves out.
 *
 * Throws UnresolvedRefError when it reads something the team does not hold.
 */
export function contentForTeam(
  { kind, spec }: Pick<PackObjectSpec, 'kind' | 'spec'>,
  refs: TeamRefs,
): Record<string, unknown> {
  if (kind === 'search') {
    const search = parseSearch(spec);
    return {
      ...search,
      whereLanguage: search.whereLanguage ?? null,
      source: idOf('source', search.source, refs.sources),
      orderBy: search.orderBy ?? '',
      filters: search.filters ?? [],
    };
  }
  const dashboard = parseDashboard(spec, refs.connection);
  resolveRefs(dashboard, refs);
  checkFilterSources(dashboard.filters, refs);
  return {
    ...dashboard,
    filters: dashboard.filters ?? [],
    savedQuery: dashboard.savedQuery ?? null,
    savedQueryLanguage: dashboard.savedQueryLanguage ?? null,
    savedFilterValues: dashboard.savedFilterValues ?? [],
    savedDateRange: dashboard.savedDateRange ?? null,
    containers: dashboard.containers ?? [],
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
