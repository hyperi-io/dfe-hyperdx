/** DFE: how much SQL the formulas of one chart may write. */
import { compileFormulaAst, validateFormula } from '@/core/formula';
import type { BoundedSqlParser } from '@/dfe/boundedSqlParser';
import { dfeCheckFilterLength, type SettingReader } from '@/dfe/longSearch';
import { dfeCountWritten } from '@/dfe/renderOnce';
import type { MetricFormula, SelectList } from '@/types';

type Series = Exclude<SelectList, string>;

const NOT_WRITTEN: Series[number] = {
  aggFn: 'count',
  valueExpression: '',
  aggCondition: '',
};

/** The formulas that are valid. The render reports the others itself. */
const parse = (formulas: MetricFormula[], seriesCount: number) =>
  formulas.flatMap(({ alias, expression }) => {
    const parsed = validateFormula(expression, { seriesCount });
    return parsed.ok ? [{ ...parsed, name: alias || expression }] : [];
  });

/**
 * The series that `formulas` can refer to. One that none of them does is
 * written nowhere, so its searches are left out of it and aren't counted.
 */
export function dfeFormulaOperands(
  select: Series,
  formulas: MetricFormula[],
): Series {
  const used = new Set(
    parse(formulas, select.length).flatMap(f => f.referencedIndices),
  );
  return select.map((series, index) =>
    used.has(index) ? series : NOT_WRITTEN,
  );
}

/**
 * Throws, before any formula is written, if ClickHouse would not read the query
 * with the formulas of a chart in it. A formula writes `valueOf` a series each
 * time it refers to it.
 */
export async function dfeCheckFormulas(
  chart: {
    connection: string;
    formulas?: MetricFormula[];
    select: SelectList;
    sqlParser?: BoundedSqlParser;
  },
  valueOf: (index: number) => string,
  metadata: SettingReader,
): Promise<void> {
  const { connection, formulas = [], select, sqlParser } = chart;
  const counted = new Set<number>();
  let chars = 0;
  for (const { ast, name } of parse(formulas, select.length)) {
    const operators = compileFormulaAst(ast, index => {
      // `dfe/renderOnce.ts` has counted the searches of a series once.
      if (counted.has(index)) chars += valueOf(index).length;
      counted.add(index);
      return '';
    });
    chars += operators.length + name.length;
  }

  if (chars === 0) return;

  const written = dfeCountWritten(sqlParser ?? chart, chars);
  await dfeCheckFilterLength(written, metadata, connection, {
    problem: 'The formulas in this chart are too long. They make',
    advice: 'Use fewer formulas, or shorter ones.',
  });
}
