/**
 * DFE: a Lucene search that holds a long pasted list.
 *
 * The generated parser calls itself once for each value, so a list of 4,000 to
 * 7,500 values, depending on the values, overflows the stack.
 */
import lucene from '@hyperdx/lucene';

const VALUES_PER_PARSE = 500;

// A group shorter than this holds too few values to overflow.
const LONG_GROUP_CHARS = 4000;

// Long groups are read on their own this many brackets deep.
const MAX_LEVEL = 5;

// An escaped character, white space, a word, a quote or a bracket. No two can
// start on the same character, so a search is read once however it is written.
const PARTS = /\\.?|\s+|[^\s"\\()]+|["()]/gs;

const OR = /^(?:OR|\|\|)$/;
const OPERATOR = /^(?:OR|AND|NOT|\|\||&&)$/;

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
function parseInPieces(query: string, level = 0): lucene.AST {
  const parts = [...query.matchAll(PARTS)];
  const bodies: string[] = [];
  const trees: lucene.AST[] = [];
  let values: string[] = [];
  let value = '';
  let copied = 0;
  let depth = 0;
  let opened = 0;
  let quoted = false;

  const parseValues = () => {
    const tree = lucene.parse(values.join(' OR '));
    if (bodies.length > 0) fillGroups(tree, bodies, level);
    trees.push(tree);
    values = [];
  };

  // An OR beside another operator is left for the parser, which has its own
  // reading of the pair.
  const splitsAt = (i: number) => {
    const [before, gap, after, next] = [-2, -1, 1, 2].map(
      step => parts[i + step]?.[0] ?? '',
    );
    return (
      /^\s/.test(gap) &&
      /^\s/.test(after) &&
      before !== '' &&
      !OPERATOR.test(before) &&
      // `field: OR` looks for the word OR.
      !before.endsWith(':') &&
      next !== '' &&
      next !== ')' &&
      !next.startsWith('NOT') &&
      !OPERATOR.test(next)
    );
  };

  parts.forEach(({ 0: part, index }, i) => {
    if (part === '"') quoted = !quoted;
    else if (quoted) return;
    else if (part === '(') {
      if (depth === 0) opened = index + 1;
      depth++;
    } else if (part === ')') {
      depth--;
      if (
        depth === 0 &&
        level < MAX_LEVEL &&
        index - opened > LONG_GROUP_CHARS &&
        // An operator right before the bracket is a value to the parser.
        !OPERATOR.test(parts[i - 1]?.[0] ?? '')
      ) {
        value += `${query.slice(copied, opened)}HDX_GROUP_${bodies.length}`;
        bodies.push(query.slice(opened, index));
        copied = index;
      }
    } else if (depth === 0 && OR.test(part) && splitsAt(i)) {
      values.push(value + query.slice(copied, parts[i - 1]?.index));
      value = '';
      copied = parts[i + 2]?.index ?? query.length;
      if (values.length === VALUES_PER_PARSE) parseValues();
    }
  });
  if (depth !== 0 || quoted) return lucene.parse(query);
  values.push(value + query.slice(copied));
  parseValues();
  return joinWithOr(trees);
}

/** Put each long group's own tree where its placeholder was parsed. */
function fillGroups(tree: lucene.AST, bodies: string[], level: number): void {
  const waiting: unknown[] = [tree];
  while (waiting.length > 0) {
    const node = waiting.pop();
    if (!isGroup(node)) continue;
    const held =
      node.parenthesized && 'term' in node.left
        ? /^HDX_GROUP_(\d+)$/.exec(node.left.term)
        : null;
    const body = held ? bodies.at(Number(held[1])) : undefined;
    if (body !== undefined) Object.assign(node, parseInPieces(body, level + 1));
    else waiting.push(node.left, 'right' in node ? node.right : undefined);
  }
}

const read = (query: string) =>
  query.length < LONG_GROUP_CHARS ? lucene.parse(query) : parseInPieces(query);

/** The parser's error for `text`, if it can't read it. */
function errorIn(text: string): unknown {
  try {
    read(text);
    return undefined;
  } catch (error) {
    return error;
  }
}

/**
 * Throw the parser's own error for a search that holds a group it can't read.
 *
 * Each group is read once, from the inside out, with `(x)` standing for a group
 * already read, so a malformed search is reported quickly.
 */
function checkGroups(query: string): void {
  // The text of each open group so far, outermost first.
  const open = [''];
  let quoted = false;

  // The parser reports the first mistake, which can be in front of the group
  // that failed, so each outer group is read as if that group were good.
  const fail = () => {
    open.forEach((text, i) => {
      const rest = i === open.length - 1 ? '' : i === 0 ? 'x)' : 'x))';
      const error = errorIn(text + rest);
      if (error) throw error;
    });
  };

  for (const [part] of query.matchAll(PARTS)) {
    const last = open.length - 1;
    open[last] += part;
    if (part === '"') quoted = !quoted;
    else if (quoted) continue;
    else if (part === '(') open.push('(');
    else if (part === ')') {
      if (last === 0 || errorIn(open[last] ?? '')) return fail();
      open.pop();
      open[last - 1] += 'x)';
    }
  }
  if (open.length > 1 || errorIn(open[0] ?? '')) fail();
}

/** `lucene.parse`, with each value's place in the query. */
export function dfeParseLuceneAsWritten(query: string): lucene.AST {
  if (query.includes('(')) checkGroups(query);
  return lucene.parse(query);
}

/** `lucene.parse`, for a list of any length joined by OR. */
export function dfeParseLucene(query: string): lucene.AST {
  try {
    if (query.includes('(')) checkGroups(query);
    return read(query);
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
