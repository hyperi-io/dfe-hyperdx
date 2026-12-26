/** DFE: renders a search once in a chart, however many series share it. */
import type { BoundedSqlParser } from '@/dfe/boundedSqlParser';
import { dfeCheckFilterLength, type SettingReader } from '@/dfe/longSearch';
import { dfeNextTurn } from '@/dfe/nextTurn';

type Rendered = Map<string, Promise<string>>;

// A render has one parser. Its CTEs are too long to be part of a key.
const renders = new WeakMap<BoundedSqlParser, Map<unknown, Rendered>>();
const writtenChars = new WeakMap<BoundedSqlParser, number>();

/**
 * `render(args)`, or its answer from earlier in the same chart for the same
 * arguments. `dfe/chartText.ts` counts a shared search once because of it.
 * Each call writes the answer into the SQL, so each counts towards the longest
 * query ClickHouse reads.
 */
export async function dfeRenderOnce<
  T extends {
    metadata: SettingReader;
    connectionId: string;
    sqlParser?: BoundedSqlParser;
    with?: unknown;
  },
>(render: (args: T) => Promise<string>, args: T): Promise<string> {
  const { metadata, sqlParser, with: ctes, ...settings } = args;
  const renderNext = () =>
    dfeNextTurn(sqlParser ?? args).then(() => render(args));
  if (!sqlParser) return renderNext();

  const byCtes = renders.get(sqlParser) ?? new Map<unknown, Rendered>();
  renders.set(sqlParser, byCtes);
  const rendered: Rendered = byCtes.get(ctes) ?? new Map();
  byCtes.set(ctes, rendered);

  const key = JSON.stringify(settings);
  const answer = rendered.get(key) ?? renderNext();
  rendered.set(key, answer);

  const { length } = await answer;
  const chars = (writtenChars.get(sqlParser) ?? 0) + length;
  writtenChars.set(sqlParser, chars);
  await dfeCheckFilterLength(chars, metadata, args.connectionId);
  return answer;
}
