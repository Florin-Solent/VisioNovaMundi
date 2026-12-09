// Private, loopback-only media server for the Journey documentary preview.
// Serves only Florin's own photographs, video stills and clips that are listed in
// the private register built from his Facebook archive. Nothing here is public:
// the register and media live in output/private-preview-runtime/ (gitignored).
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { basename, dirname, extname, resolve, sep } from 'node:path';

const port = Number(process.env.VNM_PRIVATE_MEDIA_PORT || 4331);
const registerPath = process.env.VNM_PRIVATE_MEDIA_REGISTER;
if (!registerPath) throw new Error('VNM_PRIVATE_MEDIA_REGISTER must point to the private media register.');
const mediaRoot = resolve(dirname(registerPath), 'media');
// Films are served straight from the original Facebook archive instead of duplicated copies.
const originalsRoot = resolve(process.env.VNM_PRIVATE_MEDIA_ORIGINALS || 'work/personal-restoration/originals');
const register = JSON.parse(await readFile(registerPath, 'utf8'));
const allowed = new Set();
for (const card of Object.values(register)) {
  for (const photo of [...(card.photos || []), ...(card.support || [])]) allowed.add(photo.file);
  for (const video of card.videos || []) { allowed.add(video.file); allowed.add(video.poster); }
}
const allowedOrigins = new Set(['http://127.0.0.1:4323']);
const mime = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.mp4': 'video/mp4' };
const text = (response, code, body) => response.writeHead(code, { 'content-type': 'text/plain; charset=utf-8' }).end(body);

const server = createServer(async (request, response) => {
  if (request.method !== 'GET' && request.method !== 'HEAD') return text(response, 405, 'Method not allowed');
  let url;
  try { url = new URL(request.url || '/', `http://127.0.0.1:${port}`); } catch { return text(response, 400, 'Bad request'); }
  if (url.pathname === '/healthz') {
    const body = JSON.stringify({ service: 'private-journey-media', private: true, host: '127.0.0.1', port, cards: Object.keys(register).length, files: allowed.size });
    response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(request.method === 'HEAD' ? undefined : body);
    return;
  }
  const origin = request.headers.origin;
  if (origin && !allowedOrigins.has(origin)) return text(response, 403, 'Private local preview only');
  if (!url.pathname.startsWith('/images/')) return text(response, 404, 'Not found');
  let name;
  try { name = decodeURIComponent(url.pathname.slice('/images/'.length)); } catch { return text(response, 400, 'Bad request'); }
  if (!allowed.has(name) || basename(name) !== name) return text(response, 404, 'Not found');
  const film = /^v-(\d+)\.mp4$/.exec(name);
  const root = film ? originalsRoot : mediaRoot;
  const file = resolve(root, film ? `${film[1]}.mp4` : name);
  if (!file.startsWith(`${root}${sep}`)) return text(response, 404, 'Not found');
  let info;
  try { info = await stat(file); if (!info.isFile()) throw new Error(); } catch { return text(response, 404, 'Not found'); }
  const headers = { 'content-type': mime[extname(file).toLowerCase()] || 'application/octet-stream', 'cache-control': 'private, max-age=3600', 'accept-ranges': 'bytes', 'x-content-type-options': 'nosniff' };
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range || '');
  if (range) {
    let start = range[1] ? Number(range[1]) : info.size - Number(range[2]);
    let end = range[1] && range[2] ? Number(range[2]) : info.size - 1;
    if (!range[1]) end = info.size - 1;
    if (start < 0 || start >= info.size || end < start) {
      response.writeHead(416, { 'content-range': `bytes */${info.size}` }).end();
      return;
    }
    end = Math.min(end, info.size - 1);
    response.writeHead(206, { ...headers, 'content-length': end - start + 1, 'content-range': `bytes ${start}-${end}/${info.size}` });
    if (request.method === 'HEAD') return response.end();
    createReadStream(file, { start, end }).pipe(response);
    return;
  }
  response.writeHead(200, { ...headers, 'content-length': info.size });
  if (request.method === 'HEAD') return response.end();
  createReadStream(file).pipe(response);
});

server.listen(port, '127.0.0.1', () => {
  console.log(`Private Journey media preview: ${allowed.size} files for ${Object.keys(register).length} destination-years, loopback-only on 127.0.0.1:${port}.`);
});
