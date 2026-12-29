/**
 * DFE: coercion for native ClickHouse `JSON` sub-columns.
 *
 * A sub-path of a native `JSON` column has type `Dynamic`, and ClickHouse
 * refuses `Dynamic` almost everywhere a chart or filter needs it:
 *
 *   avg(Body.latency_ms)          -> code 43, illegal type Dynamic
 *   ... GROUP BY Body.user.name   -> code 44, not allowed in GROUP BY keys
 *   ... ORDER BY Body.latency_ms  -> code 44, not allowed in ORDER BY keys
 *   Body.user.name IN ('alice')   -> code 43, illegal type Dynamic
 *   Body['user']                  -> code 43, arrayElement on a JSON column
 *
 * So a sub-path has to carry an explicit coercion before it is used as a value.
 *
 * WHY `toString()` AND NOT THE `.:String` TYPED SUB-COLUMN, which is what
 * ClickHouse's own error text suggests and what upstream issue #2549 proposes:
 * a JSON path may hold a DIFFERENT concrete type in every row, and `.:String`
 * is null for every row that is not stored as `String`. Measured against
 * 26.3.17.56:
 *
 *   {"port":"8080"}  dynamicType String  .:String -> '8080'  toString -> '8080'
 *   {"port":8080}    dynamicType Int64   .:String ->  NULL   toString -> '8080'
 *
 * so `port = 8080` matches one row of two. The same trap skews aggregates:
 * `avg(latency.:Float64)` returned 26.375 against a true 19.917, silently
 * dropping the row stored as `Int64`. A wrong number on a chart is worse than
 * an error, because nobody investigates it.
 */
import { chunk } from 'lodash';
import SqlString from 'sqlstring';

import { convertCHDataTypeToJSType, JSDataType } from '@/clickhouse';
import { findJsonExpressions } from '@/core/utils';
import { dfeCheckFilterLength, type SettingReader } from '@/dfe/longSearch';
import { dfeNextTurn } from '@/dfe/nextTurn';

/** `toString(...)`, the coercion every text-shaped use needs. */
const STRING_COERCION = 'toString';

/**
 * Numeric coercion. Goes via `toString` rather than a `.:Float64` sub-column
 * for the reason in the file header -- a path stored as `Int64` in some rows
 * and `Float64` in others must contribute every row, not just the matching
 * ones. `OrNull` keeps a non-numeric row out of the aggregate instead of
 * failing the query.
 */
const NUMBER_COERCION = 'toFloat64OrNull';

/**
 * Quote one path segment for ClickHouse. ClickHouse reads `\` as an escape
 * inside a backtick identifier, so a backslash is doubled first and a backtick
 * after it. Escaping only the backtick lets a key ending in `\` close the
 * identifier early and carry SQL into the query.
 *
 * Mirrors `quoteJsonPathSegment` in core/metadata.ts, which is not exported.
 * The two are held to the same output by dfe/__tests__/jsonPath.int.test.ts.
 */
export function quoteJsonSegment(segment: string): string {
  const bare = stripBackticks(segment);
  return `\`${bare.replace(/\\/g, '\\\\').replace(/`/g, '``')}\``;
}

/**
 * Exact inverse of `quoteJsonSegment`.
 *
 * Being an exact inverse is the whole point. Upstream PR #2551 shipped an
 * unescape that stripped backticks without undoubling them, so quoting a
 * segment containing a backtick and then unquoting it did not reach a fixed
 * point -- and the search page's canonicalise-on-load effect then rewrote an
 * ever-growing filter on every render until React threw "Maximum update depth
 * exceeded". The round trip is asserted in the tests.
 */
export function unquoteJsonSegment(segment: string): string {
  return stripBackticks(segment).replace(/\\(.)|``/gs, (_, escaped) =>
    escaped === undefined ? '`' : escaped,
  );
}

function stripBackticks(segment: string): string {
  return segment.startsWith('`') && segment.endsWith('`') && segment.length >= 2
    ? segment.slice(1, -1)
    : segment;
}

/** `Body` + ['user','name'] -> ``Body.`user`.`name` `` (no coercion). */
export function renderJsonPath(column: string, path: string[]): string {
  const root = /^[A-Za-z_][A-Za-z0-9_]*$/.test(column)
    ? column
    : quoteJsonSegment(column);
  if (path.length === 0) return root;
  return `${root}.${path.map(quoteJsonSegment).join('.')}`;
}

/** The text-shaped expression: ``toString(Body.`user`.`name`)``. */
export function renderJsonStringExpression(
  column: string,
  path: string[],
): string {
  return `${STRING_COERCION}(${renderJsonPath(column, path)})`;
}

/** The numeric expression, for aggregates and range comparisons. */
export function renderJsonNumberExpression(
  column: string,
  path: string[],
): string {
  return `${NUMBER_COERCION}(${renderJsonStringExpression(column, path)})`;
}

/**
 * Split a rendered or raw dot-path into its segments, respecting backticks so
 * a key containing a dot survives. Returns undefined when the expression is not
 * a bare dot-path (a function call, a bracket subscript, a string literal).
 */
export function splitJsonPath(expression: string): string[] | undefined {
  if (expression.includes('(') || expression.includes('[')) return undefined;

  const segments: string[] = [];
  let current = '';
  let inBacktick = false;

  for (let i = 0; i < expression.length; i++) {
    // charAt rather than [i] throughout: the index is a loop counter, and the
    // bracket form trips security/detect-object-injection on every read.
    const c = expression.charAt(i);
    if (c === '\\' && inBacktick) {
      // ClickHouse's escape: the next character never ends the identifier.
      current += c + expression.charAt(i + 1);
      i++;
    } else if (c === '`') {
      // A doubled backtick is an escaped one, not a delimiter.
      if (inBacktick && expression.charAt(i + 1) === '`') {
        current += '``';
        i++;
        continue;
      }
      inBacktick = !inBacktick;
      current += c;
    } else if (c === '.' && !inBacktick) {
      segments.push(current);
      current = '';
    } else {
      current += c;
    }
  }
  if (inBacktick) return undefined; // unterminated -- not ours to touch
  segments.push(current);

  return segments.some(s => s.length === 0) ? undefined : segments;
}

/**
 * The root column of a native-JSON dot path, when that root is one of
 * `jsonColumns`. Undefined for anything else -- a plain column, a Map subscript,
 * a function call.
 *
 * `parseKeyPath` in core/metadata.ts splits BRACKET form only, so a JSON dot
 * path reaches the facet dispatch as one opaque segment and matches no column
 * name. This is what lets that dispatch recognise it as a sub-path.
 */
export function dfeJsonPathRoot(
  keyExpression: string,
  jsonColumns: Iterable<string>,
): string | undefined {
  const segments = splitJsonPath(keyExpression);
  if (!segments || segments.length < 2) return undefined;

  const root = unquoteJsonSegment(segments[0]);
  return new Set(jsonColumns).has(root) ? root : undefined;
}

/**
 * Rewrite every native-JSON sub-path in a SQL fragment so it carries a
 * `toString()` coercion, or the numeric one where it is compared with a number
 * or is the operand of upstream's numeric guard.
 *
 * This is the single seam. It is called at query RENDER time rather than when
 * a filter key is built, so one call covers search, charts, dashboards and
 * alerts -- they all render through `renderWhereExpressionStr`.
 *
 * Only paths whose ROOT is a known native `JSON` column are touched, so
 * `table.column` references and Map access are left exactly as they were.
 *
 * Idempotent: an expression already inside a `toString(...)` is skipped, so
 * rendering twice is the same as rendering once.
 */
export function coerceJsonPathsInSql(
  sql: string,
  jsonColumns: Iterable<string>,
): string {
  const roots = new Set(jsonColumns);
  if (roots.size === 0 || !sql) return sql;

  const found = findJsonExpressions(sql);
  if (found.length === 0) return sql;

  const literalSpans = quotedSpans(sql);

  // Apply right-to-left so earlier indices stay valid as the string grows.
  let out = sql;
  for (const { expr: rawExpr, index } of [...found].sort(
    (a, b) => b.index - a.index,
  )) {
    // A path ending in a type specifier comes back with the ENCLOSING call's
    // closing paren attached. Consuming it unbalances the aggregate around it,
    // which is a syntax error that fails the whole batch.
    const expr = rawExpr.replace(/\)+$/, '');

    const segments = splitJsonPath(expr);
    if (!segments || segments.length < 2) continue;
    if (!segments.every(isLegalSegment)) continue;

    const root = unquoteJsonSegment(segments[0]);
    if (!roots.has(root)) continue;
    if (isQuoted(literalSpans, index)) continue;

    const path = stripTypeSuffix(segments.slice(1));
    if (path.length === 0) continue;

    // A typed sub-column still has to go inside an existing coercion, because
    // the wrapper does not stop `.:String` reading NULL for a differently-typed
    // row. Only the suffix is dropped there -- re-wrapping would just nest.
    const inCoercion = isAlreadyCoerced(sql, index, expr);
    const hadTypeSuffix = path.length !== segments.length - 1;
    if (inCoercion && !hadTypeSuffix) continue;

    const unquoted = path.map(unquoteJsonSegment);
    const coerced = inCoercion
      ? renderJsonPath(root, unquoted)
      : isNumericOperand(sql, index, expr)
        ? renderJsonNumberExpression(root, unquoted)
        : renderJsonStringExpression(root, unquoted);
    out = out.slice(0, index) + coerced + out.slice(index + expr.length);
  }

  return out;
}

/**
 * True when a segment is a name we can safely re-quote as a JSON key.
 *
 * `findJsonExpressions` ends a token only on whitespace, a paren, a brace, a
 * bracket, a comma or an arithmetic operator, so `=`, `!`, `<`, `>`, `%` and a
 * `::` cast all arrive glued to the last segment. Re-quoting one of those
 * produces a lookup for a key no row has, and `Body.status=200` collapses a
 * whole predicate into a single string. Declining is always safe: the
 * expression is left exactly as the user wrote it.
 */
function isLegalSegment(segment: string): boolean {
  if (segment.startsWith('`')) return segment.endsWith('`');
  // A leading colon is the typed sub-column marker, stripped further down.
  return /^:?[A-Za-z_$][A-Za-z0-9_$]*$/.test(segment);
}

/**
 * Half-open [start, end) spans of every single-quoted literal and SQL comment.
 *
 * Upstream's own literal skip in `findJsonExpressions` never advances, so a
 * dot-path written inside a search term is reported as if it were code. Upstream
 * survives that because it puts the same bytes back; we substitute different
 * ones, which silently rewrites what the analyst typed.
 */
function quotedSpans(sql: string): [number, number][] {
  const spans: [number, number][] = [];

  for (let i = 0; i < sql.length; i++) {
    // charAt rather than [i] throughout: the index is a loop counter, and the
    // bracket form trips security/detect-object-injection on every read.
    const c = sql.charAt(i);

    if (c === '-' && sql.charAt(i + 1) === '-') {
      const end = sql.indexOf('\n', i);
      spans.push([i, end === -1 ? sql.length : end]);
      i = end === -1 ? sql.length : end;
      continue;
    }

    if (c === '/' && sql.charAt(i + 1) === '*') {
      const end = sql.indexOf('*/', i + 2);
      spans.push([i, end === -1 ? sql.length : end + 2]);
      i = end === -1 ? sql.length : end + 1;
      continue;
    }

    // A quoted name can hold an apostrophe that opens no literal.
    if (c === '`' || c === '"') {
      const end = sql.indexOf(c, i + 1);
      if (end !== -1) i = end;
      continue;
    }

    if (c !== "'") continue;

    const start = i;
    i++;
    while (i < sql.length) {
      if (sql.charAt(i) === '\\') {
        i += 2;
        continue;
      }
      if (sql.charAt(i) === "'") {
        // A doubled quote is an escaped one, not the end of the literal.
        if (sql.charAt(i + 1) === "'") {
          i += 2;
          continue;
        }
        break;
      }
      i++;
    }
    spans.push([start, Math.min(i + 1, sql.length)]);
  }

  return spans;
}

/**
 * Whether `index` falls inside one of `quotedSpans`, which are in order and do
 * not overlap.
 *
 * A binary search, because a pasted list has thousands of terms and literals.
 */
function isQuoted(spans: [number, number][], index: number): boolean {
  let low = 0;
  let high = spans.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    const [, to] = spans.at(mid) ?? [0, 0];
    if (to <= index) low = mid + 1;
    else high = mid;
  }
  const [from] = spans.at(low) ?? [Infinity];
  return from <= index;
}

/**
 * Drop a trailing typed sub-column marker (`.:String`) from a path.
 *
 * It is a TYPE, not a path segment, so quoting it as one looks up a JSON key
 * literally named `:String` and reads empty for every row. Dropping it also
 * upgrades the expression to `toString()`, which is what a mixed-type path
 * needs -- see the file header.
 */
function stripTypeSuffix(path: string[]): string[] {
  const last = path[path.length - 1];
  return last?.startsWith(':') ? path.slice(0, -1) : path;
}

// Holds the type list of upstream's numeric guard, which names the path as well.
const CONTEXT_CHARS = 1024;

/** The SQL just before the path `expr` at `index`. */
const textBefore = (sql: string, index: number, expr: string) =>
  sql.slice(Math.max(0, index - CONTEXT_CHARS - expr.length), index);

/**
 * True when the expression at `index` is the sole argument of a coercion we
 * (or upstream's Lucene serializer) already emitted. Cheap textual check --
 * it only has to recognise our own output, not parse SQL.
 */
function isAlreadyCoerced(sql: string, index: number, expr: string): boolean {
  const before = textBefore(sql, index, expr);
  return /(?:toString|dynamicType|getSubcolumn)\($/.test(before);
}

// A comparison operator and a number literal, on either side of the path.
/* eslint-disable security/detect-unsafe-regex -- no quantified group repeats, so matching is linear */
const NUMBER_AFTER =
  /^\s*(?:[!<>=]=|<>|[<>=])\s*-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?(?![\w.])/;
const NUMBER_BEFORE =
  /(?<![\w.])-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\s*(?:[!<>=]=|<>|[<>=])\s*$/;
const BETWEEN_NUMBERS =
  /^\s+(?:NOT\s+)?BETWEEN\s+-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\s+AND\s+-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?(?![\w.])/i;
const LIKE_AFTER = /^\s+(?:NOT\s+)?I?LIKE\b/i;
/* eslint-enable security/detect-unsafe-regex */

const NUMBER_TYPE = /^\s*'(?:U?Int|B?Float)\d+'\s*$/;

/**
 * True when the path at `index` needs the numeric coercion: it is compared
 * with, or bounded BETWEEN, number literals, or it is the operand of the
 * numeric guard upstream's Lucene serializer emits for `>`, `>=`, `<`, `<=`
 * and ranges (`dynamicType(P) in (...) and P`). A guard that lets in any type
 * but a number leaves P as text. ClickHouse refuses a `String`
 * against a number with NO_COMMON_TYPE, and a quoted number compares as text,
 * so `> '100'` matches 50. `IN` is left alone: ClickHouse converts the set to
 * the `String` side.
 */
function isNumericOperand(sql: string, index: number, expr: string): boolean {
  const before = textBefore(sql, index, expr);
  const after = sql.slice(index + expr.length);
  const guard = /dynamicType\(([^()]*)\) in \(([^()]*)\) and $/i.exec(before);
  // No `?.`: the minified app build emitted it as an undefined helper call.
  return (
    (guard !== null &&
      guard[1] === expr &&
      guard[2].split(',').every(type => NUMBER_TYPE.test(type)) &&
      !LIKE_AFTER.test(after)) ||
    NUMBER_AFTER.test(after) ||
    BETWEEN_NUMBERS.test(after) ||
    NUMBER_BEFORE.test(before)
  );
}

/**
 * The range operand for a Lucene field. Upstream's `range()` reads `column`,
 * which is empty for a native-JSON sub-path, leaving `( BETWEEN 100 AND 500)`
 * with no left-hand side. Its `>`/`<` operators read the numeric expression
 * instead, and so does this.
 */
export function dfeRangeField<
  T extends { column?: string; columnJSON?: { number: string } },
>(field: T): T {
  return field.columnJSON
    ? { ...field, column: field.columnJSON.number }
    : field;
}

type TableRef = {
  databaseName: string;
  tableName: string;
  connectionId: string;
};

/** Structural shape of the metadata reader, so any reader with `getColumns` will do. */
type ColumnReader = {
  getColumns(args: {
    databaseName: string;
    tableName: string;
    connectionId: string;
  }): Promise<{ name: string; type: string }[]>;
};

/**
 * The same coercion, applied to a chart config's `orderBy` before it renders.
 *
 * `renderOrderBy` is synchronous and reaches `renderSortSpecificationList`
 * directly, so the seam cannot sit inside it. Sorting by a JSON sub-path is
 * ClickHouse code 44 -- not allowed in ORDER BY keys -- which is one of the
 * cases this whole module exists to fix.
 *
 * Returns the config unchanged when there is nothing to do, so the call site
 * stays a single expression.
 */
export async function dfeCoerceOrderBy<
  T extends {
    orderBy?: unknown;
    from?: { databaseName: string; tableName: string };
    connection?: string;
  },
>(chartConfig: T, metadata: ColumnReader): Promise<T> {
  const { orderBy, from, connection } = chartConfig;
  if (!from || !connection) return chartConfig;

  const coerce = (expression: string) =>
    dfeCoerceJsonPaths(expression, {
      metadata,
      databaseName: from.databaseName,
      tableName: from.tableName,
      connectionId: connection,
    });

  if (typeof orderBy === 'string') {
    return { ...chartConfig, orderBy: await coerce(orderBy) };
  }

  if (Array.isArray(orderBy)) {
    return {
      ...chartConfig,
      orderBy: await Promise.all(
        orderBy.map(async spec =>
          spec && typeof spec.valueExpression === 'string'
            ? { ...spec, valueExpression: await coerce(spec.valueExpression) }
            : spec,
        ),
      ),
    };
  }

  return chartConfig;
}

/** Upstream `aggFnExpr`'s cast around every aggregate argument. */
const AGGREGATE_CAST = /toFloat64OrDefault\(toString\(([^()]*)\)\)/g;

/**
 * Swap `aggFnExpr`'s `toFloat64OrDefault` for `toFloat64OrNull` where the
 * argument is a native-JSON sub-path, called from `renderSelectList` before
 * the select is assembled.
 *
 * `OrDefault` counts every String, Array, Bool and missing row of a JSON path
 * as 0, which drags avg and min down: 7.75 against a true 23.25 on six mixed
 * rows. `OrNull` drops those rows, and every aggregate skips a NULL. Other
 * columns keep upstream's cast.
 */
export async function dfeJsonAggregates(
  sql: string,
  chartConfig: {
    from?: { databaseName: string; tableName: string };
    connection?: string;
    sqlParser?: object;
  },
  metadata: ColumnReader,
): Promise<string> {
  // `renderSelectList` parses the aggregate next.
  await dfeNextTurn(chartConfig.sqlParser ?? chartConfig);
  const { from, connection } = chartConfig;
  if (!from || !connection || !sql.includes('toFloat64OrDefault(toString('))
    return sql;

  const jsonColumns = await readJsonColumns(metadata, {
    databaseName: from.databaseName,
    tableName: from.tableName,
    connectionId: connection,
  });
  if (!jsonColumns?.length) return sql;

  return sql.replace(AGGREGATE_CAST, (cast, arg: string) =>
    dfeJsonPathRoot(arg, jsonColumns)
      ? `${NUMBER_COERCION}(${STRING_COERCION}(${arg}))`
      : cast,
  );
}

const ruleReaders = new WeakSet<ColumnReader>();

/**
 * Render SQL for a rule: what is rendered with this `metadata` defines no alias.
 *
 * The statement a hunt puts round a rule's condition names its own values.
 */
export function dfeRenderForRule<T extends ColumnReader>(metadata: T): T {
  ruleReaders.add(metadata);
  return metadata;
}

/**
 * Coerce every native-JSON sub-path in a rendered SQL fragment.
 *
 * The seam, called from two places every query already passes through:
 * `renderWhereExpressionStr` for filters (search, charts, dashboards, alerts)
 * and `renderSelectList`'s raw-string branch for GROUP BY keys. Failure to read
 * the schema leaves the fragment untouched rather than blocking the query.
 *
 * Aggregate arguments arrive already inside `aggFnExpr`'s
 * `toFloat64OrDefault(toString(expr))`, which `isAlreadyCoerced` leaves alone.
 * `dfeJsonAggregates` handles them.
 */
export async function dfeCoerceJsonPaths(
  condition: string,
  {
    metadata,
    databaseName,
    tableName,
    connectionId,
  }: {
    metadata: ColumnReader;
    databaseName: string;
    tableName: string;
    connectionId: string;
  },
): Promise<string> {
  if (!condition || !databaseName || !tableName) return condition;

  const jsonColumns = await readJsonColumns(metadata, {
    databaseName,
    tableName,
    connectionId,
  });
  return jsonColumns
    ? coerceWholeJsonSearch(
        coerceJsonPathsInSql(condition, jsonColumns),
        jsonColumns,
        ruleReaders.has(metadata) ? writtenOutSearchText : sharedSearchText,
      )
    : condition;
}

/**
 * The text a plain-word search reads from a whole JSON column.
 *
 * `toString()` gives JSON text, which escapes `"`, `\` and `/` and writes a
 * newline or tab as two characters, so a term would miss the value it names.
 * `char(1)` holds each escaped backslash while the other escapes come off, and a
 * control escape becomes a space so the words either side of it stay apart.
 */
function renderSearchText(column: string): string {
  const held = String.raw`replaceAll(toString(${column}), '\\\\', char(1))`;
  const spaced = String.raw`replaceRegexpAll(${held}, '\\\\([bfnrt]|u00[0-9a-fA-F][0-9a-fA-F])', ' ')`;
  const bare = String.raw`replaceRegexpAll(${spaced}, '\\\\(["/])', '\\1')`;
  return String.raw`replaceAll(${bare}, char(1), '\\')`;
}

// An ASCII character other than a letter or digit ends a word, which is where
// `hasToken` splits.
const WORD_EDGE = '[^0-9a-z[:^ascii:]]';
const WORD_START = `(^|${WORD_EDGE})`;
const WORD_END = `($|${WORD_EDGE})`;

const escapeRegex = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const SQL_ESCAPES = new Map([
  ['0', '\0'],
  ['b', '\b'],
  ['n', '\n'],
  ['r', '\r'],
  ['t', '\t'],
  ['Z', '\x1a'],
]);

/** The text a quoted SQL literal holds, the inverse of `SqlString.escape`. */
function unquoteLiteral(literal: string): string {
  return literal
    .slice(1, -1)
    .replace(/\\(.)/gs, (_, char: string) => SQL_ESCAPES.get(char) ?? char);
}

const unescapeLike = (pattern: string) => pattern.replace(/\\(.)/gs, '$1');

/**
 * A `word*` or `*word` LIKE as a regex over words, or undefined for any other.
 *
 * On a whole column those two anchor to the start and end of the JSON text,
 * which begins `{` and ends `}`, so they would never match.
 */
function wordAnchorRegex(literal: string): string | undefined {
  const parts = /^(%?)((?:\\.|[^\\%_])+)(%?)$/s.exec(unquoteLiteral(literal));
  if (!parts) return undefined;
  const [, leading = '', body = '', trailing = ''] = parts;
  if (leading === trailing) return undefined;

  const term = escapeRegex(unescapeLike(body));
  return leading ? `${term}${WORD_END}` : `${WORD_START}${term}`;
}

/** The term a `%term%` LIKE asks for, or undefined where it holds another wildcard. */
function containedTerm(literal: string): string | undefined {
  const pattern = unquoteLiteral(literal);
  const term = unescapeLike(pattern.slice(1, -1));
  return pattern === `%${term.replace(/[\\%_]/g, '\\$&')}%` ? term : undefined;
}

type SearchTextWriter = (sql: string) => (column: string) => string;

const writtenOutSearchText: SearchTextWriter = () => column =>
  `lower(${renderSearchText(column)})`;

/**
 * The lowered search text of a column, written out once and then read by alias.
 *
 * Repeated per term it is about 1 KB an IP address, so a pasted indicator list
 * passes ClickHouse's `max_query_size`. A second fragment of the same query
 * defines the same alias over the same text, which ClickHouse allows.
 */
const sharedSearchText: SearchTextWriter = sql => {
  const writeOut = writtenOutSearchText(sql);
  // An alias defined in a subquery is not visible outside it.
  const literalSpans = quotedSpans(sql);
  const hasSubquery = [...sql.matchAll(/\bSELECT\b/gi)].some(
    ({ index }) => !isQuoted(literalSpans, index),
  );
  if (hasSubquery) return writeOut;
  const reads = [...sql.matchAll(LOWERED_COLUMN)].map(([, column]) => column);
  const defined = new Set<string>();
  return column => {
    const text = writeOut(column);
    if (reads.indexOf(column) === reads.lastIndexOf(column)) return text;
    const alias = quoteJsonSegment(`dfe_text_${stripBackticks(column)}`);
    if (defined.has(column)) return alias;
    defined.add(column);
    return `(${text} AS ${alias})`;
  };
};

// `lower(column)` and the LIKE that may follow it, where the argument is one
// bare or backticked name and nothing else.
const LOWERED_COLUMN =
  // eslint-disable-next-line security/detect-unsafe-regex -- the alternatives share no first character, so matching is linear
  /\blower\(\s*(`[^`]+`|[A-Za-z_]\w*)\s*\)(?:\s+(NOT\s+)?LIKE\s+lower\(('(?:[^'\\]|\\.)*')\))?/g;

// A plain term as upstream's serializer brackets it: a `hasToken` for each word,
// then a LIKE over the whole term when it holds a separator.
const PLAIN_TERM =
  // eslint-disable-next-line security/detect-unsafe-regex -- each repeat starts with ` AND hasToken`, so matching is linear
  /\((hasToken\(lower\((`[^`]+`|[A-Za-z_]\w*)\), lower\('(?:[^'\\]|\\.)*'\)\)(?: AND hasToken\(lower\(\2\), lower\('(?:[^'\\]|\\.)*'\)\))*)(?: AND \(lower\(\2\) LIKE lower\(('(?:[^'\\]|\\.)*')\)\))?\)/gs;
const TOKEN_LITERAL = /, lower\(('(?:[^'\\]|\\.)*')\)\)/gs;

// RE2 drops to a matcher many times slower when a list outgrows the memory it
// keeps for its states, which 2,000 unrelated addresses do.
const MAX_TERMS_PER_REGEX = 1000;

type PlainTerm = {
  from: number;
  to: number;
  column: string;
  text: string;
  oneWord: boolean;
};

/** Every plain term `sql` searches a native JSON column for, in order. */
function plainTerms(sql: string, columns: Set<string>): PlainTerm[] {
  const literalSpans = quotedSpans(sql);
  return [...sql.matchAll(PLAIN_TERM)].flatMap(found => {
    const [group, tokens = '', column = '', like] = found;
    if (!columns.has(stripBackticks(column))) return [];
    if (isQuoted(literalSpans, found.index)) return [];

    const words = [...tokens.matchAll(TOKEN_LITERAL)].map(([, literal = '']) =>
      unquoteLiteral(literal),
    );
    const text = like === undefined ? words[0] : containedTerm(like);
    if (text === undefined) return [];
    // SQL written by hand can take the same form and ask for other words.
    const spelled = text.split(/[^0-9A-Za-z\u0080-\uffff]+/).filter(Boolean);
    if (spelled.join(' ') !== words.join(' ')) return [];

    return [
      {
        from: found.index,
        to: found.index + group.length,
        column,
        text,
        oneWord: like === undefined,
      },
    ];
  });
}

/**
 * The terms grouped into runs one regex can stand for.
 *
 * The serializer writes `A AND B OR C` with no brackets, so a term beside an
 * AND or a NOT stays out of the run next to it.
 */
function orRuns(sql: string, terms: PlainTerm[]): PlainTerm[][] {
  const opensHere = (term: PlainTerm) =>
    /(?:^|\(| OR )$/.test(sql.slice(Math.max(0, term.from - 4), term.from));
  const closesHere = (term: PlainTerm) =>
    /^(?:$|\)| OR )/.test(sql.slice(term.to, term.to + 4));

  const runs: PlainTerm[][] = [];
  let last: PlainTerm | undefined;
  for (const term of terms) {
    const joins =
      last !== undefined &&
      last.column === term.column &&
      sql.slice(last.to, term.from) === ' OR ' &&
      opensHere(last) &&
      closesHere(term);
    if (joins) runs.at(-1)?.push(term);
    else runs.push([term]);
    last = term;
  }
  return runs;
}

/**
 * The patterns that between them match any of `terms`, each as a whole value.
 *
 * An end on punctuation takes no word edge. Terms that need the same edges share
 * one pair in a pattern of their own, because a list where each term carries its
 * edges, or that mixes the kinds, outgrows RE2's memory much sooner.
 */
function wholeTermRegexes(terms: string[]): string[] {
  const isWordCharacter = (char = '') => /[0-9A-Za-z\u0080-\uffff]/.test(char);
  const patterns = (start: boolean, end: boolean) =>
    chunk(
      terms.filter(
        term =>
          isWordCharacter(term.at(0)) === start &&
          isWordCharacter(term.at(-1)) === end,
      ),
      MAX_TERMS_PER_REGEX,
    ).map(
      part =>
        `${start ? WORD_START : ''}(${part.map(escapeRegex).join('|')})${end ? WORD_END : ''}`,
    );
  return [
    ...patterns(true, true),
    ...patterns(true, false),
    ...patterns(false, true),
    ...patterns(false, false),
  ];
}

/**
 * Search a native JSON column for plain terms as whole values, a list in one
 * regex.
 *
 * Upstream asks for each word of a term and for the term anywhere in the text.
 * Nothing ties the two together, so `198.51.100.10` matches an event holding
 * `198.51.100.105` and a separate `10`. ClickHouse also walks a filter once per
 * skip index, so a long list on a table with many of them outlasts the query.
 */
function matchWholeTerms(sql: string, columns: Set<string>): string {
  let out = '';
  let copied = 0;
  for (const run of orRuns(sql, plainTerms(sql, columns))) {
    const [first] = run;
    const last = run.at(-1);
    if (!first || !last) continue;
    // `hasToken` already matches one word whole.
    if (run.length === 1 && first.oneWord) continue;

    // RE2 merges neighbours that start the same, so a sorted list needs fewer states.
    const texts = [...new Set(run.map(term => term.text))].sort();
    const matches = wholeTermRegexes(texts).map(
      pattern =>
        `match(lower(${first.column}), lower(${SqlString.escape(pattern)}))`,
    );
    out += sql.slice(copied, first.from) + `(${matches.join(' OR ')})`;
    copied = last.to;
  }
  return out + sql.slice(copied);
}

/**
 * `matchWholeTerms` for a filter fresh from the Lucene serializer.
 *
 * `fastifySQL` parses the whole filter next, at about 1 ms a term, and a long
 * list overflows its stack. Folded first, the list reaches it as a few calls.
 */
export async function dfeFoldTerms(
  condition: string,
  {
    metadata,
    ...table
  }: {
    metadata: ColumnReader & SettingReader;
  } & TableRef,
): Promise<string> {
  const jsonColumns = await readJsonColumns(metadata, table);
  const folded = jsonColumns?.length
    ? matchWholeTerms(condition, new Set(jsonColumns))
    : condition;
  await dfeCheckFilterLength(folded.length, metadata, table.connectionId);
  return folded;
}

/**
 * Give an unfielded Lucene term text to read on a native `JSON` column.
 *
 * Every such term renders as `lower(column)`, with `hasToken` or `LIKE`, and
 * `lower` refuses `JSON` with code 43. Only a whole column is rewritten: a
 * sub-path, a `String` column and text inside a literal are left alone.
 */
export function coerceWholeJsonSearch(
  condition: string,
  jsonColumns: Iterable<string>,
  textWriter = sharedSearchText,
): string {
  const columns = new Set(jsonColumns);
  const sql = matchWholeTerms(condition, columns);
  const literalSpans = quotedSpans(sql);
  const searchText = textWriter(sql);

  return sql.replace(
    LOWERED_COLUMN,
    (
      match: string,
      column: string,
      negated: string | undefined,
      literal: string | undefined,
      index: number,
    ) => {
      if (!columns.has(stripBackticks(column))) return match;
      if (isQuoted(literalSpans, index)) return match;

      const text = searchText(column);
      if (literal === undefined) return text;

      const regex = wordAnchorRegex(literal);
      const not = negated ? 'NOT ' : '';
      return regex === undefined
        ? `${text} ${not}LIKE lower(${literal})`
        : `${not}match(${text}, lower(${SqlString.escape(regex)}))`;
    },
  );
}

/** The table's native `JSON` column names, or undefined when unreadable. */
async function readJsonColumns(
  metadata: ColumnReader,
  table: TableRef,
): Promise<string[] | undefined> {
  if (!table.databaseName || !table.tableName) return undefined;
  try {
    const columns = await metadata.getColumns(table);
    return columns
      .filter(c => convertCHDataTypeToJSType(c.type) === JSDataType.JSON)
      .map(c => c.name);
  } catch {
    return undefined;
  }
}
