// Cloudflare Pages (Free plan) artifact check for a built dist directory.
//   node scripts/pages-artifact-check.mjs [dist]
// Limits (https://developers.cloudflare.com/pages/platform/limits/): 20,000 files per site, 25 MiB per asset.
// Also enforces the clearance boundary: dist/journey-media == the 590 manifest files with matching checksums, nothing else,
// no legacy Journey media, no private/preview markers, no source maps or register files.
import { readdirSync, statSync, readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, relative, sep } from 'node:path';
const dist = process.argv[2] || 'dist';
const manifest = JSON.parse(readFileSync('src/data/journey-media-manifest.json', 'utf8'));
const FILE_LIMIT = 20000, SIZE_LIMIT = 25 * 1024 * 1024;
let bad = 0; const fail = (m) => { bad++; console.error('FAIL', m); };
const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
const files = walk(dist).map((f) => ({ path: relative(dist, f).split(sep).join('/'), size: statSync(f).size, abs: f }));
const total = files.reduce((a, f) => a + f.size, 0);
const largest = files.reduce((a, f) => (f.size > a.size ? f : a), files[0]);
if (files.length > FILE_LIMIT) fail(`${files.length} files exceeds the Pages Free limit of ${FILE_LIMIT}`);
for (const f of files) if (f.size > SIZE_LIMIT) fail(`${f.path} is ${(f.size / 1048576).toFixed(1)} MiB (limit 25 MiB)`);
const media = files.filter((f) => f.path.startsWith('journey-media/'));
const expected = new Set(Object.keys(manifest.files));
for (const f of media) {
  const name = f.path.slice('journey-media/'.length);
  const m = manifest.files[name];
  if (!m) { fail(`unlisted media in artifact: ${name}`); continue; }
  if (f.size !== m.bytes || createHash('sha256').update(readFileSync(f.abs)).digest('hex') !== m.sha256) fail(`checksum ${name}`);
}
const present = new Set(media.map((f) => f.path.slice('journey-media/'.length)));
for (const n of expected) if (!present.has(n)) fail(`missing media ${n}`);
for (const f of files) {
  if (/^(images|media)\/journey\//.test(f.path)) fail(`legacy Journey media shipped: ${f.path}`);
  if (/\.map$/.test(f.path) || /register\.json$|private[-_]?register|clearance\.json$/i.test(f.path)) fail(`private or debug file in artifact: ${f.path}`);
}
const html = readFileSync(join(dist, 'journey/index.html'), 'utf8');
if (/review-media|:4331|127\.0\.0\.1|private_register|year to verify/.test(html)) fail('private/preview marker in journey HTML');
if (/media\.visionovamundi\.com/.test(html)) fail('journey HTML references the R2 media domain (this artifact must be same-origin)');
const refs = new Set([...html.matchAll(/\/journey-media\/([^"'\s)&;<]+)/g)].map((m) => decodeURIComponent(m[1])));
if (refs.size !== expected.size) fail(`journey HTML references ${refs.size} media files, manifest has ${expected.size}`);
for (const r of refs) if (!expected.has(r)) fail(`HTML references unlisted media ${r}`);
const films = media.filter((f) => f.path.endsWith('.mp4')).length;
console.log(`Pages artifact: ${files.length} files (limit ${FILE_LIMIT}), ${(total / 1048576).toFixed(1)} MiB total, largest ${largest.path} ${(largest.size / 1048576).toFixed(1)} MiB (limit 25 MiB); media ${media.length}/${expected.size} (${films} films); ${bad ? 'FAILED' : 'passed'}`);
process.exit(bad ? 1 : 0);
