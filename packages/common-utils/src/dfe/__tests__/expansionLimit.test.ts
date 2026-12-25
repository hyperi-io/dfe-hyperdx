import { dfeSubstituteChartConfigVariables } from '@/dfe/chartText';
import { MAX_EXPANDED_CHARS as MAX } from '@/dfe/expansionLimit';
import {
  MACRO_SUGGESTIONS,
  replaceMacros,
  substitutePromqlChartConfigTemplates,
} from '@/macros';
import { substituteVariables } from '@/variables';

const text = (length: number) => 'x'.repeat(length);
const variables = (length: number) => [
  { name: 'v', values: [text(length)], expression: 'a' },
];
const TIME_FILTER_CHARS = replaceMacros({
  sqlTemplate: '$__timeFilter(a)',
}).length;

describe('the text a template expands to', () => {
  it.each<[string, (chars: number) => string]>([
    [
      'a macro in a raw SQL chart',
      chars =>
        replaceMacros({
          sqlTemplate: `$__timeFilter(${text((chars - TIME_FILTER_CHARS) / 2 + 1)})`,
        }),
    ],
    [
      'the filters in a raw SQL chart',
      chars =>
        replaceMacros(
          { sqlTemplate: '$__filters AND $__filters' },
          text(chars / 2),
        ),
    ],
    [
      'a variable in a raw SQL chart',
      chars =>
        replaceMacros({
          sqlTemplate: '$v $v',
          variables: variables(chars / 2 - 2),
        }),
    ],
    [
      'a variable in a chart or a rule',
      chars =>
        substituteVariables('a = $v OR b = $v', {
          variables: variables(chars / 2 - 2),
          inputLanguage: 'sql',
        }),
    ],
    [
      'a variable in PromQL',
      chars =>
        String(
          substitutePromqlChartConfigTemplates({
            promqlExpression: '$v + $v',
            variables: variables(chars / 2),
            dateRange: [new Date(0), new Date(1)],
          }).promqlExpression,
        ),
    ],
  ])('may reach the limit but not pass it: %s', (_name, expand) => {
    expect(expand(MAX).length).toBeGreaterThanOrEqual(MAX - 1);
    expect(() => expand(MAX + 2)).toThrow(
      'This query is too large once its macros and variables are expanded. They may write 1,048,576 characters at most.',
    );
  });

  it('is counted before the next level is written', () => {
    const nested = (depth: number) =>
      `${'$__timeFilter('.repeat(depth)}${text(40_000)}${')'.repeat(depth)}`;
    expect(replaceMacros({ sqlTemplate: nested(3) }).length).toBeLessThan(MAX);
    expect(() => replaceMacros({ sqlTemplate: nested(5) })).toThrow(
      'This query is too large',
    );
  });

  it('is counted for a field written with each value', () => {
    const search = (fieldChars: number) =>
      substituteVariables(`${text(fieldChars)}:"$v"`, {
        variables: [{ name: 'v', values: Array(100).fill('1') }],
        inputLanguage: 'lucene',
      });
    expect(search(10_000).length).toBeLessThan(MAX);
    expect(() => search(10_500)).toThrow('This query is too large');
  });

  it('has one limit for all the text of a chart', () => {
    const chart = (series: number) =>
      dfeSubstituteChartConfigVariables({
        select: Array.from({ length: series }, () => ({
          aggFn: 'count' as const,
          valueExpression: '',
          aggCondition: `${text(5000)}:"$v"`,
          aggConditionLanguage: 'lucene' as const,
        })),
        variables: [{ name: 'v', values: Array(100).fill('1') }],
      });
    expect(() => chart(2)).toThrow('The searches and filters in this chart');
    expect(() => chart(3)).toThrow('This query is too large');
  });

  it('holds each argument of a macro twice at most', () => {
    for (const { name, minArgs } of MACRO_SUGGESTIONS) {
      if (minArgs === 0) continue;
      const args = Array.from({ length: minArgs }, (_, i) => `arg${i}`);
      const sql = replaceMacros({ sqlTemplate: `$__${name}(${args.join()})` });
      for (const arg of args) {
        expect(sql.split(arg).length - 1).toBeLessThanOrEqual(2);
      }
    }
  });
});
