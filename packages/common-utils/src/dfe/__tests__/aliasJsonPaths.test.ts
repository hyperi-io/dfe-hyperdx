import { chSqlToAliasMap } from '@/clickhouse';

describe('chSqlToAliasMap with several JSON paths in one alias', () => {
  // Eleven paths make tokens _1 and _10, where one is the start of the other.
  it.each([1, 2, 11])('restores all %i of them', count => {
    const paths = Array.from({ length: count }, (_, i) => `_json.field${i}`);
    const expression = `concat(${paths.join(', ')})`;

    expect(
      chSqlToAliasMap({
        sql: `SELECT ${expression} AS body FROM dfe.detection`,
        params: {},
      }),
    ).toEqual({ body: expression });
  });
});
