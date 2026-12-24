/* eslint-disable security/detect-non-literal-fs-filename -- files in a temp dir */
import { execFileSync } from 'child_process';
import { X509Certificate } from 'crypto';
import fs from 'fs';
import http from 'http';
import https from 'https';
import os from 'os';
import tls from 'tls';

import { createApiListener, readTlsOptions, tlsSettings } from '@/dfe/tls';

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

const liveEnv = () => ({
  HYPERDX_TLS_CERT_PATH: file('live.crt'),
  HYPERDX_TLS_KEY_PATH: file('live.key'),
  HYPERDX_API_LOOPBACK_PORT: '0',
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

async function listen(server: http.Server) {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('the server has no port');
  }
  return address.port;
}

const close = (server: http.Server) =>
  new Promise(resolve => server.close(resolve));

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

  it('serves the pair on TLS 1.3 only, with no plain HTTP', async () => {
    install('first');
    const server = createApiListener(handler, liveEnv());
    const port = await listen(server);

    await expect(handshake(port)).resolves.toEqual({
      serial: serialOf('first'),
      protocol: 'TLSv1.3',
    });
    await expect(get(`https://127.0.0.1:${port}/`)).resolves.toBe('ok');
    await expect(get(`http://127.0.0.1:${port}/`)).rejects.toThrow();
    await expect(handshake(port, { maxVersion: 'TLSv1.2' })).rejects.toThrow();
    await expect(
      handshake(port, { ecdhCurve: 'X25519:prime256v1' }),
    ).rejects.toThrow();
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

    install('first');
    await pastReload();
    expect((await handshake(port)).serial).toBe(serialOf('first'));
    warn.mockRestore();
    await close(server);
  });

  it('takes plain HTTP on the loopback port, through one server', async () => {
    install('first');
    const probe = http.createServer();
    const loopbackPort = await listen(probe);
    await close(probe);

    const server = createApiListener(handler, {
      ...liveEnv(),
      HYPERDX_API_LOOPBACK_PORT: String(loopbackPort),
    });
    await listen(server);

    await expect(get(`http://127.0.0.1:${loopbackPort}/`)).resolves.toBe('ok');
    await close(server);
    await expect(get(`http://127.0.0.1:${loopbackPort}/`)).rejects.toThrow();
  });
});
