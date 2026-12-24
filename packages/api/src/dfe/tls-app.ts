/**
 * DFE: preload for the app process.
 *
 * Next's standalone server opens its port with `http.createServer`, so TLS is
 * applied there, and nothing changes unless a certificate and key are set.
 */
import http from 'http';

import { createTlsServer, tlsSettings } from './tls';

const settings = tlsSettings();
if (settings) {
  const createServer = (
    options: http.ServerOptions | http.RequestListener,
    handler?: http.RequestListener,
  ) =>
    typeof options === 'function'
      ? createTlsServer(settings, {}, options)
      : createTlsServer(settings, options, handler);
  Object.assign(http, { createServer });
}
