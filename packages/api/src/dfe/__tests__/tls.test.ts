/* eslint-disable security/detect-non-literal-fs-filename -- files in a temp dir */
jest.mock('@/config', () => ({
  ...jest.requireActual('@/config'),
  PORT: 0,
  OPAMP_PORT: 0,
}));
// The listener is under test here, not the API behind it.
jest.mock('@/api-app', () => ({
  __esModule: true,
  default: (_req: unknown, res: { end: (body: string) => void }) =>
    res.end('ok'),
}));
jest.mock('@/opamp/app', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('@/migrations', () => ({ runStartupMigrations: jest.fn() }));
jest.mock('@/models', () => ({ connectDBWithRetry: jest.fn() }));
jest.mock('@/controllers/team', () => ({ LOCAL_APP_TEAM: {} }));
jest.mock('@/setupDefaults', () => ({ setupTeamDefaults: jest.fn() }));

import { execFile, execFileSync, spawn } from 'child_process';
import { X509Certificate } from 'crypto';
import fs from 'fs';
import http from 'http';
import https from 'https';
import net from 'net';
import os from 'os';
import path from 'path';
import tls from 'tls';
import ts from 'typescript';
import { promisify } from 'util';

import { createApiListener, readTlsOptions, tlsSettings } from '@/dfe/tls';
import Server from '@/server';

const RELOAD_MS = 50;
const dir = fs.mkdtempSync(`${os.tmpdir()}/hdx-tls-`);
const file = (name: string) => `${dir}/${name}`;

// The self-signed pairs a client here trusts, so it verifies what it is served.
const trusted = () =>
  ['first', 'second'].map(name => fs.readFileSync(file(`${name}.crt`)));

function mint(name: string, ...keyArgs: string[]) {
  execFileSync(
    'openssl',
    [
      ['req', '-x509', '-nodes', '-days', '1', '-subj', '/CN=localhost'],
      ['-addext', 'subjectAltName=IP:127.0.0.1'],
      ['-newkey', ...keyArgs],
      ['-keyout', file(`${name}.key`), '-out', file(`${name}.crt`)],
    ].flat(),
    { stdio: 'ignore' },
  );
}

const P384 = ['ec', '-pkeyopt', 'ec_paramgen_curve:secp384r1'];

beforeAll(() => {
  mint('first', ...P384);
  mint('second', ...P384);
  mint('p256', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1');
  mint('rsa', 'rsa:3072');
});

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const serialOf = (name: string) =>
  new X509Certificate(fs.readFileSync(file(`${name}.crt`))).serialNumber;

const settingsFor = (cert: string, key = cert) => ({
  certPath: file(`${cert}.crt`),
  keyPath: file(`${key}.key`),
  profile: 'cnsa2' as const,
});

// A Secret volume renews by repointing a symlink, so the tests do the same.
function install(cert: string, key = cert) {
  for (const [link, target] of [
    ['live.crt', `${cert}.crt`],
    ['live.key', `${key}.key`],
  ]) {
    fs.rmSync(file(link), { force: true });
    fs.symlinkSync(file(target), file(link));
  }
}

let loopbackPort: string;

const liveEnv = () => ({
  HYPERDX_TLS_CERT_PATH: file('live.crt'),
  HYPERDX_TLS_KEY_PATH: file('live.key'),
  HYPERDX_API_LOOPBACK_PORT: loopbackPort,
});

function handshake(port: number, options: tls.ConnectionOptions = {}) {
  return new Promise<{ serial: string; protocol: string | null }>(
    (resolve, reject) => {
      const socket = tls.connect(
        { host: '127.0.0.1', port, ca: trusted(), ...options },
        () => {
          resolve({
            serial: socket.getPeerCertificate().serialNumber,
            protocol: socket.getProtocol(),
          });
          socket.end();
        },
      );
      socket.on('error', reject);
    },
  );
}

function get(url: string) {
  const secure = url.startsWith('https');
  const client = secure ? https : http;
  const options = { agent: false, ...(secure ? { ca: trusted() } : {}) };
  return new Promise<string>((resolve, reject) => {
    client
      .get(url, options, res => {
        let body = '';
        res.on('data', chunk => (body += chunk));
        res.on('end', () => resolve(body));
      })
      .on('error', reject);
  });
}

function portOf(server: http.Server) {
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('the server has no port');
  }
  return address.port;
}

async function listen(server: http.Server) {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return portOf(server);
}

const close = (server: http.Server) =>
  new Promise(resolve => server.close(resolve));

beforeAll(async () => {
  const probe = http.createServer();
  loopbackPort = String(await listen(probe));
  await close(probe);
});

const pastReload = () =>
  new Promise(resolve => setTimeout(resolve, RELOAD_MS * 4));

const handler: http.RequestListener = (_req, res) => res.end('ok');

describe('tlsSettings', () => {
  it('is off when neither path is set', () => {
    expect(tlsSettings({})).toBeUndefined();
    expect(tlsSettings({ HYPERDX_TLS_PROFILE: 'cnsa2' })).toBeUndefined();
  });

  const pair = {
    HYPERDX_TLS_CERT_PATH: '/c',
    HYPERDX_TLS_KEY_PATH: '/k',
  };

  it.each([
    [{ HYPERDX_TLS_CERT_PATH: '/c' }, /both/],
    [{ HYPERDX_TLS_KEY_PATH: '/k' }, /both/],
    [{ ...pair, HYPERDX_TLS_PROFILE: 'public-web' }, /is not one of cnsa2/],
    [{ ...pair, HYPERDX_TLS_PROFILE: 'intermediate' }, /is not one of cnsa2/],
    [{ ...pair, HYPERDX_TLS_PROFILE: 'toString' }, /is not one of cnsa2/],
  ])('refuses %j', (env, error) => {
    expect(() => tlsSettings(env)).toThrow(error);
  });
});

describe('readTlsOptions', () => {
  it.each([
    ['another pair’s key', () => settingsFor('first', 'second'), /not the key/],
    ['a P-256 certificate', () => settingsFor('p256'), /prime256v1/],
    ['an RSA certificate', () => settingsFor('rsa'), /is rsa/],
    [
      'a P-384 certificate under cnsa2-strict',
      () => ({ ...settingsFor('first'), profile: 'cnsa2-strict' as const }),
      /takes a ml-dsa-87 certificate/,
    ],
    ['a missing file', () => settingsFor('absent'), /ENOENT/],
  ])('refuses %s', (_name, settings, error) => {
    expect(() => readTlsOptions(settings())).toThrow(error);
  });
});

describe('createApiListener', () => {
  it('serves plain HTTP with nothing set', async () => {
    const server = createApiListener(handler, {});
    expect(server).not.toBeInstanceOf(https.Server);
    const port = await listen(server);
    await expect(get(`http://127.0.0.1:${port}/`)).resolves.toBe('ok');
    await close(server);
  });

  it('serves a renewed pair, and keeps it past a mismatched one', async () => {
    install('first');
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const server = createApiListener(handler, liveEnv(), RELOAD_MS);
    const port = await listen(server);

    install('second');
    await pastReload();
    expect((await handshake(port)).serial).toBe(serialOf('second'));

    install('first', 'second');
    await pastReload();
    expect((await handshake(port)).serial).toBe(serialOf('second'));
    await expect(get(`https://127.0.0.1:${port}/`)).resolves.toBe('ok');
    expect(warn).toHaveBeenCalledTimes(1);

    install('second');
    await pastReload();
    install('first', 'second');
    await pastReload();
    expect(warn).toHaveBeenCalledTimes(2);

    install('first');
    await pastReload();
    expect((await handshake(port)).serial).toBe(serialOf('first'));
    warn.mockRestore();
    await close(server);
  });

  it('takes plain HTTP on the loopback port, through one server', async () => {
    install('first');
    const server = createApiListener(handler, liveEnv());
    await listen(server);

    await expect(get(`http://127.0.0.1:${loopbackPort}/`)).resolves.toBe('ok');
    await close(server);
    await expect(get(`http://127.0.0.1:${loopbackPort}/`)).rejects.toThrow();
  });

  it('ends the process when the loopback port is taken', async () => {
    install('first');
    const holder = http.createServer();
    const HYPERDX_API_LOOPBACK_PORT = String(await listen(holder));
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    const exit = jest.spyOn(process, 'exit').mockImplementation();

    const env = { ...liveEnv(), HYPERDX_API_LOOPBACK_PORT };
    const server = createApiListener(handler, env);
    await listen(server);
    await pastReload();

    expect(exit).toHaveBeenCalledWith(1);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('EADDRINUSE'));
    exit.mockRestore();
    error.mockRestore();
    await close(server);
    await close(holder);
  });

  it('keeps running when the loopback listener cannot accept', async () => {
    install('first');
    const created = jest.spyOn(net, 'createServer');
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    const exit = jest.spyOn(process, 'exit').mockImplementation();

    const server = createApiListener(handler, liveEnv());
    const loopback: net.Server = created.mock.results[0].value;
    loopback.emit(
      'error',
      Object.assign(new Error('accept EMFILE'), { syscall: 'accept' }),
    );

    expect(error).toHaveBeenCalledWith(expect.stringContaining('EMFILE'));
    expect(exit).not.toHaveBeenCalled();
    created.mockRestore();
    exit.mockRestore();
    error.mockRestore();
    await close(server);
  });

  it.each(['http', '80.5', '-1', '0', '65536', ' '])(
    'refuses %j as the loopback port',
    HYPERDX_API_LOOPBACK_PORT => {
      install('first');
      expect(() =>
        createApiListener(handler, { ...liveEnv(), HYPERDX_API_LOOPBACK_PORT }),
      ).toThrow(/HYPERDX_API_LOOPBACK_PORT/);
    },
  );
});

const REPO = path.resolve(__dirname, '../../../../..');

type Running = { port: number; stop: () => Promise<unknown> };

class ApiServer extends Server {
  protected shouldHandleGracefulShutdown = false;

  async run(): Promise<Running> {
    await this.start();
    const servers = [this.appServer, this.opampServer];
    await Promise.all(
      servers.map(
        server =>
          server.listening ||
          new Promise(resolve => server.once('listening', resolve)),
      ),
    );
    return {
      port: portOf(this.appServer),
      stop: () => Promise.all(servers.map(close)),
    };
  }
}

async function startApi(): Promise<Running> {
  const before = { ...process.env };
  Object.assign(process.env, liveEnv());
  try {
    return await new ApiServer().run();
  } finally {
    process.env = before;
  }
}

// A stand-in for `concurrently` that runs the app's command alone.
const RUN_APP = `#!/bin/sh
for command; do
  case "$command" in *server.js) exec sh -c "$command" ;; esac
done
`;

// Laid out as the image is, with a stand-in for Next's server that opens its
// port the same way.
function layOutImage(concurrently = RUN_APP): string {
  const image = file('image');
  const write = (name: string, text: string) => {
    // Joins the test's own temporary folder with fixed file names.
    // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
    const target = path.join(image, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text, { mode: 0o755 });
  };
  for (const name of ['tls', 'tls-app']) {
    const source = path.join(REPO, `packages/api/src/dfe/${name}.ts`);
    const { outputText } = ts.transpileModule(fs.readFileSync(source, 'utf8'), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
      },
    });
    write(`packages/api/build/dfe/${name}.js`, outputText);
  }
  write('node_modules/.bin/concurrently', concurrently);
  write(
    'packages/app/packages/app/server.js',
    `const http = require('http');
const server = http.createServer((req, res) => res.end('ok'));
server.listen(process.env.PORT, process.env.HOSTNAME, () => {
  const { SERVER_URL } = process.env;
  console.log('ready ' + JSON.stringify({ port: server.address().port, SERVER_URL }));
});
`,
  );
  return image;
}

async function startApp(): Promise<Running> {
  const app = spawn('sh', [path.join(REPO, 'docker/hyperdx/entry.prod.sh')], {
    cwd: layOutImage(),
    detached: true,
    env: {
      ...liveEnv(),
      PATH: `${path.dirname(process.execPath)}:${process.env.PATH}`,
      HYPERDX_API_LOOPBACK_PORT: '8123',
      HYPERDX_APP_LISTEN_HOSTNAME: '127.0.0.1',
      HYPERDX_APP_PORT: '0',
    },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const ended = new Promise(resolve => app.once('close', resolve));
  const ready = await new Promise<{ port: number; SERVER_URL?: string }>(
    (resolve, reject) => {
      let out = '';
      app.stdout.on('data', chunk => {
        out += chunk;
        const line = /^ready (.*)$/m.exec(out)?.[1];
        if (line) resolve(JSON.parse(line));
      });
      app.once('close', () => reject(new Error(`the app ended: ${out}`)));
    },
  );
  // The API's own port takes HTTPS alone, so the app's proxy uses the other.
  expect(ready.SERVER_URL).toBe('http://127.0.0.1:8123');
  return {
    port: ready.port,
    stop: () => {
      if (app.pid) process.kill(-app.pid);
      return ended;
    },
  };
}

describe.each([
  ['the API server', startApi],
  ['the app, from the image’s entry script', startApp],
])('%s', (_name, start) => {
  let running: Running;

  beforeAll(async () => {
    install('first');
    running = await start();
  });

  afterAll(() => running.stop());

  it('serves the pair on TLS 1.3, with no plain HTTP', async () => {
    const { port } = running;
    await expect(handshake(port)).resolves.toEqual({
      serial: serialOf('first'),
      protocol: 'TLSv1.3',
    });
    await expect(get(`https://127.0.0.1:${port}/`)).resolves.toBe('ok');
    await expect(get(`http://127.0.0.1:${port}/`)).rejects.toThrow();
  });

  it.each<[string, tls.ConnectionOptions]>([
    ['TLS 1.2', { maxVersion: 'TLSv1.2' }],
    ['a weaker key exchange', { ecdhCurve: 'X25519:prime256v1' }],
    ['a weaker cipher', { ciphers: 'TLS_AES_128_GCM_SHA256' }],
    ['a weaker signature', { sigalgs: 'ecdsa_secp256r1_sha256' }],
  ])('refuses a client that offers only %s', async (_offer, options) => {
    await expect(handshake(running.port, options)).rejects.toThrow(/alert/);
  });
});

describe('the app proxy address the entry script picks', () => {
  const compose = fs.readFileSync(
    path.join(REPO, 'docker-compose.yml'),
    'utf8',
  );
  // The plain-HTTP address of the API port, as the compose file sets it.
  const apiPort = /^ +SERVER_URL: (\S+)$/m
    .exec(compose)?.[1]
    .replace('${HYPERDX_API_PORT}', '8100');
  const loopback = 'http://127.0.0.1:8123';
  const other = 'http://api.internal:8100';
  const on = { HYPERDX_TLS_CERT_PATH: '/c' };

  it.each<[string, NodeJS.ProcessEnv, string | undefined, string | undefined]>([
    ['on and none set', on, undefined, loopback],
    ['on and the compose file’s', on, apiPort, loopback],
    ['on and that address with a slash', on, `${apiPort}/`, loopback],
    ['on and that port on localhost', on, 'http://localhost:8100', loopback],
    ['on and another host’s', on, other, other],
    ['off and none set', {}, undefined, ''],
    ['off and the compose file’s', {}, apiPort, apiPort],
  ])('with TLS %s', async (_case, tlsEnv, given, picked) => {
    const image = layOutImage(`#!/bin/sh\necho "picked=$SERVER_URL"\n`);
    const { stdout } = await promisify(execFile)(
      'sh',
      [path.join(REPO, 'docker/hyperdx/entry.prod.sh')],
      {
        cwd: image,
        env: {
          ...tlsEnv,
          PATH: `${path.dirname(process.execPath)}:${process.env.PATH}`,
          HYPERDX_API_PORT: '8100',
          HYPERDX_API_LOOPBACK_PORT: '8123',
          ...(given && { SERVER_URL: given }),
        },
      },
    );
    expect(/^picked=(.*)$/m.exec(stdout)?.[1]).toBe(picked);
  });
});

describe('the image health check', () => {
  const dockerfile = fs.readFileSync(path.join(REPO, 'Dockerfile'), 'utf8');
  const command = /^HEALTHCHECK .*\n +CMD (\[.*\])$/m.exec(dockerfile)?.[1];
  const [, ...args]: string[] = JSON.parse(command ?? '[]');

  it.each([
    ['HYPERDX_API_PORT', {}],
    ['HYPERDX_API_LOOPBACK_PORT', { HYPERDX_TLS_CERT_PATH: '/c' }],
  ])('asks the API on %s', async (name, env) => {
    const server = http.createServer(handler);
    const port = String(await listen(server));
    const check = () =>
      promisify(execFile)(process.execPath, args, {
        env: { ...env, [name]: port },
      });

    await expect(check()).resolves.toBeDefined();
    await close(server);
    await expect(check()).rejects.toThrow();
  });
});
