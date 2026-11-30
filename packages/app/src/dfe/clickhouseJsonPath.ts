/**
 * DFE: SQL path expressions for NATIVE ClickHouse JSON columns.
 *
 * WHY THIS FILE EXISTS - and why it is not an edit to DBRowJsonViewer:
 *
 * Upstream builds path expressions for String columns holding JSON and for Map
 * sub-values. Both are already `String`, so `JSONExtract*` accepts them. A
 * column of the native ClickHouse `JSON` type is neither:
 *
 *   - `col['k']` on a JSON column is `arrayElement`, which ClickHouse rejects
 *     ("Illegal types of arguments ... for function arrayElement").
 *   - a JSON sub-path yields `Dynamic`, which `JSONExtract*` also rejects
 *     (code 43, "Illegal type ... of argument").
 *
 * So a native JSON root must be coerced with `toString()` BEFORE the extract,
 * not after the sub-path has already been taken.
 *
 * `DBRowJsonViewer` is upstream's most-churned file in this area - 11 commits,
 * with #2561 queued in `upstream/main` right now - and `git rerere` replays a
 * conflict resolution only when the preimage matches EXACTLY. Editing a
 * function BODY there buys a fresh hand-resolve every single sync. So the whole
 * of our logic lives here, and the call sites carry the smallest edit that can
 * express it: one swapped identifier, or a three-line `else if` appended to an
 * existing brace. See docs/fork/what-we-changed.md.
 *
 * DIRECTION OF TRAVEL: upstream #2344 ("don't wrap JSON filters in toString
 * until query rendering") moved deliberately away from build-time wrapping, and
 * #2561 generalised the render-time pass-through guard in
 * `DBSearchPageFilters/utils.ts`. If this coercion can move to that seam after
 * the next sync it should, because it would delete our call-site surface
 * outright. Better still, upstream it - this is a real defect against the JSON
 * type they already support (#969), not a DFE preference.
 */
import { renderJsonStringExpression } from '@hyperdx/common-utils/dist/dfe/jsonPath';

import { mergePath } from '@/utils';

export type JSONExtractFn =
  | 'JSONExtractString'
  | 'JSONExtractFloat'
  | 'JSONExtractBool';

// JSON key names are ingest-controlled, so a key carrying a quote or a backslash
// would otherwise break out of the literal and into the WHERE clause.
const quoteArgs = (path: string[]): string =>
  path
    .map(p => `'${p.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`)
    .join(', ');

/**
 * Path expression for a value inside a native JSON column, outside the
 * parsed-JSON view.
 *
 * Callers gate on upstream's own `isJsonColumn`, so `keyPath[0]` is known to be
 * a native JSON column here. For a bare root this returns exactly what upstream
 * emits (`toString(col)`); only the nested case diverges, because that is the
 * only case upstream gets wrong.
 *
 * The nested case renders the SAME expression the query-render seam emits for a
 * facet, so a filter added from a row and one ticked in the sidebar address the
 * field identically and merge. `JSONExtractString` would not: it returns the
 * empty string for any value that is not a JSON string, so a numeric or boolean
 * field silently matched nothing.
 */
export function dfeJsonColumnPath(
  keyPath: string[],
  arrayIndexes?: ReadonlySet<number>,
): string {
  const root = keyPath[0];
  const nested = keyPath.slice(1);
  if (nested.length === 0) {
    return `toString(${root})`;
  }
  // An array element is a 1-based subscript, which mergePath renders; the
  // render-time expression below would address it as an object key.
  if (keyPath.some((_, i) => arrayIndexes?.has(i))) {
    return `toString(${mergePath(keyPath, [root], [], arrayIndexes)})`;
  }
  return renderJsonStringExpression(root, nested);
}

/**
 * The physical expression to filter a JSON-viewer line on.
 *
 * Covers all three shapes the viewer sees: a value inside parsed JSON from a
 * String column, a native JSON sub-path, and an ordinary column.
 *
 * Only the exclude action calls this. Upstream's include action inlines the same
 * logic in `DBRowJsonViewer`, so the two agree by duplication rather than by
 * construction -- `__tests__/clickhouseJsonPath.test.ts` is what holds them
 * together.
 */
export function dfeFilterFieldPath({
  keyPath,
  fieldPath,
  value,
  isInParsedJson,
  parsedJsonRootPath,
  jsonColumns = [],
  mapColumns = [],
}: {
  keyPath: string[];
  fieldPath: string;
  value: unknown;
  isInParsedJson?: boolean;
  parsedJsonRootPath?: string[];
  jsonColumns?: string[];
  mapColumns?: string[];
}): string {
  const isJsonColumn = keyPath.length > 0 && jsonColumns.includes(keyPath[0]);

  if (isInParsedJson && parsedJsonRootPath) {
    const jsonExtractFn: JSONExtractFn =
      typeof value === 'number'
        ? 'JSONExtractFloat'
        : typeof value === 'boolean'
          ? 'JSONExtractBool'
          : 'JSONExtractString';

    const jsonQuery = dfeJsonExtractQuery(
      keyPath,
      parsedJsonRootPath,
      jsonColumns,
      jsonExtractFn,
      mapColumns,
    );
    if (jsonQuery) {
      return jsonQuery;
    }
    // At the root of the parsed JSON, so treat the whole value as a string.
    return isJsonColumn ? `toString(${fieldPath})` : fieldPath;
  }

  return isJsonColumn ? dfeJsonColumnPath(keyPath) : fieldPath;
}

/**
 * Drop-in for upstream's `buildJSONExtractQuery` with an IDENTICAL signature,
 * so the call sites differ from upstream by one identifier and nothing else.
 *
 * Behaviour is upstream's, except that a native JSON root is coerced with
 * `toString()` before the extract.
 *
 * The base-column computation is duplicated from upstream rather than delegated
 * to it, to avoid an import cycle (`DBRowJsonViewer` imports this module). That
 * duplication is the one real risk here - upstream could change `mergePath`
 * semantics or the emitted shape and we would not notice. So
 * `__tests__/clickhouseJsonPath.test.ts` asserts this function agrees with
 * upstream's, case for case, for every NON-native input. If upstream drifts,
 * that test fails in our own CI rather than the bug reaching a WHERE clause.
 */
export function dfeJsonExtractQuery(
  keyPath: string[],
  parsedJsonRootPath: string[],
  jsonColumns: string[] = [],
  jsonExtractFn: JSONExtractFn = 'JSONExtractString',
  mapColumns: string[] = [],
  arrayIndexes?: ReadonlySet<number>,
): string | null {
  const nestedPath = keyPath.slice(parsedJsonRootPath.length);
  if (nestedPath.length === 0) {
    return null; // No nested path to extract -- same as upstream.
  }

  const baseColumn = mergePath(
    parsedJsonRootPath,
    jsonColumns,
    mapColumns,
    arrayIndexes,
  );
  const isNativeJsonRoot = jsonColumns.includes(parsedJsonRootPath[0]);
  const expr = isNativeJsonRoot ? `toString(${baseColumn})` : baseColumn;

  // JSONExtract* reads an integer argument as a 1-based array index and a
  // string argument as an object key.
  const args = nestedPath
    .map((p, i) =>
      arrayIndexes?.has(parsedJsonRootPath.length + i) && /^\d+$/.test(p)
        ? `${Number(p) + 1}`
        : quoteArgs([p]),
    )
    .join(', ');

  return `${jsonExtractFn}(${expr}, ${args})`;
}
