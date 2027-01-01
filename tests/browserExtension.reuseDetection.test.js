'use strict';
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { registrableDomain, canonicalSiteToken, isIpLiteral } = require('../browser-extension/dist/test/domains.js');
const { credentialReuseToken, checkAndRememberReuse, analyzePassword, generateCredential } = require('../browser-extension/dist/test/credential.js');

let values;
beforeEach(() => {
  values = {};
  global.chrome = { storage: { local: { get: async (key) => typeof key === 'string' ? { [key]: values[key] } : { ...values }, set: async (patch) => Object.assign(values, patch) } } };
});
afterEach(() => { delete global.chrome; });

test('registrable-domain comparison groups ordinary subdomains', () => { assert.equal(registrableDomain('login.accounts.example.com'), 'example.com'); assert.equal(registrableDomain('shop.example.co.uk'), 'example.co.uk'); assert.equal(registrableDomain('127.0.0.1'), '127.0.0.1'); });
test('registrable-domain comparison keeps distinct sites under multi-part ccTLD suffixes separate', () => {
  const suffixes = ['co.kr', 'com.ar', 'gov.uk', 'ac.uk', 'me.uk', 'org.uk', 'co.il', 'co.id', 'com.hk', 'edu.au', 'gov.au', 'net.nz', 'co.th', 'com.sg', 'com.tw', 'com.tr', 'com.my', 'com.ph', 'com.vn', 'com.ua', 'com.pe', 'com.co', 'com.ng', 'co.za', 'co.ke'];
  for (const suffix of suffixes) {
    assert.equal(registrableDomain(`a.${suffix}`), `a.${suffix}`, suffix);
    assert.notEqual(registrableDomain(`a.${suffix}`), registrableDomain(`b.${suffix}`), suffix);
    assert.equal(registrableDomain(`sub.a.${suffix}`), `a.${suffix}`, suffix);
  }
});
test('registrable-domain comparison falls back to the last two labels for unknown suffixes', () => { assert.equal(registrableDomain('a.co.kr'), 'a.co.kr'); assert.equal(registrableDomain('co.kr'), 'co.kr'); assert.equal(registrableDomain('sub.example.unknown'), 'example.unknown'); assert.equal(registrableDomain('example.unknown'), 'example.unknown'); });
test('reuse detection treats distinct sites under a multi-part suffix as different domains', async () => { assert.equal((await checkAndRememberReuse('secret value', 'login.a.co.kr')).reused, false); assert.equal((await checkAndRememberReuse('secret value', 'account.a.co.kr')).reused, false); const result = await checkAndRememberReuse('secret value', 'login.b.co.kr'); assert.equal(result.reused, true); assert.deepEqual(result.domains, ['a.co.kr']); });
test('legacy bare-suffix reuse entries do not warn falsely and are removed from storage', async () => {
  const token = await credentialReuseToken('legacy secret');
  values[`reuse:${token}`] = ['co.kr'];
  const first = await checkAndRememberReuse('legacy secret', 'login.b.co.kr');
  assert.equal(first.reused, false);
  assert.deepEqual(first.domains, []);
  assert.deepEqual(values[`reuse:${token}`], ['b.co.kr']);
  // Genuine same-suffix reuse is still detected after the cleanup.
  const second = await checkAndRememberReuse('legacy secret', 'login.a.co.kr');
  assert.equal(second.reused, true);
  assert.deepEqual(second.domains, ['b.co.kr']);
});
test('legacy cleanup preserves unrelated reuse records', async () => {
  const token = await credentialReuseToken('mixed secret');
  values[`reuse:${token}`] = ['gov.uk', 'example.com'];
  const result = await checkAndRememberReuse('mixed secret', 'login.a.gov.uk');
  assert.equal(result.reused, true);
  assert.deepEqual(result.domains, ['example.com']);
  assert.deepEqual(values[`reuse:${token}`], ['example.com', 'a.gov.uk']);
});
test('URL canonicalization removes fragments, queries, duplicate slashes, and a trailing slash', () => { assert.equal(canonicalSiteToken('HTTPS://Example.COM//login/?token=secret#x'), 'https://example.com/login'); assert.equal(isIpLiteral('[2001:db8::1]'), true); });
test('reuse tokens are keyed per install and never equal a raw SHA-256 hash', async () => { const first = await credentialReuseToken('same password'); assert.match(first, /^[0-9A-F]{64}$/); values = {}; const second = await credentialReuseToken('same password'); assert.notEqual(first, second); });
test('reuse detection compares registrable sites, not raw hostnames', async () => { assert.equal((await checkAndRememberReuse('secret value', 'login.example.com')).reused, false); assert.equal((await checkAndRememberReuse('secret value', 'account.example.com')).reused, false); const result = await checkAndRememberReuse('secret value', 'other.test'); assert.equal(result.reused, true); assert.deepEqual(result.domains, ['example.com']); });
test('offline strength and generators require no network service', () => { assert.ok(analyzePassword('correct horse battery staple').score >= 3); assert.ok(analyzePassword('password123').score <= 1); assert.match(generateCredential({ mode: 'password', length: 24 }), /^.{24}$/); assert.equal(generateCredential({ mode: 'passphrase', words: 5 }).split('-').length, 5); });
