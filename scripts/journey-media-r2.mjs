// Journey media R2 tooling. Default is a dry run; nothing is uploaded or contacted without --execute.
//   node scripts/journey-media-r2.mjs plan   <dir>            list what would be uploaded
//   node scripts/journey-media-r2.mjs upload <dir> --execute  upload with wrangler (needs `wrangler login`, explicit founder approval)
//   node scripts/journey-media-r2.mjs verify <base-url>       check availability, sha256, MIME, cache headers and Range seeking
//   node scripts/journey-media-r2.mjs local  <dir>            verify a local directory against the manifest
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const manifest = JSON.parse(readFileSync(new URL('../src/data/journey-media-manifest.json', import.meta.url), 'utf8'));
const BUCKET = process.env.JOURNEY_R2_BUCKET || 'vnm-journey-media';
const prefix = `journey/${manifest.version}`;
const CACHE = 'public, max-age=31536000, immutable'; // versioned prefix: content never changes under a version
const [cmd, target, ...flags] = process.argv.slice(2);
const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const names = Object.keys(manifest.files).sort();
let failures = 0;
const fail = (m) => { failures++; console.error('FAIL', m); };

function checkLocal(dir) {
  const present = new Set(readdirSync(dir));
  for (const n of present) if (!manifest.files[n]) fail(`not in manifest (would be a leak): ${n}`);
  for (const n of names) {
    if (!present.has(n)) { fail(`missing ${n}`); continue; }
    const m = manifest.files[n];
    if (statSync(join(dir, n)).size !== m.bytes || sha(readFileSync(join(dir, n))) !== m.sha256) fail(`checksum ${n}`);
  }
}

if (cmd === 'plan' || cmd === 'local' || cmd === 'upload') {
  checkLocal(target);
  if (failures) process.exit(1);
  console.log(`${names.length} files match manifest ${manifest.version}; ${(names.reduce((a, n) => a + manifest.files[n].bytes, 0) / 1e6).toFixed(1)} MB`);
  if (cmd === 'plan') for (const n of names.slice(0, 5)) console.log(`r2://${BUCKET}/${prefix}/${n}  ${manifest.files[n].type}  ${CACHE}`);
  if (cmd === 'upload') {
    if (!flags.includes('--execute')) { console.log('Dry run: add --execute after founder approval.'); process.exit(0); }
    for (const n of names) {
      const r = spawnSync('npx', ['wrangler', 'r2', 'object', 'put', `${BUCKET}/${prefix}/${n}`, '--file', join(target, n), '--content-type', manifest.files[n].type, '--cache-control', CACHE, '--remote'], { stdio: 'inherit', shell: process.platform === 'win32' });
      if (r.status !== 0) fail(`upload ${n}`);
    }
  }
} else if (cmd === 'verify') {
  const base = target.replace(/\/$/, '') + '/';
  const films = names.filter((n) => n.endsWith('.mp4'));
  for (const n of names) {
    const res = await fetch(base + encodeURIComponent(n));
    if (res.status !== 200) { fail(`${res.status} ${n}`); continue; }
    const buf = Buffer.from(await res.arrayBuffer());
    const m = manifest.files[n];
    if (sha(buf) !== m.sha256) fail(`checksum ${n}`);
    if (!res.headers.get('content-type')?.startsWith(m.type)) fail(`content-type ${n}: ${res.headers.get('content-type')}`);
    if (!/immutable/.test(res.headers.get('cache-control') || '')) fail(`cache-control ${n}`);
    if (res.headers.get('accept-ranges') !== 'bytes') fail(`accept-ranges ${n}`);
  }
  for (const n of films) {
    const res = await fetch(base + encodeURIComponent(n), { headers: { Range: 'bytes=1000-1999' } });
    const len = (await res.arrayBuffer()).byteLength;
    if (res.status !== 206 || len !== 1000 || !/^bytes 1000-1999\//.test(res.headers.get('content-range') || '')) fail(`range seek ${n}: ${res.status}`);
  }
  // Unlisted names must not be served (guards against unapproved or private files).
  for (const probe of ['register.json', 'p-1.jpg', 'v-1.mp4']) if (!manifest.files[probe] && (await fetch(base + probe)).status === 200) fail(`unlisted file served: ${probe}`);
  console.log(`${names.length} objects checked (${films.length} films with Range seeking)`);
} else { console.error('usage: plan|upload|local <dir> | verify <base-url>'); process.exit(2); }
process.exit(failures ? 1 : 0);
