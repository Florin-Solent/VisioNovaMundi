import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { basename, dirname, extname, resolve, sep } from 'node:path';

const port = Number(process.env.VNM_PRIVATE_MEDIA_PORT || 4331);
const manifestPath = process.env.VNM_PRIVATE_JOURNEY_PHOTO_MANIFEST;
if (!manifestPath) throw new Error('VNM_PRIVATE_JOURNEY_PHOTO_MANIFEST must point to the private review manifest.');

const privatePhotoRoot = resolve(process.env.VNM_PRIVATE_JOURNEY_PHOTO_DIR || resolve(dirname(manifestPath), 'images'));
const privateManifest = JSON.parse(await readFile(manifestPath, 'utf8'));
const privatePhotoFiles = new Set();
for (const entries of Object.values(privateManifest)) {
  if (!Array.isArray(entries)) continue;
  for (const entry of entries) {
    let url;
    try { url = new URL(String(entry.src || '')); } catch { continue; }
    const match = url.hostname === '127.0.0.1' && url.port === '4331'
      ? url.pathname.match(/^\/images\/([a-f0-9]{20}\.(?:jpe?g|png|webp))$/i)
      : null;
    if (match) privatePhotoFiles.add(match[1]);
  }
}
if (Object.keys(privateManifest).length !== 117 || privatePhotoFiles.size !== 213) {
  throw new Error(`Unexpected private photo assembly: ${Object.keys(privateManifest).length} destination-year groups, ${privatePhotoFiles.size} unique private images.`);
}

// Keep the pre-existing limited illustrative review set available during the
// preview. These files remain independently allowlisted from the approved V3
// photographic assembly.
const supplementaryRoot = resolve('output/release-qa/early-romanian-photo-review');
const supplementaryImageRoot = resolve(supplementaryRoot, 'images');
const approvals = JSON.parse(await readFile(resolve(supplementaryRoot, 'approval-register.json'), 'utf8'));
const commons = await readFile(resolve(supplementaryRoot, 'commons-register.json'), 'utf8').then(JSON.parse).catch(() => []);
const supplementaryFiles = new Set([
  ...approvals.map(record => basename(record.thumbnail)),
  ...commons.map(record => basename(record.filename)),
]);
const allowedOrigins = new Set(['http://127.0.0.1:4323']);
const mime = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
};

const server = createServer(async (request, response) => {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { allow: 'GET, HEAD', 'content-type': 'text/plain; charset=utf-8' }).end('Method not allowed');
    return;
  }

  let url;
  try { url = new URL(request.url || '/', `http://127.0.0.1:${port}`); }
  catch { response.writeHead(400).end('Bad request'); return; }

  if (url.pathname === '/healthz') {
    const body = JSON.stringify({
      service: 'private-journey-media',
      private: true,
      host: '127.0.0.1',
      port,
      privatePhotoFiles: privatePhotoFiles.size,
      supplementaryFiles: supplementaryFiles.size,
      sampleFile: [...privatePhotoFiles].sort()[0],
    });
    response.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': Buffer.byteLength(body),
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    response.end(request.method === 'HEAD' ? undefined : body);
    return;
  }

  const origin = request.headers.origin;
  if (origin && !allowedOrigins.has(origin)) {
    response.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' }).end('Private local preview only');
    return;
  }
  if (!url.pathname.startsWith('/images/')) {
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Not found');
    return;
  }

  let name;
  try { name = decodeURIComponent(url.pathname.slice('/images/'.length)); }
  catch { response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' }).end('Bad request'); return; }

  const root = privatePhotoFiles.has(name) ? privatePhotoRoot
    : supplementaryFiles.has(name) ? supplementaryImageRoot
    : null;
  if (!root || basename(name) !== name) {
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Not found');
    return;
  }

  const file = resolve(root, name);
  if (!file.startsWith(`${root}${sep}`)) {
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Not found');
    return;
  }
  try {
    const info = await stat(file);
    if (!info.isFile()) throw new Error('Not a file');
    const headers = {
      'content-type': mime[extname(file).toLowerCase()] || 'application/octet-stream',
      'content-length': info.size,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    };
    if (request.method === 'HEAD') { response.writeHead(200, headers).end(); return; }
    const bytes = await readFile(file);
    response.writeHead(200, { ...headers, 'content-length': bytes.length }).end(bytes);
  } catch {
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Not found');
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(`Private Journey media preview: ${privatePhotoFiles.size} approved photos, loopback-only on 127.0.0.1:${port}.`);
});
