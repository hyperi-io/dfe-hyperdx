/**
 * Status mapping on POST /dfe/create-rule.
 *
 * The invariant: this route never answers 401. The app redirects to /login on
 * any 401 from `hdxServer`, so an engine-credential failure would log the
 * analyst out of HyperDX and discard the search they had just built. Every
 * other engine status, 403 above all, is forwarded verbatim.
 */
jest.mock('@/utils/logger', () => ({
  __esModule: true,
  default: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

jest.mock('@/controllers/connection', () => ({ getConnectionById: jest.fn() }));
jest.mock('@/controllers/sources', () => ({ getSource: jest.fn() }));
jest.mock('@/middleware/auth', () => ({ getNonNullUserWithTeam: jest.fn() }));

jest.mock('@/dfe/controllers/org-connection', () => ({
  engineOrigin: jest.fn(() => 'http://engine.test:8000'),
}));

jest.mock('@/dfe/middleware/jwt-verify', () => ({ extractToken: jest.fn() }));

// The export path talks to ClickHouse to resolve column metadata. What the route
// hands the renderer is under test here, so the renderer is the capture point
// and everything under it is a stand-in.
jest.mock('@hyperdx/common-utils/dist/clickhouse/node', () => ({
  ClickhouseClient: jest.fn(() => ({})),
}));
jest.mock('@hyperdx/common-utils/dist/core/metadata', () => ({
  getMetadata: jest.fn(() => ({})),
}));
jest.mock('@hyperdx/common-utils/dist/core/renderChartConfig', () => ({
  renderChartConfig: jest.fn(async () => ({ sql: 'SELECT 1', params: {} })),
}));
jest.mock('@hyperdx/common-utils/dist/dfe/parameterizedQuery', () => ({
  dfeParameterizedQueryToSql: jest.fn(() => 'SELECT 1'),
}));

import { renderChartConfig } from '@hyperdx/common-utils/dist/core/renderChartConfig';
import { ChartTextTooLongError } from '@hyperdx/common-utils/dist/dfe/chartText';
import { ExpansionTooLargeError } from '@hyperdx/common-utils/dist/dfe/expansionLimit';
import { TooManyValuesError } from '@hyperdx/common-utils/dist/dfe/longSearch';
import { TooManyMacrosError } from '@hyperdx/common-utils/dist/dfe/macroLimit';
import { parse } from '@hyperdx/common-utils/dist/queryParser';
import express from 'express';
import mongoose from 'mongoose';
import request from 'supertest';

import { getConnectionById } from '@/controllers/connection';
import { getSource } from '@/controllers/sources';
import { makeDocument } from '@/dfe/__tests__/doubles';
import {
  DFE_ENGINE_CREATE_TIMEOUT_MS,
  DFE_ENGINE_TIMEOUT_MS,
} from '@/dfe/config';
import { extractToken } from '@/dfe/middleware/jwt-verify';
import router, {
  MAX_EXPORT_SQL_BODY_CHARS,
  MAX_EXPORT_SQL_SEARCH_CHARS,
} from '@/dfe/routers/query-export';
import { getNonNullUserWithTeam } from '@/middleware/auth';

const mockExtractToken = jest.mocked(extractToken);
const mockRender = jest.mocked(renderChartConfig);
const mockGetSource = jest.mocked(getSource);
const mockGetConnection = jest.mocked(getConnectionById);
const mockUserWithTeam = jest.mocked(getNonNullUserWithTeam);

const app = express();
app.use(express.json());
app.use('/dfe', router);

const RULE_BODY = { rawSql: 'SELECT 1', savedSearchName: 'noisy logins' };

/** A create-rule POST shaped the way the console sends it. */
function createRule(query = '') {
  return request(app)
    .post(`/dfe/create-rule${query}`)
    .set('X-Requested-With', 'dfe-console');
}

function validateRule() {
  return request(app)
    .post('/dfe/validate-rule')
    .set('X-Requested-With', 'dfe-console');
}

/** An engine reply with the given status, JSON body and headers. */
function engineReplies(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
) {
  global.fetch = jest.fn().mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(headers),
    text: async () => JSON.stringify(body),
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockExtractToken.mockReturnValue('engine-token');
});

describe('POST /dfe/create-rule status mapping', () => {
  it.each([
    ['a JSON post', (r: request.Test) => r.send(RULE_BODY)],
    ['a form post', (r: request.Test) => r.type('form').send(RULE_BODY)],
  ])(
    'refuses %s a cross-site page could have produced, before the engine is asked',
    async (_name, shape) => {
      engineReplies(200, { id: 'rule-1' });

      const res = await shape(request(app).post('/dfe/create-rule'));

      expect(res.status).toBe(403);
      expect(global.fetch).not.toHaveBeenCalled();
    },
  );

  it('answers 502, not 401, when the session carries no engine token', async () => {
    mockExtractToken.mockReturnValue(undefined);

    const res = await createRule().send(RULE_BODY);

    expect(res.status).toBe(502);
    expect(res.body.error).toMatch(/engine credential/i);
    expect(res.body.engineStatus).toBe(401);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('turns an engine 401 into a 502 that keeps the engine status', async () => {
    engineReplies(401, { detail: 'token expired' });

    const res = await createRule().send(RULE_BODY);

    expect(res.status).toBe(502);
    expect(res.body.engineStatus).toBe(401);
  });

  it('forwards a 403 verbatim so the permission message still fires', async () => {
    engineReplies(403, { detail: 'rule:write required' });

    const res = await createRule().send(RULE_BODY);

    expect(res.status).toBe(403);
    expect(res.body.detail).toBe('rule:write required');
  });

  it.each([
    ['create', createRule, DFE_ENGINE_CREATE_TIMEOUT_MS],
    ['validate', validateRule, DFE_ENGINE_TIMEOUT_MS],
  ])('bounds the %s call by its own timeout', async (_name, call, ms) => {
    const timeout = jest.spyOn(AbortSignal, 'timeout');
    engineReplies(200, { id: 'rule-1' });

    await call().send(RULE_BODY);

    expect(timeout).toHaveBeenCalledWith(ms);
  });

  it('answers 504 when the engine takes too long, as it may still save', async () => {
    global.fetch = jest
      .fn()
      .mockRejectedValue(new DOMException('timed out', 'TimeoutError'));

    const res = await createRule().send(RULE_BODY);

    expect(res.status).toBe(504);
    expect(res.body.error).toMatch(/did not answer in time/);
  });

  it('forwards the created rule on success', async () => {
    engineReplies(200, { id: 'rule-1', display_name: 'noisy logins' });

    const res = await createRule().send(RULE_BODY);

    expect(res.status).toBe(200);
    expect(res.body.id).toBe('rule-1');
  });

  const PR = 'https://git.example.com/deploy/pull/7';
  const HELD = { 'X-DFE-Review-Required': 'true' };
  const held = (address: string) => ({ ...HELD, 'X-DFE-PR-Url': address });
  it.each([
    ['a rule on main', 201, {}, {}],
    ['a held rule', 201, HELD, { review_required: true }],
    [
      'a held rule with a pull request',
      201,
      held(PR),
      { review_required: true, pr_url: PR },
    ],
    [
      'an http address',
      201,
      held('http://git.example.com/7'),
      { review_required: true, pr_url: 'http://git.example.com/7' },
    ],
    [
      'an address with no slashes, made whole',
      201,
      held('https:pull/7'),
      { review_required: true, pr_url: 'https://pull/7' },
    ],
    [
      'an ftp address',
      201,
      held('ftp://git.example.com/7'),
      { review_required: true },
    ],
    [
      'a script address',
      201,
      held('javascript:alert(1)'),
      { review_required: true },
    ],
    ['a bare path', 201, held('/pull/7'), { review_required: true }],
    ['an address and no review', 201, { 'X-DFE-PR-Url': PR }, {}],
    ['a refusal', 422, held(PR), {}],
  ])(
    'says whether the rule waits for review: %s',
    async (_name, status, headers, added) => {
      const body = { id: 'rule-1', warnings: ['w'] };
      engineReplies(status, body, headers);

      const res = await createRule().send(RULE_BODY);

      expect(res.status).toBe(status);
      expect(res.body).toEqual({ ...body, ...added });
    },
  );

  it.each([[null], [[]]])('passes on a body of %j as it is', async body => {
    engineReplies(200, body, held(PR));

    const res = await createRule().send(RULE_BODY);

    expect(res.status).toBe(200);
    expect(res.text).toBe(JSON.stringify(body));
  });

  it('sends the expanded SQL to the engine as raw_sql', async () => {
    engineReplies(200, { id: 'rule-1', display_name: 'noisy logins' });

    await createRule().send(RULE_BODY);

    const [, init] = jest.mocked(global.fetch).mock.calls[0];
    expect(JSON.parse(String(init?.body))).toMatchObject({
      raw_sql: 'SELECT 1',
      saved_search_name: 'noisy logins',
    });
  });

  it('always creates on the create route, whatever the query says', async () => {
    engineReplies(201, { id: 'rule-1', display_name: 'noisy logins' });

    await createRule('?dry_run=true').send(RULE_BODY);

    const [url] = jest.mocked(global.fetch).mock.calls[0];
    expect(String(url)).toBe(
      'http://engine.test:8000/api/v1/rules/from-hyperdx',
    );
  });
});

describe('POST /dfe/validate-rule', () => {
  it('asks the engine route that writes nothing, with the same body', async () => {
    engineReplies(200, { valid: true });

    const res = await validateRule().send(RULE_BODY);

    expect(res.status).toBe(200);
    const [url, init] = jest.mocked(global.fetch).mock.calls[0];
    expect(String(url)).toBe(
      'http://engine.test:8000/api/v1/rules/from-hyperdx/validate',
    );
    expect(JSON.parse(String(init?.body))).toMatchObject({
      raw_sql: 'SELECT 1',
      saved_search_name: 'noisy logins',
    });
  });

  it.each([
    [422, { code: 'rule_empty_filter', dropped_bounds: ['a < now()'] }],
    [404, { detail: 'Not Found' }],
    [405, { detail: 'Method Not Allowed' }],
  ])('forwards an engine %s verbatim', async (status, body) => {
    engineReplies(status, body);

    const res = await validateRule().send(RULE_BODY);

    expect(res.status).toBe(status);
    expect(res.body).toEqual(body);
  });

  it('answers 502, not 401, when the engine rejects the session', async () => {
    engineReplies(401, { detail: 'no' });

    const res = await validateRule().send(RULE_BODY);

    expect(res.status).toBe(502);
  });
});

/**
 * What POST /dfe/export-sql renders.
 *
 * The engine builds a hunt rule from this SQL and scans the table its FROM
 * names, so the view's own table, search and filters have to reach the renderer
 * as the view runs them. The engine expands no placeholder: a templated table
 * or time condition is SQL it refuses.
 */
describe('POST /dfe/export-sql renders the view as it runs', () => {
  const FILTERS = [
    {
      type: 'sql' as const,
      condition: "toString(_json.user_name) IN ('root')",
    },
  ];
  const CHART_CONFIG = {
    source: '507f1f77bcf86cd799439011',
    select: '_timestamp,_json',
    where: 'rulecycle',
    whereLanguage: 'lucene' as const,
    filters: FILTERS,
  };

  /**
   * The config the route handed the renderer. Its type is a union, and only
   * some members declare the search fields, so the ones read here are added back.
   */
  function renderedConfig() {
    const [config] = mockRender.mock.calls[0];
    return config as typeof config & {
      where?: string;
      whereLanguage?: string;
      filters?: unknown[];
    };
  }

  beforeEach(() => {
    mockUserWithTeam.mockReturnValue({
      teamId: new mongoose.Types.ObjectId('507f1f77bcf86cd799439099'),
      userId: new mongoose.Types.ObjectId('507f1f77bcf86cd799439098'),
      email: 'analyst@dfe.test',
    });
    mockGetSource.mockResolvedValue(
      makeDocument<Awaited<ReturnType<typeof getSource>>>({
        name: 'JSON Demo',
        kind: 'log',
        from: { databaseName: 'dfe', tableName: 'default' },
        connection: '507f1f77bcf86cd799439022',
      }),
    );
    mockGetConnection.mockResolvedValue(
      makeDocument<Awaited<ReturnType<typeof getConnectionById>>>({
        host: 'http://clickhouse.test:8123',
        username: 'default',
        password: '',
      }),
    );
  });

  it('reads the connection with its password for the metadata client', async () => {
    await request(app)
      .post('/dfe/export-sql')
      .send({ chartConfig: CHART_CONFIG });

    expect(mockGetConnection).toHaveBeenCalledWith(
      '507f1f77bcf86cd799439099',
      '507f1f77bcf86cd799439022',
      true,
    );
  });

  it("renders against the source's own table", async () => {
    const res = await request(app)
      .post('/dfe/export-sql')
      .send({ chartConfig: CHART_CONFIG });

    expect(res.status).toBe(200);
    expect(renderedConfig().from).toEqual({
      databaseName: 'dfe',
      tableName: 'default',
    });
  });

  it('keeps the search in the language the view ran it in', async () => {
    await request(app)
      .post('/dfe/export-sql')
      .send({ chartConfig: CHART_CONFIG });

    expect(renderedConfig().where).toBe('rulecycle');
    expect(renderedConfig().whereLanguage).toBe('lucene');
  });

  it('keeps every side-panel filter', async () => {
    await request(app)
      .post('/dfe/export-sql')
      .send({ chartConfig: CHART_CONFIG });

    expect(renderedConfig().filters).toEqual(FILTERS);
  });

  it('adds no placeholder the engine would have to expand', async () => {
    await request(app)
      .post('/dfe/export-sql')
      .send({ chartConfig: { ...CHART_CONFIG, where: '' } });

    const rendered = JSON.stringify(renderedConfig());
    expect(rendered).not.toContain('timestamp_condition');
    expect(rendered).not.toContain('{{');
    expect(renderedConfig().where).toBe('');
  });

  it('answers with the SQL the renderer produced', async () => {
    const res = await request(app)
      .post('/dfe/export-sql')
      .send({ chartConfig: CHART_CONFIG });

    expect(res.body.rawSql).toBe('SELECT 1');
    expect(res.body).not.toHaveProperty('sql');
  });

  it.each(['a:(b', 'level:', 'a OR b)', '"open'])(
    "answers 400 with the parser's own words for the search %j",
    async where => {
      const res = await request(app)
        .post('/dfe/export-sql')
        .send({ chartConfig: { ...CHART_CONFIG, where } });

      expect(res.status).toBe(400);
      expect(() => parse(where)).toThrow(res.body.error);
      expect(res.body.error).not.toBe('');
      expect(mockRender).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['a filter', { filters: [{ type: 'lucene', condition: 'a:(b' }] }],
    [
      'a series',
      {
        select: [
          {
            aggFn: 'count',
            valueExpression: '',
            aggCondition: 'a:(b',
            aggConditionLanguage: 'lucene',
          },
        ],
      },
    ],
  ])('answers 400 for %s it cannot read', async (_name, overrides) => {
    const res = await request(app)
      .post('/dfe/export-sql')
      .send({ chartConfig: { ...CHART_CONFIG, ...overrides } });

    expect(res.status).toBe(400);
    expect(() => parse('a:(b')).toThrow(res.body.error);
    expect(mockRender).not.toHaveBeenCalled();
  });

  it.each([
    ['an open bracket in SQL', { whereLanguage: 'sql', where: 'a:(b' }],
    ['a blank search', { whereLanguage: 'lucene', where: ' ' }],
  ])('leaves %s to the renderer', async (_name, overrides) => {
    const res = await request(app)
      .post('/dfe/export-sql')
      .send({ chartConfig: { ...CHART_CONFIG, ...overrides } });

    expect(res.status).toBe(200);
  });

  it.each([
    ['a chart too long', new ChartTextTooLongError('The SQL is'), 400],
    ['an expansion too large', new ExpansionTooLargeError(), 400],
    ['too many macros', new TooManyMacrosError(), 400],
    ['too many values', new TooManyValuesError(), 400],
    ['any other fault', new Error('the renderer broke'), 500],
  ])('answers %s with its own status', async (_name, err, status) => {
    mockRender.mockRejectedValueOnce(err);

    const res = await request(app)
      .post('/dfe/export-sql')
      .send({ chartConfig: CHART_CONFIG });

    expect(res.status).toBe(status);
    if (status === 400) expect(res.body).toEqual({ error: err.message });
  });

  /** A body over the cap is refused before anything parses it. */
  describe('size cap', () => {
    it('refuses an oversized config before it reaches the renderer', async () => {
      const orderBy = 'x'.repeat(MAX_EXPORT_SQL_BODY_CHARS);

      const res = await request(app)
        .post('/dfe/export-sql')
        .send({ chartConfig: { ...CHART_CONFIG, orderBy } });

      expect(res.status).toBe(413);
      expect(res.body.error).toMatch(/too large/);
      expect(mockGetSource).not.toHaveBeenCalled();
      expect(mockRender).not.toHaveBeenCalled();
    });

    it.each([
      ['renders a config exactly at the cap', 0, 200],
      ['refuses a config one character over it', 1, 413],
    ])('%s', async (_name, over, status) => {
      const chartConfig = { ...CHART_CONFIG, whereLanguage: 'sql', where: '' };
      const empty = JSON.stringify({ chartConfig }).length;
      const where = 'x'.repeat(MAX_EXPORT_SQL_BODY_CHARS - empty + over);

      const res = await request(app)
        .post('/dfe/export-sql')
        .send({ chartConfig: { ...chartConfig, where } });

      expect(res.status).toBe(status);
      expect(mockRender).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
    });

    const exportOf = (overrides: Record<string, unknown>) =>
      request(app)
        .post('/dfe/export-sql')
        .send({ chartConfig: { ...CHART_CONFIG, ...overrides } });

    // A Lucene string is quoted in the body, so two characters are the quotes.
    const longest = 'x'.repeat(MAX_EXPORT_SQL_SEARCH_CHARS - 2);

    it('renders a Lucene search up to its own cap', async () => {
      const res = await exportOf({ whereLanguage: 'lucene', where: longest });

      expect(res.status).toBe(200);
      expect(renderedConfig().where).toBe(longest);
    });

    it.each([
      [
        'a Lucene search past its cap',
        { whereLanguage: 'lucene', where: `${longest}x` },
      ],
      ['a SQL condition as long', { whereLanguage: 'sql', where: longest }],
      [
        'the rest of the config past the cap beside a Lucene search',
        {
          whereLanguage: 'lucene',
          where: 'x',
          orderBy: 'x'.repeat(MAX_EXPORT_SQL_BODY_CHARS),
        },
      ],
    ])('refuses %s', async (_name, overrides) => {
      const res = await exportOf(overrides);

      expect(res.status).toBe(413);
      expect(mockRender).not.toHaveBeenCalled();
    });
  });
});
