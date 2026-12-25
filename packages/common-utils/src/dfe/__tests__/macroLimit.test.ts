import { dfeHasTooManyMacros } from '@/dfe/macroLimit';
import { hasMacro, isMissingFiltersMacro, replaceMacros } from '@/macros';
import { getVariableReferences } from '@/variables';

const nested = (depth: number) =>
  `${'$__timeInterval('.repeat(depth)}ts${')'.repeat(depth)}`;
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
    expect(dfeHasTooManyMacros(template)).toBe(expected);
  });

  it('is an error for a chart, and no macros to a check of saved SQL', () => {
    const sqlTemplate = `${nested(6)} $v`;
    expect(() => replaceMacros({ sqlTemplate })).toThrow(
      'This has too many macros to expand. The most is 500, and 5 inside each other.',
    );
    expect(getVariableReferences(sqlTemplate)).toEqual([]);
    expect(hasMacro(sqlTemplate, 'timeInterval')).toBe(false);
    expect(isMissingFiltersMacro(sqlTemplate)).toBe(true);
  });

  it('expands up to the limit', () => {
    expect(replaceMacros({ sqlTemplate: nested(1) })).toMatch(
      /^toStartOfInterval\(toDateTime\(ts\)/,
    );
    expect(replaceMacros({ sqlTemplate: list(500) })).not.toContain('$__');
  });
});
