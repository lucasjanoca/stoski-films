const { md5Base64 } = require('./md5.js');

// Test 1: Known vector 'abc'
const bytesA = new Uint8Array(str2ab('abc'));
const b64A = md5Base64(bytesA);
console.log('MD5 Base64 for abc:', b64A);
console.log('Length:', b64A.length);
console.log('Pattern match:', /^[A-Za-z0-9+\/]{21}[AQgw]==$/.test(b64A));

// Test 2: Compare with crypto createHash
const crypto = require('crypto');
const expected = crypto.createHash('md5').update('abc').digest('base64');
console.log('crypto base64 for abc:', expected);
require('node:assert/strict').equal(b64A, expected);
console.log('Match crypto:', b64A === expected);

// Helper functions
function str2ab(str) {
  const buf = new ArrayBuffer(str.length);
  const view = new Uint8Array(buf);
  for (let i = 0; i < str.length; i++) {
    view[i] = str.charCodeAt(i);
  }
  return buf;
}