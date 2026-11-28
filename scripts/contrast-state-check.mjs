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

  for (const phase of [0.1, 0.25, 0.5, 0.75]) {
    const label = `journey mobile opening animation ${Math.round(phase * 100)}%`;
    let context;
    try {
      ({ context, page: report.page } = await newColdPage(browser, { width: 390, height: 844 }));
      const page = report.page;
      await page.goto(`${origin}/journey/?contrast-state=${Math.round(phase * 100)}`, { waitUntil: 'domcontentloaded', timeout: 45000 });
      await page.waitForFunction(() => document.querySelector('.film-motion .title-sequence .ts-actions')?.getAnimations().some(animation => animation.animationName === 'ts-rise'), undefined, { timeout: 15000 });
      await page.waitForFunction(() => Number.parseFloat(getComputedStyle(document.querySelector('main')).opacity || '1') >= 0.999, undefined, { timeout: 5000 });
      await page.waitForFunction(() => getComputedStyle(document.querySelector('.title-sequence h1')).opacity === '1', undefined, { timeout: 8000 });
      await page.addScriptTag({ path: axePath });
      const visibleState = await page.evaluate(progress => {
        const root = document.querySelector('.title-sequence');
        const targets = [...root.querySelectorAll('.ts-kicker, h1 > span, h1 .char, .ts-lines span, .ts-actions')];
        const headlineChars = targets.filter(element => element.matches('h1 .char'));
        if (!headlineChars.length) throw new Error('Missing split-letter Journey headline for animation-state QA');
        for (const element of targets) {
          for (const animation of element.getAnimations()) {
            if (!['ts-rise', 'char-rise', 'char-in'].includes(animation.animationName)) continue;
            const timing = animation.effect.getTiming();
            animation.pause();
            animation.currentTime = Number(timing.delay || 0) + Number(timing.duration) * progress;
          }
        }
        const effectiveOpacity = element => {
          let opacity = 1;
          for (let current = element; current && current !== root.parentElement; current = current.parentElement) opacity *= Number.parseFloat(getComputedStyle(current).opacity || '1');
          return Number(opacity.toFixed(3));
        };
        return targets.map(element => ({
          selector: element.className || element.tagName.toLowerCase(),
          opacity: effectiveOpacity(element),
          filter: getComputedStyle(element).filter,
          animations: element.getAnimations().filter(animation => ['ts-rise', 'char-rise', 'char-in'].includes(animation.animationName)).map(animation => ({ name: animation.animationName, progress: animation.effect.getComputedTiming().progress, currentTime: animation.currentTime })),
        }));
      }, phase);
      const axe = await scanContrast(page, '.title-sequence', label);
      const lowOpacity = visibleState.filter(item => item.opacity > 0 && item.opacity < 0.99);
      const blurredText = visibleState.filter(item => item.selector === 'char' && item.filter !== 'none');
      report.checks.push({ label, viewport: '390x844', state: visibleState, ...axe });
      if (lowOpacity.length) report.failures.push({ label, error: `Visible semantic opening text is composited below full contrast opacity: ${JSON.stringify(lowOpacity)}` });
      if (blurredText.length) report.failures.push({ label, error: `Visible split-letter headline remains blurred during its reveal: ${JSON.stringify(blurredText)}` });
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
