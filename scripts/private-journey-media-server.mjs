import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { basename, extname, resolve, sep } from 'node:path';

const base = resolve('output/release-qa/early-romanian-photo-review');
const imageRoot = resolve(base, 'images');
const records = JSON.parse(await readFile(resolve(base, 'approval-register.json'), 'utf8'));
const commonsRecords = await readFile(resolve(base, 'commons-register.json'), 'utf8')
  .then(JSON.parse)
  .catch(() => []);
const allowed = new Set([
  ...records.map(record => basename(record.thumbnail)),
  ...commonsRecords.map(record => basename(record.filename)),
]);
const mime = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };

const server = createServer(async (request, response) => {
  const origin = request.headers.origin || '';
  if (origin && !['http://127.0.0.1:4322', 'http://localhost:4322'].includes(origin)) {
    response.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' }).end('Local Journey preview only');
    return;
  }
  response.setHeader('access-control-allow-origin', origin);
  response.setHeader('vary', 'origin');
  const name = decodeURIComponent(new URL(request.url || '/', 'http://127.0.0.1').pathname).replace(/^\/images\//, '');
  const file = resolve(imageRoot, name);
  if (!allowed.has(name) || basename(name) !== name || !file.startsWith(imageRoot + sep)) {
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Not found');
    return;
  }
  try {
    const bytes = await readFile(file);
    response.writeHead(200, { 'content-type': mime[extname(file).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }).end(bytes);
  } catch {
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Not found');
  }
});

server.listen(4330, '127.0.0.1', () => console.log('Private Journey illustration review media is available at http://127.0.0.1:4330 on this device only.'));
