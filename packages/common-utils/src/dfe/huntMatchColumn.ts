// A rule that fills its per-run cap leaves one summary row: nil matched_uuid, counts in _json.
export const NIL_UUID = '00000000-0000-0000-0000-000000000000';
export const HUNT_MATCH_COLUMN =
  `if(matched_uuid = toUUID('${NIL_UUID}'), ` +
  "concat('capped: ', toString(_json.written), ' of ', toString(_json.matched), ' kept'), " +
  'toString(matched_uuid)) AS match';
