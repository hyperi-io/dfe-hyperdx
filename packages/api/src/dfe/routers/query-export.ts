// DFE Query Export Router
// Renders SQL from a HyperDX chart config or saved search for use
// as a DFE Rule. Returns both the structured config and the rendered SQL.
//
// This is a NEW file -- it does not modify any upstream HyperDX files.

import { ClickhouseClient } from '@hyperdx/common-utils/dist/clickhouse/node';
import { getMetadata } from '@hyperdx/common-utils/dist/core/metadata';
import { renderChartConfig } from '@hyperdx/common-utils/dist/core/renderChartConfig';
import { dfeRenderForRule } from '@hyperdx/common-utils/dist/dfe/jsonPath';
import { dfeParameterizedQueryToSql } from '@hyperdx/common-utils/dist/dfe/parameterizedQuery';
import { parse } from '@hyperdx/common-utils/dist/queryParser';
import {
  ChartConfigWithOptDateRange,
  SavedChartConfigSchema,
} from '@hyperdx/common-utils/dist/types';
import express, { NextFunction, Request, Response } from 'express';
import { isPlainObject, isString } from 'lodash';
import { z } from 'zod/v3';
import { validateRequest } from 'zod-express-middleware';

import { getConnectionById } from '@/controllers/connection';
import { getSource } from '@/controllers/sources';
import {
  DFE_ENGINE_CREATE_TIMEOUT_MS,
  DFE_ENGINE_TIMEOUT_MS,
} from '@/dfe/config';
import { engineOrigin } from '@/dfe/controllers/org-connection';
import { requireNonSimpleRequest } from '@/dfe/middleware/cross-site';
import { extractToken } from '@/dfe/middleware/jwt-verify';
import { getNonNullUserWithTeam } from '@/middleware/auth';
import { Api500Error } from '@/utils/errors';
import logger from '@/utils/logger';

const router = express.Router();

const exportSqlBodySchema = z.object({
  // The chart config to render -- same shape as a dashboard tile config
  chartConfig: SavedChartConfigSchema,
  // Optional date range for the query (millisecond timestamps)
  startTime: z.number().optional(),
  endTime: z.number().optional(),
});

// The expanded rule input the UI hands us -- the same fields CreateRuleFromSearch
// gathered for export-sql, i.e. the rendered rawSql plus the saved-search metadata.
// Field names mirror what the UI holds (camelCase), and forwardToEngine
// translates them to the engine's snake_case RuleFromHyperdxRequest.
const createRuleBodySchema = z.object({
  rawSql: z.string().min(1),
  savedSearchName: z.string().optional(),
  severity: z.string().optional(),
  hunt_name: z.string().optional(),
  source: z.string().optional(),
});

// The API accepts 32 MB bodies and renders one on its event loop, so an export
// body is capped before anything renders it.
export const MAX_EXPORT_SQL_BODY_CHARS = 16 * 1024;

// A Lucene search alone may run longer: 1,000 pasted addresses are 19,000
// characters.
export const MAX_EXPORT_SQL_SEARCH_CHARS = 24 * 1024;

/** The body's length, less a Lucene search that fits its own cap. */
function cappedLength(body: unknown): number {
  const length = JSON.stringify(body ?? null).length;
  const lucene = luceneSearch.safeParse(body);
  if (!lucene.success) return length;
  const search = JSON.stringify(lucene.data.chartConfig.where).length;
  return search > MAX_EXPORT_SQL_SEARCH_CHARS ? length : length - search;
}

const luceneSearch = z.object({
  chartConfig: z.object({
    whereLanguage: z.literal('lucene'),
    where: z.string(),
  }),
});

type ChartConfig = z.infer<typeof SavedChartConfigSchema>;

/** Every Lucene expression the renderer reads: the search, filters and series. */
function luceneExpressions(config: ChartConfig): string[] {
  const written: [unknown, unknown][] = [];
  if ('where' in config) {
    written.push([config.whereLanguage, config.where]);
  }
  if ('filters' in config) {
    for (const filter of config.filters ?? []) {
      if ('condition' in filter) {
        written.push([filter.type, filter.condition]);
      }
    }
  }
  if ('select' in config && Array.isArray(config.select)) {
    for (const { aggConditionLanguage, aggCondition } of config.select) {
      written.push([aggConditionLanguage, aggCondition]);
    }
  }
  return written.flatMap(([language, text]) =>
    language === 'lucene' && isString(text) && text.trim() ? [text] : [],
  );
}

/** The parser's own words on a Lucene expression it can't read. */
function searchProblem(config: ChartConfig): string | undefined {
  try {
    luceneExpressions(config).forEach(text => parse(text));
    return undefined;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/** 413 an export body too large to render without stalling the process. */
function limitExportBody(req: Request, res: Response, next: NextFunction) {
  if (cappedLength(req.body) > MAX_EXPORT_SQL_BODY_CHARS) {
    return res.status(413).json({
      error: `The chart config is too large to export as a rule (over ${MAX_EXPORT_SQL_BODY_CHARS} characters, or a search over ${MAX_EXPORT_SQL_SEARCH_CHARS}).`,
    });
  }
  return next();
}

/**
 * POST /dfe/export-sql
 *
 * Renders SQL from a chart config for use as a DFE Rule: the query the view
 * runs, against its source's own table and with every filter it carries.
 *
 * Request body:
 *   - chartConfig: SavedChartConfig (same structure as dashboard tiles)
 *   - startTime?: number (ms timestamp, optional)
 *   - endTime?: number (ms timestamp, optional)
 *
 * Response:
 *   - rawSql: string (executable SQL, which create-rule takes)
 *   - config: SavedChartConfig (original config, for structured consumption)
 *   - source: { name, kind, from, connection }
 */
router.post(
  '/export-sql',
  limitExportBody,
  validateRequest({ body: exportSqlBodySchema }),
  async (req, res, next) => {
    try {
      const { teamId } = getNonNullUserWithTeam(req);
      const { chartConfig, startTime, endTime } = req.body;

      // Resolve the source to get table and connection info. In 2.29+ the chart
      // config's `source` is optional (SavedChartConfig is a union), so guard it.
      if (!chartConfig.source) {
        return res
          .status(400)
          .json({ error: 'chartConfig.source is required for SQL export' });
      }
      const source = await getSource(teamId.toString(), chartConfig.source);
      if (!source) {
        return res.status(404).json({ error: 'Source not found' });
      }
      const problem = searchProblem(chartConfig);
      if (problem !== undefined) {
        return res.status(400).json({ error: problem });
      }

      // Resolve the connection for ClickHouse access. source.connection is a
      // connection-id string in 2.29+.
      const connectionId = String(source.connection);
      // The metadata client authenticates as the connection's user, so it needs the password.
      const connection = await getConnectionById(
        teamId.toString(),
        connectionId,
        true,
      );

      if (connection == null) {
        throw new Api500Error('Invalid connection');
      }

      // Create a ClickHouse client to fetch metadata
      const clickhouseClient = new ClickhouseClient({
        host: connection.host,
        username: connection.username,
        password: connection.password,
      });

      const metadata = dfeRenderForRule(getMetadata(clickhouseClient));
      const querySettings = source.querySettings;

      // renderChartConfig needs connection and from, and both come from the
      // resolved source, so the rule scans the table the view searched.
      const fullConfig = {
        ...chartConfig,
        connection: connectionId,
        ...(startTime && endTime
          ? {
              dateRange: [new Date(startTime), new Date(endTime)],
            }
          : {}),
        from: source.from,
      } as ChartConfigWithOptDateRange;

      // Render the chart config to SQL
      const chSql = await renderChartConfig(
        fullConfig,
        metadata,
        querySettings,
        // A search counts once for each table that it reads.
        MAX_EXPORT_SQL_BODY_CHARS + MAX_EXPORT_SQL_SEARCH_CHARS,
      );

      return res.json({
        rawSql: dfeParameterizedQueryToSql(chSql),
        config: chartConfig,
        source: {
          name: source.name,
          kind: source.kind,
          from: source.from,
          connection: connectionId,
        },
      });
    } catch (err) {
      logger.error({ err }, 'DFE: export-sql failed');
      next(err);
    }
  },
);

// `AbortSignal.timeout` rejects with a DOMException of this name.
const isTimeout = (err: unknown) =>
  typeof err === 'object' &&
  err !== null &&
  'name' in err &&
  err.name === 'TimeoutError';

/**
 * The engine's review headers as body fields, or none for a rule that reached
 * main. The page links the address, so it has to be a whole web address. A
 * site's own Git server may be on http.
 */
function reviewFields(headers: Headers) {
  if (headers.get('X-DFE-Review-Required') !== 'true') {
    return {};
  }
  const address = headers.get('X-DFE-PR-Url') ?? '';
  const url = URL.canParse(address) ? new URL(address) : undefined;
  return url?.protocol === 'https:' || url?.protocol === 'http:'
    ? { review_required: true, pr_url: url.href }
    : { review_required: true };
}

/**
 * Forward a search's SQL to one of the engine's from-hyperdx routes, carrying the
 * caller's engine token so the engine's RBAC applies (org_viewer lacks the
 * grant -> 403), and answer with the engine's status and body unchanged so that
 * 403 (and any 4xx) surfaces to the client. A saved rule held for review adds
 * its `reviewFields`. The route is a thin proxy: the engine
 * decides what a valid rule is. An engine that does not answer in `timeoutMs`
 * gives 504, because it may still finish what it was asked.
 */
function forwardToEngine(enginePath: string, label: string, timeoutMs: number) {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const token = extractToken(req);
      if (!token) {
        // Not 401: the HyperDX session is valid and only the engine credential
        // is missing, and the app redirects to /login on any 401.
        return res.status(502).json({
          error: 'No DFE engine credential on this session',
          engineStatus: 401,
        });
      }

      const origin = engineOrigin();
      if (!origin) {
        throw new Api500Error('Engine origin is not configured');
      }

      const { rawSql, savedSearchName, severity, hunt_name, source } = req.body;

      const engineResp = await fetch(`${origin}${enginePath}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          raw_sql: rawSql,
          saved_search_name: savedSearchName,
          severity,
          hunt_name,
          source,
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });

      // Forward the engine's status and JSON body verbatim so RBAC failures
      // (403 for org_viewer / missing rule:write) and validation errors reach
      // the client unchanged. A non-JSON body degrades to a plain error object.
      const bodyText = await engineResp.text();
      let payload: unknown;
      try {
        payload = bodyText ? JSON.parse(bodyText) : {};
      } catch {
        payload = { error: bodyText || 'Engine returned a non-JSON response' };
      }

      if (!engineResp.ok) {
        logger.warn(
          { status: engineResp.status },
          `DFE: engine ${label} refused`,
        );
      }

      // An engine 401 becomes 502 for the same reason a missing token does, and
      // the engine's status is kept in the body so the cause is not lost.
      if (engineResp.status === 401) {
        return res.status(502).json({
          error: 'The DFE engine rejected this session credential',
          engineStatus: 401,
        });
      }

      if (engineResp.ok && isPlainObject(payload)) {
        payload = {
          ...(payload as object),
          ...reviewFields(engineResp.headers),
        };
      }
      return res.status(engineResp.status).json(payload);
    } catch (err) {
      logger.error({ err }, `DFE: ${label} failed`);
      if (isTimeout(err)) {
        return res
          .status(504)
          .json({ error: 'The DFE engine did not answer in time' });
      }
      next(err);
    }
  };
}

/**
 * POST /dfe/create-rule
 *
 * Creates a DFE hunt rule from an expanded HyperDX saved search by forwarding to
 * the engine's POST /api/v1/rules/from-hyperdx. The engine sanitises the SQL,
 * creates the rule, and returns its id. Only a click on Create Rule calls this.
 *
 * Request body:
 *   - rawSql: string (the expanded ClickHouse SELECT)
 *   - savedSearchName?: string
 *   - severity?: string (low|medium|high|critical, engine defaults to medium)
 *   - hunt_name?: string
 *   - source?: string
 *
 * Response: the engine's RuleFromHyperdxResponse JSON, including the new rule id,
 * and for a rule held for review, review_required and any pr_url.
 */
router.post(
  '/create-rule',
  requireNonSimpleRequest,
  validateRequest({ body: createRuleBodySchema }),
  forwardToEngine(
    '/api/v1/rules/from-hyperdx',
    'rule creation',
    DFE_ENGINE_CREATE_TIMEOUT_MS,
  ),
);

/**
 * POST /dfe/validate-rule
 *
 * Same body as create-rule, forwarded to the engine's non-mutating
 * POST /api/v1/rules/from-hyperdx/validate. It runs the engine's checks and
 * writes nothing. An engine without that route answers 404, forwarded as it is,
 * which is how the caller learns the engine is older.
 */
router.post(
  '/validate-rule',
  requireNonSimpleRequest,
  validateRequest({ body: createRuleBodySchema }),
  forwardToEngine(
    '/api/v1/rules/from-hyperdx/validate',
    'rule validation',
    DFE_ENGINE_TIMEOUT_MS,
  ),
);

export default router;
