// Explicit allowlist prevents the backend, migration, tests and toolchain from
// being shipped by the existing GitHub Pages workflow's former `path: .`.
import {mkdir,cp,readdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../../',import.meta.url));
const out=resolve(root,process.env.PUBLIC_BUILD_DIR||'dist-public');await mkdir(out,{recursive:true});
if((await readdir(out)).length)throw new Error('Public output must be empty; choose a fresh build directory');
for(const name of ['index.html','portfolio.html','servicos.html','contato.html','admin.html','robots.txt','sitemap.xml','site.webmanifest','.nojekyll','_headers','assets','css','js'])await cp(resolve(root,name),resolve(out,name),{recursive:true});
console.log('Public site packaged from allowlist; private backend excluded.');
