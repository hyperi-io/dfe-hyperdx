/**
 * DFE: node-sql-parser, which limits the work of the SQL parser by the
 * characters it reads.
 */
import * as SQLParser from 'node-sql-parser';

import { CountedText } from '@/dfe/countedText';

// A long statement takes 15 to 130 reads a character.
const BASE_READS = 250_000;
const READS_PER_CHAR = 150;
// Keeps the parses of one render to about a second.
const MAX_READS = 5_000_000;

export class SqlReadLimitError extends Error {
  constructor() {
    super('This SQL takes too long to parse');
    this.name = 'SqlReadLimitError';
  }
}

type Parsed = ReturnType<SQLParser.Parser['parse']>;

/**
 * Parses as the package's `Parser` does, and throws a `SqlReadLimitError` past
 * the limit. All the parses of one instance share it, and it grows with their
 * text.
 *
 * One text has one answer, so an expression is the same in SELECT and GROUP BY
 * wherever the limit falls between them.
 */
export class BoundedSqlParser extends SQLParser.Parser {
  private chars = 0;
  private reads = 0;
  private readonly answers = new Map<string, Parsed | SqlReadLimitError>();

  constructor(private readonly maxReads = MAX_READS) {
    super();
  }

  parse(sql: string, opt?: SQLParser.Option): Parsed {
    const text = sql.trim();
    const key = JSON.stringify([text, opt]);
    let answer = this.answers.get(key);
    if (!answer) {
      try {
        answer = this.parseWithin(text, opt);
      } catch (e) {
        if (!(e instanceof SqlReadLimitError)) throw e;
        answer = e;
      }
      this.answers.set(key, answer);
    }
    if (answer instanceof SqlReadLimitError) throw answer;
    // A caller edits the tree it is given.
    return structuredClone(answer);
  }

  private parseWithin(text: string, opt?: SQLParser.Option): Parsed {
    this.chars += text.length;
    const limit = Math.min(
      BASE_READS + READS_PER_CHAR * this.chars,
      this.maxReads,
    );
    const counted: unknown = new CountedText(text, () => {
      this.reads += 1;
      if (this.reads > limit) throw new SqlReadLimitError();
    });
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the parser only calls string methods on it
    return super.parse(counted as string, { ...opt, trimQuery: false });
  }
}

// A word, a heredoc, a quoted value or name, a comment, or any other character. One left
// open runs to the end, so the text is read once.
const SQL_PART =
  /\w[\w$]*|\$(\w*)\$.*?(?:\$\1\$|$)|'(?:[^'\\]|\\.)*'?|"(?:[^"\\]|\\.)*"?|`(?:[^`\\]|\\.)*`?|(?:--|#[ !])[^\n]*|\/\*.*?(?:\*\/|$)|./gs;

/**
 * Drop a `;` or a comment off the end of `sql`, as parsing it would. The space
 * after what is left stays, so a caller finds `WHERE ` with nothing behind it.
 */
export function trimSqlEnd(sql: string): string {
  let end = 0;
  for (const { 0: part, index } of sql.matchAll(SQL_PART)) {
    if (!/^(?:--|#[ !]|\/\*|;|\s)/.test(part)) end = index + part.length;
  }
  return sql.slice(0, /\s/.test(sql.charAt(end)) ? end + 1 : end);
}
