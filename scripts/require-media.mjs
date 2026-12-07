// Fail-safe for Git-triggered Cloudflare Pages builds.
// The approved Journey media (every file listed in the manifest) is deliberately NOT stored in Git. A build that runs on Cloudflare's build
// machines (CF_PAGES=1) therefore has no media, and would publish a Journey page whose photographs and films return 404.
// Fail that build instead, so Cloudflare keeps serving the previous healthy deployment. Release builds are made locally and
// uploaded with `node scripts/deploy-pages.mjs` (docs/journey-pages-deploy.md). Local builds are never blocked by this script.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
const onCloudflareBuild = process.env.CF_PAGES === '1' || process.env.CF_PAGES === 'true';
if (!onCloudflareBuild || process.env.JOURNEY_MEDIA_BASE) process.exit(0);
const dir = 'public/journey-media';
const expected = Object.keys(JSON.parse(readFileSync('src/data/journey-media-manifest.json', 'utf8')).files).length;
const count = existsSync(dir) ? readdirSync(dir).length : 0;
if (count >= expected) process.exit(0);
console.error('\nBUILD STOPPED on purpose: this Git checkout has no Journey media (' + count + ' of ' + expected + ' files in public/journey-media).');
console.error('Publishing it would break every Journey photograph and film. Cloudflare keeps the previous deployment live.');
console.error('Release with: node scripts/deploy-pages.mjs  (see docs/journey-pages-deploy.md)\n');
process.exit(1);
