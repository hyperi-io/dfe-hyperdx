// Alerting is the engine's, so no dashboard written in DFE mode carries a tile alert.
//
// This is a NEW file - it does not modify any upstream HyperDX files.

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Take `config.alert` off every tile of the dashboard, in place. */
export function deleteTileAlerts(dashboard: unknown): void {
  if (!isRecord(dashboard) || !Array.isArray(dashboard.tiles)) {
    return;
  }
  const tiles: unknown[] = dashboard.tiles;
  for (const tile of tiles) {
    if (isRecord(tile) && isRecord(tile.config)) {
      delete tile.config.alert;
    }
  }
}
