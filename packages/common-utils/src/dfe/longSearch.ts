/**
 * DFE: a Lucene search that holds a long pasted list.
 *
 * The generated parser calls itself once for each value, so a list of 4,000 to
 * 7,500 values, depending on the values, overflows the stack.
 */
import lucene from '@hyperdx/lucene';

import { CountedText } from '@/dfe/countedText';
import { MAX_EXPANDED_CHARS } from '@/dfe/expansionLimit';
import { RenderLimitError } from '@/dfe/renderLimit';

const VALUES_PER_PARSE = 500;

// A search the parser can read takes up to about 160 reads a character.
const READS_PER_CHAR = 200;

// A group shorter than this holds too few values to overflow.
const LONG_GROUP_CHARS = 4000;

// Long groups are read on their own this many brackets deep.
const MAX_LEVEL = 5;

// An escaped character, white space, a word, a quote or a bracket. No two can
// start on the same character, so a search is read once however it is written.
// Only the parser's white space counts: a no-break space is part of its word.
const PARTS = /\\.?|[ \t\r\n\f]+|[^ \t\r\n\f"\\()]+|["()]/gs;
const SPACE = /^[ \t\r\n\f]/;

const OR = /^(?:OR|\|\|)$/;
const OPERATOR = /^(?:OR|AND|NOT|\|\||&&)$/;

type Group = lucene.BinaryAST | lucene.LeftOnlyAST;

const isGroup = (node: unknown): node is Group =>
  typeof node === 'object' && node !== null && 'left' in node;

/** `lucene.parse`, with a limit on its work. */
function parse(query: string): lucene.AST {
  let readsLeft = READS_PER_CHAR * (query.length + 10);
  let last = 0;
  const counted: unknown = new CountedText(query, index => {
    last = Math.max(last, index);
    if (readsLeft-- > 0) return;
    const near = query.slice(Math.max(0, last - 20), last + 1);
    throw new Error(`This search is not valid near "${near}".`);
  });
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the parser only calls string methods on it
  return lucene.parse(counted as string);
}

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
 * Each value keeps its offset, `base` being the offset of `query` itself.
 */
function parseInPieces(query: string, base = 0, level = 0): lucene.AST {
  const parts = [...query.matchAll(PARTS)];
  // Each long group by its offset. Its text is blanked to the same length.
  const bodies = new Map<number, string>();
  const trees: lucene.AST[] = [];
  let text = '';
  let start = 0;
  let count = 1;
  let depth = 0;
  let opened = 0;
  let quoted = false;

  const parseTo = (end: number) => {
    text += query.slice(text.length, end);
    const tree = parse(text.slice(start));
    place(tree, bodies, base + start, level);
    trees.push(tree);
  };

  // An OR beside another operator is left for the parser, which has its own
  // reading of the pair.
  const splitsAt = (i: number) => {
    const [before, gap, after, next] = [-2, -1, 1, 2].map(
      step => parts[i + step]?.[0] ?? '',
    );
    return (
      SPACE.test(gap) &&
      SPACE.test(after) &&
      before !== '' &&
      // `field: OR` looks for the word OR.
      !before.endsWith(':') &&
      !OPERATOR.test(before) &&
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
        text += query.slice(text.length, opened);
        text += 'x'.padEnd(index - opened);
        bodies.set(base + opened, query.slice(opened, index));
      }
    } else if (depth === 0 && OR.test(part) && splitsAt(i)) {
      if (count++ < VALUES_PER_PARSE) return;
      parseTo(parts[i - 1]?.index ?? index);
      start = parts[i + 2]?.index ?? query.length;
      count = 1;
    }
  });
  if (depth !== 0 || quoted) return parse(query);
  parseTo(query.length);
  return joinWithOr(trees);
}

/** Move a tree's offsets on by `by`, and put each long group's tree in its place. */
function place(
  tree: lucene.AST,
  bodies: Map<number, string>,
  by: number,
  level: number,
): void {
  const move = (at: lucene.NodeTerm['termLocation'] | null | undefined) => {
    if (!at) return;
    at.start.offset += by;
    at.end.offset += by;
  };
  const waiting: (lucene.AST | lucene.Node | undefined)[] = [tree];
  while (waiting.length > 0) {
    const node = waiting.pop();
    if (!node) continue;
    if ('fieldLocation' in node) move(node.fieldLocation);
    if ('termLocation' in node) move(node.termLocation);
    if (!isGroup(node)) continue;
    const offset =
      node.parenthesized && 'termLocation' in node.left
        ? node.left.termLocation.start.offset + by
        : -1;
    const body = bodies.get(offset);
    if (body === undefined) {
      waiting.push(node.left, 'right' in node ? node.right : undefined);
    } else Object.assign(node, parseInPieces(body, offset, level + 1));
  }
}

/** A search the parser ran out of stack on. */
export class TooManyValuesError extends RenderLimitError {
  constructor() {
    super(
      'This search has too many values to read. Put OR between the values of a long list, or search for fewer than 3,000 at once.',
    );
  }
}

const read = (query: string) =>
  query.length < LONG_GROUP_CHARS ? parse(query) : parseInPieces(query);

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
  // The text in front of each open group, outermost first, and the text of the
  // group being read.
  const outer: string[] = [];
  let text = '';
  let quoted = false;

  // The parser reports the first mistake, which can be in front of the group
  // that failed, so each outer group is read as if that group were good. `own`
  // is the failed group's error, kept because a second read can succeed.
  const fail = (own: unknown) => {
    const closed = outer.map((before, i) => before + (i === 0 ? 'x)' : 'x))'));
    throw closed.map(errorIn).find(Boolean) ?? own;
  };

  for (const [part] of query.matchAll(PARTS)) {
    text += part;
    if (part === '"') quoted = !quoted;
    else if (quoted) continue;
    else if (part === '(') {
      outer.push(text);
      text = '(';
    } else if (part === ')') {
      const error = errorIn(text);
      if (outer.length === 0 || error) return fail(error);
      text = `${outer.pop() ?? ''}x)`;
    }
  }
  const error = errorIn(text);
  if (outer.length > 0 || error) fail(error);
}

/** `lucene.parse`, for a list of any length joined by OR. */
export function dfeParseLucene(query: string): lucene.AST {
  try {
    if (query.includes('(')) checkGroups(query);
    return read(query);
  } catch (error) {
    // Firefox names its own error for a full stack.
    const isFullStack =
      error instanceof RangeError ||
      (error instanceof Error && error.name === 'InternalError');
    throw isFullStack ? new TooManyValuesError() : error;
  }
}

/** ClickHouse's default `max_query_size`, in bytes. */
const DEFAULT_MAX_QUERY_SIZE = 256 * 1024;

export type SettingReader = {
  getSetting(args: {
    settingName: string;
    connectionId: string;
  }): Promise<string | undefined>;
};

const SEARCH_TOO_LONG = {
  problem: 'This search is too long. It makes',
  advice: 'Search for fewer values at once.',
};

/**
 * Refuses text that writes `chars` characters of a query, where ClickHouse would
 * not read that many. The rest of the query is built from it next, which takes
 * seconds for thousands of terms.
 */
export async function dfeCheckFilterLength(
  chars: number,
  metadata: SettingReader,
  connectionId: string,
  { problem, advice } = SEARCH_TOO_LONG,
): Promise<void> {
  if (chars <= DEFAULT_MAX_QUERY_SIZE) return;
  const setting = Number(
    await metadata
      .getSetting({ settingName: 'max_query_size', connectionId })
      .catch(() => undefined),
  );
  // The setting is 0 on a server with no limit, and may be unreadable.
  const isServers = setting > 0;
  const limit = isServers ? setting : MAX_EXPANDED_CHARS;
  if (chars <= limit) return;
  const most = limit.toLocaleString('en');
  throw new RenderLimitError(
    `${problem} a query of ${chars.toLocaleString('en')} characters and ${
      isServers
        ? `ClickHouse reads ${most} at most (max_query_size)`
        : `this console writes ${most} at most`
    }. ${advice}`,
  );
}
