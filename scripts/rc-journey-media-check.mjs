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

async function waitForStableExpansion(details, label) {
  return details.evaluate((el, name) => new Promise((resolve, reject) => {
    const started = performance.now();
    let previous = -1;
    let stableFrames = 0;
    const check = () => {
      const style = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      const visible = el.open && style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
      const size = rect.height;
      stableFrames = visible && Math.abs(size - previous) < 0.25 ? stableFrames + 1 : 0;
      previous = size;
      if (stableFrames >= 4) return resolve({ height: Number(size.toFixed(2)), elapsedMs: Math.round(performance.now() - started) });
      if (performance.now() - started > 8000) return reject(new Error(`${name}: expanded details did not reach a visible, stable layout within 8 seconds`));
      requestAnimationFrame(check);
    };
    requestAnimationFrame(check);
  }), label);
}

async function waitForDecodedImage(image, label) {
  await image.scrollIntoViewIfNeeded().catch(() => {});
  return image.evaluate(async (el, name) => {
    try {
      await Promise.race([
        el.decode(),
        new Promise((_, reject) => setTimeout(() => reject(new Error(`${name}: image decode timed out after 12 seconds`)), 12000)),
      ]);
      return el.complete && el.naturalWidth > 0;
    } catch (error) {
      throw new Error(`${name}: ${error.message}`);
    }
  }, label);
}

async function findVisibleYearChoice(page, year) {
  const choices = await page.locator('[data-year-choice]').all();
  for (const choice of choices) {
    if (await choice.getAttribute('data-year-choice') === year && await choice.isVisible()) return choice;
  }
  if (page.viewportSize().width <= 680) {
    const menu = page.locator('.all-years');
    if (!(await menu.evaluate((el) => el.open))) await menu.locator('summary').click();
    for (const choice of await page.locator('[data-year-choice]').all()) {
      if (await choice.getAttribute('data-year-choice') === year && await choice.isVisible()) return choice;
    }
  }
  throw new Error(`Year ${year} has no visible selection control`);
}

async function selectChapter(page, details, label) {
  const ids = await details.evaluate((el) => ({
    year: el.closest('[data-year-panel]')?.getAttribute('data-year-panel'),
    country: el.closest('[data-country-panel]')?.getAttribute('data-country-panel'),
  }));
  if (!ids.year || !ids.country) throw new Error(`${label}: chapter is missing its year or country panel`);
  const yearChoice = await findVisibleYearChoice(page, ids.year);
  await yearChoice.click();
  const yearPanels = await page.locator('[data-year-panel]').all();
  let yearPanel;
  for (const panel of yearPanels) if (await panel.getAttribute('data-year-panel') === ids.year) { yearPanel = panel; break; }
  if (!yearPanel || !(await yearPanel.isVisible())) throw new Error(`${label}: year ${ids.year} was not selected visibly`);
  const tabs = await yearPanel.locator('[data-country-tab]').all();
  let countryTab;
  for (const tab of tabs) if (await tab.getAttribute('data-country-tab') === ids.country && await tab.isVisible()) { countryTab = tab; break; }
  if (!countryTab) throw new Error(`${label}: country ${ids.country} has no visible tab in ${ids.year}`);
  await countryTab.click();
  if (await countryTab.getAttribute('aria-selected') !== 'true') throw new Error(`${label}: country ${ids.country} did not become selected`);
  if (await details.evaluate((el) => Boolean(el.closest('[data-country-panel]')?.hidden))) throw new Error(`${label}: destination country panel is hidden after selection`);
  return ids;
}

async function openFilm(page, src, label, { select = true } = {}) {
  const buttons = await page.locator('button.film-play[data-film-src]').all();
  let button;
  for (const candidate of buttons) if (await candidate.getAttribute('data-film-src') === src) { button = candidate; break; }
  if (!button) throw new Error(`${label}: film button not found for ${src}`);
  const details = button.locator('xpath=ancestor::details[contains(concat(" ",normalize-space(@class)," ")," story-details ")][1]');
  if (select) await selectChapter(page, details, label);
  else {
    const visibleState = await button.evaluate((el) => ({ yearHidden: el.closest('[data-year-panel]')?.hidden, countryHidden: el.closest('[data-country-panel]')?.hidden }));
    if (visibleState.yearHidden || visibleState.countryHidden) throw new Error(`${label}: refusing to play a film in a hidden year/country panel`);
  }
  await details.scrollIntoViewIfNeeded();
  if (!(await details.evaluate((el) => el.open))) await details.locator('summary').click();
  await waitForStableExpansion(details, `${label} chapter expansion`);
  // Resolve the unique button again after the panel changes, then require it to be visible before playback.
  let activeButton;
  for (const candidate of await page.locator('button.film-play[data-film-src]').all()) {
    if (await candidate.getAttribute('data-film-src') === src) { activeButton = candidate; break; }
  }
  if (!activeButton || !(await activeButton.isVisible())) throw new Error(`${label}: film is not visible inside the active chapter`);
  await activeButton.scrollIntoViewIfNeeded();
  const selected = await activeButton.evaluate((el) => ({
    year: el.closest('[data-year-panel]')?.getAttribute('data-year-panel'),
    country: el.closest('[data-country-panel]')?.getAttribute('data-country-panel'),
    yearHidden: el.closest('[data-year-panel]')?.hidden,
    countryHidden: el.closest('[data-country-panel]')?.hidden,
    storyOpen: el.closest('details.story-details')?.open,
  }));
  if (selected.yearHidden || selected.countryHidden || !selected.storyOpen) throw new Error(`${label}: selected film is not in the visible active story panel`);
  await activeButton.click();
  const expectedSrc = new URL(src, base).href;
  await page.waitForFunction((wanted) => [...document.querySelectorAll('video.film-playing')].some((el) => el.src === wanted), expectedSrc, { timeout: 8000 });
  let video;
  for (const candidate of await page.locator('video.film-playing').all()) if (await candidate.evaluate((el) => el.src) === expectedSrc) { video = candidate; break; }
  if (!video) throw new Error(`${label}: clicked film did not create its video player`);
  await video.evaluate((el) => new Promise((resolve, reject) => {
    if (el.error) return reject(new Error(`media error ${el.error.code}`));
    if (!el.paused && el.readyState >= 2) return resolve();
    const timer = setTimeout(() => reject(new Error('visible film did not begin playback within 15 seconds')), 15000);
    el.addEventListener('playing', () => { clearTimeout(timer); resolve(); }, { once: true });
    el.addEventListener('error', () => { clearTimeout(timer); reject(new Error(`media error ${el.error?.code}`)); }, { once: true });
  }));
  const duration = await video.evaluate((el) => el.duration);
  if (!(duration > 0)) throw new Error(`${label}: film metadata has no valid duration`);
  await video.evaluate((el) => new Promise((resolve, reject) => {
    const target = el.duration / 2;
    const timer = setTimeout(() => reject(new Error(`seek timed out at ${el.currentTime.toFixed(2)}s of ${el.duration.toFixed(2)}s`)), 15000);
    el.addEventListener('seeked', () => { clearTimeout(timer); resolve(); }, { once: true });
    el.currentTime = target;
  }));
  const seeked = await video.evaluate((el) => el.currentTime);
  const before = seeked;
  await video.evaluate((el) => el.play());
  await video.evaluate((el, start) => new Promise((resolve, reject) => {
    const started = performance.now();
    const check = () => {
      if (el.currentTime > start + 0.15 && !el.paused) return resolve();
      if (performance.now() - started > 8000) return reject(new Error(`playback clock did not advance from ${start.toFixed(2)}s`));
      requestAnimationFrame(check);
    };
    requestAnimationFrame(check);
  }), before);
  return { video, details, ids: selected, duration, seeked, advanced: true };
}

async function pw() {
  if (process.env.VNM_PLAYWRIGHT_MODULE) {
    const candidate = resolve(process.env.VNM_PLAYWRIGHT_MODULE);
    const pkg = JSON.parse(await readFile(join(candidate, '..', 'package.json'), 'utf8'));
    assert.equal(pkg.version, PW, `VNM_PLAYWRIGHT_MODULE must point to pinned Playwright ${PW}`);
    return require(candidate);
  }
  const c = [];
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
    try {
      await selectChapter(page, d, `[${label}] gallery ${idx}`);
      await d.scrollIntoViewIfNeeded();
      if (!(await d.evaluate((el) => el.open))) await d.locator('summary').click();
      const galleries = d.locator('.photo-gallery');
      const galleryCount = await galleries.count();
      let ok = true;
      for (let g = 0; g < galleryCount; g++) {
        const gallery = galleries.nth(g);
        await waitForStableExpansion(d, `[${label}] gallery ${idx} details`);
        const visible = await gallery.isVisible();
        if (!visible) throw new Error('gallery is not visible after the chapter reached a stable expanded state');
        const imgs = gallery.locator('img:not(.backdrop)');
        for (let i = 0, n = await imgs.count(); i < n; i++) {
          const decoded = await waitForDecodedImage(imgs.nth(i), `[${label}] gallery ${idx} image ${g + 1}.${i + 1}`);
          expandedImgs++;
          if (!decoded) ok = false;
        }
      }
      if (galleryCount && ok) expandedOk++;
      else if (!galleryCount) note(`[${label}] chapter ${idx} has no gallery to expand`);
      else if (!ok) throw new Error('one or more photographs failed to decode');
    } catch (error) {
      fail(`[${label}] expanded gallery ${idx}: ${error.message}`);
    }
  }
  note(`[${label}] expanded galleries loaded lazily: ${expandedOk}/${picks.length} chapters, ${expandedImgs} images`);

  // Exercise an interrupted collapse/reopen and keyboard lightbox navigation on a real selected chapter.
  try {
    const detailsWithPhotographs = await page.locator('details.story-details').evaluateAll((items) => items.map((item, index) => ({
      index,
      photos: item.querySelectorAll('.photo-gallery button.photo-open[data-lightbox-src]').length,
    })).filter((item) => item.photos > 0));
    if (!detailsWithPhotographs.length) throw new Error('no destination gallery contains a keyboard-accessible photograph');
    const activeDetails = page.locator('details.story-details').nth(detailsWithPhotographs.at(-1).index);
    await selectChapter(page, activeDetails, `[${label}] rapid gallery toggle`);
    await activeDetails.scrollIntoViewIfNeeded();
    const summary = activeDetails.locator('summary');
    if (!(await activeDetails.evaluate((el) => el.open))) await summary.click();
    const galleries = activeDetails.locator('.photo-gallery');
    if (await galleries.count()) {
      await waitForStableExpansion(activeDetails, `[${label}] initial gallery`);
      await summary.press('Enter');
      await summary.press('Enter');
      await waitForStableExpansion(activeDetails, `[${label}] interrupted gallery transition`);
      if (!(await activeDetails.evaluate((el) => el.open))) throw new Error('chapter did not reopen after rapid collapse and expansion');
      const firstPhoto = activeDetails.locator('.photo-gallery button.photo-open[data-lightbox-src]').first();
      const galleryImages = activeDetails.locator('.photo-gallery button.photo-open[data-lightbox-src]');
      await firstPhoto.waitFor({ state: 'visible', timeout: 8000 });
      await firstPhoto.scrollIntoViewIfNeeded();
      await firstPhoto.focus();
      await page.keyboard.press('Enter');
      const dialog = page.locator('[data-photo-dialog]');
      await page.waitForFunction(() => document.querySelector('[data-photo-dialog]')?.open === true, undefined, { timeout: 5000 });
      await page.waitForFunction(() => {
        const image = document.querySelector('[data-photo-dialog] [data-dialog-image]');
        return image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0;
      }, undefined, { timeout: 12000 });
      const photoScope = activeDetails.locator('xpath=ancestor::article[@data-destination-card][1]');
      const scopedPhotos = photoScope.locator('button.photo-open[data-lightbox-src]');
      if (await scopedPhotos.count() > 1) {
        const ends = await scopedPhotos.evaluateAll((buttons) => ({
          first: buttons[0]?.getAttribute('data-lightbox-src') || '',
          last: buttons.at(-1)?.getAttribute('data-lightbox-src') || '',
        }));
        await page.keyboard.press('End');
        await page.waitForFunction((wanted) => document.querySelector('[data-photo-dialog] [data-dialog-image]')?.src === wanted, new URL(ends.last, base).href, { timeout: 5000 });
        await page.keyboard.press('Home');
        await page.waitForFunction((wanted) => document.querySelector('[data-photo-dialog] [data-dialog-image]')?.src === wanted, new URL(ends.first, base).href, { timeout: 5000 });
        await page.keyboard.press('End');
        await page.keyboard.press('Home');
        await page.waitForFunction((wanted) => document.querySelector('[data-photo-dialog] [data-dialog-image]')?.src === wanted, new URL(ends.first, base).href, { timeout: 5000 });
      }
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => document.querySelector('[data-photo-dialog]')?.open === false, undefined, { timeout: 5000 });
      note(`[${label}] gallery rapid toggle, keyboard activation, lightbox decode and Home/End navigation passed`);
    }
  } catch (error) {
    fail(`[${label}] gallery keyboard/rapid-transition check: ${error.message}`);
  }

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
  let firstVisibleVideo;
  let lastVisibleVideo;
  for (const src of sample) {
    try {
      const result = await openFilm(page, src, `[${label}] playback ${src}`);
      await result.video.evaluate((el) => { el.muted = true; });
      const activeCount = await page.locator('video.film-playing').evaluateAll((videos) => videos.filter((el) => !el.paused && !el.ended).length);
      if (activeCount !== 1) throw new Error(`expected exactly one active video after visible playback; found ${activeCount}`);
      if (Math.abs(result.seeked - result.duration / 2) > 1) throw new Error(`seek settled at ${result.seeked.toFixed(2)}s, expected midpoint of ${result.duration.toFixed(2)}s`);
      if (!firstVisibleVideo) firstVisibleVideo = result;
      lastVisibleVideo = result;
      played++;
    } catch (error) {
      fail(`[${label}] playback ${src}: ${error.message}`);
    }
  }
  note(`[${label}] browser playback + seek OK for ${played}/${sample.length} sampled films`);

  try {
    const pair = await page.evaluate(() => {
      for (const details of document.querySelectorAll('details.story-details')) {
        const buttons = [...details.querySelectorAll('button.film-play[data-film-src]')];
        if (buttons.length >= 2) return {
          year: details.closest('[data-year-panel]')?.getAttribute('data-year-panel'),
          country: details.closest('[data-country-panel]')?.getAttribute('data-country-panel'),
          first: buttons[0].dataset.filmSrc,
          second: buttons[1].dataset.filmSrc,
        };
      }
      return null;
    });
    if (pair) {
      const first = await openFilm(page, pair.first, `[${label}] single-active first film`);
      const second = await openFilm(page, pair.second, `[${label}] single-active second film`, { select: false });
      const firstPaused = await first.video.evaluate((el) => el.paused);
      const activeCount = await page.locator('video.film-playing').evaluateAll((videos) => videos.filter((el) => !el.paused && !el.ended).length);
      if (!firstPaused || activeCount !== 1) throw new Error(`expected first film paused and one active film; firstPaused=${firstPaused}, active=${activeCount}`);
      lastVisibleVideo = second;
      note(`[${label}] single-active behaviour passed with two films in the same visible story`);
    } else {
      note(`[${label}] no destination story contains two film buttons; active-count assertion remains covered for every sampled chapter`);
    }
  } catch (error) {
    fail(`[${label}] single-active-video behaviour: ${error.message}`);
  }

  if (lastVisibleVideo) {
    try {
      // Selecting a different year hides the actual playing chapter; the visibility guard must pause it.
      const currentYear = lastVisibleVideo.ids.year;
      const choices = await page.locator('[data-year-choice]').all();
      let nextYear;
      for (const choice of choices) {
        const year = await choice.getAttribute('data-year-choice');
        if (year && year !== currentYear && await choice.isVisible()) { nextYear = year; break; }
      }
      if (!nextYear && page.viewportSize().width <= 680) {
        const menu = page.locator('.all-years');
        if (!(await menu.evaluate((el) => el.open))) await menu.locator('summary').click();
        for (const choice of await page.locator('[data-year-choice]').all()) {
          const year = await choice.getAttribute('data-year-choice');
          if (year && year !== currentYear && await choice.isVisible()) { nextYear = year; break; }
        }
      }
      if (!nextYear) throw new Error('could not find a different visible year to hide the active chapter');
      await (await findVisibleYearChoice(page, nextYear)).click();
      await lastVisibleVideo.video.evaluate((el) => new Promise((resolve, reject) => {
        if (el.paused) return resolve();
        const timer = setTimeout(() => reject(new Error('video remained playing after its year panel was hidden')), 5000);
        el.addEventListener('pause', () => { clearTimeout(timer); resolve(); }, { once: true });
      }));
      if (!(await lastVisibleVideo.video.evaluate((el) => el.paused))) throw new Error('hidden video is not paused');
      note(`[${label}] hidden-video pause passed after selecting year ${nextYear}`);
    } catch (error) {
      fail(`[${label}] hidden-video pause: ${error.message}`);
    }

    try {
      // This error is injected by the test. It proves retry UI/reload wiring; it is not counted as a natural media failure.
      await selectChapter(page, lastVisibleVideo.details, `[${label}] retry visibility`);
      await lastVisibleVideo.details.scrollIntoViewIfNeeded();
      await lastVisibleVideo.video.scrollIntoViewIfNeeded();
      if (!(await lastVisibleVideo.video.isVisible())) throw new Error('retry test video is not visible in its selected chapter');
      await lastVisibleVideo.video.evaluate((el) => el.dispatchEvent(new Event('error')));
      const frame = lastVisibleVideo.video.locator('xpath=ancestor::figure[1]');
      const status = frame.locator('[data-clip-status]');
      const retry = frame.locator('button[data-clip-retry]');
      await retry.waitFor({ state: 'visible', timeout: 3000 });
      const statusText = await status.textContent();
      if (!/retry/i.test(statusText || '')) throw new Error(`synthetic error status is not actionable: ${statusText}`);
      await retry.click();
      await lastVisibleVideo.video.evaluate((el) => new Promise((resolve, reject) => {
        if (!el.paused && el.readyState >= 2 && !el.error) return resolve();
        const timer = setTimeout(() => reject(new Error(`retry did not resume media (readyState ${el.readyState}, error ${el.error?.code || 'none'})`)), 15000);
        el.addEventListener('playing', () => { clearTimeout(timer); resolve(); }, { once: true });
        el.addEventListener('error', () => { clearTimeout(timer); reject(new Error(`retry media error ${el.error?.code}`)); }, { once: true });
      }));
      if (!new URL(await lastVisibleVideo.video.getAttribute('src'), base).searchParams.has('retry')) throw new Error('retry did not issue a cache-busted media request');
      if (await retry.isVisible() || await status.isVisible()) throw new Error('retry success did not clear the error UI');
      note(`[${label}] synthetic film error/retry passed; no natural media error was injected by the browser`);
      await lastVisibleVideo.video.evaluate((el) => el.pause());
    } catch (error) {
      fail(`[${label}] synthetic film retry: ${error.message}`);
    }
  }
  if (axeSrc) {
    await page.addScriptTag({ content: axeSrc });
    const ax = await page.evaluate(async () => (await axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa'] })).violations.filter((v) => ['serious', 'critical'].includes(v.impact)).map((v) => `${v.id}(${v.nodes.length}) ${v.nodes.slice(0, 3).map((n) => n.target.join(' ') + ' :: ' + (n.any[0]?.message || n.failureSummary || '').slice(0, 160)).join(' | ')}`));
    note(`[${label}] axe serious/critical: ${ax.length ? ax.join(', ') : 'none'}`);
    if (ax.length) fail(`[${label}] axe ${ax.join(', ')}`);
  } else fail('axe-core missing');
  if (errs.length) fail(`[${label}] console errors: ${errs.slice(0, 3).join(' | ')}`);
  await ctx.close();
}

// Reduced-motion mobile selection and gallery expansion, kept focused so the full media scan stays comparable.
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  try {
    await page.goto(base + '/journey/', { waitUntil: 'load', timeout: 60000 });
    const reduced = await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
    if (!reduced) throw new Error('browser did not enable prefers-reduced-motion: reduce');
    const detailsList = await page.locator('details.story-details').all();
    let target;
    for (const details of detailsList) if (await details.locator('.photo-gallery img:not(.backdrop)').count()) { target = details; break; }
    if (!target) throw new Error('no destination gallery available for reduced-motion verification');
    const ids = await target.evaluate((el) => ({ year: el.closest('[data-year-panel]')?.dataset.yearPanel, country: el.closest('[data-country-panel]')?.dataset.countryPanel }));
    const menu = page.locator('.all-years');
    if (!(await menu.evaluate((el) => el.open))) await menu.locator('summary').click();
    const yearChoice = await findVisibleYearChoice(page, ids.year);
    await yearChoice.click();
    const menuState = await menu.evaluate((el) => ({ open: el.open, focus: document.activeElement === el.querySelector('summary') }));
    if (menuState.open || !menuState.focus) throw new Error(`mobile year menu did not close and restore summary focus: ${JSON.stringify(menuState)}`);
    let panel;
    for (const candidate of await page.locator('[data-year-panel]').all()) if (await candidate.getAttribute('data-year-panel') === ids.year) { panel = candidate; break; }
    if (!panel || !(await panel.isVisible())) throw new Error(`mobile year ${ids.year} panel did not become visible`);
    const tabList = await panel.locator('[data-country-tab]').all();
    let countryTab;
    for (const tab of tabList) if (await tab.getAttribute('data-country-tab') === ids.country && await tab.isVisible()) { countryTab = tab; break; }
    if (!countryTab) throw new Error(`mobile country ${ids.country} was not available after selecting ${ids.year}`);
    await countryTab.click();
    await target.scrollIntoViewIfNeeded();
    if (!(await target.evaluate((el) => el.open))) await target.locator('summary').click();
    await waitForStableExpansion(target, '[mobile reduced-motion] gallery expansion');
    const motion = await target.evaluate((el) => ({
      duration: getComputedStyle(el, '::details-content').transitionDuration,
      open: el.open,
      yearHidden: el.closest('[data-year-panel]')?.hidden,
      countryHidden: el.closest('[data-country-panel]')?.hidden,
    }));
    if (!motion.open || motion.yearHidden || motion.countryHidden || motion.duration.split(',').some((value) => parseFloat(value) > 0)) throw new Error(`reduced-motion gallery state is incorrect: ${JSON.stringify(motion)}`);
    const gallery = target.locator('.photo-gallery').first();
    await waitForStableExpansion(target, '[mobile reduced-motion] visible gallery');
    for (let i = 0, count = await gallery.locator('img:not(.backdrop)').count(); i < count; i++) {
      const decoded = await waitForDecodedImage(gallery.locator('img:not(.backdrop)').nth(i), `[mobile reduced-motion] image ${i + 1}`);
      if (!decoded) throw new Error(`gallery image ${i + 1} was not decoded`);
    }
    note('[mobile reduced-motion] year-menu close/focus, gallery expansion, and decoded photographs passed with zero transition duration');
  } catch (error) {
    fail(`[mobile reduced-motion] focused gallery check: ${error.message}`);
  } finally {
    await ctx.close();
  }
}

await browser.close(); if (!HOSTED) server.close();
console.log(failures.length ? `\nRC MEDIA CHECK FAILED (${failures.length})` : '\nRC MEDIA CHECK PASSED');
process.exit(failures.length ? 1 : 0);
