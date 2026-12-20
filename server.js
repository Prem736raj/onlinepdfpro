const express = require('express');
const { rateLimit } = require('express-rate-limit');
const fs = require('node:fs');
const path = require('node:path');
const {
  parseRedirects,
  resolveRedirect,
  resolveStaticFile,
} = require('./scripts/server-routing');

const ROOT_DIR = __dirname;
const BUILT_SITE_DIR = path.join(ROOT_DIR, '_site');
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

function getSiteDir() {
  if (fs.existsSync(path.join(BUILT_SITE_DIR, 'index.html'))) {
    return BUILT_SITE_DIR;
  }
  throw new Error('Missing _site/index.html. Run npm run build before starting the server.');
}

function loadRedirects(siteDir) {
  const candidates = [
    path.join(siteDir, '_redirects'),
    path.join(ROOT_DIR, '_redirects'),
  ];
  for (const filePath of candidates) {
    if (fs.existsSync(filePath)) {
      return parseRedirects(fs.readFileSync(filePath, 'utf8'));
    }
  }
  return new Map();
}

const app = express();
app.disable('x-powered-by');
// Limit static assets and misses alike. Do not trust arbitrary forwarded IPs.
app.use(rateLimit({
  windowMs: 60_000,
  limit: 600,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
}));

const siteDir = getSiteDir();
const redirectRules = loadRedirects(siteDir);

app.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return next();
  }

  const parsedUrl = URL.parse(req.originalUrl, 'http://localhost');
  if (!parsedUrl || parsedUrl.origin !== 'http://localhost') return res.sendStatus(400);
  const redirect = resolveRedirect(parsedUrl.pathname, parsedUrl.search, redirectRules);
  if (redirect) {
    return res.redirect(redirect.status, redirect.location);
  }

  const targetFile = resolveStaticFile(siteDir, parsedUrl.pathname);
  if (targetFile) {
    if (targetFile.endsWith('.webmanifest')) {
      res.type('application/manifest+json');
    } else if (targetFile.endsWith('.wasm')) {
      res.type('application/wasm');
    }

    if (
      targetFile.endsWith('.html') ||
      targetFile.endsWith('.js') ||
      path.basename(targetFile) === 'sw.js' ||
      path.basename(targetFile) === 'release.json'
    ) {
      res.setHeader('Cache-Control', 'no-cache');
    }

    return res.sendFile(targetFile);
  }

  return next();
});

app.use((req, res) => {
  const notFoundPage = path.join(siteDir, '404.html');
  res.status(404);
  if (fs.existsSync(notFoundPage)) {
    return res.sendFile(notFoundPage);
  }
  return res.send('Not Found');
});

app.listen(PORT, HOST, () => {
  const relDir = path.relative(ROOT_DIR, siteDir) || '.';
  console.log(`OnlinePDFPro listening on http://${HOST}:${PORT} (serving ${relDir})`);
});
