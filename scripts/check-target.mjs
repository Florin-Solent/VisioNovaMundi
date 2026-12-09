import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { isAbsolute, resolve } from 'node:path';
import assert from 'node:assert/strict';
export const production = 'https://www.visionovamundi.com';
export const target = { platform: 'Cloudflare Pages', projectName: 'visionovamundi', productionBranch: 'master' };
export function checkTarget() {
  const canonicalOrigin = 'https://github.com/Florin-Solent/VisioNovaMundi.git';
  const actualOrigin = execFileSync('git', ['remote', 'get-url', 'origin'], { encoding: 'utf8' }).trim();
  if (actualOrigin !== canonicalOrigin) {
    // Isolated Worktrees may use their source checkout as `origin`. Accept that local
    // verification configuration only when the source path is itself the canonical repo.
    assert(isAbsolute(actualOrigin) && existsSync(actualOrigin), 'Unexpected canonical Git origin');
    const sourceRoot = execFileSync('git', ['-C', actualOrigin, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
    assert.equal(resolve(sourceRoot).toLowerCase(), resolve(actualOrigin).toLowerCase(), 'Filesystem origin must point to the source repository root');
    const sourceOrigin = execFileSync('git', ['-C', actualOrigin, 'remote', 'get-url', 'origin'], { encoding: 'utf8' }).trim();
    assert.equal(sourceOrigin, canonicalOrigin, 'Filesystem origin source must resolve to the canonical GitHub repository');
    console.log(`Canonical Git origin verified through local source repository ${sourceRoot}`);
  }
  assert.equal(existsSync('vercel.json'), false, 'VNM release must not include Vercel deployment configuration');
  assert.equal(existsSync('.vercel/project.json'), false, 'VNM release workspace must not be linked to Vercel');
  const scripts = JSON.parse(readFileSync('package.json', 'utf8')).scripts;
  assert.equal(scripts.build, 'astro build');
  assert.equal(scripts['release:check'], 'npm run env:verify && node scripts/release-check.mjs');
  assert.equal(scripts['release:smoke'], 'npm run env:verify && node scripts/release-check.mjs --smoke');
  assert.equal(scripts['release:full'], 'npm run env:verify && node scripts/release-check.mjs --full');
  assert.equal(scripts['release:classify:test'], 'npm run env:verify && node scripts/release-mode.mjs --self-test');
  assert.equal(scripts['verify:production'], 'npm run env:verify && node scripts/release-check.mjs --production');
  console.log(`Target guard passed: ${target.platform} project ${target.projectName}, production branch ${target.productionBranch} → ${production}`);
}
if (process.argv[1]?.endsWith('check-target.mjs')) checkTarget();
