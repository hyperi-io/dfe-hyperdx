/**
 * DFE: a Lucene search that holds a long pasted list.
 *
 * The generated parser calls itself once for each value, so a list of 4,000 to
 * 7,500 values, depending on the values, overflows the stack.
 */
import lucene from '@hyperdx/lucene';
import { chunk } from 'lodash';

const VALUES_PER_PARSE = 500;

// A group shorter than this holds too few values to overflow.
const LONG_GROUP_CHARS = 4000;

// An escaped character, a quoted value, a bracket, or an OR with a value on
// each side. An OR beside another operator is left for the parser, which has
// its own reading of the pair.
const PARTS =
  /\\.|"(?:\\.|[^"\\])*"|[()]|(?<!(?:^|\s)(?:OR|AND|NOT|\|\||&&))\s+(?:OR|\|\|)\s+(?!(?:OR|AND|\|\||&&)\s|NOT|\)|$)/gs;

type Group = lucene.BinaryAST | lucene.LeftOnlyAST;

const isGroup = (node: unknown): node is Group =>
  typeof node === 'object' && node !== null && 'left' in node;

/** Join trees with OR, no deeper than it has to be. */
function joinWithOr(trees: lucene.AST[]): lucene.AST {
  const half = Math.ceil(trees.length / 2);
  const [first] = trees;
  if (first !== undefined && trees.length === 1) return first;
  return {
    left: joinWithOr(trees.slice(0, half)),
    operator: 'OR',
    right: joinWithOr(trees.slice(half)),
  } as lucene.AST;
}

/**
 * The tree for `query`, which the serializers write out as they would the
 * parser's own: they add no brackets, so only the order of the values counts.
 */
function parseInPieces(query: string): lucene.AST {
  const bodies: string[] = [];
  const values: string[] = [];
  let value = '';
  let copied = 0;
  let depth = 0;
  let opened = 0;

  for (const { 0: part, index } of query.matchAll(PARTS)) {
    if (part === '(') {
      if (depth === 0) opened = index + 1;
      depth++;
    } else if (part === ')') {
      depth--;
      if (depth < 0) return lucene.parse(query);
      if (depth === 0 && index - opened > LONG_GROUP_CHARS) {
        value += `${query.slice(copied, opened)}HDX_GROUP_${bodies.length}`;
        bodies.push(query.slice(opened, index));
        copied = index;
      }
    } else if (depth === 0 && /^\s/.test(part)) {
      values.push(value + query.slice(copied, index));
      value = '';
      copied = index + part.length;
    }
  }
  if (depth !== 0) return lucene.parse(query);
  values.push(value + query.slice(copied));

  const trees = chunk(values, VALUES_PER_PARSE).map(part =>
    lucene.parse(part.join(' OR ')),
  );
  if (bodies.length > 0) trees.forEach(tree => fillGroups(tree, bodies));
  return joinWithOr(trees);
}

/** Put each long group's own tree where its placeholder was parsed. */
function fillGroups(tree: lucene.AST, bodies: string[]): void {
  const waiting: unknown[] = [tree];
  while (waiting.length > 0) {
    const node = waiting.pop();
    if (!isGroup(node)) continue;
    const held =
      node.parenthesized && 'term' in node.left
        ? /^HDX_GROUP_(\d+)$/.exec(node.left.term)
        : null;
    const body = held ? bodies.at(Number(held[1])) : undefined;
    if (body !== undefined) Object.assign(node, parseInPieces(body));
    else waiting.push(node.left, 'right' in node ? node.right : undefined);
  }
}

/** `lucene.parse`, for a list of any length joined by OR. */
export function dfeParseLucene(query: string): lucene.AST {
  if (query.length < LONG_GROUP_CHARS) return lucene.parse(query);
  try {
    return parseInPieces(query);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    throw new Error(
      'This search has too many values to read. Put OR between the values of a long list, or search for fewer than 3,000 at once.',
    );
  }
}

/** ClickHouse's default `max_query_size`, in bytes. */
const DEFAULT_MAX_QUERY_SIZE = 256 * 1024;

type SettingReader = {
  getSetting(args: {
    settingName: string;
    connectionId: string;
  }): Promise<string | undefined>;
};

/**
 * Refuse a filter ClickHouse would not read, before the rest of the query is
 * built from it, which takes seconds for thousands of terms.
 */
export async function dfeCheckFilterLength(
  sql: string,
  metadata: SettingReader,
  connectionId: string,
): Promise<void> {
  if (sql.length <= DEFAULT_MAX_QUERY_SIZE) return;
  const limit = Number(
    await metadata
      .getSetting({ settingName: 'max_query_size', connectionId })
      .catch(() => undefined),
  );
  // An unreadable setting leaves the answer to ClickHouse.
  if (!(limit > 0) || sql.length <= limit) return;
  throw new Error(
    `This search is too long. It makes a query of ${sql.length.toLocaleString('en')} characters and ClickHouse reads ${limit.toLocaleString('en')} at most (max_query_size). Search for fewer values at once.`,
  );
}
