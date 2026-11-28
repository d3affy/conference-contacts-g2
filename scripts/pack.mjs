import { existsSync } from 'node:fs';
import { loadEnv } from 'vite';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const manifestPath = resolve(root, 'app.json');
const offline = process.argv.includes('--offline');
const api = offline ? '' : (process.env.VITE_API_BASE_URL ?? loadEnv('production',root,'VITE_').VITE_API_BASE_URL ?? '').trim();
if (!offline && !api) throw new Error('Set VITE_API_BASE_URL for the live G2 package, or pass --offline for the conference demo.');
const domains = [];
if (api) {
  let url;
  try { url = new URL(api); } catch { throw new Error('VITE_API_BASE_URL must be an absolute URL'); }
  if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password || url.search || url.hash || !url.pathname.endsWith('/api')) throw new Error('VITE_API_BASE_URL must be an http(s) URL ending in /api');
  domains.push(url.origin);
}
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
manifest.permissions = (manifest.permissions || []).map(permission => permission.name === 'network' ? { ...permission, whitelist: domains } : permission);
const generatedManifest = resolve(root, 'artifacts', 'app.json');

function run(command, args) {
  return new Promise((ok, fail) => {
    const p = spawn(command, args, { cwd: root, stdio: 'inherit', shell: false, env:{...process.env,VITE_API_BASE_URL:api,VITE_BEFOREHI_OFFLINE:offline?'1':'0'} });
    p.on('error', fail); p.on('exit', code => code ? fail(new Error(`${command} exited ${code}`)) : ok());
  });
}
await run(process.execPath,[resolve(root,'node_modules/typescript/bin/tsc'),'--noEmit']);
await run(process.execPath,[resolve(root,'node_modules/vite/bin/vite.js'),'build','--base=./']);
if (!existsSync(resolve(root, 'dist', 'index.html'))) throw new Error('Vite build did not produce dist/index.html');
await mkdir(resolve(root, 'artifacts'), { recursive: true });
await writeFile(generatedManifest, JSON.stringify(manifest, null, 2) + '\n');
const label = api ? 'beforehi-live.ehpk' : 'beforehi-offline.ehpk';
await run(process.execPath, [resolve(root,'node_modules/@evenrealities/evenhub-cli/main.js'),'pack', generatedManifest, resolve(root, 'dist'), '-o', resolve(root, 'artifacts', label), '--sdk-ver', '0.0.16']);
