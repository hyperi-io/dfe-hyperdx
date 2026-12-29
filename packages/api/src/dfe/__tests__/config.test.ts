/**
 * The DFE_* settings are read once at import. A combination the API cannot run
 * safely must stop it starting, because the alternative is serving stock HyperDX
 * auth (a mode that names nothing), answering 401 to everyone (oidc-proxy with
 * no JWKS URL) or trusting an unverified header (header-dev in production).
 */
const KEYS: readonly string[] = [
  'DFE_AUTH_MODE',
  'DFE_ENGINE_JWKS_URL',
  'DFE_ENGINE_CREATE_TIMEOUT_MS',
  'DFE_ENGINE_TIMEOUT_MS',
  'NODE_ENV',
];
type Env = {
  DFE_AUTH_MODE?: string;
  DFE_ENGINE_JWKS_URL?: string;
  DFE_ENGINE_CREATE_TIMEOUT_MS?: string;
  DFE_ENGINE_TIMEOUT_MS?: string;
  NODE_ENV?: string;
};

const JWKS = 'https://engine.example.test/.well-known/jwks.json';

/** The config module read under an environment holding only `env` of the DFE_* keys. */
function loadConfigWith(env: Env) {
  const saved = process.env;
  const kept = Object.entries(saved).filter(([key]) => !KEYS.includes(key));
  const given = Object.entries({ NODE_ENV: 'test', ...env }).filter(
    ([, value]) => value !== undefined,
  );
  process.env = Object.fromEntries([...kept, ...given]);
  try {
    let loaded: typeof import('@/dfe/config') | undefined;
    jest.isolateModules(() => {
      loaded =
        jest.requireActual<typeof import('@/dfe/config')>('@/dfe/config');
    });
    return loaded;
  } finally {
    process.env = saved;
  }
}

describe('DFE_AUTH_MODE', () => {
  test.each([
    ['oidc-proxy', 'oidc-proxy', true],
    ['header-dev', 'header-dev', true],
    [undefined, undefined, false],
    ['', undefined, false],
  ])('%j reads as %j (enabled: %s)', (value, mode, enabled) => {
    const config = loadConfigWith({
      DFE_AUTH_MODE: value,
      DFE_ENGINE_JWKS_URL: JWKS,
    });

    expect(config?.DFE_AUTH_MODE).toBe(mode);
    expect(config?.isDfeEnabled).toBe(enabled);
  });

  test.each(['oidc_proxy', 'OIDC-PROXY', 'oidc-proxy ', ' ', 'off'])(
    'refuses to start on %j',
    value => {
      expect(() =>
        loadConfigWith({ DFE_AUTH_MODE: value, DFE_ENGINE_JWKS_URL: JWKS }),
      ).toThrow(/DFE_AUTH_MODE/);
    },
  );
});

describe('oidc-proxy needs the engine JWKS URL', () => {
  test.each([undefined, '', 'not a url'])(
    'refuses to start with DFE_ENGINE_JWKS_URL %j',
    jwks => {
      expect(() =>
        loadConfigWith({
          DFE_AUTH_MODE: 'oidc-proxy',
          DFE_ENGINE_JWKS_URL: jwks,
        }),
      ).toThrow(/DFE_ENGINE_JWKS_URL/);
    },
  );

  test.each(['header-dev', undefined])('is not asked for by %j mode', mode => {
    expect(() => loadConfigWith({ DFE_AUTH_MODE: mode })).not.toThrow();
  });
});

describe('header-dev in production', () => {
  test.each([
    ['production', true],
    ['development', false],
    ['test', false],
  ])('NODE_ENV=%s refuses to start: %s', (nodeEnv, refuses) => {
    const load = () =>
      loadConfigWith({ DFE_AUTH_MODE: 'header-dev', NODE_ENV: nodeEnv });

    if (refuses) {
      expect(load).toThrow(/header-dev/);
    } else {
      expect(load).not.toThrow();
    }
  });

  test('oidc-proxy starts in production', () => {
    expect(() =>
      loadConfigWith({
        DFE_AUTH_MODE: 'oidc-proxy',
        DFE_ENGINE_JWKS_URL: JWKS,
        NODE_ENV: 'production',
      }),
    ).not.toThrow();
  });
});

describe('DFE_ENGINE_TIMEOUT_MS', () => {
  test.each([
    [undefined, 5000],
    ['', 5000],
    ['250', 250],
    ['15000', 15000],
    ['2147483647', 2147483647],
  ])('%j reads as %d ms', (value, ms) => {
    expect(
      loadConfigWith({ DFE_ENGINE_TIMEOUT_MS: value })?.DFE_ENGINE_TIMEOUT_MS,
    ).toBe(ms);
  });

  test.each(['0', '-5', '1.5', 'soon', '5s', ' ', '2147483648'])(
    'refuses to start on %j',
    value => {
      expect(() => loadConfigWith({ DFE_ENGINE_TIMEOUT_MS: value })).toThrow(
        /DFE_ENGINE_TIMEOUT_MS/,
      );
    },
  );
});

describe('DFE_ENGINE_CREATE_TIMEOUT_MS', () => {
  test.each<[string, Env, number]>([
    ['its default', {}, 14000],
    ['its own value', { DFE_ENGINE_CREATE_TIMEOUT_MS: '12000' }, 12000],
    ['a longer general wait', { DFE_ENGINE_TIMEOUT_MS: '20000' }, 20000],
    ['its default over a shorter one', { DFE_ENGINE_TIMEOUT_MS: '250' }, 14000],
  ])('reads %s', (_name, env, ms) => {
    expect(loadConfigWith(env)?.DFE_ENGINE_CREATE_TIMEOUT_MS).toBe(ms);
  });

  test('refuses to start on a bad value, by its own name', () => {
    expect(() =>
      loadConfigWith({ DFE_ENGINE_CREATE_TIMEOUT_MS: '5s' }),
    ).toThrow(/DFE_ENGINE_CREATE_TIMEOUT_MS/);
  });
});
