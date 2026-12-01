const fs = require('node:fs');
const path = require('node:path');

/**
 * Parse Cloudflare Pages-style _redirects file into a lookup Map.
 * @param {string} content
 * @returns {Map<string, { to: string, status: number }>}
 */
function parseRedirects(content) {
  const rules = new Map();
  if (typeof content !== 'string') return rules;

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 2) continue;

    const from = parts[0];
    const to = parts[1];
    const parsedStatus = parts[2] ? Number.parseInt(parts[2], 10) : 301;
    const status = Number.isInteger(parsedStatus) && parsedStatus >= 300 && parsedStatus < 400
      ? parsedStatus
      : 301;

    if (from.startsWith('/') && to.startsWith('/')) {
      rules.set(from, { to, status });
    }
  }
  return rules;
}

/**
 * Match a request pathname against parsed redirect rules, preserving query strings.
 * @param {string} pathname
 * @param {string} search
 * @param {Map<string, { to: string, status: number }>} rules
 * @returns {{ location: string, status: number } | null}
 */
function resolveRedirect(pathname, search, rules) {
  if (!rules || typeof pathname !== 'string') return null;
  const match = rules.get(pathname);
  if (!match) return null;
  const query = typeof search === 'string' && search.startsWith('?') ? search : '';
  return {
    location: `${match.to}${query}`,
    status: match.status,
  };
}

/**
 * Safely resolve a clean URL pathname to a file inside siteDir.
 * Prefers `<path>.html` over directory redirects so routes like `/tools`
 * (which have both `tools.html` and `tools/`) serve `tools.html` cleanly.
 *
 * @param {string} siteDir
 * @param {string} pathname
 * @returns {string | null}
 */
function resolveStaticFile(siteDir, pathname) {
  if (typeof pathname !== 'string' || !pathname.startsWith('/')) return null;

  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }

  if (decoded.includes('\0')) return null;

  const rootDir = path.resolve(siteDir);
  const relativePath = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');

  const candidates = [];
  if (decoded === '/') {
    candidates.push('index.html');
  } else {
    const trimmed = relativePath.replace(/\/+$/, '');
    if (!trimmed) {
      candidates.push('index.html');
    } else {
      // Exact file first (assets, .css, .js, .png, .json, etc.)
      candidates.push(trimmed);
      // Clean URL `.html` resolution (handles `/tools` -> `tools.html` even when `tools/` dir exists)
      if (!path.extname(trimmed)) {
        candidates.push(`${trimmed}.html`);
      }
      // Directory index fallback
      candidates.push(path.join(trimmed, 'index.html'));
    }
  }

  for (const candidate of candidates) {
    const resolved = path.resolve(rootDir, candidate);
    if (resolved !== rootDir && !resolved.startsWith(`${rootDir}${path.sep}`)) {
      return null;
    }
    try {
      if (fs.statSync(resolved).isFile()) {
        return resolved;
      }
    } catch {
      // Try next candidate
    }
  }

  return null;
}

module.exports = {
  parseRedirects,
  resolveRedirect,
  resolveStaticFile,
};
