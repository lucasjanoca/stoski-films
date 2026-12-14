#!/usr/bin/env python3
"""Scan reachable Git objects without emitting suspected secret values."""
import base64, json, re, subprocess, sys
def git(*args): return subprocess.check_output(['git', *args])
objects = {}
for line in git('rev-list','--objects','--all').splitlines():
    sha, _, path = line.partition(b' ')
    if path: objects.setdefault(sha.decode(),path.decode(errors='replace'))
patterns = {
 'Supabase secret': rb'\bsb_secret_[A-Za-z0-9_-]{20,}\b',
 'GitHub token': rb'\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{50,})\b',
 'AWS/R2 access key format': rb'\b(?:AKIA|ASIA)[A-Z0-9]{16}\b',
 'Stripe live secret': rb'\b(?:sk|rk)_live_[A-Za-z0-9]{20,}\b',
 'Private key': rb'-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----',
 'OpenAI API key': rb'\bsk-(?:proj-)?[A-Za-z0-9_-]{40,}\b',
 'Google API key': rb'\bAIza[A-Za-z0-9_-]{35}\b',
}
jwt = re.compile(rb'\beyJ[A-Za-z0-9_-]{8,}\.([A-Za-z0-9_-]{12,})\.[A-Za-z0-9_-]{20,}\b')
proc=subprocess.Popen(['git','cat-file','--batch'],stdin=subprocess.PIPE,stdout=subprocess.PIPE)
findings=set();scanned=0
for sha,path in objects.items():
    proc.stdin.write((sha+'\n').encode());proc.stdin.flush()
    head=proc.stdout.readline().split()
    if len(head)!=3: continue
    size=int(head[2]);data=proc.stdout.read(size);proc.stdout.read(1)
    if head[1]!=b'blob': continue
    scanned+=1
    if re.search(r'(^|/)(\.env(?:\..*)?|id_rsa|id_ed25519)$|\.(p12|pfx|pem|key)$',path) and not path.endswith('.env.example'):
        findings.add((sha,path,'Sensitive filename'))
    if b'\x00' in data[:8192]: continue
    for kind,pattern in patterns.items():
        if re.search(pattern,data): findings.add((sha,path,kind))
    for match in jwt.finditer(data):
        try:
            segment=match.group(1);payload=json.loads(base64.urlsafe_b64decode(segment+b'='*(-len(segment)%4)))
            if payload.get('role')=='service_role':findings.add((sha,path,'Supabase service_role JWT'))
        except (ValueError,TypeError): pass
proc.stdin.close();proc.wait()
print(f'Git objects scanned: {scanned} blobs; potential findings: {len(findings)}')
for sha,path,kind in sorted(findings): print(f'{kind}: {path} (blob {sha[:12]})')
sys.exit(bool(findings))
