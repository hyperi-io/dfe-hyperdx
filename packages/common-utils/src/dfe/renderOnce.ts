/** DFE: renders a search once in a chart, however many series share it. */
import type { BoundedSqlParser } from '@/dfe/boundedSqlParser';
import { dfeNextTurn } from '@/dfe/nextTurn';

type Rendered = Map<string, Promise<string>>;

// A render has one parser. Its CTEs are too long to be part of a key.
const renders = new WeakMap<BoundedSqlParser, Map<unknown, Rendered>>();

/**
 * `render(args)`, or its answer from earlier in the same chart for the same
 * arguments. `dfe/chartText.ts` counts a shared search once because of it.
 */
export function dfeRenderOnce<
  T extends { metadata: unknown; sqlParser?: BoundedSqlParser; with?: unknown },
>(render: (args: T) => Promise<string>, args: T): Promise<string> {
  const { metadata: _, sqlParser, with: ctes, ...settings } = args;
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
  return answer;
}
