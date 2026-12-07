// Optional R2 architecture check: a build with JOURNEY_MEDIA_BASE=https://media.visionovamundi.com/journey/v1 must point to the versioned R2 media domain only.
import { readFileSync } from 'node:fs';
import { existsSync } from 'node:fs';
const m = JSON.parse(readFileSync('src/data/journey-media-manifest.json', 'utf8'));
const dir = process.argv[2] || 'dist-r2';
const html = readFileSync(`${dir}/journey/index.html`, 'utf8');
const prefix = `https://media.visionovamundi.com/journey/${m.version}/`;
const refs = new Set([...html.matchAll(/https:\/\/media\.visionovamundi\.com\/journey\/[^/]+\/([^"'\s)&;<]+)/g)].map((x) => decodeURIComponent(x[1])));
let bad = 0; const fail = (s) => { bad++; console.error('FAIL', s); };
if (refs.size !== Object.keys(m.files).length) fail(`R2 references ${refs.size} != manifest ${Object.keys(m.files).length}`);
for (const r of refs) if (!m.files[r]) fail('unlisted ' + r);
if (html.includes('/journey-media/')) fail('local media path in production build');
if (!html.includes(prefix)) fail('versioned prefix missing');
if (/review-media|127\.0\.0\.1|localhost|:4331/.test(html)) fail('preview marker');
console.log(`R2 option config: ${refs.size} references under ${prefix}; ${bad ? 'FAILED' : 'passed'}`);
process.exit(bad ? 1 : 0);
