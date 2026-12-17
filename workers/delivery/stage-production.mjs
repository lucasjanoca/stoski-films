import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, lstatSync, existsSync, renameSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { execFileSync } from 'node:child_process';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here,'../..');
const config = JSON.parse(readFileSync(join(here,'wrangler.production.json')));
const host = 'https://' + config.vars.R2_ACCOUNT_ID + '.r2.cloudflarestorage.com';
const dist = join(here,'dist');
mkdirSync(dist, {recursive:true});
const out = mkdtempSync(join(dist,'stage-'));
const tracked = new Set(execFileSync('git',['ls-files','--','delivery','_headers'],{cwd:root,encoding:'utf8'}).trim().split(/\r?\n/));
const paths = [
  'index.html','admin.html','css/admin.css','css/delivery-base.css','css/gallery.css',
  'js/gallery.js','js/core/api.js','js/core/dom.js','js/core/format.js',
  ...['auth','config','main','md5-worker','md5','upload-rules','uploader','crc32-worker'].map(n=>'js/admin/'+n+'.js'),
].map(n=>'delivery/'+n);
for (const name of [...paths, '_headers']) {
  const source = join(root,name);
  if (!tracked.has(name) || !lstatSync(source).isFile()) throw Error('Invalid asset: '+name);
  let content = readFileSync(source,'utf8');
  if (name === '_headers') content = content.replace("connect-src 'self'", "connect-src 'self' "+host);
  if (name === 'delivery/admin.html') content = content.replace('https://*.r2.cloudflarestorage.com', host);
  if (name === 'delivery/js/admin/config.js' && !content.includes(config.vars.SUPABASE_PUBLISHABLE_KEY)) throw Error('Identity mismatch');
  if (content.includes('sb_secret_') || content.includes('PRIVATE KEY')) throw Error('Unexpected sensitive content');
  mkdirSync(dirname(join(out,name)),{recursive:true});
  writeFileSync(join(out,name),content);
}
const dest = join(dist,'portal');
if (existsSync(dest)) {
  if (!lstatSync(dest).isDirectory()) throw Error('Unexpected asset destination');
  rmSync(dest,{recursive:true});
}
renameSync(out,dest);
console.log(paths.length + ' production assets and _headers staged');
