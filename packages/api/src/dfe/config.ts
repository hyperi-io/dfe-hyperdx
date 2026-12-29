// DFE Configuration
// All DFE-specific environment variables are read here.
// When DFE_AUTH_MODE is unset, all DFE middleware is disabled and
// HyperDX behaves exactly as upstream.

const env = process.env;

// DFE_AUTH_MODE selects the identity strategy:
//   - 'oidc-proxy' : verify the engine's ES384 JWT (defence-in-depth PEP;
//                    Envoy already verified it at the edge). This is the
//                    default DFE behaviour.
//   - 'header-dev' : DEV-ONLY fallback that trusts DFE_AUTH_HEADER_EMAIL /
//                    _GROUPS without cryptographic verification, so local
//                    dev works without a running engine. Never for prod.
//   - undefined    : DFE middleware disabled; upstream HyperDX behaviour.
const DFE_AUTH_MODES = ['oidc-proxy', 'header-dev'] as const;
export type DfeAuthMode = (typeof DFE_AUTH_MODES)[number];

// Narrowed by checking the value. A set value naming no mode throws below,
// because read as unset it serves stock HyperDX auth.
export const DFE_AUTH_MODE: DfeAuthMode | undefined = DFE_AUTH_MODES.find(
  mode => mode === env.DFE_AUTH_MODE,
);

if (env.DFE_AUTH_MODE && DFE_AUTH_MODE === undefined) {
  throw new Error(
    `DFE_AUTH_MODE=${JSON.stringify(env.DFE_AUTH_MODE)} is not one of ${DFE_AUTH_MODES.join(', ')}. Unset it for stock HyperDX.`,
  );
}

export const DFE_AUTH_HEADER_EMAIL =
  env.DFE_AUTH_HEADER_EMAIL || 'x-forwarded-email';

export const DFE_AUTH_HEADER_GROUPS =
  env.DFE_AUTH_HEADER_GROUPS || 'x-forwarded-groups';

export const DFE_AUTH_DEFAULT_TEAM = env.DFE_AUTH_DEFAULT_TEAM as
  | string
  | undefined;

// Engine JWT verification (DFE_AUTH_MODE=oidc-proxy). The engine is the
// single JWT issuer; hyperdx verifies its ES384 token against the engine's
// JWKS. DFE_ENGINE_ISSUER, when set, is enforced as the `iss` claim.
export const DFE_ENGINE_JWKS_URL = env.DFE_ENGINE_JWKS_URL as
  | string
  | undefined;

export const DFE_ENGINE_ISSUER = env.DFE_ENGINE_ISSUER as string | undefined;

// How long a request to the engine may take before it is abandoned, so a slow
// or unreachable control plane fails the request instead of hanging the client.
// Every DFE call to the engine reads this one value, except creating a rule.
const DEFAULT_ENGINE_TIMEOUT_MS = 5000;

// The engine previews a new rule's volume for up to 10 s and then saves it,
// whoever is still waiting, so a shorter wait reports an error for a rule that
// is saved. It stays under the 15 s Envoy gives a route by default.
const DEFAULT_ENGINE_CREATE_TIMEOUT_MS = 14_000;

// Node runs a longer timer after 1 ms.
const MAX_TIMEOUT_MS = 2_147_483_647;

function engineTimeoutMs(
  name: string,
  raw: string | undefined,
  fallback: number,
): number {
  if (raw === undefined || raw === '') {
    return fallback;
  }
  const ms = Number(raw);
  if (!Number.isInteger(ms) || ms <= 0 || ms > MAX_TIMEOUT_MS) {
    throw new Error(
      `${name}=${JSON.stringify(raw)} is not a whole number of milliseconds from 1 to ${MAX_TIMEOUT_MS}.`,
    );
  }
  return ms;
}

export const DFE_ENGINE_TIMEOUT_MS = engineTimeoutMs(
  'DFE_ENGINE_TIMEOUT_MS',
  env.DFE_ENGINE_TIMEOUT_MS,
  DEFAULT_ENGINE_TIMEOUT_MS,
);

// A longer general wait set by the operator covers creating a rule too.
export const DFE_ENGINE_CREATE_TIMEOUT_MS = engineTimeoutMs(
  'DFE_ENGINE_CREATE_TIMEOUT_MS',
  env.DFE_ENGINE_CREATE_TIMEOUT_MS,
  Math.max(DEFAULT_ENGINE_CREATE_TIMEOUT_MS, DFE_ENGINE_TIMEOUT_MS),
);

export const isDfeEnabled =
  DFE_AUTH_MODE === 'oidc-proxy' || DFE_AUTH_MODE === 'header-dev';

// Without a JWKS URL every engine token fails verification, so the API would
// start and answer 401 to everyone. header-dev trusts an unverified header.
if (
  DFE_AUTH_MODE === 'oidc-proxy' &&
  !(DFE_ENGINE_JWKS_URL && URL.canParse(DFE_ENGINE_JWKS_URL))
) {
  throw new Error(
    'DFE_AUTH_MODE=oidc-proxy needs DFE_ENGINE_JWKS_URL set to the engine JWKS URL.',
  );
}

if (DFE_AUTH_MODE === 'header-dev' && env.NODE_ENV === 'production') {
  throw new Error(
    'DFE_AUTH_MODE=header-dev trusts unverified identity headers and cannot run with NODE_ENV=production.',
  );
}
