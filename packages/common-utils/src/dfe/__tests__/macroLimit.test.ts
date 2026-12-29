import { charsRead } from '@/dfe/__tests__/charsRead.test.helper';
import { dfeCheckRawSqlChart } from '@/dfe/chartText';
import { dfeHasTooManyMacros, MAX_TEMPLATE_CHARS } from '@/dfe/macroLimit';
import { hasMacro, isMissingFiltersMacro, replaceMacros } from '@/macros';
import {
  getVariableReferences,
  hasVariableMacro,
  substituteVariables,
} from '@/variables';

const nested = (depth: number) =>
  `${'$__timeInterval('.repeat(depth)}ts${')'.repeat(depth)}`;
const MACROS = ['timeInterval', 'conditionalAll', 'timeFilter', 'fromTime'];
const list = (count: number) => Array(count).fill('$__timeInterval(ts)').join();

describe('the macros in one template', () => {
  it.each([
    ['none', 'SELECT f(g(h(i(j(k(1))))))', false],
    ['one in another', '$__conditionalAll($__timeFilter(ts), $v)', false],
    ['five deep', nested(5), false],
    ['six deep', nested(6), true],
    ['brackets between them', 'f($__dt(g(h((ts))), g(b)))', false],
    ['500', list(500), false],
    ['501', list(501), true],
    ['501 with no brackets', '$__fromTime '.repeat(501), true],
  ])('%s', (_name, template, expected) => {
    expect(dfeHasTooManyMacros(template, MACROS)).toBe(expected);
  });

  it('is an error for a chart, and no macros to a check of saved SQL', () => {
    const sqlTemplate = nested(6);
    expect(() => replaceMacros({ sqlTemplate })).toThrow(
      'This has too many macros to expand. The most is 500, and 5 inside each other.',
    );
    expect(
      getVariableReferences(
        `${'$__conditionalAll('.repeat(6)}ts${', $v)'.repeat(6)}`,
      ),
    ).toEqual([]);
    expect(hasMacro(sqlTemplate, 'timeInterval')).toBe(false);
    expect(isMissingFiltersMacro(sqlTemplate)).toBe(true);
  });

  it('expands no deeper than the limit, whatever is beside each macro', () => {
    const characters = [...`'"(), a`];
    let beside = [''];
    const deep: number[] = [];
    for (let length = 0; length < 4; length++) {
      beside = beside.flatMap(before => characters.map(c => before + c));
      for (const punctuation of beside) {
        const sqlTemplate = `${`$__timeFilter(${punctuation} `.repeat(9)}ts${')'.repeat(9)}`;
        try {
          deep.push(replaceMacros({ sqlTemplate }).length);
        } catch {
          // Rejected, as SQL that isn't valid may be too.
        }
      }
    }
    // Nine deep is 512 copies and five is 32.
    expect(deep.filter(chars => chars > 32 * 200)).toHaveLength(0);
  });

  it('expands up to the limit', () => {
    expect(replaceMacros({ sqlTemplate: nested(1) })).toMatch(
      /^toStartOfInterval\(toDateTime\(ts\)/,
    );
    expect(replaceMacros({ sqlTemplate: list(500) })).not.toContain('$__');
  });
});

describe('the work of reading one template', () => {
  const variables = [{ name: 'v', values: ['a'] }];
  const readers: [string, (sqlTemplate: string) => unknown][] = [
    [
      'a raw SQL chart',
      sqlTemplate => replaceMacros({ sqlTemplate, variables }),
    ],
    ['a check for one macro', sql => hasMacro(sql, 'timeFilter')],
    ['a check for a variable', hasVariableMacro],
    ['the variables it names', sql => getVariableReferences(sql)],
    [
      'a Lucene search',
      search =>
        substituteVariables(search, { variables, inputLanguage: 'lucene' }),
    ],
  ];

  it.each(readers)('grows with its length: %s', (_name, read) => {
    const CHARS = 100_000;
    const reads: number[] = [];
    for (const start of [
      '$__timeFilter(',
      '$__filter(',
      '$__fromTime ',
      '${',
    ]) {
      for (const beside of ['', '")" ', "'", 'a}', 'a) ']) {
        for (const end of ['', ')'.repeat(490), '}']) {
          const text =
            `${start}${beside}`.repeat(490).padEnd(CHARS, ' x') + end;
          reads.push(charsRead(() => read(text), 100 * CHARS) / CHARS);
        }
      }
    }
    expect(Math.max(...reads)).toBeLessThan(40);
  });

  it('is none for a chart past the longest text', () => {
    const sqlTemplate = '$v '.repeat(MAX_TEMPLATE_CHARS / 3 + 1);
    const check = () => dfeCheckRawSqlChart({ sqlTemplate, variables });
    expect(check).toThrow('The SQL is too long. A chart may have 262,144');
    expect(charsRead(check, 1000)).toBe(0);
    expect(charsRead(() => getVariableReferences(sqlTemplate), 1000)).toBe(0);
    expect(() => replaceMacros({ sqlTemplate })).toThrow('This is too long');
  });

  it('is done for a chart at the longest text', () => {
    const sqlTemplate = '$v'.padEnd(MAX_TEMPLATE_CHARS);
    const config = dfeCheckRawSqlChart({ sqlTemplate, variables });
    expect(replaceMacros(config)).toMatch(/^'a'/);
  });

  it('counts the filters only where the SQL has them', () => {
    const filters = [
      { type: 'sql' as const, condition: 'a = 1'.padEnd(16_385) },
    ];
    const check = (sqlTemplate: string) => () =>
      dfeCheckRawSqlChart({ sqlTemplate, filters });
    expect(check('SELECT 1')).not.toThrow();
    expect(check('SELECT 1 WHERE $__filters')).toThrow('too long');
  });
});
