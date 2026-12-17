// A reverse proxy for a workspace's app (docs/workspaces.md, "An app of its own"): what
// atf-web gets under /app/<name>/… (pages, requests, WebSockets), behind its sign-in, sent
// on to a server on this machine (a program the workspace started, e.g. an IDE).
//
//   proxyTo({port, host?, headers?, onUse?}) → {request(req, res, rest), upgrade(req, socket, head, rest)}
//
// `rest` is the path after /app/<name> (with its query). atf-web's cookie and the browser's
// own credentials never reach the target; `headers` are added to every request (a token the
// target checks, so that nothing else on the machine can use it; a value may be a function,
// asked for each request: a token that changes when the target restarts).
import http from 'node:http';
import net from 'node:net';

/** Headers that are the connection's own (not forwarded), and what must not leave atf-web. */
const HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'cookie', 'authorization']);

export function proxyTo({ port, host = '127.0.0.1', headers = {}, onUse = null }) {
  const target = () => (typeof port === 'function' ? port() : port);
  const out = (req, p) => {
    const h = {};
    for (const [k, v] of Object.entries(req.headers)) if (!HOP.has(k.toLowerCase())) h[k] = v;
    h.host = `${host}:${p}`;
    // headers: an object (a value may be a function: asked each time) or a function of none
    for (const [k, v] of Object.entries((typeof headers === 'function' ? headers() : headers) || {})) h[k] = typeof v === 'function' ? v() : v;
    return h;
  };
  return {
    request(req, res, rest) {
      const p = target();
      if (!p) return void res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' }).end('not running\n');
      onUse?.();
      const up = http.request({ host, port: p, method: req.method, path: rest || '/', headers: out(req, p) }, (r) => {
        const h = { ...r.headers };
        delete h['set-cookie']; // the target's cookies would be atf-web's (one origin)
        delete h['service-worker-allowed']; // no service worker with a scope above /app/<name>/: it would control atf-web's pages
        res.writeHead(r.statusCode || 502, h);
        r.pipe(res);
      });
      up.on('error', (e) => {
        if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(`proxy: ${e.message}\n`);
      });
      req.pipe(up);
    },
    upgrade(req, socket, head, rest) {
      const p = target();
      if (!p) return socket.destroy();
      onUse?.();
      const up = net.connect(p, host, () => {
        const h = out(req, p);
        h.connection = 'Upgrade';
        h.upgrade = req.headers.upgrade || 'websocket';
        let msg = `${req.method} ${rest || '/'} HTTP/1.1\r\n`;
        for (const [k, v] of Object.entries(h)) for (const x of Array.isArray(v) ? v : [v]) msg += `${k}: ${x}\r\n`;
        up.write(msg + '\r\n');
        if (head?.length) up.write(head);
        up.pipe(socket);
        socket.pipe(up);
      });
      const end = () => (up.destroy(), socket.destroy());
      up.on('error', end);
      socket.on('error', end);
      up.on('close', () => socket.destroy());
      socket.on('close', () => up.destroy());
    },
  };
}
