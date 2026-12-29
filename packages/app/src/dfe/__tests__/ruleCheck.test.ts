import { ChartConfig } from '@hyperdx/common-utils/dist/types';

import {
  errorResponse,
  hasNoFilter,
  parseRefusal,
  parseWarnings,
  refusalCopy,
  RULE_EMPTY_FILTER,
} from '@/dfe/ruleCheck';

describe('parseRefusal', () => {
  it.each([
    [
      'an empty filter with its bounds',
      {
        code: RULE_EMPTY_FILTER,
        detail: 'Rule not saved: ...',
        dropped_bounds: ['_timestamp_load < now()'],
      },
      {
        code: RULE_EMPTY_FILTER,
        detail: 'Rule not saved: ...',
        droppedBounds: ['_timestamp_load < now()'],
      },
    ],
    [
      'another code keeps its detail',
      { code: 'invalid_sql', detail: 'Unknown identifier nosuchcol' },
      {
        code: 'invalid_sql',
        detail: 'Unknown identifier nosuchcol',
        droppedBounds: [],
      },
    ],
    [
      'bounds that are not strings are dropped',
      { code: RULE_EMPTY_FILTER, dropped_bounds: ['a', 7, null] },
      { code: RULE_EMPTY_FILTER, detail: '', droppedBounds: ['a'] },
    ],
  ])('%s', (_name, body, expected) => {
    expect(parseRefusal(body)).toEqual(expected);
  });

  it.each([
    ['no code', { detail: 'x' }],
    ['a list', [{ code: 'x' }]],
    ['null', null],
    ['text', 'Unprocessable'],
  ])('is not a refusal with %s', (_name, body) => {
    expect(parseRefusal(body)).toBeUndefined();
  });
});

describe('hasNoFilter', () => {
  const base = {
    connection: 'c1',
    from: { databaseName: 'dfe', tableName: 'main' },
    select: '_json',
    timestampValueExpression: '',
    where: '',
  };
  const sql = (condition: string) => ({ type: 'sql' as const, condition });

  it.each<[string, ChartConfig, boolean]>([
    ['an empty search bar', base, true],
    ['only spaces', { ...base, where: '  ', filters: [] }, true],
    ['a filter with no condition', { ...base, filters: [sql(' ')] }, true],
    ['a search', { ...base, where: 'error' }, false],
    ['a side-panel filter', { ...base, filters: [sql('a = 1')] }, false],
    [
      'a comparison filter',
      {
        ...base,
        filters: [{ type: 'sql_ast', operator: '=', left: 'a', right: '1' }],
      },
      false,
    ],
    // Raw SQL has no search bar to be empty, so the engine reads it.
    [
      'raw SQL',
      { connection: 'c1', configType: 'sql', sqlTemplate: 'SELECT 1' },
      false,
    ],
  ])('%s', (_name, config, expected) => {
    expect(hasNoFilter(config)).toBe(expected);
  });
});

describe('refusalCopy', () => {
  it('says a time-only search only filters on time and lists the bounds', () => {
    const copy = refusalCopy({
      code: RULE_EMPTY_FILTER,
      detail: '',
      droppedBounds: ['_timestamp_load < now()'],
    });

    expect(copy.summary).toBe('This search only filters on time.');
    expect(copy.explanation).toContain('such as a field match');
    expect(copy.explanation).toContain('The hunt sets its own time window.');
    expect(copy.bounds).toEqual(['_timestamp_load < now()']);
  });

  it('says a search with nothing left has no filter', () => {
    const copy = refusalCopy({
      code: RULE_EMPTY_FILTER,
      detail: '',
      droppedBounds: [],
    });

    expect(copy.summary).toBe('This search has no filter.');
    expect(copy.bounds).toEqual([]);
  });

  it('shows the engine detail for any other code', () => {
    expect(
      refusalCopy({
        code: 'invalid_sql',
        detail: 'Rule not saved: unknown column nosuchcol',
        droppedBounds: [],
      }),
    ).toEqual({
      summary: 'Rule not saved: unknown column nosuchcol',
      explanation: '',
      bounds: [],
    });
  });
});

describe('errorResponse', () => {
  const clone = () => ({ json: () => Promise.resolve({}) });

  it('reads the response of an error that carries one, with no HTTPError class', () => {
    const err = Object.assign(new Error('x'), {
      response: { status: 422, clone },
    });

    expect(errorResponse(err)?.status).toBe(422);
  });

  it.each([
    ['a plain error', new Error('x')],
    ['a string', 'x'],
    ['null', null],
    ['a response with no status', { response: { clone } }],
    ['a response with no clone', { response: { status: 500 } }],
  ])('finds none in %s', (_name, err) => {
    expect(errorResponse(err)).toBeUndefined();
  });
});

describe('parseWarnings', () => {
  it('gives each warning once, in the order first seen', () => {
    expect(parseWarnings({ warnings: ['a', 'b', 'a'] })).toEqual(['a', 'b']);
  });
});
