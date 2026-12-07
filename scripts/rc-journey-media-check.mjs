// RC media acceptance for /journey/: playback + seeking, galleries, credits, privacy, integrity, performance, axe.
// Local mode (default): serves dist with HTTP Range support and checks the built output.
// Hosted mode: HOSTED_URL=https://<preview>.pages.dev [JOURNEY_MEDIA_HOST=https://media.visionovamundi.com/journey/v1] tests a deployed
// Cloudflare Pages preview (same-origin media by default); same browser checks, plus a remote sha256 check of all manifest media files.
// Serves dist with HTTP Range support. Uses the pinned external Playwright, like release-check.mjs.
import { createServer } from 'node:http';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { join, resolve, extname, sep } from 'node:path';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url);
const PW = '1.64.0-alpha-1790635538000';
const manifest = JSON.parse(readFileSync('src/data/journey-media-manifest.json', 'utf8'));
const expected = new Set(Object.keys(manifest.files));
const HOSTED = (process.env.HOSTED_URL || '').replace(/\/$/, '');
// Same-origin by default (Cloudflare Pages static assets). JOURNEY_MEDIA_HOST selects the optional R2 media domain instead.
const MEDIA_ROOT = (process.env.JOURNEY_MEDIA_HOST || `${HOSTED}/journey-media`).replace(/\/$/, '');
const MEDIA_PART = process.env.JOURNEY_MEDIA_HOST ? `/journey/${manifest.version}/` : '/journey-media/';
const failures = [], notes = [];
const fail = (m) => { failures.push(m); console.error('FAIL', m); };
const note = (m) => { notes.push(m); console.log(m); };

async function pw() {
  const c = [];
  if (process.env.VNM_PLAYWRIGHT_MODULE) c.push(resolve(process.env.VNM_PLAYWRIGHT_MODULE));
  try { c.push(require.resolve('playwright')); } catch {}
  const cache = join(execFileSync(process.platform === 'win32' ? 'cmd.exe' : 'npm', process.platform === 'win32' ? ['/d', '/s', '/c', 'npm config get cache'] : ['config', 'get', 'cache'], { encoding: 'utf8' }).trim(), '_npx');
  if (existsSync(cache)) for (const f of await readdir(cache)) c.push(join(cache, f, 'node_modules', 'playwright', 'index.js'));
  for (const p of c) { try { if (JSON.parse(await readFile(join(p, '..', 'package.json'), 'utf8')).version === PW) return require(p); } catch {} }
  throw new Error('Pinned Playwright ' + PW + ' not found');
}
const root = resolve('dist');
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.mp4': 'video/mp4', '.json': 'application/json', '.woff2': 'font/woff2', '.webm': 'video/webm' };
const served = [];
const server = createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let f = resolve(root, '.' + p + (p.endsWith('/') ? 'index.html' : extname(p) ? '' : '/index.html'));
  if (!f.startsWith(root + sep) || !existsSync(f) || !statSync(f).isFile()) { res.writeHead(404); return res.end('nf'); }
  const size = statSync(f).size, h = { 'Content-Type': types[extname(f)] || 'application/octet-stream', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' };
  served.push(p);
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
  if (m) { const s = m[1] === '' ? size - +m[2] : +m[1], e = m[1] !== '' && m[2] !== '' ? Math.min(+m[2], size - 1) : size - 1; res.writeHead(206, { ...h, 'Content-Range': `bytes ${s}-${e}/${size}`, 'Content-Length': e - s + 1 }); return createReadStream(f, { start: s, end: e }).pipe(res); }
  res.writeHead(200, { ...h, 'Content-Length': size }); if (req.method === 'HEAD') return res.end(); createReadStream(f).pipe(res);
});
if (!HOSTED) await new Promise((d) => server.listen(0, '127.0.0.1', d));
const base = HOSTED || `http://127.0.0.1:${server.address().port}`;

// 1. Integrity of the built output against the manifest (no extras, nothing missing, checksums).
const outDir = join(root, 'journey-media');
if (HOSTED) {
  let ok = 0;
  for (const n of expected) {
    const r = await fetch(`${MEDIA_ROOT}/${encodeURIComponent(n)}`);
    if (r.status !== 200) { fail(`remote ${r.status} ${n}`); continue; }
    if (createHash('sha256').update(Buffer.from(await r.arrayBuffer())).digest('hex') !== manifest.files[n].sha256) fail('remote checksum ' + n); else ok++;
  }
  note(`Remote integrity: ${ok}/${expected.size} objects match the manifest through ${MEDIA_ROOT}`);
} else if (!existsSync(outDir)) fail('dist/journey-media missing (run with JOURNEY_MEDIA_BASE=/journey-media)');
else {
  const present = new Set(await readdir(outDir));
  for (const n of present) if (!expected.has(n)) fail('unlisted file in build: ' + n);
  for (const n of expected) {
    if (!present.has(n)) { fail('missing ' + n); continue; }
    if (createHash('sha256').update(readFileSync(join(outDir, n))).digest('hex') !== manifest.files[n].sha256) fail('checksum ' + n);
  }
  note(`Integrity: ${present.size} built files vs ${expected.size} manifest entries`);
}
const html = HOSTED ? await (await fetch(HOSTED + '/journey/')).text() : readFileSync(join(root, 'journey', 'index.html'), 'utf8');
if (/review-media|:4331|127\.0\.0\.1|private_register|year to verify/.test(html) && !HOSTED) fail('private/preview marker in journey HTML');
const refs = new Set([...html.matchAll(process.env.JOURNEY_MEDIA_HOST ? new RegExp(MEDIA_ROOT.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '/([^"\'\\s)&;<]+)', 'g') : /\/journey-media\/([^"'\s)&;<]+)/g)].map((m) => decodeURIComponent(m[1])));
for (const r of refs) if (!expected.has(r)) fail('HTML references unlisted media ' + r);
if (refs.size !== expected.size) fail(`HTML references ${refs.size} files, manifest has ${expected.size}`);

const { chromium } = await pw();
let browser = await chromium.launch({ headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'] });
let probe = await browser.newPage();
const canMp4 = await probe.evaluate(() => document.createElement('video').canPlayType('video/mp4; codecs="avc1.42E01E, mp4a.40.2"'));
await probe.close();
let engine = 'bundled Chromium ' + browser.version();
if (!canMp4) { await browser.close(); browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--autoplay-policy=no-user-gesture-required'] }); engine = 'Microsoft Edge ' + browser.version(); }
note('Playback engine: ' + engine + ' (H.264 ' + (canMp4 ? 'native' : 'via Edge') + ')');
const axeSrc = existsSync('output/release-qa/axe-core/package/axe.min.js') ? readFileSync('output/release-qa/axe-core/package/axe.min.js', 'utf8') : null;

for (const [label, vp, mobile] of [['desktop', { width: 1440, height: 900 }, false], ['mobile', { width: 390, height: 844 }, true]]) {
  const ctx = await browser.newContext({ viewport: vp, isMobile: mobile, hasTouch: mobile });
  const page = await ctx.newPage();
  const reqs = [], errs = [];
  page.on('request', (r) => reqs.push(r.url()));
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  page.on('pageerror', (e) => errs.push(String(e)));
  await page.addInitScript(() => { window.__lcp = 0; window.__cls = 0; new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lcp = e.startTime; }).observe({ type: 'largest-contentful-paint', buffered: true }); new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__cls += e.value; }).observe({ type: 'layout-shift', buffered: true }); });
  await page.goto(base + '/journey/', { waitUntil: 'load', timeout: 60000 });
  await page.waitForTimeout(1500);
  const perf = await page.evaluate(() => ({ lcp: Math.round(window.__lcp), cls: +window.__cls.toFixed(3), dcl: Math.round(performance.timing.domContentLoadedEventEnd - performance.timing.navigationStart) }));
  const initialMedia = reqs.filter((u) => u.includes(MEDIA_PART));
  const initialMp4 = initialMedia.filter((u) => u.endsWith('.mp4'));
  note(`[${label}] initial load: LCP ${perf.lcp} ms, CLS ${perf.cls}, DCL ${perf.dcl} ms, ${initialMedia.length} media requests, ${initialMp4.length} film downloads`);
  if (initialMp4.length > 0) fail(`[${label}] ${initialMp4.length} films downloaded before play`);
  if (perf.cls > 0.25) fail(`[${label}] CLS ${perf.cls}`);
  if (perf.lcp > 6000) fail(`[${label}] LCP ${perf.lcp} ms`);
  const bytes = initialMedia.reduce((a, u) => a + (manifest.files[decodeURIComponent(u.split('/').pop())]?.bytes || 0), 0);
  if (bytes > 20e6) fail(`[${label}] initial media ${(bytes / 1e6).toFixed(1)} MB`);

  // Expanded galleries: open a spread of chapters like a visitor and require their lazy images to load without any override.
  const detailCount = await page.locator('details.story-details').count();
  const picks = [...new Set([0, 1, 2, 3, 4, 5].map((i) => Math.floor((i * (detailCount - 1)) / 5)))];
  let expandedOk = 0, expandedImgs = 0;
  for (const idx of picks) {
    const d = page.locator('details.story-details').nth(idx);
    await d.evaluate((el) => {
      // Drive the real UI: choose the chapter's year, then its country tab, then open the story.
      const yp = el.closest('[data-year-panel]'), cp = el.closest('[data-country-panel]');
      document.querySelector(`[data-year-choice="${yp.dataset.yearPanel}"]`)?.click();
      document.querySelector(`[data-year-panel="${yp.dataset.yearPanel}"] [data-country-tab="${cp.dataset.countryPanel}"]`)?.click();
      el.open = true;
    });
    if ((await d.locator('.photo-gallery').count()) && await d.locator('.photo-gallery').first().isHidden().catch(() => false)) fail(`[${label}] expanded gallery ${idx}: panel still hidden after selecting its year and country`);
    await d.scrollIntoViewIfNeeded().catch(() => {});
    const imgs = d.locator('.photo-gallery img:not(.backdrop)');
    const n = await imgs.count();
    let ok = true;
    for (let i = 0; i < n; i++) {
      const im = imgs.nth(i);
      await im.scrollIntoViewIfNeeded().catch(() => {});
      const loaded = await im.evaluate((el) => new Promise((r) => { const t = setTimeout(() => r(false), 12000); const done = () => { clearTimeout(t); r(el.naturalWidth > 0); }; el.complete ? done() : (el.onload = done, el.onerror = () => { clearTimeout(t); r(false); }); }));
      expandedImgs++; if (!loaded) ok = false;
    }
    if (ok) expandedOk++; else fail(`[${label}] expanded gallery ${idx}: image did not load on expand`);
  }
  note(`[${label}] expanded galleries loaded lazily: ${expandedOk}/${picks.length} chapters, ${expandedImgs} images`);

  // Galleries: force-load every image and check it decodes; all must be from the manifest.
  const gal = await page.evaluate(async (__PART__) => {
    const imgs = [...document.querySelectorAll('img')].filter((i) => i.src.includes(__PART__));
    imgs.forEach((i) => { i.loading = 'eager'; });
    await Promise.all(imgs.map((i) => i.complete ? 0 : new Promise((r) => { i.onload = i.onerror = r; })));
    return { total: imgs.length, broken: imgs.filter((i) => !i.naturalWidth).map((i) => i.src) };
  }, MEDIA_PART);
  note(`[${label}] gallery images decoded: ${gal.total - gal.broken.length}/${gal.total}`);
  if (gal.broken.length) fail(`[${label}] broken images: ${gal.broken.slice(0, 3)}`);
  const unknown = reqs.filter((u) => u.includes(MEDIA_PART) && !expected.has(decodeURIComponent(u.split('/').pop())));
  if (unknown.length) fail(`[${label}] request for unlisted media ${unknown[0]}`);
  const external = reqs.filter((u) => !u.startsWith(base) && !(HOSTED && u.startsWith(MEDIA_ROOT)) && !u.startsWith('data:') && !u.startsWith('blob:'));
  if (external.length) fail(`[${label}] external requests: ${external.slice(0, 3)}`);

  // Lightbox + credits
  const credit = await page.evaluate(() => { const b = [...document.querySelectorAll('[data-lightbox-license]')].filter((x) => x.dataset.lightboxSource); return { supportPhotos: b.length, credited: b.filter((x) => /Photo: .+ · .+/.test(x.dataset.lightboxCredit || '')).length }; });
  note(`[${label}] licensed photographs with credit + source: ${credit.credited}/${credit.supportPhotos}`);
  if (credit.supportPhotos < 19 || credit.credited !== credit.supportPhotos) fail(`[${label}] supporting photo attribution ${credit.credited}/${credit.supportPhotos}`);
  const lb = await page.evaluate(async () => { const b = document.querySelector('button.photo-open[data-lightbox-src]'); b.click(); await new Promise((r) => setTimeout(r, 600)); const d = document.querySelector('[data-photo-dialog]'); const ok = d.open && !!d.querySelector('[data-dialog-image]').getAttribute('src'); d.close(); return ok; });
  if (!lb) fail(`[${label}] lightbox did not open`);

  // Film playback + seeking: every film is range-checked over HTTP; a spread is played in the browser.
  const films = await page.evaluate(() => [...document.querySelectorAll('button.film-play[data-film-src]')].map((b) => b.dataset.filmSrc));
  const featured = await page.evaluate(() => [...document.querySelectorAll('.motion-card video source')].map((s) => s.getAttribute('src')));
  note(`[${label}] films in page: ${films.length} playable buttons, ${featured.length} featured clips`);
  const allFilms = new Set([...films, ...featured].filter(Boolean).map((u) => new URL(u, base).href));
  let seekOk = 0;
  for (const p of allFilms) {
    const name = decodeURIComponent(new URL(p).pathname.split('/').pop());
    const r = await fetch(p, { headers: { Range: 'bytes=100-299' } });
    const len = (await r.arrayBuffer()).byteLength;
    if (r.status !== 206 || len !== 200 || r.headers.get('content-type') !== 'video/mp4') fail(`[${label}] range/MIME ${name}: ${r.status} ${r.headers.get('content-type')}`); else seekOk++;
  }
  note(`[${label}] Range/MIME OK for ${seekOk}/${allFilms.size} films`);
  const sample = [...films].filter((_, i, a) => i % Math.max(1, Math.floor(a.length / 10)) === 0).slice(0, 10);
  let played = 0;
  for (const src of sample) {
    const r = await page.evaluate(async (s) => {
      const btn = [...document.querySelectorAll('button.film-play')].find((b) => b.dataset.filmSrc === s);
      btn.closest('details')?.setAttribute('open', ''); const parent = btn.parentElement; btn.scrollIntoView({ block: 'center' }); btn.click();
      const v = await new Promise((ok, no) => { const t = setTimeout(() => no(new Error('no video element')), 8000); const i = setInterval(() => { const x = parent.querySelector('video.film-playing'); if (x) { clearInterval(i); clearTimeout(t); ok(x); } }, 50); });
      await new Promise((ok, no) => { if (v.readyState >= 1) return ok(); v.onloadedmetadata = ok; v.onerror = () => no(new Error('media error ' + v.error?.code)); setTimeout(() => no(new Error('metadata timeout')), 15000); });
      const duration = v.duration; v.muted = true;
      v.currentTime = duration / 2;
      await new Promise((ok, no) => { v.onseeked = ok; setTimeout(() => no(new Error(`seek timeout (readyState ${v.readyState}, network ${v.networkState}, buffered ${v.buffered.length ? v.buffered.end(0).toFixed(1) : 0}s, duration ${duration})`)), 15000); });
      const seeked = v.currentTime; const before = v.currentTime;
      await v.play(); await new Promise((o) => setTimeout(o, 1200));
      const advanced = v.currentTime > before; v.pause();
      return { duration, seeked, advanced };
    }, src).catch((e) => ({ error: String(e) }));
    if (r.error || !(r.duration > 0) || Math.abs(r.seeked - r.duration / 2) > 1 || !r.advanced) fail(`[${label}] playback ${src}: ${JSON.stringify(r)}`); else played++;
  }
  note(`[${label}] browser playback + seek OK for ${played}/${sample.length} sampled films`);
  if (axeSrc) {
    await page.addScriptTag({ content: axeSrc });
    const ax = await page.evaluate(async () => (await axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa'] })).violations.filter((v) => ['serious', 'critical'].includes(v.impact)).map((v) => `${v.id}(${v.nodes.length}) ${v.nodes.slice(0, 3).map((n) => n.target.join(' ') + ' :: ' + (n.any[0]?.message || n.failureSummary || '').slice(0, 160)).join(' | ')}`));
    note(`[${label}] axe serious/critical: ${ax.length ? ax.join(', ') : 'none'}`);
    if (ax.length) fail(`[${label}] axe ${ax.join(', ')}`);
  } else fail('axe-core missing');
  if (errs.length) fail(`[${label}] console errors: ${errs.slice(0, 3).join(' | ')}`);
  await ctx.close();
}
await browser.close(); if (!HOSTED) server.close();
console.log(failures.length ? `\nRC MEDIA CHECK FAILED (${failures.length})` : '\nRC MEDIA CHECK PASSED');
process.exit(failures.length ? 1 : 0);
