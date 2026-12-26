import {
  contentForTeam,
  contentHash,
  packObjectProblem,
} from '@/dfe/controllers/pack-content';

const REFS = {
  sources: [{ id: '507f1f77bcf86cd799439011', name: 'oven-temps' }],
  connection: '507f1f77bcf86cd799439012',
};

const tile = {
  id: 'one',
  x: 0,
  y: 0,
  w: 12,
  h: 6,
  config: {
    configType: 'sql',
    displayType: 'table',
    source: 'oven-temps',
    sqlTemplate: 'SELECT 1',
  },
};

const dashboard = (spec: Record<string, unknown> = {}) => ({
  kind: 'dashboard' as const,
  spec: { name: 'ovens', tiles: [tile], ...spec },
});

const search = (spec: Record<string, unknown> = {}) => ({
  kind: 'search' as const,
  spec: {
    name: 'cold',
    select: '',
    source: 'oven-temps',
    where: 'cold',
    whereLanguage: 'lucene',
    ...spec,
  },
});

describe('contentForTeam', () => {
  test('names become the team’s ids, and a tile’s alert is dropped', () => {
    const alerting = {
      ...tile,
      config: { ...tile.config, alert: { threshold: 1 } },
    };

    const content = contentForTeam(dashboard({ tiles: [alerting] }), REFS);

    expect(content.tiles).toEqual([
      {
        ...tile,
        config: {
          ...tile.config,
          source: REFS.sources[0].id,
          connection: REFS.connection,
        },
      },
    ]);
    expect(contentForTeam(search(), REFS).source).toBe(REFS.sources[0].id);
  });

  test.each([
    ['a dashboard', dashboard()],
    ['a search', search()],
  ])('%s reading a source the team lacks is refused', (_, object) => {
    expect(() => contentForTeam(object, { ...REFS, sources: [] })).toThrow(
      'the team does not hold',
    );
  });
});

describe('packObjectProblem', () => {
  test.each([
    ['a good dashboard', dashboard(), null],
    ['a good search', search(), null],
    ['no tiles', dashboard({ tiles: undefined }), 'tiles: Required'],
    [
      'an unknown query language',
      search({ whereLanguage: 'cobol' }),
      'whereLanguage: Invalid enum value',
    ],
    ['a blank name', search({ name: ' ' }), 'name: String must contain'],
  ])('%s', (_, object, problem) => {
    const found = packObjectProblem(object);

    expect(found === null ? null : found.slice(0, problem?.length)).toBe(
      problem,
    );
  });
});

describe('contentHash', () => {
  const base = { name: 'ovens', tiles: [{ id: 'one', w: 6 }], tags: [] };

  test.each([
    ['the order of keys', { ...base, tiles: [{ w: 6, id: 'one' }] }, true],
    ['an empty field', { ...base, savedQuery: null, filters: [] }, true],
    ['a field no user sets', { ...base, _id: 'x', updatedAt: 1 }, true],
    ['a renamed dashboard', { ...base, name: 'our ovens' }, false],
    ['a tag', { ...base, tags: ['mine'] }, false],
    ['a resized tile', { ...base, tiles: [{ id: 'one', w: 8 }] }, false],
    ['a deleted tile', { ...base, tiles: [] }, false],
  ])('%s', (_, content, same) => {
    expect(
      contentHash('dashboard', content) === contentHash('dashboard', base),
    ).toBe(same);
  });
});
