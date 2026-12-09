import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readdir, readFile, mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const playwrightVersion = '1.64.0-alpha-1790635538000';
const axePath = resolve('output/release-qa/axe-core/package/axe.min.js');
const require = createRequire(import.meta.url);

async function loadPlaywright() {
  if (process.env.VNM_PLAYWRIGHT_MODULE) {
    const candidate = resolve(process.env.VNM_PLAYWRIGHT_MODULE);
    const pkg = JSON.parse(await readFile(join(candidate, '..', 'package.json'), 'utf8'));
    assert.equal(pkg.version, playwrightVersion, `VNM_PLAYWRIGHT_MODULE must point to pinned Playwright ${playwrightVersion}`);
    return require(candidate);
  }
  const candidates = [];
  try { candidates.push(require.resolve('playwright')); } catch {}
  const cache = execFileSync(process.platform === 'win32' ? 'cmd.exe' : 'npm', process.platform === 'win32' ? ['/d', '/s', '/c', 'npm config get cache'] : ['config', 'get', 'cache'], { encoding: 'utf8' }).trim();
  const npx = join(cache, '_npx');
  if (existsSync(npx)) for (const folder of await readdir(npx)) candidates.push(join(npx, folder, 'node_modules', 'playwright', 'index.js'));
  for (const candidate of candidates) {
    try {
      const pkg = JSON.parse(await readFile(join(candidate, '..', 'package.json'), 'utf8'));
      if (pkg.version === playwrightVersion) return require(candidate);
    } catch {}
  }
  throw new Error(`Missing pinned external Playwright ${playwrightVersion}`);
}

function safeBase(value) {
  const url = new URL(value);
  const local = ['localhost', '127.0.0.1'].includes(url.hostname);
  const production = ['visionovamundi.com', 'www.visionovamundi.com'].includes(url.hostname);
  const preview = url.hostname.endsWith('.visionovamundi.pages.dev');
  assert(['http:', 'https:'].includes(url.protocol) && (local || production || preview), 'Contrast QA target must be local VNM, VNM production, or the VNM Cloudflare Pages preview');
  assert(!url.username && !url.password, 'Contrast QA URL must not contain credentials');
  return url.origin;
}

async function scanContrast(page, rootSelector, label) {
  const result = await page.evaluate(async selector => {
    const root = document.querySelector(selector);
    if (!root) throw new Error(`Missing contrast test root: ${selector}`);
    const scan = await window.axe.run(root, { runOnly: { type: 'rule', values: ['color-contrast'] } });
    return scan.violations.map(violation => ({ id: violation.id, impact: violation.impact, help: violation.help, targets: violation.nodes.map(node => node.target) }));
  }, rootSelector);
  return { label, violations: result };
}

function contrastRatio(foreground, background) {
  const rgb = (value) => {
    const match = value.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/i);
    if (match) return match.slice(1, 4).map(Number);
    const hex = value.match(/^#([0-9a-f]{6})$/i)?.[1];
    if (hex) return [0, 2, 4].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
    throw new Error(`Unsupported computed color: ${value}`);
  };
  const luminance = (value) => {
    const [r, g, b] = rgb(value).map((channel) => channel / 255).map((channel) => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const values = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return Number(((values[0] + 0.05) / (values[1] + 0.05)).toFixed(2));
}

async function newColdPage(browser, viewport) {
  const context = await browser.newContext({ viewport, hasTouch: viewport.width <= 480, reducedMotion: 'no-preference', serviceWorkers: 'block' });
  await context.setExtraHTTPHeaders({ 'Cache-Control': 'no-cache' });
  const page = await context.newPage();
  return { context, page };
}

export async function runContrastStateChecks(base, browser) {
  assert(existsSync(axePath), 'Missing pinned axe-core 4.14.0 for contrast-state QA');
  const origin = safeBase(base);
  const report = { target: origin, coldBrowserLoads: true, browser: browser.version(), started: new Date().toISOString(), checks: [], failures: [] };

  for (const phase of [0.1, 0.5]) {
    const label = `journey mobile story reveal ${Math.round(phase * 100)}%`;
    let context;
    try {
      ({ context, page: report.page } = await newColdPage(browser, { width: 390, height: 844 }));
      const page = report.page;
      await page.goto(`${origin}/journey/?contrast-state=${Math.round(phase * 100)}`, { waitUntil: 'domcontentloaded', timeout: 45000 });
      const selectedYear = page.locator('[data-current-year]');
      await selectedYear.waitFor({ state: 'visible' });
      assert.equal((await selectedYear.textContent())?.trim(), '2023', 'Journey contrast fixture must begin on the 2023 mobile year');
      await page.locator('.story-details').first().evaluate(element => { element.open = true; });
      await page.addScriptTag({ path: axePath });
      const visibleState = await page.evaluate(progress => {
        const root = document.querySelector('.journey-documentary');
        const story = root?.querySelector('.story-details[open] .story-content');
        if (!story) throw new Error('Missing expanded destination story for animation-state contrast QA');
        const animation = story.getAnimations().find(item => item.animationName === 'story-in');
        if (animation) { animation.pause(); animation.currentTime = Number(animation.effect.getTiming().duration) * progress; }
        return [...story.querySelectorAll('h5,p,a')].map(element => ({
          selector: element.tagName.toLowerCase(),
          opacity: Number.parseFloat(getComputedStyle(element).opacity || '1'),
          background: getComputedStyle(element).backgroundColor,
          color: getComputedStyle(element).color,
          animation: animation?.effect.getComputedTiming().progress ?? null,
        }));
      }, phase);
      const axe = await scanContrast(page, '.journey-documentary', label);
      const lowOpacity = visibleState.filter(item => item.opacity < 0.99);
      report.checks.push({ label, viewport: '390x844', state: visibleState, ...axe });
      if (lowOpacity.length) report.failures.push({ label, error: `Visible story text is composited below full contrast opacity: ${JSON.stringify(lowOpacity)}` });
      if (axe.violations.length) report.failures.push({ label, error: `axe-core color-contrast violations: ${JSON.stringify(axe.violations)}` });
    } catch (error) {
      report.failures.push({ label, error: error.message });
    } finally {
      if (context) await context.close();
      delete report.page;
    }
  }

  for (const scenario of [
    { route: '/satul-conectat-romania/', selector: '.learning-section', viewport: { width: 1440, height: 900 }, label: 'Satul Conectat learning section entrance' },
    { route: '/timeline/', selector: '.clandestinusSection', viewport: { width: 1440, height: 900 }, label: 'Timeline Clandestinus section entrance' },
  ]) {
    for (const phase of [0.1, 0.5]) {
      const label = `${scenario.label} ${Math.round(phase * 100)}%`;
    let context;
    try {
      ({ context, page: report.page } = await newColdPage(browser, scenario.viewport));
      const page = report.page;
      await page.goto(`${origin}${scenario.route}?contrast-state=${Math.round(phase * 100)}`, { waitUntil: 'domcontentloaded', timeout: 45000 });
      await page.waitForFunction(() => document.documentElement.classList.contains('motion-ready'), undefined, { timeout: 15000 });
      await page.waitForFunction(() => Number.parseFloat(getComputedStyle(document.querySelector('main')).opacity || '1') >= 0.999, undefined, { timeout: 5000 });
      await page.addScriptTag({ path: axePath });
      const state = await page.evaluate(async ({ selector, progress }) => {
        const section = document.querySelector(selector);
        if (!section) throw new Error(`Missing section reveal target: ${selector}`);
        section.classList.add('vnm-reveal');
        section.classList.remove('is-visible');
        section.style.setProperty('--vnm-reveal-delay', '0ms');
        void getComputedStyle(section).opacity;
        await new Promise(requestAnimationFrame);
        section.classList.add('is-visible');
        void getComputedStyle(section).opacity;
        await new Promise(requestAnimationFrame);
        const transition = section.getAnimations().find(animation => animation.transitionProperty === 'opacity');
        if (transition) {
          transition.pause();
          transition.currentTime = Number(transition.effect.getTiming().duration) * progress;
        }
        return { opacity: Number(Number.parseFloat(getComputedStyle(section).opacity).toFixed(3)), opacityTransitionPresent: Boolean(transition) };
      }, { selector: scenario.selector, progress: phase });
      const axe = await scanContrast(page, scenario.selector, label);
      report.checks.push({ label, route: scenario.route, viewport: `${scenario.viewport.width}x${scenario.viewport.height}`, state, ...axe });
      if (state.opacity > 0 && state.opacity < 0.99) report.failures.push({ label, error: `Readable section content is composited at opacity ${state.opacity}` });
      if (axe.violations.length) report.failures.push({ label, error: `axe-core color-contrast violations: ${JSON.stringify(axe.violations)}` });
    } catch (error) {
      report.failures.push({ label, error: error.message });
    } finally {
      if (context) await context.close();
      delete report.page;
    }
    }
  }

  // The act rail previously failed at 1.04:1 over the light Act III surface. Check its real states and the Venice overlap at desktop breakpoints.
  for (const width of [1120, 1280, 1440, 1600, 1920]) {
    const label = `Journey act rail ${width}px`;
    let context;
    try {
      ({ context, page: report.page } = await newColdPage(browser, { width, height: 900 }));
      const page = report.page;
      await page.goto(`${origin}/journey/?contrast-state=act-rail-${width}`, { waitUntil: 'domcontentloaded', timeout: 45000 });
      const display = await page.locator('.act-rail').evaluate((el) => getComputedStyle(el).display);
      if (width < 1280) {
        assert.equal(display, 'none', 'act rail should remain absent below its desktop breakpoint');
        report.checks.push({ label, viewport: `${width}x900`, state: 'rail hidden at tablet width', violations: [] });
        continue;
      }
      await page.locator('#journey-act-2').evaluate((el) => el.scrollIntoView({ block: 'start' }));
      await page.waitForFunction(() => {
        const rail = document.querySelector('.act-rail');
        return rail?.classList.contains('is-on') && Number.parseFloat(getComputedStyle(rail).opacity) >= 0.99;
      }, undefined, { timeout: 8000 });
      await page.addScriptTag({ path: axePath });

      const active = page.locator('.act-rail a.is-current');
      await active.hover();
      await page.waitForFunction(() => {
        const label = document.querySelector('.act-rail a.is-current em');
        return label && Number.parseFloat(getComputedStyle(label).opacity) >= 0.99 && label.getBoundingClientRect().width > 0;
      }, undefined, { timeout: 3000 });
      const activeScan = await scanContrast(page, '.act-rail', `${label} active/hover`);
      const activeStyle = await active.evaluate((el) => {
        const label = el.querySelector('em');
        const ring = el.querySelector('span');
        const ringImage = getComputedStyle(ring).backgroundImage;
        return {
          labelColor: getComputedStyle(label).color,
          labelBackground: getComputedStyle(label).backgroundColor,
          ringColor: getComputedStyle(ring).color,
          ringBackground: ringImage.match(/linear-gradient\((rgb\([^)]*\)|#[0-9a-f]{6})/i)?.[1] || '',
          active: el.getAttribute('aria-current') === 'true',
        };
      });
      const activeLabelRatio = contrastRatio(activeStyle.labelColor, activeStyle.labelBackground);
      const activeRingRatio = contrastRatio(activeStyle.ringColor, activeStyle.ringBackground);
      if (!activeStyle.active || activeLabelRatio < 4.5 || activeRingRatio < 4.5) throw new Error(`active label/ring contrast failed: ${activeLabelRatio}:1 / ${activeRingRatio}:1`);
      if (activeScan.violations.length) throw new Error(`axe found active/hover rail contrast violations: ${JSON.stringify(activeScan.violations)}`);

      const inactive = page.locator('.act-rail a:not(.is-current)').first();
      await inactive.hover();
      await page.waitForFunction(() => {
        const focused = document.querySelector('.act-rail a:hover em');
        return focused && Number.parseFloat(getComputedStyle(focused).opacity) >= 0.99 && focused.getBoundingClientRect().width > 0;
      }, undefined, { timeout: 3000 });
      const hoverScan = await scanContrast(page, '.act-rail', `${label} inactive hover`);
      const inactiveStyle = await inactive.evaluate((el) => ({
        color: getComputedStyle(el.querySelector('em')).color,
        background: getComputedStyle(el.querySelector('em')).backgroundColor,
      }));
      const inactiveRatio = contrastRatio(inactiveStyle.color, inactiveStyle.background);
      if (inactiveRatio < 4.5 || hoverScan.violations.length) throw new Error(`inactive hover contrast failed: ${inactiveRatio}:1; ${JSON.stringify(hoverScan.violations)}`);

      await inactive.focus();
      await page.keyboard.press('Tab');
      await page.waitForFunction(() => {
        const link = document.activeElement;
        const label = link instanceof HTMLAnchorElement ? link.querySelector('em') : null;
        return link instanceof HTMLAnchorElement && link.matches('.act-rail a:focus-visible') && label && Number.parseFloat(getComputedStyle(label).opacity) >= 0.99;
      }, undefined, { timeout: 3000 });
      const focusState = await page.evaluate(() => {
        const link = document.activeElement;
        if (!(link instanceof HTMLAnchorElement) || !link.matches('.act-rail a:focus-visible')) return null;
        const label = link.querySelector('em');
        const style = getComputedStyle(link);
        return {
          outlineStyle: style.outlineStyle,
          outlineWidth: style.outlineWidth,
          outlineColor: style.outlineColor,
          labelColor: getComputedStyle(label).color,
          labelBackground: getComputedStyle(label).backgroundColor,
          labelOpacity: getComputedStyle(label).opacity,
          outlineContrast: getComputedStyle(link).outlineColor,
        };
      });
      if (!focusState || focusState.outlineStyle !== 'solid' || Number.parseFloat(focusState.outlineWidth) < 3 || contrastRatio(focusState.labelColor, focusState.labelBackground) < 4.5) {
        throw new Error(`keyboard focus state did not expose a visible 3px indicator and readable label: ${JSON.stringify(focusState)}`);
      }
      if (contrastRatio(focusState.outlineContrast, 'rgb(7, 26, 49)') < 3) throw new Error(`keyboard focus outline contrast is below 3:1: ${focusState.outlineContrast}`);
      const focusScan = await scanContrast(page, '.act-rail', `${label} keyboard focus`);
      if (focusScan.violations.length) throw new Error(`axe found keyboard-focus rail contrast violations: ${JSON.stringify(focusScan.violations)}`);

      const targetCard = page.locator('.motion-card').filter({ hasText: /Venice/i }).first();
      if (!(await targetCard.count())) throw new Error('Venice motion card is missing from the cinema section');
      await targetCard.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        window.scrollBy(0, rect.top + rect.height / 2 - innerHeight / 2);
      });
      await page.waitForFunction(() => document.querySelector('.act-rail')?.classList.contains('is-on'), undefined, { timeout: 5000 });
      await page.locator('.act-rail a[data-act-link="journey-act-3"]').hover();
      await page.waitForFunction(() => {
        const link = document.querySelector('.act-rail a[data-act-link="journey-act-3"] em');
        return link && Number.parseFloat(getComputedStyle(link).opacity) >= 0.99 && link.getBoundingClientRect().width > 0;
      }, undefined, { timeout: 3000 });
      const overlap = await page.evaluate(() => {
        const link = document.querySelector('.act-rail a[data-act-link="journey-act-3"]')?.getBoundingClientRect();
        const label = document.querySelector('.act-rail a[data-act-link="journey-act-3"] em')?.getBoundingClientRect();
        const card = [...document.querySelectorAll('.motion-card')].find((item) => /Venice/i.test(item.textContent || ''))?.getBoundingClientRect();
        if (!label || !link || !card) return null;
        const intersects = (rect) => rect.left < card.right && rect.right > card.left && rect.top < card.bottom && rect.bottom > card.top;
        return { link: { left: link.left, right: link.right, top: link.top, bottom: link.bottom }, label: { left: label.left, right: label.right, top: label.top, bottom: label.bottom }, card: { left: card.left, right: card.right, top: card.top, bottom: card.bottom }, intersects: intersects(link) || intersects(label) };
      });
      if (!overlap || overlap.intersects) throw new Error(`expanded act rail overlaps the Venice film card: ${JSON.stringify(overlap)}`);
      const checks = [activeScan, hoverScan, focusScan];
      report.checks.push({ label, viewport: `${width}x900`, states: { active: { contrast: activeLabelRatio, ring: activeRingRatio }, inactiveHover: { contrast: inactiveRatio }, keyboardFocus: focusState }, overlap, violations: checks.flatMap((item) => item.violations) });
    } catch (error) {
      report.failures.push({ label, error: error.message });
    } finally {
      if (context) await context.close();
      delete report.page;
    }
  }

  report.finished = new Date().toISOString();
  if (report.failures.length) {
    const error = new Error(`Contrast-state QA failed: ${report.failures.map(failure => failure.label).join('; ')}`);
    error.report = report;
    throw error;
  }
  return report;
}

function option(name) {
  const index = process.argv.indexOf(name);
  return index < 0 ? undefined : process.argv[index + 1];
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const base = option('--url');
  assert(base, 'Usage: node scripts/contrast-state-check.mjs --url <local-or-hosted-vnm-url> [--commit SHA] [--deployment-id ID]');
  const started = new Date().toISOString();
  const { chromium } = await loadPlaywright();
  const browser = await chromium.launch({ headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  let report;
  let failure;
  try { report = await runContrastStateChecks(base, browser); }
  catch (error) { report = error.report || { target: safeBase(base), failures: [{ error: error.message }] }; failure = error; }
  finally { await browser.close(); }
  report.commit = option('--commit') || execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  report.deploymentId = option('--deployment-id') || null;
  report.started = report.started || started;
  await mkdir('output/release-qa', { recursive: true });
  await writeFile('output/release-qa/contrast-state.json', JSON.stringify(report, null, 2));
  if (failure) {
    for (const item of report.failures || []) console.error(`FAIL ${item.label || 'contrast state'}: ${item.error}`);
    process.exitCode = 1;
  } else console.log(`Contrast-state QA passed: ${report.checks.length} cold-load/intermediate-state checks on ${report.target}`);
}
