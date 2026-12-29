import type { ColumnMeta } from '@/clickhouse';
import { ClickhouseClient } from '@/clickhouse/node';
import { getMetadata } from '@/core/metadata';
import {
  coerceJsonPathsInSql,
  coerceWholeJsonSearch,
  dfeCoerceJsonPaths,
  dfeCoerceOrderBy,
  dfeJsonAggregates,
  dfeJsonPathRoot,
  quoteJsonSegment,
  renderJsonNumberExpression,
  renderJsonPath,
  renderJsonStringExpression,
  splitJsonPath,
  unquoteJsonSegment,
} from '@/dfe/jsonPath';
import { CustomSchemaSQLSerializerV2, SearchQueryBuilder } from '@/queryParser';

describe('quoting round-trips', () => {
  // The escape/unescape pair must reach a fixed point. Upstream PR #2551
  // shipped an unescape that stripped backticks without undoubling them, and
  // the search page's canonicalise-on-load effect then rewrote a growing
  // filter every render until React threw "Maximum update depth exceeded".
  const segments = [
    'name',
    'user.name',
    'has`backtick',
    'has``doubled',
    'has\\backslash',
    'ends\\',
    'x\\`) OR 1=1 --',
    "has'quote",
    'has space',
    '1',
    '',
  ];

  it.each(segments)('unquote(quote(%j)) is the identity', segment => {
    expect(unquoteJsonSegment(quoteJsonSegment(segment))).toBe(segment);
  });

  it.each(segments)(
    'quoting %j is idempotent through a round trip',
    segment => {
      const once = quoteJsonSegment(segment);
      expect(quoteJsonSegment(unquoteJsonSegment(once))).toBe(once);
    },
  );

  it('doubles a backtick when quoting', () => {
    expect(quoteJsonSegment('a`b')).toBe('`a``b`');
  });

  // ClickHouse reads `\` as an escape inside backticks, so an undoubled one
  // lets a telemetry key close the identifier and carry SQL with it.
  it.each([
    ['ends\\', '`ends\\\\`'],
    ['x\\`) OR 1=1 --', '`x\\\\``) OR 1=1 --`'],
  ])('doubles a backslash before a backtick in %j', (segment, quoted) => {
    expect(quoteJsonSegment(segment)).toBe(quoted);
  });

  it("reads ClickHouse's backslash-escaped backtick as a backtick", () => {
    expect(unquoteJsonSegment('`a\\`b`')).toBe('a`b');
  });
});

describe('renderJsonPath', () => {
  it('leaves a bare root unquoted and quotes each segment', () => {
    expect(renderJsonPath('Body', ['user', 'name'])).toBe('Body.`user`.`name`');
  });

  it('quotes a root that is not a bare identifier', () => {
    expect(renderJsonPath('JSON-Attributes', ['k'])).toBe(
      '`JSON-Attributes`.`k`',
    );
  });

  it('keeps a dotted key as ONE segment', () => {
    expect(renderJsonPath('ResourceAttributes', ['k8s.namespace.name'])).toBe(
      'ResourceAttributes.`k8s.namespace.name`',
    );
  });

  it('returns the bare root for an empty path', () => {
    expect(renderJsonPath('Body', [])).toBe('Body');
  });
});

describe('coercion expressions', () => {
  // toString(), never the `.:String` typed sub-column: a JSON path may hold a
  // different concrete type per row, and `.:String` is null for every row not
  // stored as String. Verified against ClickHouse 26.3.17.56.
  it('renders the string form with toString', () => {
    expect(renderJsonStringExpression('Body', ['user', 'name'])).toBe(
      'toString(Body.`user`.`name`)',
    );
  });

  it('renders the numeric form via toString, not a typed sub-column', () => {
    expect(renderJsonNumberExpression('Body', ['latency_ms'])).toBe(
      'toFloat64OrNull(toString(Body.`latency_ms`))',
    );
  });

  it('never emits a typed sub-column suffix', () => {
    expect(renderJsonStringExpression('Body', ['port'])).not.toContain('.:');
    expect(renderJsonNumberExpression('Body', ['port'])).not.toContain('.:');
  });
});

describe('splitJsonPath', () => {
  it('splits a plain dotted path', () => {
    expect(splitJsonPath('Body.user.name')).toEqual(['Body', 'user', 'name']);
  });

  it('treats a backticked segment as one, dots included', () => {
    expect(splitJsonPath('Body.`k8s.namespace.name`')).toEqual([
      'Body',
      '`k8s.namespace.name`',
    ]);
  });

  it('rejects a function call', () => {
    expect(splitJsonPath('toString(Body.user)')).toBeUndefined();
  });

  it('rejects bracket access', () => {
    expect(splitJsonPath("LogAttributes['a.b']")).toBeUndefined();
  });

  it('rejects an unterminated backtick', () => {
    expect(splitJsonPath('Body.`unterminated')).toBeUndefined();
  });

  it('reads a backslash-escaped backtick as part of the segment, as ClickHouse does', () => {
    expect(splitJsonPath('Body.`a\\`.b`')).toEqual(['Body', '`a\\`.b`']);
    expect(splitJsonPath('Body.`a\\`')).toBeUndefined();
  });

  it('rejects an empty segment', () => {
    expect(splitJsonPath('Body..name')).toBeUndefined();
  });
});

describe('dfeJsonPathRoot', () => {
  const jsonColumns = ['_json', '_tags'];

  it('names the root of a quoted dot path', () => {
    expect(dfeJsonPathRoot('_json.`user`.`name`', jsonColumns)).toBe('_json');
  });

  it('names the root of an unquoted dot path', () => {
    expect(dfeJsonPathRoot('_tags.env', jsonColumns)).toBe('_tags');
  });

  it('rejects a path rooted at a column that is not JSON', () => {
    expect(dfeJsonPathRoot('LogAttributes.host', jsonColumns)).toBeUndefined();
  });

  // arrayElement is illegal on a JSON column, so the caller must not emit it.
  it('rejects bracket form even on a JSON column', () => {
    expect(dfeJsonPathRoot("_json['user.name']", jsonColumns)).toBeUndefined();
  });

  it('rejects the bare column, which has no sub-path', () => {
    expect(dfeJsonPathRoot('_json', jsonColumns)).toBeUndefined();
  });

  it('rejects a function call', () => {
    expect(
      dfeJsonPathRoot('toString(_json.`user`.`name`)', jsonColumns),
    ).toBeUndefined();
  });
});

describe('coerceJsonPathsInSql', () => {
  const jsonColumns = ['Body', 'ResourceAttributes'];

  it('wraps a bare JSON sub-path so IN stops seeing a Dynamic', () => {
    expect(
      coerceJsonPathsInSql("Body.`user`.`name` IN ('alice')", jsonColumns),
    ).toBe("toString(Body.`user`.`name`) IN ('alice')");
  });

  it('coerces an unquoted dot path too', () => {
    expect(coerceJsonPathsInSql("Body.user.name = 'a'", jsonColumns)).toBe(
      "toString(Body.`user`.`name`) = 'a'",
    );
  });

  // `toString(P) = 200` is NO_COMMON_TYPE (code 386) on every path, whatever
  // its row types. Verified against ClickHouse 26.3.42.3.
  describe('beside a number literal', () => {
    const NUMBER = 'toFloat64OrNull(toString(Body.`status`))';

    it.each([
      ['Body.status = 200', `${NUMBER} = 200`],
      ['Body.status == 200', `${NUMBER} == 200`],
      ['Body.status != 200', `${NUMBER} != 200`],
      ['Body.status <> 200', `${NUMBER} <> 200`],
      ['Body.status > 10 AND x = 1', `${NUMBER} > 10 AND x = 1`],
      ['Body.status >= -1.5', `${NUMBER} >= -1.5`],
      ['Body.status < 1e3', `${NUMBER} < 1e3`],
      ['200 = Body.status', `200 = ${NUMBER}`],
      ['10 <= Body.status', `10 <= ${NUMBER}`],
      ['Body.status BETWEEN 100 AND 500', `${NUMBER} BETWEEN 100 AND 500`],
      ['Body.status not between 1 and 2', `${NUMBER} not between 1 and 2`],
      ['Body.status.:Int64 > 10', `${NUMBER} > 10`],
    ])('renders %s numerically', (sql, expected) => {
      expect(coerceJsonPathsInSql(sql, jsonColumns)).toBe(expected);
    });

    it.each([
      ["Body.status = '200'", "toString(Body.`status`) = '200'"],
      // ClickHouse converts the set to String, so IN already works as text.
      ['Body.status IN (200, 404)', 'toString(Body.`status`) IN (200, 404)'],
      [
        'Body.status = Body.code',
        'toString(Body.`status`) = toString(Body.`code`)',
      ],
      ['Body.status = 0x1F', 'toString(Body.`status`) = 0x1F'],
      ['x.y = 1 AND Body.s = x', 'x.y = 1 AND toString(Body.`s`) = x'],
    ])('keeps %s as text', (sql, expected) => {
      expect(coerceJsonPathsInSql(sql, jsonColumns)).toBe(expected);
    });
  });

  it('leaves a non-JSON column alone', () => {
    const sql = "ServiceName.foo IN ('x')";
    expect(coerceJsonPathsInSql(sql, jsonColumns)).toBe(sql);
  });

  it('leaves Map bracket access alone', () => {
    const sql = "LogAttributes['host.name'] IN ('a')";
    expect(coerceJsonPathsInSql(sql, jsonColumns)).toBe(sql);
  });

  it('leaves a bare JSON column with no sub-path alone', () => {
    const sql = 'notEmpty(Body) = 1';
    expect(coerceJsonPathsInSql(sql, jsonColumns)).toBe(sql);
  });

  it('re-quotes a key holding a backslash and a backtick as the same key', () => {
    const quoted = quoteJsonSegment('a\\`b\\');
    expect(coerceJsonPathsInSql(`Body.${quoted} = 'v'`, jsonColumns)).toBe(
      `toString(Body.${quoted}) = 'v'`,
    );
  });

  it('is idempotent', () => {
    const once = coerceJsonPathsInSql('Body.user.name = 1', jsonColumns);
    expect(coerceJsonPathsInSql(once, jsonColumns)).toBe(once);
  });

  it('does not double-wrap what the Lucene serializer already coerced', () => {
    const sql = "toString(Body.`user`.`name`) ILIKE '%a%'";
    expect(coerceJsonPathsInSql(sql, jsonColumns)).toBe(sql);
  });

  it('reads a long path behind its numeric guard as a number', () => {
    const path = `Body.\`${'k'.repeat(1500)}\``;
    const guard = `dynamicType(${path}) in ('Int64', 'Float64') and `;
    expect(coerceJsonPathsInSql(`${guard}${path} > x`, jsonColumns)).toBe(
      `${guard}toFloat64OrNull(toString(${path})) > x`,
    );
  });

  it('looks back only a short way from each path', () => {
    const sql = Array.from({ length: 200 }, (_, i) => `Body.k${i} = 1`).join(
      ' OR ',
    );
    const { exec } = RegExp.prototype;
    let longest = 0;
    const spy = jest
      .spyOn(RegExp.prototype, 'exec')
      .mockImplementation(function (this: RegExp, text) {
        if (this.source.endsWith('$') && !this.source.startsWith('^')) {
          longest = Math.max(longest, text.length);
        }
        return exec.call(this, text);
      });
    const coerced = coerceJsonPathsInSql(sql, jsonColumns);
    spy.mockRestore();

    expect(coerced.split('toFloat64OrNull(').length).toBe(201);
    expect(longest).toBeGreaterThan(0);
    expect(longest).toBeLessThan(1100);
  });

  it('leaves dynamicType guards intact', () => {
    const sql = "dynamicType(Body.`port`) in ('Int64')";
    expect(coerceJsonPathsInSql(sql, jsonColumns)).toBe(sql);
  });

  it('coerces several paths in one predicate', () => {
    expect(
      coerceJsonPathsInSql(
        'Body.a = 1 AND ResourceAttributes.b = 2',
        jsonColumns,
      ),
    ).toBe(
      'toFloat64OrNull(toString(Body.`a`)) = 1 AND ' +
        'toFloat64OrNull(toString(ResourceAttributes.`b`)) = 2',
    );
  });

  it('is a no-op when the table has no JSON columns', () => {
    const sql = "Body.user.name IN ('alice')";
    expect(coerceJsonPathsInSql(sql, [])).toBe(sql);
  });

  it('handles an empty condition', () => {
    expect(coerceJsonPathsInSql('', jsonColumns)).toBe('');
  });

  // The facet path renders `.:String` before this seam sees it. Quoting that as
  // a path segment looks up a JSON key literally named `:String`, which is
  // empty for every row -- the sidebar then drops the facet as valueless.
  describe('typed sub-column suffix', () => {
    it('replaces the typed suffix with a toString coercion', () => {
      expect(
        coerceJsonPathsInSql('Body.`user`.`name`.:String', jsonColumns),
      ).toBe('toString(Body.`user`.`name`)');
    });

    it('never quotes the suffix as a path segment', () => {
      expect(
        coerceJsonPathsInSql('Body.`user`.`name`.:String', jsonColumns),
      ).not.toContain('`:String`');
    });

    it('handles a typed suffix in a select list', () => {
      expect(
        coerceJsonPathsInSql(
          'ServiceName as param0, Body.`user`.`name`.:String as param1',
          jsonColumns,
        ),
      ).toBe('ServiceName as param0, toString(Body.`user`.`name`) as param1');
    });

    it('leaves a bare column with only a typed suffix alone', () => {
      const sql = 'Body.:String';
      expect(coerceJsonPathsInSql(sql, jsonColumns)).toBe(sql);
    });

    // The facet batch wraps each key in groupUniqArray(N)(...). Dropping one of
    // those closing parens is a syntax error that fails the WHOLE batch, so
    // every other column's values disappear with it.
    it('keeps the enclosing aggregate balanced', () => {
      const out = coerceJsonPathsInSql(
        'SELECT groupUniqArray(10000)(ServiceName) AS param0, ' +
          'groupUniqArray(10000)(ResourceAttributes.`key`.`subKey`.:String) AS param1 FROM t',
        ['ResourceAttributes'],
      );

      expect(out).toContain(
        'groupUniqArray(10000)(toString(ResourceAttributes.`key`.`subKey`)) AS param1',
      );
      expect((out.match(/\(/g) ?? []).length).toBe(
        (out.match(/\)/g) ?? []).length,
      );
    });
  });

  // findJsonExpressions ends a token on whitespace and arithmetic but NOT on a
  // comparison operator or a cast, so these arrive glued to the last segment.
  // Re-quoting one produces a lookup for a key no row has, and `Body.status=200`
  // collapses a whole predicate into a single string that ClickHouse then
  // rejects as a filter. Declining to touch them is always safe.
  describe('an operator glued to the path', () => {
    it.each([
      'Body.status=200',
      'Body.status>200',
      'Body.status!=200',
      'Body.a%2 = 0',
      'Body.count-1 > 5',
      'Body.end-Body.start > 5',
    ])('leaves %s exactly as written', sql => {
      expect(coerceJsonPathsInSql(sql, jsonColumns)).toBe(sql);
    });

    it('still coerces the same predicate written with spaces', () => {
      expect(coerceJsonPathsInSql('Body.status = 200', jsonColumns)).toBe(
        'toFloat64OrNull(toString(Body.`status`)) = 200',
      );
    });

    it.each(['Body.port::Int64 > 100', "Body.name::String = 'a'"])(
      'leaves the cast in %s alone rather than quoting it as a key',
      sql => {
        expect(coerceJsonPathsInSql(sql, jsonColumns)).toBe(sql);
      },
    );
  });

  // Upstream's literal skip in findJsonExpressions never advances, so a dot-path
  // typed inside a search term is reported as if it were code. Upstream puts the
  // same bytes back; we substitute different ones, so the term silently changes.
  describe('a dot-path inside a string literal', () => {
    it('leaves the contents of a literal alone', () => {
      const sql = "Body.msg = 'saw Body.user.name failure'";
      expect(coerceJsonPathsInSql(sql, jsonColumns)).toBe(
        "toString(Body.`msg`) = 'saw Body.user.name failure'",
      );
    });

    it('does not rewrite a search term that only looks like a path', () => {
      const sql = "ServiceName = 'Body.user.name '";
      expect(coerceJsonPathsInSql(sql, jsonColumns)).toBe(sql);
    });

    it.each(["`it's`", '"it\'s"'])(
      'reads an apostrophe in the quoted name %s as no literal',
      name => {
        expect(
          coerceJsonPathsInSql(`${name} = 1 AND Body.a = 'b'`, jsonColumns),
        ).toBe(`${name} = 1 AND toString(Body.\`a\`) = 'b'`);
      },
    );

    it('survives an escaped quote inside the literal', () => {
      const sql = "ServiceName = 'it\\'s Body.user.name ' AND Body.a = 'b'";
      expect(coerceJsonPathsInSql(sql, jsonColumns)).toBe(
        "ServiceName = 'it\\'s Body.user.name ' AND toString(Body.`a`) = 'b'",
      );
    });

    it('survives a doubled quote inside the literal', () => {
      const sql = "ServiceName = 'it''s Body.user.name ' AND Body.a = 'b'";
      expect(coerceJsonPathsInSql(sql, jsonColumns)).toBe(
        "ServiceName = 'it''s Body.user.name ' AND toString(Body.`a`) = 'b'",
      );
    });

    it.each(['-- Body.b.c goes here', '/* Body.b.c */ Body.a = 1'])(
      'leaves the comment in %s alone',
      sql => {
        expect(coerceJsonPathsInSql(sql, jsonColumns)).not.toContain(
          'toString(Body.`b`',
        );
      },
    );
  });

  // A wrapper does not stop `.:String` reading NULL for a differently-typed row,
  // so the suffix has to go even when the expression is already coerced.
  it('strips a typed suffix that is already inside a toString', () => {
    expect(
      coerceJsonPathsInSql("toString(Body.`port`.:String) = '8080'", ['Body']),
    ).toBe("toString(Body.`port`) = '8080'");
  });

  // aggFnExpr already wraps an aggregate argument in toString, and
  // dfeJsonAggregates owns the outer cast, so this pass must not nest another.
  it('leaves an aggregate argument upstream already coerced', () => {
    const sql = 'avg(toFloat64OrDefault(toString(Body.latency_ms)))';
    expect(coerceJsonPathsInSql(sql, jsonColumns)).toBe(sql);
  });
});

// The seam reads the schema through this shape. A metadata failure must leave
// the fragment alone rather than block the query -- that is the difference
// between a degraded query and no query at all.
describe('dfeCoerceJsonPaths', () => {
  const reader = (columns: { name: string; type: string }[]) => ({
    getColumns: jest.fn().mockResolvedValue(columns),
  });
  const args = (metadata: { getColumns: jest.Mock }) => ({
    metadata,
    databaseName: 'db',
    tableName: 't',
    connectionId: 'conn',
  });

  it.each([
    'JSON',
    'JSON(max_dynamic_paths=2048)',
    'Nullable(JSON)',
    'Nullable(JSON(max_dynamic_paths=2048))',
  ])('coerces a sub-path on a column the schema reports as %s', async type => {
    await expect(
      dfeCoerceJsonPaths(
        "Body.user.name = 'a'",
        args(reader([{ name: 'Body', type }])),
      ),
    ).resolves.toBe("toString(Body.`user`.`name`) = 'a'");
  });

  it('leaves a String column holding JSON alone', async () => {
    const sql = 'Body.user.name = 1';
    await expect(
      dfeCoerceJsonPaths(sql, args(reader([{ name: 'Body', type: 'String' }]))),
    ).resolves.toBe(sql);
  });

  it('degrades to no coercion when the schema cannot be read', async () => {
    const sql = 'Body.user.name = 1';
    const metadata = {
      getColumns: jest.fn().mockRejectedValue(new Error('clickhouse down')),
    };
    await expect(dfeCoerceJsonPaths(sql, args(metadata))).resolves.toBe(sql);
  });

  it('does not query the schema without a table', async () => {
    const metadata = reader([{ name: 'Body', type: 'JSON' }]);
    await expect(
      dfeCoerceJsonPaths('Body.a = 1', { ...args(metadata), tableName: '' }),
    ).resolves.toBe('Body.a = 1');
    expect(metadata.getColumns).not.toHaveBeenCalled();
  });
});

// toFloat64OrDefault counts a String, Array, Bool or missing row as 0: avg 7.75
// against a true 23.25 on six mixed rows, ClickHouse 26.3.42.3.
describe('dfeJsonAggregates', () => {
  const config = {
    from: { databaseName: 'db', tableName: 't' },
    connection: 'conn',
  };
  const reader = () => ({
    getColumns: jest.fn().mockResolvedValue([
      { name: '_json', type: 'JSON(max_dynamic_paths=2048)' },
      { name: 'Duration', type: 'Float64' },
    ]),
  });

  it.each([
    [
      'avg(toFloat64OrDefault(toString(_json.latency)))',
      'avg(toFloat64OrNull(toString(_json.latency)))',
    ],
    [
      'avgIf(toFloat64OrDefault(toString(_json.`a.b`)), x AND ' +
        'toFloat64OrDefault(toString(_json.`a.b`)) IS NOT NULL)',
      'avgIf(toFloat64OrNull(toString(_json.`a.b`)), x AND ' +
        'toFloat64OrNull(toString(_json.`a.b`)) IS NOT NULL)',
    ],
    [
      'avg(toFloat64OrDefault(toString(Duration)))',
      'avg(toFloat64OrDefault(toString(Duration)))',
    ],
    [
      'avg(toFloat64OrDefault(toString(_json)))',
      'avg(toFloat64OrDefault(toString(_json)))',
    ],
    [
      'quantile(0.5)(toFloat64OrDefault(toString(Other.x)))',
      'quantile(0.5)(toFloat64OrDefault(toString(Other.x)))',
    ],
  ])('rewrites %s', async (sql, expected) => {
    await expect(dfeJsonAggregates(sql, config, reader())).resolves.toBe(
      expected,
    );
  });

  it('does not read the schema when there is no cast to rewrite', async () => {
    const metadata = reader();
    await dfeJsonAggregates('count()', config, metadata);
    expect(metadata.getColumns).not.toHaveBeenCalled();
  });

  it('degrades to upstream cast when the schema cannot be read', async () => {
    const sql = 'avg(toFloat64OrDefault(toString(_json.latency)))';
    const metadata = {
      getColumns: jest.fn().mockRejectedValue(new Error('clickhouse down')),
    };
    await expect(dfeJsonAggregates(sql, config, metadata)).resolves.toBe(sql);
  });
});

// Sorting by a JSON sub-path is ClickHouse code 44, and renderOrderBy is
// synchronous, so the coercion has to happen on the config before it renders.
describe('dfeCoerceOrderBy', () => {
  const base = {
    from: { databaseName: 'db', tableName: 't' },
    connection: 'conn',
  };
  const metadata = {
    getColumns: jest.fn().mockResolvedValue([{ name: 'Body', type: 'JSON' }]),
  };

  it('coerces a string orderBy', async () => {
    const out = await dfeCoerceOrderBy(
      { ...base, orderBy: 'Body.latency_ms DESC' },
      metadata,
    );
    expect(out.orderBy).toBe('toString(Body.`latency_ms`) DESC');
  });

  it('coerces every valueExpression in a sort specification list', async () => {
    const out = await dfeCoerceOrderBy(
      {
        ...base,
        orderBy: [
          { valueExpression: 'Body.latency_ms', ordering: 'DESC' },
          { valueExpression: 'ServiceName', ordering: 'ASC' },
        ],
      },
      metadata,
    );
    expect(out.orderBy).toEqual([
      { valueExpression: 'toString(Body.`latency_ms`)', ordering: 'DESC' },
      { valueExpression: 'ServiceName', ordering: 'ASC' },
    ]);
  });

  it('returns the config untouched when there is no orderBy', async () => {
    const config = { ...base };
    expect(await dfeCoerceOrderBy(config, metadata)).toBe(config);
  });

  it('returns the config untouched when the source has no table', async () => {
    const config = { orderBy: 'Body.a', connection: 'conn' };
    expect(await dfeCoerceOrderBy(config, metadata)).toBe(config);
  });
});

describe('coerceWholeJsonSearch', () => {
  // The column as text: JSON from toString(), with the escapes taken off.
  const text = coerceWholeJsonSearch('lower(_json)', ['_json']);

  it('reads a JSON column as unescaped text', () => {
    expect(text).toBe(
      String.raw`lower(replaceAll(replaceRegexpAll(replaceRegexpAll(replaceAll(toString(_json), '\\\\', char(1)), '\\\\([bfnrt]|u00[0-9a-fA-F][0-9a-fA-F])', ' '), '\\\\(["/])', '\\1'), char(1), '\\'))`,
    );
  });

  it.each([
    [
      "(hasToken(lower(_json), lower('u1')))",
      `(hasToken(${text}, lower('u1')))`,
    ],
    [
      "(NOT hasToken(lower(_json), lower('u1')))",
      `(NOT hasToken(${text}, lower('u1')))`,
    ],
    ["(lower(_json) LIKE lower('%u1%'))", `(${text} LIKE lower('%u1%'))`],
    [
      "(lower(`_json`) LIKE lower('%u1%'))",
      `(${text.replace('toString(_json)', 'toString(`_json`)')} LIKE lower('%u1%'))`,
    ],
  ])('rewrites %s', (sql, expected) => {
    expect(coerceWholeJsonSearch(sql, ['_json'])).toBe(expected);
  });

  const edge = '[^0-9a-z[:^ascii:]]';

  it.each([
    ['u1%', `match(${text}, lower('(^|${edge})u1'))`],
    ['%u1', `match(${text}, lower('u1($|${edge})'))`],
    [String.raw`10.0\\_1%`, `match(${text}, lower('(^|${edge})10\\\\.0_1'))`],
  ])('matches words for the wildcard %s', (pattern, expected) => {
    expect(
      coerceWholeJsonSearch(`lower(_json) LIKE lower('${pattern}')`, ['_json']),
    ).toBe(expected);
    expect(
      coerceWholeJsonSearch(`lower(_json) NOT LIKE lower('${pattern}')`, [
        '_json',
      ]),
    ).toBe(`NOT ${expected}`);
  });

  it('leaves a single-character wildcard to LIKE', () => {
    expect(
      coerceWholeJsonSearch("lower(_json) LIKE lower('foo_bar%')", ['_json']),
    ).toBe(`${text} LIKE lower('foo_bar%')`);
  });

  it.each([
    ['a String column', "hasToken(lower(body), lower('u1'))"],
    ['a sub-path', "lower(_json.user) LIKE lower('u1%')"],
    ['an already coerced column', "lower(toString(_json)) LIKE lower('u1%')"],
    ['another column of a similar name', "lower(x_json) LIKE lower('u1%')"],
    ['text inside a literal', "msg = 'lower(_json) LIKE lower(\\'a%\\')'"],
    ['an empty condition', ''],
  ])('leaves %s alone', (_, sql) => {
    expect(coerceWholeJsonSearch(sql, ['_json'])).toBe(sql);
  });

  it('writes the text once for a list and reads it by alias', () => {
    const sql =
      "(hasToken(lower(_json), lower('10'))) OR (lower(_json) LIKE lower('%10.0.0.1%'))";
    expect(coerceWholeJsonSearch(sql, ['_json'])).toBe(
      `(hasToken((${text} AS \`dfe_text__json\`), lower('10'))) OR (\`dfe_text__json\` LIKE lower('%10.0.0.1%'))`,
    );
  });

  it('writes the text out in full beside a subquery', () => {
    const sql =
      "Id IN (SELECT Id FROM t WHERE lower(_json) LIKE lower('%a%')) AND lower(_json) LIKE lower('%b%')";
    expect(coerceWholeJsonSearch(sql, ['_json'])).toBe(
      sql.split('lower(_json)').join(text),
    );
  });

  it('takes the word SELECT in a literal as no subquery', () => {
    const sql =
      "lower(_json) LIKE lower('%select %') OR lower(_json) LIKE lower('%b%')";
    expect(coerceWholeJsonSearch(sql, ['_json'])).toContain(
      "OR `dfe_text__json` LIKE lower('%b%')",
    );
  });

  it('leaves a table with no JSON column alone', () => {
    const sql = "hasToken(lower(_json), lower('u1'))";
    expect(coerceWholeJsonSearch(sql, [])).toBe(sql);
  });
});

// Upstream asks for each word of a term and for the term anywhere, so
// `10.0.0.1` matched `10.0.0.12` beside a separate `1`.
describe('plain terms on a JSON column match whole values', () => {
  const metadata = getMetadata(
    new ClickhouseClient({ host: 'http://localhost:8123' }),
  );
  const column = (name: string, type: string): ColumnMeta => ({
    name,
    type,
    codec_expression: '',
    comment: '',
    default_expression: '',
    default_type: '',
    ttl_expression: '',
  });
  const columns = [column('_json', 'JSON'), column('body', 'String')];
  jest
    .spyOn(metadata, 'getColumn')
    .mockImplementation(async ({ column: name }) =>
      columns.find(c => c.name === name),
    );
  jest.spyOn(metadata, 'getColumns').mockResolvedValue(columns);
  jest
    .spyOn(metadata, 'getMaterializedColumnsLookupTable')
    .mockResolvedValue(new Map());
  jest.spyOn(metadata, 'getSkipIndices').mockResolvedValue([]);
  jest.spyOn(metadata, 'getSetting').mockResolvedValue('0');
  jest.spyOn(metadata, 'getServerVersion').mockResolvedValue([26, 8, 66, 20]);
  jest.spyOn(metadata, 'isClickHouseCloud').mockResolvedValue(false);

  const lucene = (search: string, implicitColumnExpression = '_json') =>
    new SearchQueryBuilder(
      search,
      new CustomSchemaSQLSerializerV2({
        metadata,
        databaseName: 'dfe',
        tableName: 'main',
        connectionId: 'c1',
        implicitColumnExpression,
      }),
    ).build();

  const text = coerceWholeJsonSearch('lower(_json)', ['_json']);
  const start = '(^|[^0-9a-z[:^ascii:]])';
  const end = '($|[^0-9a-z[:^ascii:]])';
  const whole = (terms: string) => `${start}(${terms})${end}`;
  // The search text, written out where it is defined and read by its alias.
  const alias = '`dfe_text__json`';
  const once = (sql: string) =>
    sql
      .replaceAll('TEXT', alias)
      .replace(
        alias,
        sql.split('TEXT').length > 2 ? `(${text} AS ${alias})` : text,
      );

  const ONE = String.raw`(match(TEXT, lower('${whole(String.raw`10\\.0\\.0\\.1`)}')))`;
  const TWO = String.raw`(match(TEXT, lower('${whole(String.raw`10\\.0\\.0\\.2`)}')))`;
  const BOTH = String.raw`(match(TEXT, lower('${whole(String.raw`10\\.0\\.0\\.1|10\\.0\\.0\\.2`)}')))`;
  const ERROR = "(hasToken(TEXT, lower('error')))";

  it.each([
    ['one address', '10.0.0.1', `(${ONE})`],
    ['a list', '10.0.0.1 OR 10.0.0.2', `(${BOTH})`],
    ['a list in any order', '10.0.0.2 || 10.0.0.1', `(${BOTH})`],
    ['a repeated address', '10.0.0.1 OR 10.0.0.1', `(${ONE})`],
    ['one word', 'error', `(${ERROR})`],
    [
      'a word in a list',
      'error OR 10.0.0.1',
      String.raw`((match(TEXT, lower('${whole(String.raw`10\\.0\\.0\\.1|error`)}'))))`,
    ],
    [
      'a quoted phrase',
      '"hi there"',
      `((match(TEXT, lower('${whole('hi there')}'))))`,
    ],
    [
      'a term that ends on punctuation',
      '"/path/to"',
      `((match(TEXT, lower('(/path/to)${end}'))))`,
    ],
    [
      'a list where some terms end on punctuation',
      '"to/" OR a.b OR "/to/"',
      String.raw`((match(TEXT, lower('${whole(String.raw`a\\.b`)}')) OR match(TEXT, lower('${start}(to/)')) OR match(TEXT, lower('(/to/)'))))`,
    ],
    [
      'regex characters',
      '"a+b(c)[d]|e"',
      String.raw`((match(TEXT, lower('${whole(String.raw`a\\+b\\(c\\)\\[d\\]\\|e`)}'))))`,
    ],
    [
      'LIKE wildcards',
      '"50%_off"',
      `((match(TEXT, lower('${whole('50%_off')}'))))`,
    ],
    [
      'a quote',
      '"it\'s"',
      String.raw`((match(TEXT, lower('${whole(String.raw`it\'s`)}'))))`,
    ],
    [
      'a backslash',
      String.raw`"C:\\temp"`,
      String.raw`((match(TEXT, lower('${whole(String.raw`C:\\\\temp`)}'))))`,
    ],
    [
      'a term beginning on a non-ASCII letter',
      '\u00e9t\u00e9.fr',
      String.raw`((match(TEXT, lower('${whole(String.raw`${'\u00e9t\u00e9'}\\.fr`)}'))))`,
    ],
    ['a negated term', '-10.0.0.1', `((NOT ${ONE}))`],
    ['NOT before a term', 'NOT 10.0.0.1', `(NOT ${ONE})`],
    ['NOT before a list', 'NOT (10.0.0.1 OR 10.0.0.2)', `(NOT (${BOTH}))`],
    [
      'a list after an AND, in brackets',
      'error AND (10.0.0.1 OR 10.0.0.2)',
      `(${ERROR} AND (${BOTH}))`,
    ],
    // `A AND B OR C` has no brackets, so B and C can't share a regex.
    [
      'an AND before a list',
      'error AND 10.0.0.1 OR 10.0.0.2',
      `(${ERROR} AND ${ONE} OR ${TWO})`,
    ],
    [
      'an AND after a list',
      '10.0.0.1 OR 10.0.0.2 AND error',
      `(${ONE} OR ${TWO} AND ${ERROR})`,
    ],
    [
      'an AND before a longer list',
      'error AND error OR 10.0.0.1 OR 10.0.0.2',
      `(${ERROR} AND ${ERROR} OR ${BOTH})`,
    ],
    [
      'an AND after a longer list',
      '10.0.0.1 OR 10.0.0.2 OR error AND error',
      `(${BOTH} OR ${ERROR} AND ${ERROR})`,
    ],
    [
      'a NOT inside a list',
      '10.0.0.1 OR NOT 10.0.0.2 OR error',
      `(${ONE} OR NOT ${TWO} OR ${ERROR})`,
    ],
    [
      'a wildcard beside a term',
      '10.0.0* OR 10.0.0.1',
      String.raw`((match(TEXT, lower('${start}10\\.0\\.0'))) OR ${ONE})`,
    ],
    ['*word*', '*10.0*', "((TEXT LIKE lower('%10.0%')))"],
  ])('%s', async (_name, search, expected) => {
    expect(coerceWholeJsonSearch(await lucene(search), ['_json'])).toBe(
      once(expected),
    );
  });

  it('leaves a field search as it was', async () => {
    const sql = await lucene('_json.ip:10.0.0.1 OR _json.ip:"10.0.0.2"');
    expect(coerceWholeJsonSearch(sql, ['_json'])).toBe(sql);
  });

  it('leaves a String column as it was', async () => {
    const sql = await lucene('10.0.0.1 OR 10.0.0.2', 'body');
    expect(sql).toContain('hasToken(lower(body)');
    expect(coerceWholeJsonSearch(sql, ['_json'])).toBe(sql);
  });

  it.each([
    [
      'other words than the term holds',
      "(hasToken(lower(_json), lower('foo')) AND (lower(_json) LIKE lower('%a.b%')))",
    ],
    [
      'a wildcard inside the term',
      "(hasToken(lower(_json), lower('a')) AND hasToken(lower(_json), lower('b')) AND (lower(_json) LIKE lower('%a_b%')))",
    ],
    [
      'words with no whole term',
      "(hasToken(lower(_json), lower('a')) AND hasToken(lower(_json), lower('b')))",
    ],
  ])('leaves SQL written by hand that asks for %s', (_name, sql) => {
    expect(coerceWholeJsonSearch(sql, ['_json'])).not.toContain('match(');
  });

  // RE2 times out on a long list where each term carries its own word edges.
  const HOSTS = Array.from({ length: 400 }, (_, i) => `h${1000 + i}.x`);
  const listed = (before: string, after: string) =>
    HOSTS.map(host => `${before}${host.replace('.', '\\\\.')}${after}`).join(
      '|',
    );
  it.each([
    ['both ends', '', '', `${start}(${listed('', '')})${end}`],
    ['the start only', '', '/', `${start}(${listed('', '/')})`],
    ['the end only', '@', '', `(${listed('@', '')})${end}`],
    ['neither end', '/', '/', `(${listed('/', '/')})`],
  ])(
    'writes one set of edges for a long list with a word at %s',
    async (_name, before, after, pattern) => {
      const search = HOSTS.map(host => `"${before}${host}${after}"`);
      expect(
        coerceWholeJsonSearch(await lucene(search.join(' OR ')), ['_json']),
      ).toBe(once(`((match(TEXT, lower('${pattern}'))))`));
    },
  );

  it('splits a list too long for one regex, in one bracket', async () => {
    const terms = Array.from({ length: 1001 }, (_, i) => `h${10_000 + i}.x`);
    const sql = coerceWholeJsonSearch(
      await lucene(`error AND (${terms.join(' OR ')})`),
      ['_json'],
    );
    expect(sql.match(/match\(/g)).toHaveLength(2);
    expect(sql).toMatch(
      /AND \(\(match\(`dfe_text__json`, .*\) OR match\(`dfe_text__json`, .*\)\)\)\)$/,
    );
    for (const term of terms) expect(sql).toContain(term.replace('.', '\\\\.'));
  });
});
