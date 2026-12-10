import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve, join, extname, sep } from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { checkTarget, production } from './check-target.mjs';
import { isCloudflareAnalyticsBeacon, selfTestQaExceptions } from './qa-exceptions.mjs';
import { inspectJourneyAssets } from './journey-media-check.mjs';
import { runContrastStateChecks } from './contrast-state-check.mjs';

// Reuse the existing external QA runtime; do not change package dependencies.
const playwrightVersion = '1.64.0-alpha-1790635538000';
const fullRoutes = ['/', '/about/', '/journey/', '/commissioners-partners/', '/governance/', '/unity-house/', '/circular-justice/', '/research-future/', '/ventures/', '/tree-of-life/', '/contact/', '/projects/', '/timeline/', '/satul-conectat-romania/', '/services/', '/project-clandestinus/', '/clandestinus-secret-app/', '/admintrace/', '/tradevault/', '/oneloo-total/', '/guardian-one/', '/guardian-glide/', '/roamwing/', '/vialora/', '/vialora-voyage/', '/innovation/', '/partnership-brief/'];
const args = process.argv.slice(2);
const live = args.includes('--production');
const explicitModes = args.filter(arg => ['--full', '--smoke'].includes(arg));
assert(args.every(arg => ['--production', '--full', '--smoke'].includes(arg)), 'Unsupported argument; production target cannot be overridden');
assert(explicitModes.length <= 1, 'Choose only one QA mode');
const mode = live || explicitModes.includes('--full') ? 'FULL' : explicitModes.includes('--smoke') ? 'FAST' : process.env.VNM_QA_MODE || 'FULL';
assert(['FAST', 'FULL'].includes(mode), `Unsupported browser QA mode: ${mode}`);
const changedRouteCandidates = JSON.parse(process.env.VNM_CHANGED_ROUTES || '[]');
assert(Array.isArray(changedRouteCandidates) && changedRouteCandidates.every(route => typeof route === 'string' && route.startsWith('/') && route.endsWith('/')), 'Invalid changed-route list');
const deletedRouteCandidates = JSON.parse(process.env.VNM_DELETED_ROUTES || '[]');
assert(Array.isArray(deletedRouteCandidates) && deletedRouteCandidates.every(route => typeof route === 'string' && route.startsWith('/') && route.endsWith('/')), 'Invalid deleted-route list');
const changedSpecialPages = JSON.parse(process.env.VNM_CHANGED_SPECIAL_PAGES || '[]');
const deletedSpecialPages = JSON.parse(process.env.VNM_DELETED_SPECIAL_PAGES || '[]');
const validSpecialPages = pages => Array.isArray(pages) && pages.every(page => page === '404.html');
assert(validSpecialPages(changedSpecialPages), 'Invalid changed special-page list');
assert(validSpecialPages(deletedSpecialPages), 'Invalid deleted special-page list');
// Retired pages are verified by their Pages redirect rules below, not served as local HTML routes.
const redirectedRetiredRoutes = new Set(['/impact/', '/programmes/', '/work/']);
const changedRoutes = changedRouteCandidates.filter(route => !redirectedRetiredRoutes.has(route));
const deletedRoutes = [...new Set(deletedRouteCandidates)].filter(route => !redirectedRetiredRoutes.has(route));
assert(!changedRoutes.some(route => deletedRoutes.includes(route)), 'A route cannot be both active and deleted');
  assert(!changedSpecialPages.some(page => deletedSpecialPages.includes(page)), 'A special page cannot be both active and deleted');
const coreRoutes = ['/', '/about/', '/journey/', '/projects/', '/governance/', '/contact/'];
const smokeRoutes = [...new Set([...coreRoutes, ...changedRoutes])];
const routes = mode === 'FULL' ? [...new Set([...fullRoutes, ...changedRoutes])] : smokeRoutes;
const axePath = resolve('output/release-qa/axe-core/package/axe.min.js');
const require = createRequire(import.meta.url);
async function runtime() {
  if (process.env.VNM_PLAYWRIGHT_MODULE) {
    const candidate = resolve(process.env.VNM_PLAYWRIGHT_MODULE);
    const pkg = JSON.parse(await readFile(join(candidate, '..', 'package.json'), 'utf8'));
    assert.equal(pkg.version, playwrightVersion, `VNM_PLAYWRIGHT_MODULE must point to pinned Playwright ${playwrightVersion}`);
    return require(candidate);
  }
  const candidates = [];
  try { candidates.push(require.resolve('playwright')); } catch {}
  const npmCache = execFileSync(process.platform === 'win32' ? 'cmd.exe' : 'npm', process.platform === 'win32' ? ['/d', '/s', '/c', 'npm config get cache'] : ['config', 'get', 'cache'], { encoding: 'utf8' }).trim();
  const cache = join(npmCache, '_npx');
  if (existsSync(cache)) for (const folder of await readdir(cache)) candidates.push(join(cache, folder, 'node_modules', 'playwright', 'index.js'));
  for (const candidate of candidates) {
    try {
      const pkg = JSON.parse(await readFile(join(candidate, '..', 'package.json'), 'utf8'));
      if (pkg.version === playwrightVersion) return require(candidate);
    } catch {}
  }
  throw new Error(`Missing pinned external Playwright ${playwrightVersion}. See docs/release-qa.md; QA fails closed without its browser runtime.`);
}
async function files(dir) {
  const result = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    result.push(...(entry.isDirectory() ? await files(path) : [path]));
  }
  return result;
}
function webpExifChunkCount(bytes) {
  if (bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WEBP') return -1;
  let offset = 12, count = 0;
  while (offset + 8 <= bytes.length) {
    const kind = bytes.toString('ascii', offset, offset + 4);
    const length = bytes.readUInt32LE(offset + 4);
    if (offset + 8 + length > bytes.length) return -1;
    if (kind === 'EXIF') count += 1;
    offset += 8 + length + (length & 1);
  }
  return offset === bytes.length ? count : -1;
}
const forbidden = /(?:localhost|127\.0\.0\.1|\.chatgpt\.site|\.vercel\.app)/i;
async function staticChecks() {
  const redirectText = await readFile('public/_redirects', 'utf8');
  const redirectRules = redirectText.trim().split(/\r?\n/).map(line => line.trim());
  const expectedRedirects = [
    '/impact /about/ 308', '/impact/ /about/ 308', '/work /about/ 308', '/work/ /about/ 308',
    '/programmes /projects/ 308', '/programmes/ /projects/ 308',
  ];
  for (const rule of expectedRedirects) assert(redirectRules.includes(rule), 'Missing Cloudflare Pages redirect: ' + rule);
  assert.equal(existsSync('vercel.json'), false, 'Cloudflare-only release must not include Vercel deployment configuration');
  assert(existsSync(axePath), 'Missing pinned axe-core accessibility tooling in output/release-qa');
  assert.equal((await readFile('dist/_redirects', 'utf8')).trim(), redirectText.trim(), 'Cloudflare redirects were not copied to the Pages build output');
  assert.equal((await readFile('dist/_headers', 'utf8')).trim(), (await readFile('public/_headers', 'utf8')).trim(), 'Cloudflare response headers were not copied to the Pages build output');
  assert(existsSync('dist/404.html'), 'Cloudflare Pages build is missing the custom HTTP 404 page');
  const robots = await readFile('dist/robots.txt', 'utf8');
  assert(robots.includes('Sitemap: https://www.visionovamundi.com/sitemap.xml'), 'robots.txt is missing the canonical sitemap');
  const sitemap = await readFile('dist/sitemap.xml', 'utf8');
  for (const route of fullRoutes) assert(sitemap.includes(`<loc>https://www.visionovamundi.com${route}</loc>`), `Sitemap is missing canonical route ${route}`);
  const builtJourney = await readFile('dist/journey/index.html', 'utf8');
  assert(builtJourney.includes('property="og:image"') && builtJourney.includes('name="twitter:card"'), 'Journey social sharing metadata is incomplete');
  assert(!/Facebook photo record|photo capture \d{4}-\d{2}-\d{2}|checkInLabels|albumEvidence|mediaPostEvidence/i.test(builtJourney), 'Private archive metadata leaked into the public Journey page');
  const publicAtlas = JSON.parse(await readFile('src/data/journey-atlas-destinations.json', 'utf8'));
  assert(publicAtlas.destinations.length >= 82, 'The supported public atlas destinations unexpectedly decreased below the reviewed baseline');
  assert.equal(new Set(publicAtlas.destinations.map((destination) => destination.id)).size, publicAtlas.destinations.length, 'Public atlas destination IDs must be unique');
  const addedChronologyMarkers = new Map([
    ['budapest', '2013'],
    ['morahalom', '2013'],
    ['copenhagen', '2022'],
    ['lisbon', '2023'],
    ['santa-cruz-de-tenerife', '2026'],
  ]);
  const heldPrivateDestinations = ['basel', 'podgorica'];
  for (const [id, year] of addedChronologyMarkers) {
    const destination = publicAtlas.destinations.find((item) => item.id === id);
    assert(destination, `Chronology marker is missing: ${id}`);
    assert(destination.years.includes(year), `Chronology marker ${id} is missing its supported year ${year}`);
  }
  for (const id of heldPrivateDestinations) {
    assert(!publicAtlas.destinations.some((item) => item.id === id), `Held-back Journey destination is public in the atlas: ${id}`);
  }
  assert(publicAtlas.destinations.every(destination => !Object.hasOwn(destination, 'archive')), 'Private per-place archive evidence must remain outside the public atlas data');
  const publicImageManifest = JSON.parse(await readFile('src/data/journey-image-variants.json', 'utf8'));
  assert.equal(Object.keys(publicImageManifest).length, 0, 'Legacy Journey photographs are retired: only founder-cleared media listed in src/data/journey-media-manifest.json may ship');
  // A previously cleared photograph stays mandatory unless the founder-cleared personal media for that
  // destination (src/data/journey-published-media.json) replaces it on the page.
  const componentSource = await readFile('src/components/JourneyDocumentary.astro', 'utf8');
  const publishedMedia = JSON.parse(await readFile('src/data/journey-published-media.json', 'utf8'));
  for (const id of heldPrivateDestinations) {
    assert(!Object.keys(publishedMedia).some((key) => key.startsWith(`${id}|`)), `Held-back Journey destination has published media: ${id}`);
    assert(!new RegExp(`\\b${id}\\b`, 'i').test(builtJourney), `Held-back Journey destination is visible in the public page: ${id}`);
  }
  const familyOwner = new Map([...componentSource.matchAll(/["']?([a-z0-9-]+)["']?:\s*\{\s*src:\s*"([^"]+)"/g)].map((match) => [match[2], match[1]]));
  const replacedByPersonalMedia = (familySrc) => {
    const owner = familyOwner.get(familySrc);
    const baseName = familySrc.split('/').pop();
    return Object.entries(publishedMedia).some(([key, media]) => {
      const destination = key.split('|')[0];
      const hasPersonalMedia = media.photos.length || media.videos.length;
      return hasPersonalMedia && ((owner && (owner === destination || owner.startsWith(`${destination}-`))) || baseName.includes(destination));
    });
  };
  for (const [familySrc, family] of Object.entries(publicImageManifest)) {
    for (const variant of family.variants) {
      if (!builtJourney.includes(variant.src)) assert(replacedByPersonalMedia(familySrc), `Journey image variant is not referenced by the page: ${variant.src}`);
      const imageBytes = await readFile(resolve('public', `.${variant.src}`));
      assert.equal(imageBytes.length, variant.bytes, `Image byte manifest mismatch: ${variant.src}`);
      assert.equal(createHash('sha256').update(imageBytes).digest('hex'), variant.sha256, `Image hash manifest mismatch: ${variant.src}`);
      assert.equal(webpExifChunkCount(imageBytes), 0, `Journey publication image contains EXIF metadata or malformed WebP: ${variant.src}`);
    }
  }
  const builtContentFiles = await files('dist');
  const builtReferenceFiles = builtContentFiles.filter(path => /\.(?:html|css|js|xml)$/i.test(path));
  const builtReferenceText = (await Promise.all(builtReferenceFiles.map(path => readFile(path, 'utf8')))).join('\n');
  // No legacy Journey media (AI-enhanced, natural, quality, cinematic stills or clips) may exist in the source or in the build.
  for (const legacyDir of ['public/images/journey', 'public/media/journey', 'dist/images/journey', 'dist/media/journey']) {
    assert(!existsSync(legacyDir), `Legacy Journey media directory must not ship: ${legacyDir}`);
  }
  const unlistedJourneyFiles = (await files('dist')).map(path => path.replaceAll('\\', '/')).filter(path => /(^|\/)(journey-media|images\/journey|media\/journey)\//.test(path) && !/^dist\/journey-media\//.test(path));
  assert.deepEqual(unlistedJourneyFiles, [], 'Journey media outside the approved manifest found in the build');
  for (const route of ['/impact/', '/programmes/', '/work/']) assert(!existsSync(join('dist', route, 'index.html')), 'Retired route ' + route + ' must not be generated as an HTML page');
  for (const route of fullRoutes) assert(existsSync(join('dist', route, 'index.html')), `Missing built route ${route}`);
  for (const route of changedRoutes) assert(existsSync(join('dist', route, 'index.html')), `Missing changed route ${route}`);
  for (const route of deletedRoutes) assert(!existsSync(join('dist', route, 'index.html')), `Deleted route was unexpectedly generated: ${route}`);
  for (const page of changedSpecialPages) assert(existsSync(join('dist', page)), `Missing changed special page ${page}`);
  for (const page of deletedSpecialPages) assert(!existsSync(join('dist', page)), `Deleted special page was unexpectedly generated: ${page}`);
  for (const path of await files('dist')) {
    if (extname(path) !== '.html') continue;
    const html = await readFile(path, 'utf8');
    if (fullRoutes.some(route => resolve(path) === resolve('dist', '.' + route, 'index.html')) || changedRoutes.some(route => resolve(path) === resolve('dist', '.' + route, 'index.html'))) {
      assert(/<title>[^<]+<\/title>/.test(html), `Missing title: ${path}`);
      assert(/name="description"\s+content="[^"]+"/.test(html), `Missing description: ${path}`);
      assert(/rel="canonical"\s+href="https:\/\/www\.visionovamundi\.com\//.test(html), `Missing canonical production URL: ${path}`);
      assert(/property="og:image"\s+content="https:\/\/www\.visionovamundi\.com\/images\/vnm-social-card\.png"/.test(html), `Missing Open Graph image: ${path}`);
      assert(/name="twitter:card"\s+content="summary_large_image"/.test(html), `Missing large image Twitter card: ${path}`);
    }
    for (const match of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
      const value = match[1];
      assert(!forbidden.test(value), `Nonproduction URL ${value} in ${path}`);
      if (!value.startsWith('/') || value.startsWith('//')) continue;
      const pathname = decodeURIComponent(value.split(/[?#]/)[0]);
      const normalizedPath = pathname.replace(/\/+$/, '') || '/';
      assert(!['/impact', '/programmes', '/work'].includes(normalizedPath), 'Internal link still points to a retired route: ' + value + ' in ' + path);
      const target = resolve('dist', `.${pathname}`);
      if (pathname.startsWith('/_astro/')) {
        assert(existsSync(target), `Missing built asset ${value}`);
      } else {
        const candidates = extname(pathname) ? [target] : [join(target, 'index.html'), target];
        assert(candidates.some(existsSync), `Missing generated destination ${value} in ${path}`);
      }
    }
  }
  assert(!existsSync('dist/server/index.js'), 'Legacy Sites worker must not be in a standard build');
  const projectUpdateKeys = [
    ['/unity-house/', 'unity-house'], ['/circular-justice/', 'circular-justice'], ['/satul-conectat-romania/', 'satul-conectat-romania'],
    ['/project-clandestinus/', 'project-clandestinus'], ['/clandestinus-secret-app/', 'clandestinus-secret-app'], ['/tradevault/', 'tradevault'],
    ['/oneloo-total/', 'oneloo'], ['/guardian-one/', 'guardian-one'], ['/guardian-glide/', 'guardian-glide'], ['/roamwing/', 'roamwing'], ['/vialora/', 'vialora'],
    ['/vialora-voyage/', 'vialora-voyage'], ['/admintrace/', 'admintrace'],
  ];
  for (const [route, key] of projectUpdateKeys) {
    const html = await readFile(join('dist', route.slice(1), 'index.html'), 'utf8');
    assert(html.includes('id="updates-' + key + '"'), 'Missing reusable Updates section on ' + route);
  }
  const journeyAssets = await inspectJourneyAssets(resolve('dist'));
  console.log(`Journey release gate: ${journeyAssets.clipCount} silent clips and ${journeyAssets.sourceCount} exact MP4/WebM assets verified`);
  console.log('Static route, metadata, asset and URL checks passed');
}
async function serve() {
  const root = resolve('dist');
  const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.xml': 'application/xml', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.mp4': 'video/mp4', '.webm': 'video/webm' };
  const server = createServer(async (req, res) => {
    try {
      const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
      const file = resolve(root, '.' + pathname + (pathname.endsWith('/') ? 'index.html' : extname(pathname) ? '' : '/index.html'));
      assert(file.startsWith(root + sep));
      const body = await readFile(file);
      res.writeHead(200, { 'Content-Type': mime[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch {
      try { res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(await readFile(join(root, '404.html'))); }
      catch { res.writeHead(404); res.end('Not found'); }
    }
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(done => server.close(done)) };
}
async function qa(base, chromium) {
  const browser = await chromium.launch({ headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const report = { mode, target: base, runtime: playwrightVersion, node: process.version, browser: browser.version(), commit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), started: new Date().toISOString(), cases: [], accessibility: [], failures: [], analyticsBeaconsAnswered: 0 };
  const links = new Set(routes);
  try {
    const viewports = mode === 'FULL'
      ? [{ width: 1440, height: 900 }, { width: 820, height: 900 }, { width: 390, height: 844 }]
      : [{ width: 1440, height: 900 }, { width: 390, height: 844 }];
    const cases = [];
    if (mode === 'FULL') {
      for (const viewport of viewports) for (const reduced of [false, true]) for (const route of routes) cases.push({ route, viewport, reduced });
    } else {
      for (const route of smokeRoutes) for (const viewport of viewports) cases.push({ route, viewport, reduced: false });
      for (const route of [...new Set(['/', ...changedRoutes])]) for (const viewport of viewports) cases.push({ route, viewport, reduced: true });
    }
    for (const { route, viewport, reduced } of cases) {
      const label = `${route} ${viewport.width} ${reduced ? 'reduced' : 'normal'}`;
      const context = await browser.newContext({ viewport, hasTouch: viewport.width === 390, reducedMotion: reduced ? 'reduce' : 'no-preference', serviceWorkers: 'block' });
      const errors = [], scripts = [], pending = new Set();
      let analyticsBeacons = 0;
      const page = await context.newPage();
      page.on('request', request => { if (new URL(request.url()).origin === base) pending.add(request); });
      page.on('requestfinished', request => pending.delete(request));
      page.on('requestfailed', request => pending.delete(request));
      page.on('pageerror', error => errors.push(`Uncaught: ${error.message}`));
      page.on('console', message => { if (message.type() === 'error') errors.push(`Console: ${message.text()}`); });
      page.on('requestfailed', request => { if (new URL(request.url()).origin === base) errors.push(`Failed resource: ${request.url()} ${request.failure()?.errorText}`); });
      page.on('response', response => {
        if (new URL(response.url()).origin === base && response.status() >= 400) errors.push(`HTTP ${response.status()} ${response.url()}`);
        if (response.request().resourceType() === 'script') scripts.push(response.url());
      });
      await context.route('**/*', async intercepted => {
        const request = intercepted.request();
        if (isCloudflareAnalyticsBeacon(request.method(), request.url(), live)) { analyticsBeacons++; await intercepted.fulfill({ status: 204, body: '' }); }
        else if (!['GET', 'HEAD'].includes(request.method())) { errors.push(`Blocked write ${request.method()} ${request.url()}`); await intercepted.abort(); }
        else await intercepted.continue();
      });
      await page.addInitScript(() => {
        window.__vnmQA = { draws: 0, pointerEvents: 0 };
        for (const type of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) {
          if (!type) continue;
          for (const name of ['drawElements', 'drawArrays', 'drawElementsInstanced', 'drawArraysInstanced']) {
            const original = type.prototype[name];
            if (original) type.prototype[name] = function (...args) { window.__vnmQA.draws++; return original.apply(this, args); };
          }
        }
        document.addEventListener('pointerdown', event => {
          if (event.target instanceof Element && event.target.matches('canvas[data-unity-canvas],canvas[data-cosmic-canvas]')) window.__vnmQA.pointerEvents++;
        }, true);
      });
      try {
        const response = await page.goto(base + route, { waitUntil: 'domcontentloaded', timeout: 45000 });
        assert(response?.ok(), 'Document request failed');
        const deadline = Date.now() + 15000;
        while (pending.size && Date.now() < deadline) await page.waitForTimeout(100);
        assert.equal(pending.size, 0, 'First-party initial resources did not settle');
        const main = page.locator('main');
        assert.equal(await main.count(), 1, `Expected one main content landmark on ${route}`);
        await main.waitFor({ state: 'visible' });
        await page.waitForTimeout(700);
        if (!reduced && (viewport.width === 1440 || viewport.width === 390)) {
          // Scroll-reveal sections fade in over up to ~0.95 s (0.7 s opacity plus a staggered delay). Contrast must be measured on the settled
          // page, not mid-transition, so wait for every finite in-flight animation to finish (looping marquees are excluded). Nothing is skipped.
          await page.evaluate(() => Promise.race([
            Promise.allSettled(document.getAnimations().filter(animation => animation.effect && animation.effect.getComputedTiming().iterations !== Infinity).map(animation => animation.finished)),
            new Promise(resolve => setTimeout(resolve, 5000)),
          ]));
          await page.addScriptTag({ path: axePath });
          const result = await page.evaluate(() => window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } }));
          const violations = result.violations.map(violation => ({ id: violation.id, impact: violation.impact, targets: violation.nodes.map(node => node.target), help: violation.help }));
          report.accessibility.push({ route, viewport: viewport.width, violations: violations.length });
          assert.equal(violations.length, 0, `axe-core found ${violations.length} WCAG 2.2 AA violation(s) on ${route} at ${viewport.width}px: ${JSON.stringify(violations)}`);
        }
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'Horizontal overflow at initial viewport');
        if (route === '/journey/') {
          const bleedLayout = await page.evaluate(() => {
            const surface = document.querySelector('.journey-documentary');
            if (!surface) return { missing: true };
            const surfaceRect = surface.getBoundingClientRect();
            const clippingAncestors = [];
            for (let ancestor = surface.parentElement; ancestor; ancestor = ancestor.parentElement) {
              const overflowX = getComputedStyle(ancestor).overflowX;
              if (!['hidden', 'clip', 'auto', 'scroll'].includes(overflowX)) continue;
              const rect = ancestor.getBoundingClientRect();
              if (surfaceRect.left < rect.left - 1 || surfaceRect.right > rect.right + 1) {
                clippingAncestors.push({ element: ancestor.tagName.toLowerCase(), id: ancestor.id || null, className: typeof ancestor.className === 'string' ? ancestor.className : null, overflowX, left: rect.left, right: rect.right });
              }
            }
            return { missing: false, left: surfaceRect.left, right: surfaceRect.right, contentWidth: surface.scrollWidth, viewportWidth: innerWidth, clippingAncestors };
          });
          assert(!bleedLayout.missing, 'Journey documentary surface is missing');
          assert(bleedLayout.left >= -1 && bleedLayout.right <= bleedLayout.viewportWidth + 1, `Journey surface must fit the viewport: ${JSON.stringify(bleedLayout)}`);
          assert(bleedLayout.contentWidth <= bleedLayout.viewportWidth + 1, `Journey content must not overflow inside its page shell: ${JSON.stringify(bleedLayout)}`);
          assert.equal(bleedLayout.clippingAncestors.length, 0, `Journey surface is clipped by an ancestor: ${JSON.stringify(bleedLayout.clippingAncestors)}`);
        }
        assert(await page.title(), 'Missing title');
        assert.equal(await main.locator('h1').count(), 1, 'Expected one page heading');
        assert(await page.locator('meta[name="description"]').getAttribute('content'), 'Missing meta description');
        const attrs = await page.locator('[href],[src]').evaluateAll(elements => elements.flatMap(el => ['href', 'src'].map(attr => el.getAttribute(attr)).filter(Boolean)));
        for (const value of attrs) {
          assert(!forbidden.test(value), `Nonproduction URL: ${value}`);
          if (value.startsWith('/') && !value.startsWith('//')) links.add(value.split('#')[0]);
        }
        const toggle = page.locator('[data-mobile-nav-toggle]');
        const nav = page.locator('[data-site-nav]');
        assert.equal(await nav.count(), 1, `Expected one institutional navigation on ${route}`);
        assert.deepEqual(await nav.locator('a').allTextContents(), ['About', 'Projects', 'Governance', 'Contact'], 'Unexpected institutional navigation');
        const footerGroups = page.locator('[data-footer-group]');
        assert.equal(await footerGroups.count(), 3, 'Expected the three shared footer groups');
        assert.deepEqual(await footerGroups.locator('[data-footer-toggle] span:first-child').allTextContents(), ['Organisation', 'Work', 'Ecosystem & Related'], 'Unexpected footer headings');
        for (const submenu of await footerGroups.locator('.footer-submenu').all()) {
          assert.equal(await submenu.getAttribute('aria-hidden'), 'true', 'Footer submenu should start closed');
        }
        if (viewport.width === 390) {
          const footerToggle = footerGroups.nth(0).locator('[data-footer-toggle]');
          await footerToggle.tap();
          assert.equal(await footerToggle.getAttribute('aria-expanded'), 'true', 'Touch did not open the footer submenu');
          assert.equal(await footerGroups.nth(0).locator('.footer-submenu').getAttribute('aria-hidden'), 'false');
          await footerToggle.tap();
          assert.equal(await footerToggle.getAttribute('aria-expanded'), 'false', 'Touch did not close the footer submenu');
        } else {
          const footerGroup = footerGroups.nth(0);
          const footerToggle = footerGroup.locator('[data-footer-toggle]');
          await footerGroup.hover();
          assert.equal(await footerToggle.getAttribute('aria-expanded'), 'true', 'Hover did not open the footer submenu');
          assert.equal(await footerGroups.nth(1).locator('[data-footer-toggle]').getAttribute('aria-expanded'), 'false', 'Hover opened more than one footer group');
          await page.mouse.move(5, 5);
          assert.equal(await footerToggle.getAttribute('aria-expanded'), 'false', 'Footer submenu remained open after pointer leave');
          await footerToggle.focus();
          assert.equal(await footerToggle.getAttribute('aria-expanded'), 'true', 'Keyboard focus did not open the footer submenu');
          await page.evaluate(() => (document.activeElement instanceof HTMLElement) && document.activeElement.blur());
          assert.equal(await footerToggle.getAttribute('aria-expanded'), 'false', 'Footer submenu remained open after keyboard focus left');
        }
        if (viewport.width === 390) {
          assert.equal(await toggle.getAttribute('aria-controls'), await nav.getAttribute('id'));
          assert(await toggle.getAttribute('aria-label'));
          await toggle.tap(); assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
          assert(await nav.isVisible());
          assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'Horizontal overflow with mobile menu open');
          await toggle.tap(); assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
          await toggle.focus(); await page.keyboard.press('Enter');
          assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
          await nav.locator('a').first().focus(); await page.keyboard.press('Escape');
          assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
          assert(await toggle.evaluate(el => el === document.activeElement), 'Escape did not return focus');
        } else assert(await nav.isVisible(), 'Desktop navigation hidden');
        if (route === '/satul-conectat-romania/') {
          const cta = page.locator('a[href="https://projectclandestinus.com/project/"]');
          assert(await cta.count() > 0, 'Incorrect/missing Clandestinus external CTA');
        }
        if (route === '/about/') {
          const meccCard = page.locator('[data-mecc-card]');
          const founderCard = page.locator('.card.founder');
          const meccToggle = meccCard.locator('[data-mecc-toggle]');
          const meccPanel = meccCard.locator('[data-mecc-details]');
          assert.equal(await meccToggle.locator('[data-mecc-toggle-label]').innerText(), 'Learn more', 'MECC disclosure has the wrong initial label');
          assert.equal(await meccToggle.getAttribute('aria-expanded'), 'false', 'MECC disclosure must start collapsed');
          assert.equal(await meccToggle.getAttribute('aria-controls'), await meccPanel.getAttribute('id'), 'MECC disclosure does not identify its panel');
          assert(await meccPanel.evaluate(el => el.hidden && el.inert && el.getAttribute('aria-hidden') === 'true'), 'Collapsed MECC details are not hidden from interaction and assistive technology');
          assert.equal(await meccCard.locator('h2').innerText(), 'Making Every Contact Count');
          assert(await meccCard.locator('.mecc-meta').innerText().then(text => /Waltham Forest.*October 2026/.test(text)), 'MECC provider/date is not visible while collapsed');
          const cardMetrics = await meccCard.evaluate(el => { const style = getComputedStyle(el); return { width: el.getBoundingClientRect().width, padding: style.padding, radius: style.borderRadius }; });
          const founderMetrics = await founderCard.evaluate(el => { const style = getComputedStyle(el); return { width: el.getBoundingClientRect().width, padding: style.padding, radius: style.borderRadius }; });
          assert.deepEqual(cardMetrics, founderMetrics, 'Collapsed MECC card no longer matches Founder Perspective width, padding, and border radius');
          await meccToggle.focus();
          assert(await meccToggle.evaluate(el => el.matches(':focus-visible')), 'MECC control has no visible keyboard focus');
          await page.evaluate(() => {
            window.__vnmMeccAnimations = [];
            const animate = Element.prototype.animate;
            Element.prototype.animate = function (keyframes, options) {
              if (this.matches('[data-mecc-details]')) window.__vnmMeccAnimations.push(options);
              return animate.call(this, keyframes, options);
            };
          });
          await page.keyboard.press('Enter');
          assert.equal(await meccToggle.getAttribute('aria-expanded'), 'true', 'Keyboard did not expand MECC details');
          assert.equal(await meccToggle.locator('[data-mecc-toggle-label]').innerText(), 'Show less');
          if (reduced) {
            assert.equal(await page.evaluate(() => window.__vnmMeccAnimations.length), 0, 'Reduced-motion MECC expansion started an animation');
          } else {
            assert(await page.evaluate(() => window.__vnmMeccAnimations.some(options => options?.duration === 300)), 'MECC expansion is missing its 300ms transition');
          }
          await page.waitForFunction(() => { const panel = document.querySelector('[data-mecc-details]'); return panel && !panel.hidden && !panel.style.height; });
          assert(await meccPanel.isVisible(), 'Expanded MECC details are not visible');
          assert(await meccPanel.evaluate(el => !el.hidden && !el.inert && el.getAttribute('aria-hidden') === 'false'), 'Expanded MECC details remain inaccessible');
          const detailsText = await meccPanel.innerText();
          for (const required of ['Ask', 'Advise', 'Assist', 'Unity House Centres', 'Circular Justice', 'Satul Conectat România', 'Clandestinus Educational Games', 'not a clinical qualification', 'safeguarding']) {
            assert(detailsText.toLowerCase().includes(required.toLowerCase()), `MECC details are missing ${required}`);
          }
          assert.equal(await meccPanel.locator('a[href="https://www.walthamforest.gov.uk/health-and-wellbeing/public-health-strategies-and-policies/making-every-contact-count"]').count(), 1, 'Official MECC information link is missing');
          await page.waitForFunction(() => { const panel = document.querySelector('[data-mecc-details]'); return panel && !panel.hidden && !panel.style.height; });
          assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'Expanded MECC card causes horizontal overflow');
          await meccToggle.click();
          assert.equal(await meccToggle.getAttribute('aria-expanded'), 'false', 'Pointer did not close MECC details');
          await page.waitForFunction(() => document.querySelector('[data-mecc-details]')?.hidden === true);
          await meccToggle.click();
          assert.equal(await meccToggle.getAttribute('aria-expanded'), 'true', 'Pointer did not reopen MECC details');
          await page.waitForFunction(() => { const panel = document.querySelector('[data-mecc-details]'); return panel && !panel.hidden && !panel.style.height; });
          await meccToggle.focus();
          await page.keyboard.press('Enter');
          assert.equal(await meccToggle.getAttribute('aria-expanded'), 'false', 'Keyboard did not close MECC details');
          await page.waitForFunction(() => document.querySelector('[data-mecc-details]')?.hidden === true);
        }
        if (['/services/', '/project-clandestinus/'].includes(route)) {
          const canvas = page.locator(route === '/services/' ? 'canvas[data-unity-canvas]' : 'canvas[data-cosmic-canvas]');
          await canvas.waitFor({ state: 'visible' });
          await page.waitForFunction(() => window.__vnmQA.draws > 0);
          assert(scripts.some(url => url.includes(`/_astro/${route.slice(1, -1)}.astro_astro_type_script_`)), 'Route scene script not requested');
          assert(await canvas.evaluate(el => el.width > 0 && el.height > 0), 'Zero-sized scene');
          const draws = await page.evaluate(() => window.__vnmQA.draws);
          if (reduced) {
            await page.waitForTimeout(500);
            assert.equal(await page.evaluate(() => window.__vnmQA.draws), draws, 'Reduced-motion scene kept animating');
          } else await page.waitForFunction(previous => window.__vnmQA.draws > previous, draws, { timeout: 5000 });
          await canvas.scrollIntoViewIfNeeded();
          const box = await canvas.boundingBox(); assert(box, 'Scene has no bounds');
          if (viewport.width === 390) await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
          else { await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.down(); await page.mouse.move(box.x + box.width / 2 + 25, box.y + box.height / 2); await page.mouse.up(); }
          assert(await page.evaluate(() => window.__vnmQA.pointerEvents > 0), 'Scene input was not delivered');
          if (route === '/project-clandestinus/') assert(!await canvas.evaluate(el => el.classList.contains('is-dragging')), 'Scene drag not released');
        }
        await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
        await page.waitForTimeout(300);
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'Horizontal overflow');
        if (reduced) {
          assert(await page.evaluate(() => !document.documentElement.classList.contains('motion-ready')), 'Reduced motion enabled reveal animations');
          assert(await page.locator('main').evaluate(el => getComputedStyle(el).opacity === '1'), 'Reduced-motion content hidden');
        }
        // Follow a real navigation destination with keyboard/touch, then check errors.
        {
          const home = page.locator('header a.brand[href="/"]');
          if (viewport.width === 390) { await toggle.tap(); await home.tap(); } else { await home.focus(); await page.keyboard.press('Enter'); }
          await page.waitForURL(base + '/', { waitUntil: 'domcontentloaded', timeout: 45000 });
          await page.waitForTimeout(200);
        }
        assert.deepEqual(errors, [], errors.join('\n'));
        report.cases.push({ label, passed: true, scripts, analyticsBeacons }); console.log(`PASS ${label}`);
      } catch (error) { report.failures.push({ label, error: error.message, browserErrors: errors }); console.error(`FAIL ${label}: ${error.message}`); }
      finally { report.analyticsBeaconsAnswered += analyticsBeacons; await context.close(); }
    }
    try { report.contrastStates = await runContrastStateChecks(base, browser); }
    catch (error) { report.contrastStates = error.report; throw error; }
    const imageManifest = JSON.parse(await readFile('src/data/journey-image-variants.json', 'utf8'));
    const imageBytes = new Map(Object.values(imageManifest).flatMap(image => image.variants.map(variant => [new URL(variant.src, base).href, variant.bytes])));
    // Founder-cleared personal media is validated by the versioned media manifest (src/data/journey-media-manifest.json):
    // each file is addressed locally (/journey-media/) or on the versioned media domain, with its recorded byte size.
    const mediaManifest = JSON.parse(await readFile('src/data/journey-media-manifest.json', 'utf8'));
    for (const [name, entry] of Object.entries(mediaManifest.files)) {
      imageBytes.set(new URL(`/journey-media/${encodeURIComponent(name)}`, base).href, entry.bytes);
      imageBytes.set(`https://media.visionovamundi.com/journey/${mediaManifest.version}/${encodeURIComponent(name)}`, entry.bytes);
    }
    report.journeyImagePerformance = [];
    for (const dpr of [1, 2]) {
      const imageContext = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: dpr, reducedMotion: 'reduce', serviceWorkers: 'block' });
      try {
        const imagePage = await imageContext.newPage();
        await imagePage.goto(base + '/journey/', { waitUntil: 'domcontentloaded', timeout: 45000 });
        await imagePage.locator('.journey-documentary [data-year-panel="2023"] .country-tabs [data-country-tab="morocco"]').click();
        const images = imagePage.locator('.journey-documentary [data-year-panel]:not([hidden]) .country-panel:not([hidden]) .destination-card img').locator('visible=true');
        assert(await images.count() > 0, 'The 2023 Morocco chapter has no selected destination photography');
        const firstImage = images.first();
        await firstImage.scrollIntoViewIfNeeded();
        await imagePage.waitForFunction(() => {
          const image = [...document.querySelectorAll('.journey-documentary [data-year-panel]:not([hidden]) .country-panel:not([hidden]) .destination-card img')].find(item => item.offsetParent !== null);
          return image?.complete && image.naturalWidth > 0;
        }, undefined, { timeout: 15000 });
        const firstViewUrls = await imagePage.evaluate(() => [...document.querySelectorAll('.journey-documentary [data-year-panel]:not([hidden]) .country-panel:not([hidden]) .destination-card img')].filter(image => image.complete && image.naturalWidth > 0).map(image => image.currentSrc));
        const firstViewBytes = [...new Set(firstViewUrls)].reduce((sum, src) => sum + (imageBytes.get(src) || 0), 0);
        for (let index = 0; index < await images.count(); index += 1) {
          const image = images.nth(index);
          await image.scrollIntoViewIfNeeded();
          await imagePage.waitForFunction(element => element?.complete && element.naturalWidth > 0, await image.elementHandle(), { timeout: 15000 });
        }
        const fullUrls = await images.evaluateAll(items => items.map(image => image.currentSrc).filter(Boolean));
        const uniqueUrls = [...new Set(fullUrls)];
        const missingImages = uniqueUrls.filter(src => !imageBytes.has(src));
        assert.deepEqual(missingImages, [], 'Journey used a responsive image that is absent from the byte manifest');
        const fullBytes = uniqueUrls.reduce((sum, src) => sum + imageBytes.get(src), 0);
        const metric = { deviceScaleFactor: dpr, firstSelectedYearImageBytes: firstViewBytes, selectedYearUniqueImageBytes: fullBytes, uniqueResponsiveFiles: uniqueUrls.length, files: uniqueUrls.map(src => ({ path: new URL(src).pathname, bytes: imageBytes.get(src) })).sort((a, b) => b.bytes - a.bytes) };
        report.journeyImagePerformance.push(metric);
        assert(firstViewBytes <= 1_200_000, `Journey first selected-year photograph exceeds the 1.2 MB @1x budget: ${firstViewBytes} bytes`);
        if (dpr === 2) assert(fullBytes <= 4_000_000, `Journey selected-year responsive photography exceeds the 4 MB @2x budget: ${fullBytes} bytes`);
      } finally { await imageContext.close(); }
    }
    report.cityGalleryLoads = [];
    const galleryContext = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce', serviceWorkers: 'block' });
    try {
      const galleryPage = await galleryContext.newPage();
      await galleryPage.goto(base + '/journey/', { waitUntil: 'domcontentloaded', timeout: 45000 });
      await galleryPage.locator('.year-navigation--desktop [data-year-choice="2025"]').click();
      await galleryPage.locator('.journey-documentary [data-year-panel="2025"] .country-tabs [data-country-tab="germany"]').click();
      const flensburg = galleryPage.locator('.journey-documentary [data-year-panel="2025"] [data-destination-card][id*="flensburg"]');
      assert(await flensburg.count() > 0, 'The 2025 Germany chapter is missing its Flensburg destination card');
      const storyDetails = flensburg.locator('.story-details');
      const image = storyDetails.locator('.photo-gallery img').first();
      assert(await image.count() > 0, 'Flensburg destination does not expose its selected expandable gallery image');
      await storyDetails.evaluate(element => { element.open = true; });
      await image.scrollIntoViewIfNeeded();
      await galleryPage.waitForFunction(element => element?.complete && element.naturalWidth > 0, await image.elementHandle(), { timeout: 15000 });
      const loaded = await image.evaluate(element => ({ src: element.currentSrc, alt: element.alt, width: element.naturalWidth }));
      assert(loaded.alt.trim(), 'Flensburg gallery image is missing alternative text');
      assert(imageBytes.has(loaded.src), `Destination gallery image is absent from the approved responsive image manifest: ${loaded.src}`);
      report.cityGalleryLoads.push({ story: await flensburg.getAttribute('id'), src: new URL(loaded.src).pathname, width: loaded.width, bytes: imageBytes.get(loaded.src) });
      assert(report.cityGalleryLoads.length > 0, 'No expandable destination gallery images were exercised');
    } finally { await galleryContext.close(); }
    const request = await browser.newContext();
    try {
      for (const link of links) {
        const response = await request.request.get(base + link, { timeout: 30000 });
        if (!response.ok()) report.failures.push({ label: `Internal link ${link}`, error: `HTTP ${response.status()}` });
        if (live && new URL(response.url()).origin !== production) report.failures.push({ label: link, error: 'Redirected off canonical production' });
      }
      const missingResponse = await request.request.get(base + '/vnm-release-check-intentional-404/', { timeout: 30000 });
      assert.equal(missingResponse.status(), 404, 'Unknown route must return an actual HTTP 404');
      assert.match(await missingResponse.text(), /page not found/i, 'HTTP 404 response must display the custom not-found page');
    } finally { await request.close(); }
  } finally {
    await browser.close();
    report.finished = new Date().toISOString();
    await mkdir('output/release-qa', { recursive: true });
    await writeFile(`output/release-qa/${live ? 'production' : 'local'}.json`, JSON.stringify(report, null, 2));
  }
  assert.equal(report.failures.length, 0, `${report.failures.length} QA checks failed; inspect output/release-qa/${live ? 'production' : 'local'}.json`);
  console.log(`QA passed: ${report.cases.length} route/viewport/motion cases; ${links.size} internal destinations checked`);
  if (report.analyticsBeaconsAnswered) console.log(`Cloudflare Web Analytics beacons answered locally (not forwarded): ${report.analyticsBeaconsAnswered}`);
}
let local;
try {
  checkTarget();
  selfTestQaExceptions();
  const { chromium } = await runtime();
  if (!live) {
    execFileSync(process.execPath, ['node_modules/astro/bin/astro.mjs', 'build'], { stdio: 'inherit' });
    await staticChecks(); local = await serve();
  }
  await qa(live ? production : local.base, chromium);
} catch (error) { console.error(error.message); process.exitCode = 1; }
finally { if (local) await local.close(); }
