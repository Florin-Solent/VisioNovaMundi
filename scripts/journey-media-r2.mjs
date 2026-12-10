// Journey media R2 tooling. Default is a dry run; nothing is uploaded or contacted without --execute.
//   node scripts/journey-media-r2.mjs plan   <dir>            list what would be uploaded
//   node scripts/journey-media-r2.mjs upload <dir> --execute  upload with wrangler (needs `wrangler login`, explicit founder approval)
//   node scripts/journey-media-r2.mjs verify <base-url>       check availability, sha256, MIME, cache headers and Range seeking
//   node scripts/journey-media-r2.mjs local  <dir>            verify a local directory against the manifest
//   node scripts/journey-media-r2.mjs bucket --execute        create the PRIVATE bucket if missing (no public access, no custom domain)
//   node scripts/journey-media-r2.mjs verify-private <dir-for-downloads>  download every object through the authenticated API and check sha256 + size
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync, spawn } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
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
    const queue = [...names]; let done = 0;
    const put = (n) => new Promise((resolve) => {
      const c = spawn('npx', ['--yes', 'wrangler', 'r2', 'object', 'put', `${BUCKET}/${prefix}/${n}`, '--file', join(target, n), '--content-type', manifest.files[n].type, '--cache-control', CACHE, '--remote'], { shell: process.platform === 'win32', stdio: 'ignore' });
      c.on('exit', (code) => { if (code !== 0) fail(`upload ${n}`); else if (++done % 25 === 0) console.log(`uploaded ${done}/${names.length}`); resolve(); });
    });
    await Promise.all(Array.from({ length: 4 }, async () => { while (queue.length) await put(queue.shift()); }));
    console.log(`uploaded ${done}/${names.length}`);
  }
} else if (cmd === 'bucket') {
  const wr = (args) => spawnSync('npx', ['--yes', 'wrangler', ...args], { encoding: 'utf8', shell: process.platform === 'win32' });
  const list = wr(['r2', 'bucket', 'list']);
  console.log((list.stdout || '') + (list.stderr || '') + `\nexit status ${list.status}${list.error ? ' ' + list.error.message : ''}`);
  if (list.status !== 0) { console.error('Could not list buckets (not logged in, or R2 not enabled on the account).'); process.exit(1); }
  if (new RegExp(`name:\\s+${BUCKET}\\b`).test(list.stdout)) console.log(`Bucket ${BUCKET} already exists.`);
  else if (!(target === '--execute' || flags.includes('--execute'))) { console.log(`Dry run: would create private bucket ${BUCKET}. Add --execute.`); process.exit(0); }
  else { const c = wr(['r2', 'bucket', 'create', BUCKET]); console.log(c.stdout || c.stderr); if (c.status !== 0) process.exit(1); }
  const d = wr(['r2', 'bucket', 'domain', 'list', BUCKET]); console.log('Custom domains:\n' + (d.stdout || d.stderr));
  const e = wr(['r2', 'bucket', 'dev-url', 'get', BUCKET]); console.log('r2.dev public URL:\n' + (e.stdout || e.stderr));
} else if (cmd === 'verify-private') {
  mkdirSync(target, { recursive: true });
  const queue = [...names]; let ok = 0;
  const get = (n) => new Promise((resolve) => {
    const out = join(target, n);
    const c = spawn('npx', ['--yes', 'wrangler', 'r2', 'object', 'get', `${BUCKET}/${prefix}/${n}`, '--file', out, '--remote'], { shell: process.platform === 'win32', stdio: 'ignore' });
    c.on('exit', (code) => {
      try {
        if (code !== 0) fail(`download ${n}`);
        else if (statSync(out).size !== manifest.files[n].bytes || sha(readFileSync(out)) !== manifest.files[n].sha256) fail(`remote checksum ${n}`);
        else ok++;
      } catch { fail(`remote read ${n}`); }
      try { rmSync(out); } catch {}
      resolve();
    });
  });
  await Promise.all(Array.from({ length: 4 }, async () => { while (queue.length) await get(queue.shift()); }));
  console.log(`${ok}/${names.length} remote objects match the manifest (sha256 + size)`);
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
} else { console.error('usage: plan|upload|local <dir> | bucket --execute | verify-private <tmp-dir> | verify <base-url>'); process.exit(2); }
process.exit(failures ? 1 : 0);
