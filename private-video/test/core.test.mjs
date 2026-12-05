import {test} from 'node:test';
import assert from 'node:assert/strict';
import {id,randomToken,hash,passwordHash,passwordMatches,partLength,rangeOf,readLimited} from '../src/worker.mjs';
test('random secrets are 256 bit; invalid identifiers rejected',async()=>{
  assert.match(randomToken(),/^[0-9a-f]{64}$/);assert.notEqual(randomToken(),randomToken());
  for(const value of ['../object','1','x?event=2','00000000-0000-0000-0000-000000000000'])assert.throws(()=>id(value));
  assert.equal((await hash('test')).length,64);
});
test('event password verification rejects wrong password and missing event',async()=>{
  const password='a long test password only',salt=randomToken(),record={password_salt:salt,password_hash:await passwordHash(password,salt)};
  assert.equal(await passwordMatches(password,record),true);assert.equal(await passwordMatches('wrong',record),false);assert.equal(await passwordMatches(password,null),false);
});
test('multipart exact lengths and indices include 250 GB files below 10,000 parts',()=>{
  const f={bytes:250000000000,part_size:33554432};const n=Math.ceil(f.bytes/f.part_size);
  assert.ok(n<10000);assert.equal((n-1)*f.part_size+partLength(f,n),f.bytes);
  for(const n of [0,-1,1.5,10001])assert.throws(()=>partLength(f,n));
});
test('range parsing handles resumed, suffix, open-ended and invalid ranges',()=>{
  assert.deepEqual(rangeOf('bytes=4-9',20),{offset:4,length:6});
  assert.deepEqual(rangeOf('bytes=-5',20),{offset:15,length:5});
  assert.deepEqual(rangeOf('bytes=10-',20),{offset:10,length:10});
  for(const value of ['bytes=30-','bytes=9-2','bytes=0-1,4-5','bytes=-0','bytes=9007199254740999-'])assert.throws(()=>rangeOf(value,20));
});
test('body limit measures received bytes even without Content-Length',async()=>{
  const request=new Request('https://test/',{method:'POST',body:'123456'});
  await assert.rejects(()=>readLimited(request,5),{status:413});
});
