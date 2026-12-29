// The dashboards of the provisioner's directory, resolved for one team.

import type { DashboardWithoutId } from '@hyperdx/common-utils/dist/types';

import { getConnectionsByTeam } from '@/controllers/connection';
import { getSources } from '@/controllers/sources';
import { isDfeEnabled } from '@/dfe/config';
import {
  findId,
  type NamedId,
  replaceRefs,
} from '@/dfe/controllers/dashboard-refs';
import { deleteTileAlerts } from '@/dfe/controllers/tile-alerts';
import { suppressedDashboardNames } from '@/dfe/models/dashboard-tombstone';
import logger from '@/utils/logger';

/**
 * Rewrite a dashboard's source and connection references to ids for one team.
 *
 * A reference that names nothing the team holds passes through unchanged, as
 * upstream writes a file. Set `requireResolvable` to skip the dashboard instead,
 * so a directory provisioned to every team seeds a dashboard only to the teams
 * that hold its sources.
 */
export function resolveDashboardRefs(
  dashboard: DashboardWithoutId,
  sources: NamedId[],
  connections: NamedId[],
  requireResolvable = false,
): DashboardWithoutId | undefined {
  const resolved = structuredClone(dashboard);
  let unresolved: string | undefined;

  replaceRefs(resolved, sources, (kind, ref) => {
    const id = findId(ref, kind === 'source' ? sources : connections);
    if (!id) {
      unresolved ??= `${kind}:${ref}`;
    }
    return id ?? ref;
  });

  if (unresolved) {
    const fields = { name: dashboard.name, unresolved, requireResolvable };
    const message =
      "Dashboard reference did not match any of the team's sources or connections";
    // A required-refs skip is the RBAC fence, repeated every tick for every
    // team the dashboard is not for, so it is not a warning.
    if (requireResolvable) {
      logger.debug(fields, message);
      return undefined;
    }
    logger.warn(fields, message);
  }

  return resolved;
}

/** The dashboards to write on the team, less any it deleted and has not restored. */
export async function dashboardsForTeam(
  teamId: string,
  dashboards: DashboardWithoutId[],
  requireResolvable: boolean,
): Promise<DashboardWithoutId[]> {
  if (dashboards.length === 0) {
    return [];
  }
  const [sources, connections, suppressed] = await Promise.all([
    getSources(teamId),
    getConnectionsByTeam(teamId),
    suppressedDashboardNames(teamId),
  ]);
  const named = (held: { _id: unknown; name: string }[]): NamedId[] =>
    held.map(({ _id, name }) => ({ id: String(_id), name }));

  return dashboards
    .filter(({ name }) => !suppressed.has(name))
    .map(dashboard =>
      resolveDashboardRefs(
        dashboard,
        named(sources),
        named(connections),
        requireResolvable,
      ),
    )
    .filter(dashboard => dashboard !== undefined)
    .map(dashboard => {
      if (isDfeEnabled) {
        deleteTileAlerts(dashboard);
      }
      return dashboard;
    });
}
