// Cloudflare Pages serves static assets without HTTP byte-range support (no Accept-Ranges / 206). Browsers need it to
// seek in video, and Safari/iOS will not play MP4 without it. This Function wraps the static asset for /journey-media/*
// only and answers Range requests itself. Every file is <= 16.4 MiB, so slicing the in-memory body is cheap.
// Free plan: Pages Functions include 100,000 requests/day; no paid service is used.
export async function onRequest({ request, env }) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
  const asset = await env.ASSETS.fetch(new Request(request.url, { method: 'GET' }));
  const headers = new Headers(asset.headers);
  headers.set('Accept-Ranges', 'bytes');
  const range = request.headers.get('Range');
  const m = range && /^bytes=(\d*)-(\d*)$/.exec(range.trim());
  if (!asset.ok || !m) return new Response(request.method === 'HEAD' ? null : asset.body, { status: asset.status, headers });
  const body = await asset.arrayBuffer();
  const size = body.byteLength;
  headers.delete('Content-Encoding');
  let start, end;
  if (m[1] !== '' || m[2] !== '') {
    if (m[1] === '') { start = Math.max(0, size - Number(m[2])); end = size - 1; }
    else { start = Number(m[1]); end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1); }
  }
  if (start === undefined || start >= size || start > end) {
    headers.set('Content-Range', `bytes */${size}`); headers.delete('Content-Length');
    return new Response(null, { status: 416, headers });
  }
  headers.set('Content-Range', `bytes ${start}-${end}/${size}`);
  headers.set('Content-Length', String(end - start + 1));
  return new Response(request.method === 'HEAD' ? null : body.slice(start, end + 1), { status: 206, headers });
}
