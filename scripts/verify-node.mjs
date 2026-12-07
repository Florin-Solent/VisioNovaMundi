import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { machine } from 'node:os';
import { spawnSync } from 'node:child_process';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const required = readFileSync(resolve(repoRoot, '.node-version'), 'utf8').trim();
const active = process.version.slice(1);
const reportedMachine = machine().toLowerCase();
const host = reportedMachine !== 'unknown'
  ? reportedMachine
  : (process.env.PROCESSOR_ARCHITEW6432 || process.env.PROCESSOR_ARCHITECTURE || process.arch).toLowerCase();
const expectedArch = /^(arm64|aarch64)$/.test(host)
  ? 'arm64'
  : /^(x64|amd64|x86_64)$/.test(host)
    ? 'x64'
    : process.arch;

if (active !== required) {
  console.error(`This repository requires Node.js ${required}; active runtime is ${process.version}.`);
  console.error('On Windows, use: .\\scripts\\with-node.ps1 build (or the task you need).');
  process.exit(1);
}

if (process.arch !== expectedArch) {
  console.error(`Node.js architecture ${process.arch} does not match host architecture ${expectedArch} (${host}).`);
  process.exit(1);
}

const npmCli = process.env.npm_execpath;
if (!npmCli) {
  console.error('npm did not provide npm_execpath; run this check through the repository bootstrap or npm lifecycle.');
  process.exit(1);
}

const npmVersion = spawnSync(process.execPath, [npmCli, '--version'], { encoding: 'utf8' });
if (npmVersion.status !== 0 || !/^\d+\.\d+\.\d+$/.test(npmVersion.stdout.trim())) {
  console.error('The selected Node runtime could not verify its bundled npm version.');
  if (npmVersion.stderr) console.error(npmVersion.stderr.trim());
  process.exit(1);
}

console.log(`Verified Node.js ${process.version} (${process.arch}) with npm ${npmVersion.stdout.trim()} on ${host}.`);
