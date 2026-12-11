const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_URL = 'http://localhost:3000';

function normalizeServerUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) {
    throw new Error('Enter a valid Omexi server address.');
  }
  let url;
  try { url = new URL(value.trim()); } catch {
    throw new Error('Enter a full address, such as http://localhost:3000.');
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw new Error('Use HTTPS for hosted servers. HTTP is allowed only on this computer.');
  }
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('Use the server address only, without a path, password, query, or fragment.');
  }
  return url.origin;
}

function isServerNavigation(value, serverUrl) {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && url.origin === serverUrl;
  } catch { return false; }
}

function isExternalLink(value) {
  try {
    const url = new URL(value);
    return ['https:', 'http:', 'mailto:'].includes(url.protocol) && !url.username && !url.password;
  } catch { return false; }
}

function readConfig(directory) {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(directory, 'desktop.json'), 'utf8'));
    const bounds = data.bounds;
    return {
      url: normalizeServerUrl(data.url),
      bounds: bounds && Number.isInteger(bounds.width) && Number.isInteger(bounds.height)
        ? {
            width: Math.max(960, Math.min(7680, bounds.width)),
            height: Math.max(640, Math.min(4320, bounds.height)),
            ...(Number.isInteger(bounds.x) && Number.isInteger(bounds.y) ? { x: bounds.x, y: bounds.y } : {})
          }
        : undefined,
      maximized: data.maximized === true
    };
  } catch { return { url: DEFAULT_URL }; }
}

function writeConfig(directory, config) {
  fs.mkdirSync(directory, { recursive: true });
  const target = path.join(directory, 'desktop.json');
  fs.writeFileSync(`${target}.tmp`, JSON.stringify(config, null, 2));
  fs.renameSync(`${target}.tmp`, target);
}

module.exports = { DEFAULT_URL, normalizeServerUrl, isServerNavigation, isExternalLink, readConfig, writeConfig };
