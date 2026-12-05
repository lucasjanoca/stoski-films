import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
const git=(...args)=>execFileSync('git',args,{maxBuffer:64*1024*1024});
const findings=[];let blobs=0,files=0;
function scan(content,location){
  if(content.includes('\0'))return;
  const rules=[['private-key',/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/],['supabase-secret',/sb_secret_[A-Za-z0-9_-]{20,}/],['github-token',/gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}/],['aws-access-key',/AKIA[0-9A-Z]{16}/],['credential-assignment',/(?:CLOUDFLARE_API_TOKEN|R2_SECRET_ACCESS_KEY|TURNSTILE_SECRET|SUPABASE_BACKEND_KEY)\s*[:=]\s*['"][A-Za-z0-9_\-./+=]{24,}['"]/]];
  for(const [rule,re] of rules)if(re.test(content))findings.push({location,rule});
  for(const m of content.matchAll(/eyJ[A-Za-z0-9_-]+\.([A-Za-z0-9_-]+)\.[A-Za-z0-9_-]+/g)){
    try{if(JSON.parse(Buffer.from(m[1],'base64url')).role==='service_role')findings.push({location,rule:'privileged-jwt'});}catch{/* Not a JWT */}
  }
}
const objects=git('rev-list','--objects','--all').toString().trim().split('\n').filter(Boolean);
const seen=new Set();
for(const line of objects){const [sha,...path]=line.split(' ');if(seen.has(sha))continue;seen.add(sha);if(git('cat-file','-t',sha).toString().trim()!=='blob')continue;blobs++;scan(git('cat-file','blob',sha).toString(),`history:${sha.slice(0,12)}:${path.join(' ')}`);}
for(const file of git('ls-files','--cached','--others','--exclude-standard','-z').toString().split('\0').filter(Boolean)){
  try{files++;scan(readFileSync(file,'utf8'),file);}catch{/* Deleted file is still covered by history. */}
}
console.log(JSON.stringify({historical_blobs:blobs,working_files:files,findings,scope:'Pattern scan of all locally fetched Git refs and tracked/unignored working files; no secret values printed.'},null,2));
if(findings.length)process.exitCode=1;
