// Tiny zero-dependency static server for the Spotify Genre Mapper.
// Serves the app over http://127.0.0.1:8888 so Spotify's OAuth redirect
// (PKCE, loopback) has a real, secure-context origin to return to.
// No npm install required — pure Node stdlib.

const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const PORT = 8888;
const HOST = '127.0.0.1';
const ROOT = __dirname;

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

const server = http.createServer((req, res) => {
  // Strip query string (the OAuth ?code=... lands here) and map to a file.
  let urlPath = decodeURIComponent(req.url.split('?')[0]);
  if (urlPath === '/' || urlPath === '') urlPath = '/index.html';

  const filePath = path.join(ROOT, path.normalize(urlPath));
  // Prevent path traversal outside the app folder.
  if (!filePath.startsWith(ROOT)) {
    res.writeHead(403).end('Forbidden');
    return;
  }

  fs.readFile(filePath, (err, data) => {
    if (err) {
      // Unknown path -> serve the app shell so client-side routing/redirect works.
      fs.readFile(path.join(ROOT, 'index.html'), (e2, shell) => {
        if (e2) { res.writeHead(404).end('Not found'); return; }
        res.writeHead(200, { 'Content-Type': TYPES['.html'] }).end(shell);
      });
      return;
    }
    const type = TYPES[path.extname(filePath)] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type }).end(data);
  });
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`\nPort ${PORT} is already in use.`);
    console.error(`The app may already be running — open http://${HOST}:${PORT}/ in your browser.\n`);
  } else {
    console.error(err);
  }
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  const url = `http://${HOST}:${PORT}/`;
  console.log(`\n  Spotify Genre Mapper running at ${url}`);
  console.log(`  Leave this window open. Close it to stop the app.\n`);
  // Open the default browser (Windows). Harmless no-op message if it can't.
  try {
    spawn('cmd', ['/c', 'start', '""', url], { stdio: 'ignore', detached: true }).unref();
  } catch (_) {
    console.log(`  Open this in your browser: ${url}`);
  }
});
