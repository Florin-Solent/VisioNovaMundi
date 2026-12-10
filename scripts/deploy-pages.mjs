// Reproducible, zero-cost release of the complete Journey V3 site (including the approved media) to Cloudflare Pages.
//   node scripts/deploy-pages.mjs                       dry run: checks + build + artifact check, prints the Wrangler command, uploads nothing
//   node scripts/deploy-pages.mjs --preview --execute   upload as a PREVIEW deployment (non-production branch, pages.dev URL only)
//   node scripts/deploy-pages.mjs --production --execute --founder-approved
//                                                        upload as the PRODUCTION deployment (branch master). Needs explicit founder approval.
// Media binaries stay outside Git: they are read from public/journey-media (copied from the private release store) and uploaded
// from the built dist directory with `wrangler pages deploy`, which Cloudflare documents as supported for Git-integrated projects.
// A Git-triggered build never replaces this deployment with a media-less site: `npm run build` fails on Cloudflare (scripts/require-media.mjs).
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
const args = new Set(process.argv.slice(2));
const PROJECT = process.env.PAGES_PROJECT || 'visionovamundi';
const RELEASE_BRANCH = process.env.RELEASE_BRANCH || 'release/journey-v3-rc2-r2';
const production = args.has('--production');
const execute = args.has('--execute');
const run = (cmd, a, opts = {}) => spawnSync(cmd, a, { encoding: 'utf8', shell: process.platform === 'win32', ...opts });
const git = (...a) => run('git', a).stdout.trim();
const stop = (m) => { console.error('STOP:', m); process.exit(1); };
const step = (m) => console.log(`\n== ${m}`);
const env = { ...process.env }; delete env.JOURNEY_MEDIA_BASE;   // default build is same-origin /journey-media

step('Release state');
const head = git('rev-parse', 'HEAD');
if (git('rev-parse', RELEASE_BRANCH) !== head) stop(`HEAD ${head} is not the tip of ${RELEASE_BRANCH}`);
if (git('status', '--porcelain', '--untracked-files=no')) stop('working tree has uncommitted changes');
if (production && !(args.has('--founder-approved') && execute)) stop('production needs --execute --founder-approved (explicit founder approval required)');
const branch = production ? 'master' : (process.env.PREVIEW_BRANCH || 'rc2-preview');
console.log(`commit ${head}\nproject ${PROJECT}, ${production ? 'PRODUCTION (master)' : 'preview branch ' + branch}, ${execute ? 'EXECUTE' : 'dry run'}`);

step('Media integrity against the manifest (every manifest file, nothing else)');
if (!existsSync('public/journey-media')) stop('public/journey-media is missing; restore it from the private release store');
let r = run('node', ['scripts/journey-media-r2.mjs', 'local', 'public/journey-media'], { stdio: 'inherit' });
if (r.status !== 0) stop('media does not match the manifest');

step('Production build (same-origin media)');
r = run('npm', ['run', 'build'], { stdio: 'inherit', env });
if (r.status !== 0) stop('build failed');

step('Pages Free plan limits and clearance boundary');
r = run('node', ['scripts/pages-artifact-check.mjs', 'dist'], { stdio: 'inherit' });
if (r.status !== 0) stop('artifact check failed');

const wrangler = ['--yes', 'wrangler', 'pages', 'deploy', 'dist', '--project-name', PROJECT, '--branch', branch, '--commit-hash', head, '--commit-message', `Journey-V3-${head.slice(0, 7)}`, '--commit-dirty=false'];
console.log('\nWrangler command:\n  npx ' + wrangler.join(' '));
if (!execute) { console.log('\nDry run complete. Nothing was uploaded. Add --execute (preview) after approval.'); process.exit(0); }

step('Upload');
mkdirSync('output/pages-deploys', { recursive: true });
r = run('npx', wrangler, { stdio: ['inherit', 'pipe', 'pipe'] });
const log = `output/pages-deploys/${new Date().toISOString().replace(/[:.]/g, '-')}-${head.slice(0, 7)}-${production ? 'production' : 'preview'}.log`;
writeFileSync(log, `${r.stdout}\n${r.stderr}`);
console.log(r.stdout, r.stderr);
if (r.status !== 0) stop(`wrangler failed; log ${log}`);
console.log(`Deployed. Record the deployment ID and URL from the output above (log: ${log}).`);
