import './dfe/validated-request';

import compression from 'compression';
import MongoStore from 'connect-mongo';
import express from 'express';
import session from 'express-session';
import onHeaders from 'on-headers';

import * as config from './config';
import {
  allowReadElseServicePrincipal,
  allowTeamReadElseServicePrincipal,
  blockClickhouseProxyTest,
  requireServicePrincipal,
  stripMeTeamAdminFields,
} from './dfe/middleware/admin-lockdown';
import { dropClientCredentials } from './dfe/middleware/clickhouse-proxy-credentials';
import { dropTileAlerts } from './dfe/middleware/engine-alerts';
import { blockProvisionedWrites } from './dfe/middleware/provisioned-lockdown';
import { dfeShareMongoClient } from './dfe/mongo-failover';
import { mountObservability } from './dfe/observability';
import { countApiError } from './dfe/observability/metrics';
import dfeSourcesRouter from './dfe/routers/dfe-sources';
import queryExportRouter from './dfe/routers/query-export';
import shippedDashboardsRouter from './dfe/routers/shipped-dashboards';
import mcpRouter from './mcp/app';
import { isUserAuthenticated } from './middleware/auth';
import { parseBody } from './middleware/bodyParser';
import defaultCors from './middleware/cors';
import { appErrorHandler } from './middleware/error';
import routers from './routers/api';
import clickhouseProxyRouter from './routers/api/clickhouseProxy';
import connectionsRouter from './routers/api/connections';
import favoritesRouter from './routers/api/favorites';
import iacRouter from './routers/api/iac';
import pinnedFiltersRouter from './routers/api/pinnedFilters';
import savedSearchRouter from './routers/api/savedSearch';
import sourcesRouter from './routers/api/sources';
import externalRoutersV2 from './routers/external-api/v2';
import usageStats from './tasks/usageStats';
import { registerAITelemetry } from './utils/aiTelemetry';
import logger, { expressLogger } from './utils/logger';
import passport from './utils/passport';

registerAITelemetry();

const app: express.Application = express();

const sess: session.SessionOptions & { cookie: session.CookieOptions } = {
  // Use a slot-specific cookie name in dev so multiple worktrees on localhost
  // don't overwrite each other's session cookies.
  ...(config.IS_DEV && process.env.HDX_DEV_SLOT
    ? { name: `connect.sid.${process.env.HDX_DEV_SLOT}` }
    : {}),
  resave: false,
  saveUninitialized: false,
  secret: config.EXPRESS_SESSION_SECRET,
  cookie: {
    secure: false,
    sameSite: 'lax',
    maxAge: 1000 * 60 * 60 * 24 * 30, // 30 days
  },
  rolling: true,
  store: new MongoStore(dfeShareMongoClient({ mongoUrl: config.MONGO_URI })),
};

app.set('trust proxy', 1);
if (!config.IS_CI && config.FRONTEND_URL) {
  const feUrl = new URL(config.FRONTEND_URL);
  sess.cookie.domain = feUrl.hostname;
  if (feUrl.protocol === 'https:') {
    sess.cookie.secure = true;
  }
}

app.disable('x-powered-by');
app.use(compression());

// DFE scalo observability surface (/livez, /readyz, /metrics). Mounted here,
// ahead of session/passport and the admin-lockdown middleware, because probes and
// scrapes are unauthenticated -- they must not hit passport or isUserAuthenticated.
mountObservability(app);

app.use(session(sess));

if (!config.IS_LOCAL_APP_MODE) {
  app.use(passport.initialize());
  app.use(passport.session());
}

/* eslint-disable @typescript-eslint/no-require-imports */
// --- DFE START ---
// DFE OIDC identity middleware. When DFE_AUTH_MODE is unset, this block
// is skipped entirely and HyperDX behaves exactly as upstream.
// See docs/architecture/oidc-authentication.md for design details.
{
  const { isDfeEnabled } = require('./dfe/config');
  if (isDfeEnabled) {
    const { dfeIdentityMiddleware } = require('./dfe/middleware/jwt-verify');
    const {
      blockLegacyAuthRoutes,
    } = require('./dfe/middleware/legacy-auth-lockdown');

    app.use(dfeIdentityMiddleware);
    app.use(blockLegacyAuthRoutes);
    logger.info('DFE: identity middleware enabled');
  }
}
// --- DFE END ---
/* eslint-enable @typescript-eslint/no-require-imports */

if (!config.IS_CI) {
  app.use(expressLogger);
}
// Allows timing data from frontend package
// see: https://github.com/expressjs/cors/issues/102
app.use(function (req, res, next) {
  onHeaders(res, function () {
    const allowOrigin = res.getHeader('Access-Control-Allow-Origin');
    if (allowOrigin) {
      res.setHeader('Timing-Allow-Origin', allowOrigin);
    }
  });
  next();
});
app.use(defaultCors);

// ---------------------------------------------------------------------
// ----------------------- Background Jobs -----------------------------
// ---------------------------------------------------------------------
if (config.USAGE_STATS_ENABLED && !config.IS_CI) {
  usageStats();
}
// ---------------------------------------------------------------------

// ---------------------------------------------------------------------
// ----------------------- Internal Routers ----------------------------
// ---------------------------------------------------------------------
// PUBLIC ROUTES
app.use('/', routers.rootRouter);

// SELF-AUTHENTICATED ROUTES (validated via access key, not session middleware)
// DFE: MCP rides the personal access key and is an agent/admin surface, so it is
// engine-only in DFE mode (requireServicePrincipal is a no-op otherwise).
app.use('/mcp', requireServicePrincipal, mcpRouter);

// PRIVATE ROUTES
app.use('/ai', isUserAuthenticated, parseBody, routers.aiRouter);
// DFE: admin surfaces (alerts, team, webhooks, connections, sources) are
// engine-only. requireServicePrincipal is a no-op when DFE auth is off.
app.use(
  '/alerts',
  isUserAuthenticated,
  requireServicePrincipal,
  parseBody,
  routers.alertsRouter,
);
// DFE: provisioned dashboards are owned by the release and replaced on upgrade,
// so writes to them are refused and users duplicate instead.
app.use(
  '/dashboards',
  isUserAuthenticated,
  blockProvisionedWrites,
  parseBody,
  dropTileAlerts,
  routers.dashboardRouter,
);
// DFE: minting a personal access key is an admin action, and the key only opens the engine-only /api/v2 and /mcp.
app.use('/me/accessKey', isUserAuthenticated, requireServicePrincipal);
// /me embeds the caller's team record, stripped the same way as /team below.
app.use('/me', stripMeTeamAdminFields);
app.use('/me', isUserAuthenticated, parseBody, routers.meRouter);
// /team is READ-open to a member for the team record alone, with the API key and
// the auth-method policy stripped; everything else on the surface stays
// engine-only.
app.use(
  '/team',
  isUserAuthenticated,
  allowTeamReadElseServicePrincipal,
  parseBody,
  routers.teamRouter,
);
app.use(
  '/webhooks',
  isUserAuthenticated,
  requireServicePrincipal,
  parseBody,
  routers.webhooksRouter,
);
// /connections is READ-open to a human (the embedded search UI lists its team's
// connections to resolve a source's ClickHouse target) but WRITE-locked to the
// engine. The read is team-scoped (find({ team }) from the session) and
// secret-free -- the connection password is select:false, so it never serialises.
app.use(
  '/connections',
  isUserAuthenticated,
  allowReadElseServicePrincipal,
  parseBody,
  connectionsRouter,
);
// /sources is READ-open to a human (the embedded search UI lists its own team's
// sources) but WRITE-locked to the engine; the read is team-scoped + secret-free.
app.use(
  '/sources',
  isUserAuthenticated,
  allowReadElseServicePrincipal,
  parseBody,
  sourcesRouter,
);
app.use('/saved-search', isUserAuthenticated, parseBody, savedSearchRouter);
app.use('/favorites', isUserAuthenticated, parseBody, favoritesRouter);
app.use('/pinned-filters', isUserAuthenticated, parseBody, pinnedFiltersRouter);
// DFE: the connection tester sub-route is admin; the rest of the proxy stays open.
app.use(
  '/clickhouse-proxy',
  isUserAuthenticated,
  blockClickhouseProxyTest,
  dropClientCredentials,
  parseBody,
  clickhouseProxyRouter,
);
app.use(
  '/iac',
  isUserAuthenticated,
  requireServicePrincipal,
  parseBody,
  iacRouter,
);
if (config.IS_PROMQL_ENABLED) {
  app.use(
    '/v1/prometheus',
    isUserAuthenticated,
    parseBody,
    routers.prometheusRouter,
  );
}

// --- DFE ROUTES START ---

// DFE: the cross-team source fan-out spans every team, so it is engine-only.
// Mounted before /dfe so the more specific path wins.
app.use(
  '/dfe/sources',
  isUserAuthenticated,
  requireServicePrincipal,
  parseBody,
  dfeSourcesRouter,
);
app.use('/dfe', isUserAuthenticated, parseBody, queryExportRouter);
// DFE: restoring the shipped dashboard set follows team membership, as delete does.
app.use('/dfe', isUserAuthenticated, parseBody, shippedDashboardsRouter);
// --- DFE ROUTES END ---
// ---------------------------------------------------------------------

// TODO: Separate external API routers from internal routers
// ---------------------------------------------------------------------
// ----------------------- External Routers ----------------------------
// ---------------------------------------------------------------------
// API v2
// Only initialize Swagger in development or if explicitly enabled
if (
  process.env.NODE_ENV !== 'production' &&
  process.env.ENABLE_SWAGGER === 'true'
) {
  // Will require a refactor to ESM to use import statements
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { setupSwagger } = require('./utils/swagger');
  setupSwagger(app);
  logger.info('Swagger UI setup and available at /api/v2/docs');
}

// DFE: the external API rides the personal access key; engine-only in DFE mode.
app.use('/api/v2', requireServicePrincipal, externalRoutersV2);

// error handling
app.use(countApiError);
app.use(appErrorHandler);

export default app;
