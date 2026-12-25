/** DFE: how much text a request may search or chart with. */
import { type RefinementCtx, z } from 'zod/v3';

/** A search or a filter condition. */
export const MAX_WHERE_CHARS = 8 * 1024;

/** The searches of every series in a request, together. */
export const MAX_REQUEST_WHERE_CHARS = 16 * 1024;

/** A raw SQL query, as for a dashboard's. */
export const MAX_SQL_CHARS = 100_000;

/** An expression in a chart. */
export const MAX_EXPRESSION_CHARS = 10_000;

type Series = { where?: string; field?: string; groupBy?: string[] };

/** Rejects chart series that hold more text than one request may. */
export function limitSeriesText(series: Series[], ctx: RefinementCtx) {
  const tooLong = (path: (string | number)[], max: number) =>
    ctx.addIssue({
      code: z.ZodIssueCode.too_big,
      maximum: max,
      type: 'string',
      inclusive: true,
      path,
    });
  series.forEach(({ where = '', field = '', groupBy = [] }, index) => {
    if (where.length > MAX_WHERE_CHARS) {
      tooLong([index, 'where'], MAX_WHERE_CHARS);
    }
    if (field.length > MAX_EXPRESSION_CHARS) {
      tooLong([index, 'field'], MAX_EXPRESSION_CHARS);
    }
    if (groupBy.join().length > MAX_EXPRESSION_CHARS) {
      tooLong([index, 'groupBy'], MAX_EXPRESSION_CHARS);
    }
  });
  const total = series.reduce((sum, { where = '' }) => sum + where.length, 0);
  if (total > MAX_REQUEST_WHERE_CHARS) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `The where of all series together is over ${MAX_REQUEST_WHERE_CHARS} characters`,
    });
  }
}
