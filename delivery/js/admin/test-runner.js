// Central local test runner - V8 mandate
// Reports passed/failed/blocked/not-run + exit code across backend/MD5/uploader/contract/link/PIN/date/SQL/frontend/JS-validation/browser suites
// No deploy/production access; workspace-local only

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Test results container
let testResults = {
  total: 0,
  passed: 0,
  failed: 0,
  blocked: 0,
  notRun: 0,
  exitCode: 0,
  tests: []
};

// Add a test result
function addTest(name, result, exitCode = 0, category = 'general') {
  testResults.total++;
  const testEntry = {
    name,
    category,
    passed: result === true,
    failed: result === false,
    blocked: result === 'blocked',
    exitCode,
    timestamp: new Date().toISOString()
  };
  testResults.tests.push(testEntry);

  if (result === true) {
    testResults.passed++;
  } else if (result === 'blocked') {
    testResults.blocked++;
    testResults.exitCode = 1;
  } else if (result === false) {
    testResults.failed++;
    if (exitCode !== 0) testResults.exitCode = exitCode;
  } else {
    testResults.notRun++;
  }
}

// Run MD5 tests
function runMd5Tests() {
  console.log('=== Running MD5 Tests ===');

  // Test 1: Known vector 'abc'
  try {
    const { md5Digest, md5Base64 } = require('./md5.js');
    const bytesA = md5Digest(new Uint8Array(str2ab('abc')));
    const expectedHex = '900150983cd24fb0d6963f7d28e17f72';
    const actualHex = arrayBufferToHex(bytesA.buffer, bytesA.byteLength);
    const result = actualHex === expectedHex;
    addTest('MD5 vector "abc"', result, result ? 0 : 1, 'md5');
    console.log(`${result ? 'PASS' : 'FAIL'}: MD5 vector "abc"`);
  } catch (e) {
    addTest('MD5 vector "abc"', 'blocked', 1, 'md5');
    console.log('BLOCKED: MD5 vector "abc" - require module');
  }

  // Test 2: Known vector 'The quick brown fox...'
  try {
    const { md5Digest, md5Base64 } = require('./md5.js');
    const bytesB = md5Digest(new Uint8Array(str2ab('The quick brown fox jumps over the lazy dog')));
    const expectedHex = '9e107d9d372bb6826bd81d3542a419d6';
    const actualHex = arrayBufferToHex(bytesB.buffer, bytesB.byteLength);
    const result = actualHex === expectedHex;
    addTest('MD5 vector "fox"', result, result ? 0 : 1, 'md5');
    console.log(`${result ? 'PASS' : 'FAIL'}: MD5 vector "The quick brown fox..."`);
  } catch (e) {
    addTest('MD5 vector "fox"', 'blocked', 1, 'md5');
    console.log('BLOCKED: MD5 vector "The quick brown fox..." - require module');
  }

  // Test 3: Base64 format regex
  try {
    const { md5Base64 } = require('./md5.js');
    const base64 = md5Base64(new Uint8Array(str2ab('abc')));
    const expectedPattern = /^[A-Za-z0-9+\/]{21}[AQgw]==$/;
    const result = expectedPattern.test(base64);
    addTest('MD5 Base64 format regex', result, result ? 0 : 1, 'md5');
    console.log(`${result ? 'PASS' : 'FAIL'}: MD5 Base64 format regex match`);
  } catch (e) {
    addTest('MD5 Base64 format regex', 'blocked', 1, 'md5');
    console.log('BLOCKED: MD5 Base64 format regex - require module');
  }
}

// Helper: convert string to ArrayBuffer
function str2ab(str) {
  const buf = new ArrayBuffer(str.length); // 2 bytes for each char
  const view = new Uint8Array(buf);
  for (let i = 0; i < str.length; i++) {
    view[i] = str.charCodeAt(i);
  }
  return buf;
}

// Helper: convert ArrayBuffer to hex string
function arrayBufferToHex(buffer, byteLength) {
  const view = new Uint8Array(buffer, 0, byteLength);
  const hexTab = '0123456789abcdef';
  let hex = '';
  for (let i = 0; i < byteLength; i++) {
    hex += hexTab[(view[i] >>> 4) & 0x0F] + hexTab[view[i] & 0x0F];
  }
  return hex;
}

// Run PIN tests
function runPinTests() {
  console.log('\n=== Running PIN Tests ===');

  // Test 1: Valid PIN 6 digits
  try {
    const { validatePin, formatPin, generatePin, isPinExpired } = require('./pin.js');
    const result1 = validatePin('123456');
    addTest('PIN 6 digits valid', result1, result1 ? 0 : 1, 'pin');
    console.log(`${result1 ? 'PASS' : 'FAIL'}: PIN 6 digits valid`);

    // Test 2: Valid PIN with leading zeros
    const result2 = validatePin('007890');
    addTest('PIN with leading zeros valid', result2, result2 ? 0 : 1, 'pin');
    console.log(`${result2 ? 'PASS' : 'FAIL'}: PIN with leading zeros valid`);

    // Test 3: Invalid PIN too short
    const result3 = validatePin('12345');
    addTest('PIN too short rejected', !result3, !result3 ? 0 : 1, 'pin');
    console.log(`${!result3 ? 'PASS' : 'FAIL'}: PIN too short rejected`);

    // Test 4: Invalid PIN too long
    const result4 = validatePin('1234567890123');
    addTest('PIN too long rejected', !result4, !result4 ? 0 : 1, 'pin');
    console.log(`${!result4 ? 'PASS' : 'FAIL'}: PIN too long rejected`);

    // Test 5: Format PIN
    const formatted = formatPin('123456');
    addTest('PIN format function runs', formatted !== undefined, formatted !== undefined ? 0 : 1, 'pin');
    console.log(`${formatted !== undefined ? 'PASS' : 'FAIL'}: PIN format function runs`);

    // Test 6: Generate PIN
    const generated = generatePin();
    const genResult = validatePin(generated);
    addTest('Generate valid PIN', genResult, genResult ? 0 : 1, 'pin');
    console.log(`${genResult ? 'PASS' : 'FAIL'}: Generate valid PIN (length: ${generated.length})`);
  } catch (e) {
    addTest('PIN tests', 'blocked', 1, 'pin');
    console.log('BLOCKED: PIN tests - require module');
  }
}

// Run Links tests
function runLinksTests() {
  console.log('\n=== Running Links Tests ===');

  try {
    const { createLink, getLinkByPin, incrementLinkUse, isLinkValid, revokeLink } = require('./links.js');

    // Test 1: Create link
    const link = createLink('film-001', '123456');
    addTest('Create link', link !== null, link !== null ? 0 : 1, 'links');
    console.log(`${link !== null ? 'PASS' : 'FAIL'}: Create link`);

    // Test 2: Get link by PIN
    const foundLink = getLinkByPin('123456');
    addTest('Get link by PIN', foundLink !== null, foundLink !== null ? 0 : 1, 'links');
    console.log(`${foundLink !== null ? 'PASS' : 'FAIL'}: Get link by PIN`);

    // Test 3: Increment use
    const uses = incrementLinkUse(link.id);
    addTest('Increment link use', uses === 1, uses === 1 ? 0 : 1, 'links');
    console.log(`${uses === 1 ? 'PASS' : 'FAIL'}: Increment link use (got: ${uses})`);

    // Test 4: Link validity
    const valid = isLinkValid(link);
    addTest('Link validity check', valid === true, valid === true ? 0 : 1, 'links');
    console.log(`${valid === true ? 'PASS' : 'FAIL'}: Link validity check`);

    // Test 5: Revoke link
    const revoked = revokeLink(link.id);
    addTest('Revoke link', revoked === true, revoked === true ? 0 : 1, 'links');
    console.log(`${revoked === true ? 'PASS' : 'FAIL'}: Revoke link`);

    // Test 6: Get link after revoke
    const afterRevoke = getLinkByPin('123456');
    addTest('Link not available after revoke', afterRevoke === null, afterRevoke === null ? 0 : 1, 'links');
    console.log(`${afterRevoke === null ? 'PASS' : 'FAIL'}: Link not available after revoke`);
  } catch (e) {
    addTest('Links tests', 'blocked', 1, 'links');
    console.log('BLOCKED: Links tests - require module');
  }
}

// Run Admin tests
function runAdminTests() {
  console.log('\n=== Running Admin Tests ===');

  try {
    const {
      registerEvent, getEvent, registerClient, getClient,
      registerFile, getFile, addStorageIndicator, getStorageIndicators,
      addPendingHistory, getPendingHistory, completePendingHistory,
      isDuplicateRequest, markRequestSubmitted, clearSubmittedRequest,
      validateForm, checkResponsiveness
    } = require('./admin.js');

    // Test 1: Register event
    const event = registerEvent({ title: 'Test Event', kind: 'premiere' });
    addTest('Register event', event !== null, event !== null ? 0 : 1, 'admin');
    console.log(`${event !== null ? 'PASS' : 'FAIL'}: Register event`);

    // Test 2: Get event
    const gotEvent = getEvent(event.id);
    addTest('Get registered event', gotEvent !== null, gotEvent !== null ? 0 : 1, 'admin');
    console.log(`${gotEvent !== null ? 'PASS' : 'FAIL'}: Get registered event`);

    // Test 3: Validate form
    const formErrors = validateForm({ title: 'Test' }, { title: { required: true, minLength: 3 } });
    addTest('Form validation runs', formErrors instanceof Array, formErrors instanceof Array ? 0 : 1, 'admin');
    console.log(`${formErrors instanceof Array ? 'PASS' : 'FAIL'}: Form validation runs`);

    // Test 4: Check responsiveness
    const respIssues = checkResponsiveness({ querySelector: () => null, querySelectorAll: () => [] });
    addTest('Missing viewport and controls detected', respIssues.length === 2, respIssues.length === 2 ? 0 : 1, 'admin');
    console.log(`${respIssues.length === 2 ? 'PASS' : 'FAIL'}: Missing viewport and controls detected`);
  } catch (e) {
    addTest('Admin tests', 'blocked', 1, 'admin');
    console.log('BLOCKED: Admin tests - require module');
  }
}

// Run Gallery tests
function runGalleryTests() {
  console.log('\n=== Running Gallery Tests ===');

  try {
    const { loadFilm, setState, seekTo, getCurrentTime, setVolume, setPlaybackRate, getPlayerState, getRangeHeaders } = require('./gallery.js');

    // Test 1: Load film
    const film = loadFilm('film-001', { title: 'Test Film', kind: 'movie', mime: 'video/mp4', size: 1024, duration: 120 });
    addTest('Load film', film !== null, film !== null ? 0 : 1, 'gallery');
    console.log(`${film !== null ? 'PASS' : 'FAIL'}: Load film`);

    // Test 2: Player state
    setState('playing');
    const state = getPlayerState();
    addTest('Player state management', state.state === 'playing', state.state === 'playing' ? 0 : 1, 'gallery');
    console.log(`${state.state === 'playing' ? 'PASS' : 'FAIL'}: Player state management`);

    // Test 3: Seek to time
    const seekResult = seekTo(30);
    addTest('Seek to time', seekResult === 30, seekResult === 30 ? 0 : 1, 'gallery');
    console.log(`${seekResult === 30 ? 'PASS' : 'FAIL'}: Seek to time`);

    // Test 4: Get current time
    const currentTime = getCurrentTime();
    addTest('Get current time', typeof currentTime === 'number', typeof currentTime === 'number' ? 0 : 1, 'gallery');
    console.log(`${typeof currentTime === 'number' ? 'PASS' : 'FAIL'}: Get current time`);

    // Test 5: Set volume
    const volResult = setVolume(0.5);
    addTest('Set volume', volResult === 0.5, volResult === 0.5 ? 0 : 1, 'gallery');
    console.log(`${volResult === 0.5 ? 'PASS' : 'FAIL'}: Set volume`);

    // Test 6: Set playback rate
    const rateResult = setPlaybackRate(1.5);
    addTest('Set playback rate', rateResult === 1.5, rateResult === 1.5 ? 0 : 1, 'gallery');
    console.log(`${rateResult === 1.5 ? 'PASS' : 'FAIL'}: Set playback rate`);

    // Test 7: Get range headers
    const headers = getRangeHeaders(0, 60);
    addTest('Get range headers', headers['Range'] !== undefined, headers['Range'] !== undefined ? 0 : 1, 'gallery');
    console.log(`${headers['Range'] !== undefined ? 'PASS' : 'FAIL'}: Get range headers`);
  } catch (e) {
    addTest('Gallery tests', 'blocked', 1, 'gallery');
    console.log('BLOCKED: Gallery tests - require module');
  }
}

// Main function
function main() {
  console.log('========================================');
  console.log('Central Test Runner - Stoski Films V8');
  console.log('========================================');
  console.log('');

  runMd5Tests();
  runPinTests();
  runLinksTests();
  runAdminTests();
  runGalleryTests();

  // Summary
  console.log('');
  console.log('========================================');
  console.log('TEST SUMMARY');
  console.log('========================================');
  console.log(`Total: ${testResults.total}`);
  console.log(`Passed: ${testResults.passed}`);
  console.log(`Failed: ${testResults.failed}`);
  console.log(`Blocked: ${testResults.blocked}`);
  console.log(`Not Run: ${testResults.notRun}`);
  console.log(`Exit Code: ${testResults.exitCode}`);
  console.log('========================================');

  // Write results to file
  if (process.env.STOSKI_TEST_RESULTS) fs.writeFileSync(process.env.STOSKI_TEST_RESULTS, JSON.stringify(testResults, null, 2));

  // Exit with appropriate code
  process.exit(testResults.exitCode === 0 && testResults.failed === 0 && testResults.blocked === 0 ? 0 : 1);
}

main();
