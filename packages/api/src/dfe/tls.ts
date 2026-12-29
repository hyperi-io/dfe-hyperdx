/**
 * DFE: TLS for the app and API listeners, off unless a certificate and key are set.
 *
 * Node built-ins only, because the app process preloads this file too.
 */
/* eslint-disable security/detect-non-literal-fs-filename --
 * the paths are the operator's configuration, never request input */
import { createPrivateKey, X509Certificate } from 'crypto';
import fs from 'fs';
import http from 'http';
import https from 'https';
import net from 'net';
import tls from 'tls';

// The HyperI TLS profiles, in OpenSSL's names. A listener takes no other.
const PROFILES = {
  cnsa2: {
    ecdhCurve: 'MLKEM1024:SecP384r1MLKEM1024:secp384r1',
    sigalgs: 'ecdsa_secp384r1_sha384:mldsa87',
    keys: ['secp384r1', 'ml-dsa-87'],
  },
  'cnsa2-strict': {
    ecdhCurve: 'MLKEM1024',
    sigalgs: 'mldsa87',
    keys: ['ml-dsa-87'],
  },
};

const RELOAD_INTERVAL_MS = 30_000;
const DEFAULT_LOOPBACK_PORT = '8001';

type TlsSettings = {
  certPath: string;
  keyPath: string;
  profile: keyof typeof PROFILES;
};

function isProfile(name: string): name is keyof typeof PROFILES {
  return Object.prototype.hasOwnProperty.call(PROFILES, name);
}

export function tlsSettings(
  env: NodeJS.ProcessEnv = process.env,
): TlsSettings | undefined {
  const certPath = env.HYPERDX_TLS_CERT_PATH;
  const keyPath = env.HYPERDX_TLS_KEY_PATH;
  if (!certPath && !keyPath) return undefined;
  if (!certPath || !keyPath) {
    throw new Error(
      'set both HYPERDX_TLS_CERT_PATH and HYPERDX_TLS_KEY_PATH, or neither',
    );
  }
  const profile = env.HYPERDX_TLS_PROFILE || 'cnsa2';
  if (!isProfile(profile)) {
    const names = Object.keys(PROFILES).join(', ');
    throw new Error(`HYPERDX_TLS_PROFILE ${profile} is not one of ${names}`);
  }
  return { certPath, keyPath, profile };
}

/** Reads the pair and throws unless a fresh context would serve it. */
export function readTlsOptions({ certPath, keyPath, profile }: TlsSettings) {
  const { keys, ecdhCurve, sigalgs } =
    profile === 'cnsa2' ? PROFILES.cnsa2 : PROFILES['cnsa2-strict'];
  const cert = fs.readFileSync(certPath);
  const key = fs.readFileSync(keyPath);

  const leaf = new X509Certificate(cert);
  if (!leaf.checkPrivateKey(createPrivateKey(key))) {
    throw new Error(`${keyPath} is not the key of ${certPath}`);
  }
  const { asymmetricKeyType, asymmetricKeyDetails } = leaf.publicKey;
  const kind = asymmetricKeyDetails?.namedCurve ?? String(asymmetricKeyType);
  if (!keys.includes(kind)) {
    const wanted = keys.join(' or ');
    throw new Error(
      `profile ${profile} takes a ${wanted} certificate, and ${certPath} is ${kind}`,
    );
  }

  const options: tls.SecureContextOptions & { cert: Buffer; key: Buffer } = {
    cert,
    key,
    minVersion: 'TLSv1.3',
    ciphers: 'TLS_AES_256_GCM_SHA384',
    ecdhCurve,
    sigalgs,
  };
  tls.createSecureContext(options);
  return options;
}

/** An HTTPS server that serves a renewed pair from its next handshake. */
export function createTlsServer(
  settings: TlsSettings,
  options: https.ServerOptions,
  handler?: http.RequestListener,
  reloadIntervalMs = RELOAD_INTERVAL_MS,
): https.Server {
  let served = readTlsOptions(settings);
  const server = https.createServer({ ...options, ...served }, handler);

  let lastFailure = '';
  const timer = setInterval(() => {
    try {
      const next = readTlsOptions(settings);
      lastFailure = '';
      if (next.cert.equals(served.cert) && next.key.equals(served.key)) return;
      server.setSecureContext(next);
      served = next;
      console.info(`TLS certificate reloaded from ${settings.certPath}`);
    } catch (err) {
      const failure = err instanceof Error ? err.message : String(err);
      if (failure !== lastFailure) {
        console.warn(`TLS certificate in service kept: ${failure}`);
      }
      lastFailure = failure;
    }
  }, reloadIntervalMs);
  timer.unref();
  server.on('close', () => clearInterval(timer));
  return server;
}

function loopbackPort(env: NodeJS.ProcessEnv): number {
  const port = env.HYPERDX_API_LOOPBACK_PORT || DEFAULT_LOOPBACK_PORT;
  if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
    throw new Error(`HYPERDX_API_LOOPBACK_PORT ${port} is not a port number`);
  }
  return Number(port);
}

/**
 * The API's listener. With TLS on it also takes plain HTTP on the loopback
 * address, for the app's `/api` proxy and the image health check.
 */
export function createApiListener(
  handler: http.RequestListener,
  env: NodeJS.ProcessEnv = process.env,
  reloadIntervalMs?: number,
): http.Server {
  const settings = tlsSettings(env);
  if (!settings) return http.createServer(handler);

  const server = createTlsServer(settings, {}, handler, reloadIntervalMs);
  const port = loopbackPort(env);
  // One server takes both, so its timeouts and graceful shutdown cover both.
  const loopback = net.createServer({ allowHalfOpen: true }, socket => {
    server.emit('secureConnection', socket);
  });
  // The app's proxy and the health check have no other way in.
  loopback.on('error', (err: NodeJS.ErrnoException) => {
    console.error(`The listener on 127.0.0.1:${port} failed: ${err.message}`);
    // The listener outlives a connection it couldn't accept.
    if (err.syscall === 'accept') return;
    // eslint-disable-next-line n/no-process-exit -- an error thrown here is only logged
    process.exit(1);
  });
  server.once('listening', () => {
    loopback.listen(port, '127.0.0.1');
  });
  server.on('close', () => loopback.close());
  return server;
}
