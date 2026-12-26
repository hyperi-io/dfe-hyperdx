/** DFE: how much text one chart may hold when a server renders it. */
import { isBrowser } from '@/core/utils';
import { dfeExpandTogether } from '@/dfe/expansionLimit';
import {
  dfeHasTooManyMacros,
  MAX_TEMPLATE_CHARS,
  TooManyMacrosError,
} from '@/dfe/macroLimit';
import type { RawSqlChartConfig } from '@/types';
import {
  type BuilderVariableFields,
  getVariableReferences,
  mapBuilderVariableTemplates,
  substituteChartConfigVariables,
  substituteVariables,
  VARIABLE_MACRO_NAMES,
  type VariableContext,
} from '@/variables';

/** The searches and filters of one chart together, and any one expression. */
export const MAX_CHART_TEXT_CHARS = 16 * 1024;

// Values past this are not written in, as the result could never fit.
const MAX_VALUE_CHARS = 1024 * 1024;
/** The quotes and the separator around one value. */
const VALUE_QUOTES = 6;

type Variables = VariableContext['variables'];
type Filters = RawSqlChartConfig['filters'];

export class ChartTextTooLongError extends Error {
  constructor(what: string, limit = MAX_CHART_TEXT_CHARS) {
    super(
      `${what} too long. A chart may have ${limit.toLocaleString('en')} characters at most.`,
    );
    this.name = 'ChartTextTooLongError';
  }
}

const sum = (sizes: number[]) => sizes.reduce((total, size) => total + size, 0);

function checkValues(templates: string[], variables: Variables = []): void {
  if (isBrowser || variables.length === 0) return;
  const skip = { onMalformed: 'skip' } as const;
  for (const text of templates) {
    if (dfeHasTooManyMacros(text, VARIABLE_MACRO_NAMES, skip))
      throw new TooManyMacrosError(text);
  }
  const sizes = new Map(
    variables.map(({ name, values }) => [
      name,
      sum(values.map(value => value.length + VALUE_QUOTES)),
    ]),
  );
  const references = templates.flatMap(text => getVariableReferences(text));
  if (sum(references.map(({ name }) => sizes.get(name) ?? 0)) > MAX_VALUE_CHARS)
    throw new ChartTextTooLongError('The variable values in this chart are');
}

function checkWhere(texts: string[], limit?: number): void {
  if (isBrowser) return;
  if (sum(texts.map(text => text.length)) > (limit ?? MAX_CHART_TEXT_CHARS))
    throw new ChartTextTooLongError(
      'The searches and filters in this chart are together',
      limit,
    );
}

const filterTexts = (filters: Filters = []) =>
  filters.map(filter =>
    filter.type === 'sql_ast' ? filter.left + filter.right : filter.condition,
  );

type Search = { text?: string; language?: string; metricType?: string };

/**
 * The text of each search, once for all that `dfe/renderOnce.ts` renders as
 * one. Each metric type has a table of its own.
 */
const searchTexts = (searches: Search[]) => [
  ...new Map(
    searches.map(({ text = '', language, metricType }) => [
      JSON.stringify([text, language, metricType]),
      text,
    ]),
  ).values(),
];

/** Every expression in a chart that a variable can be written into. */
function expressionsOf(config: BuilderVariableFields): string[] {
  const texts: string[] = [];
  mapBuilderVariableTemplates(config, text => {
    texts.push(text);
    return text;
  });
  return texts;
}

/** `substituteChartConfigVariables`, which throws for a chart past its limit. */
export function dfeSubstituteChartConfigVariables<
  T extends BuilderVariableFields & {
    variables?: Variables;
    filters?: Filters;
  },
>(config: T, maxWhereChars?: number): T {
  if (isBrowser) return substituteChartConfigVariables(config);
  checkValues(expressionsOf(config), config.variables);

  const filled = dfeExpandTogether(() =>
    substituteChartConfigVariables(config),
  );
  const { select, where, whereLanguage, filters = [] } = filled;
  const items = typeof select === 'string' ? [] : select;
  // The search and the filters are rendered for each table the chart reads.
  const metricTypes = new Set(
    items.length ? items.map(item => item.metricType) : [undefined],
  );
  const searches: Search[] = [
    ...[...metricTypes].flatMap(metricType => [
      { text: where, language: whereLanguage, metricType },
      ...filters.flatMap(filter =>
        filter.type === 'sql_ast'
          ? []
          : { text: filter.condition, language: filter.type, metricType },
      ),
    ]),
    ...items.flatMap(item => [
      {
        text: item.aggCondition,
        language: item.aggConditionLanguage,
        metricType: item.metricType,
      },
      {
        text:
          item.valueExpressionLanguage === 'lucene' ? item.valueExpression : '',
        language: 'lucene',
        metricType: item.metricType,
      },
    ]),
  ];
  const picked = filters.filter(filter => filter.type === 'sql_ast');
  checkWhere([...searchTexts(searches), ...filterTexts(picked)], maxWhereChars);
  const others = [
    ...expressionsOf({ ...filled, where: undefined }),
    ...items.map(({ metricName }) => metricName ?? ''),
  ];
  if (others.some(text => text.length > MAX_CHART_TEXT_CHARS))
    throw new ChartTextTooLongError('An expression in this chart is');
  return filled;
}

/** Throws for a raw SQL chart past its limit, before anything reads its SQL. */
export function dfeCheckRawSqlChart<
  T extends Pick<RawSqlChartConfig, 'sqlTemplate' | 'filters' | 'variables'>,
>(config: T): T {
  if (!isBrowser && config.sqlTemplate.length > MAX_TEMPLATE_CHARS)
    throw new ChartTextTooLongError('The SQL is', MAX_TEMPLATE_CHARS);
  checkValues([config.sqlTemplate], config.variables);
  checkWhere(filterTexts(config.filters));
  return config;
}

/** `substituteVariables`, for a search rendered outside a chart. */
export function dfeSubstituteSearchVariables(
  search: string,
  context: VariableContext,
): string {
  checkValues([search], context.variables);
  const filled = dfeExpandTogether(() => substituteVariables(search, context));
  checkWhere([filled]);
  return filled;
}
