'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const RUNTIME_ID = 'abcdefghijklmnopabcdefghijklmnop';
const EXT_ORIGIN = `chrome-extension://${RUNTIME_ID}`;
const DIST_TEST = path.join(__dirname, '..', 'browser-extension', 'dist', 'test');
const OPTIONS_DIST_PATH = path.join(__dirname, '..', 'browser-extension', 'dist', 'chromium', 'options.js');
const CONTENT_DIST_PATH = path.join(__dirname, '..', 'browser-extension', 'dist', 'chromium', 'content.js');
const BACKGROUND_PATH = path.join(DIST_TEST, 'background.js');
const SETTINGS_PATH = path.join(DIST_TEST, 'settings.js');

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function makeStorageArea(backing = {}) {
  const calls = { get: 0, set: 0, remove: 0, setAccessLevel: 0 };
  const area = {
    backing,
    calls,
    async setAccessLevel() { calls.setAccessLevel += 1; },
    async get(keys) {
      calls.get += 1;
      if (keys === null || keys === undefined) return clone(backing);
      const list = Array.isArray(keys) ? keys : [keys];
      const out = {};
      for (const key of list) {
        if (Object.prototype.hasOwnProperty.call(backing, key)) out[key] = clone(backing[key]);
      }
      return out;
    },
    async set(items) {
      calls.set += 1;
      for (const [key, value] of Object.entries(items)) backing[key] = clone(value);
    },
    async remove(keys) {
      calls.remove += 1;
      const list = Array.isArray(keys) ? keys : [keys];
      for (const key of list) delete backing[key];
    },
  };
  return area;
}

function makeIndexedDbStub() {
  const makeRequest = (result) => {
    const req = { result, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
    queueMicrotask(() => req.onsuccess && req.onsuccess());
    return req;
  };
  return {
    open() {
      const db = {
        objectStoreNames: { contains: () => true },
        createObjectStore() {},
        close() {},
        transaction() {
          return {
            objectStore() {
              return {
                get() { return makeRequest(undefined); },
              };
            },
          };
        },
      };
      return makeRequest(db);
    },
  };
}

function createHarness(initial = {}) {
  const local = makeStorageArea(initial.local || {});
  const sync = makeStorageArea(initial.sync || {});
  const session = makeStorageArea(initial.session || {});
  const permissions = new Set(initial.permissions || []);
  const origins = new Set(initial.origins || []);
  const nativeMessages = [];
  const registeredScripts = new Set();
  const sentTabMessages = [];
  const listeners = {
    onMessage: [],
    onInstalled: [],
    onAlarm: [],
    onPermissionsRemoved: [],
    onTabsUpdated: [],
    onTabsRemoved: [],
    onStorageChanged: [],
  };

  const chromeMock = {
    runtime: {
      id: RUNTIME_ID,
      getURL: (rel) => `${EXT_ORIGIN}/${String(rel || '').replace(/^\/+/, '')}`,
      onMessage: { addListener: (fn) => listeners.onMessage.push(fn) },
      onInstalled: { addListener: (fn) => listeners.onInstalled.push(fn) },
      sendNativeMessage: async (host, message) => {
        nativeMessages.push({ host, message });
        return { ok: true };
      },
    },
    storage: {
      local,
      sync,
      session,
      onChanged: { addListener: (fn) => listeners.onStorageChanged.push(fn) },
    },
    alarms: {
      create: async () => {},
      onAlarm: { addListener: (fn) => listeners.onAlarm.push(fn) },
    },
    permissions: {
      contains: async (query) => {
        const permsOk = (query.permissions || []).every((p) => permissions.has(p));
        const originsOk = (query.origins || []).every((o) => origins.has(o));
        return permsOk && originsOk;
      },
      remove: async (query) => {
        for (const p of query.permissions || []) permissions.delete(p);
        for (const o of query.origins || []) origins.delete(o);
        return true;
      },
      onRemoved: { addListener: (fn) => listeners.onPermissionsRemoved.push(fn) },
    },
    scripting: {
      getRegisteredContentScripts: async () => [...registeredScripts].map((id) => ({ id })),
      registerContentScripts: async (scripts) => { scripts.forEach((s) => registeredScripts.add(s.id)); },
      unregisterContentScripts: async ({ ids }) => { ids.forEach((id) => registeredScripts.delete(id)); },
      executeScript: async () => [],
    },
    tabs: {
      query: async () => [{ id: 10 }, { id: 11 }],
      create: async () => ({}),
      sendMessage: async (tabId, message) => { sentTabMessages.push({ tabId, message }); return {}; },
      onUpdated: { addListener: (fn) => listeners.onTabsUpdated.push(fn) },
      onRemoved: { addListener: (fn) => listeners.onTabsRemoved.push(fn) },
    },
    declarativeNetRequest: {
      getEnabledRulesets: async () => [],
      updateEnabledRulesets: async () => {},
      getSessionRules: async () => [],
      updateSessionRules: async () => {},
    },
  };

  function loadBackground() {
    globalThis.chrome = chromeMock;
    globalThis.indexedDB = makeIndexedDbStub();
    delete require.cache[require.resolve(BACKGROUND_PATH)];
    listeners.onMessage.length = 0;
    listeners.onInstalled.length = 0;
    listeners.onAlarm.length = 0;
    listeners.onPermissionsRemoved.length = 0;
    listeners.onTabsUpdated.length = 0;
    listeners.onTabsRemoved.length = 0;
    listeners.onStorageChanged.length = 0;
    return require(BACKGROUND_PATH);
  }

  async function sendRuntime(type, payload, sender) {
    const req = { protocol: 2, requestId: 'req_test_12345678', type, payload };
    return new Promise((resolve) => {
      listeners.onMessage[0](req, sender, resolve);
    });
  }

  return {
    local, sync, session, permissions, origins, nativeMessages, registeredScripts, sentTabMessages,
    listeners, chromeMock, loadBackground, sendRuntime,
  };
}

function flush() {
  return new Promise((resolve) => setTimeout(resolve, 25));
}

// Wait until an observable condition holds instead of sleeping a fixed
// wall-clock interval. Handler chains progress through several async hops
// (storage, crypto digests for threat-feed tokens, the serialized desktop
// notice queue) whose latency grows under parallel-suite load, so a fixed
// flush() can expire before the handlers reach the awaited state. The
// deadline only bounds the wait; callers still assert the exact expected
// state afterwards, so a condition that never holds fails the assertion.
function waitFor(predicate, timeoutMs = 5000) {
  return new Promise((resolve) => {
    const deadline = Date.now() + timeoutMs;
    const poll = () => {
      if (predicate() || Date.now() >= deadline) resolve();
      else setTimeout(poll, 1);
    };
    poll();
  });
}

describe('browser extension sender privilege boundary', () => {
  it('distinguishes popup and extension tabs from content scripts and spoofed senders', () => {
    const h = createHarness();
    const bg = h.loadBackground();
    assert.equal(bg.isExtensionPageSender({ id: RUNTIME_ID, url: `${EXT_ORIGIN}/popup.html` }), true);
    assert.equal(bg.isExtensionPageSender({ id: RUNTIME_ID, url: `${EXT_ORIGIN}/options.html`, tab: { id: 3, url: `${EXT_ORIGIN}/options.html` } }), true);
    assert.equal(bg.isExtensionPageSender({ id: RUNTIME_ID, url: `${EXT_ORIGIN}/onboarding.html`, tab: { id: 4, url: `${EXT_ORIGIN}/onboarding.html` } }), true);
    assert.equal(bg.isExtensionPageSender({ id: RUNTIME_ID, url: 'https://example.com/login', tab: { id: 5, url: 'https://example.com/login' } }), false);
    assert.equal(bg.isExtensionPageSender({ id: RUNTIME_ID, url: `${EXT_ORIGIN}/options.html`, tab: { id: 6 } }), false);
    assert.equal(bg.isExtensionPageSender({ id: RUNTIME_ID, url: `${EXT_ORIGIN}/options.html`, tab: { id: 7, url: 'https://evil.example/' } }), false);
    assert.equal(bg.isExtensionPageSender({ id: RUNTIME_ID, url: `${EXT_ORIGIN}-evil/popup.html` }), false);
    assert.equal(bg.isExtensionPageSender({ id: 'other-extension-id', url: `${EXT_ORIGIN}/popup.html` }), false);
    assert.equal(bg.isExtensionPageSender({ id: RUNTIME_ID, url: `${EXT_ORIGIN}/popup.html`, origin: 'https://evil.example' }), false);
  });

  it('keeps CONTENT_SCRIPT_REQUEST_TYPES minimal and matching content.ts', () => {
    const h = createHarness();
    const bg = h.loadBackground();
    const contentTs = fs.readFileSync(path.join(__dirname, '..', 'browser-extension', 'src', 'content.ts'), 'utf8');
    const sent = new Set([...contentTs.matchAll(/send(?:<[^>]+>)?\('([A-Z_]+)'/g)].map((m) => m[1]));
    assert.deepEqual([...bg.CONTENT_SCRIPT_REQUEST_TYPES].sort(), [...sent].sort());
  });

  it('rejects privileged actions from content scripts while allowing extension pages', async () => {
    const h = createHarness();
    h.loadBackground();
    await flush();

    const contentSender = {
      id: RUNTIME_ID,
      url: 'https://example.com/login',
      origin: 'https://example.com',
      tab: { id: 10, url: 'https://example.com/login', incognito: false },
    };
    const restricted = [
      'UPDATE_SETTINGS',
      'CONFIRM_ONBOARDING',
      'REQUEST_CONTINUOUS_ACCESS',
      'REVOKE_CONTINUOUS_ACCESS',
      'RUN_ON_DEMAND',
      'GET_HISTORY',
      'EXPORT_HISTORY',
      'CLEAR_HISTORY',
      'SET_GOOGLE_KEY',
      'GET_ADBLOCK_SITE_EXCEPTIONS',
      'SET_ADBLOCK_SITE_EXCEPTION',
      'REPORT_FINDING',
      'GET_DESKTOP_STATUS',
      'SYNC_DESKTOP_THEME',
      'OPEN_DESKTOP_APP',
      'SET_TIMED_SITE_PAUSE',
      'GET_CUSTOM_BLOCKLIST',
      'SET_CUSTOM_BLOCKED_DOMAIN',
    ];
    for (const type of restricted) {
      const res = await h.sendRuntime(type, { hostname: 'example.com', disabled: true, key: 'abc' }, contentSender);
      assert.equal(res.ok, false, `${type} must fail for content scripts`);
      assert.equal(res.error.code, 'INVALID_SENDER', `${type} must return INVALID_SENDER`);
    }

    const stateRes = await h.sendRuntime('GET_CONTENT_STATE', {}, contentSender);
    assert.equal(stateRes.ok, true);

    const optionsSender = {
      id: RUNTIME_ID,
      url: `${EXT_ORIGIN}/options.html`,
      origin: EXT_ORIGIN,
      tab: { id: 2, url: `${EXT_ORIGIN}/options.html`, incognito: false },
    };
    const settingsRes = await h.sendRuntime('GET_SETTINGS', {}, optionsSender);
    assert.equal(settingsRes.ok, true);
    const addExRes = await h.sendRuntime('SET_ADBLOCK_SITE_EXCEPTION', { hostname: 'example.com', disabled: true }, optionsSender);
    assert.equal(addExRes.ok, true);
    const listExRes = await h.sendRuntime('GET_ADBLOCK_SITE_EXCEPTIONS', {}, optionsSender);
    assert.equal(listExRes.ok, true);
    assert.deepEqual(listExRes.payload.hosts.map((e) => e.hostname), ['example.com']);
    const removeExRes = await h.sendRuntime('SET_ADBLOCK_SITE_EXCEPTION', { hostname: 'example.com', disabled: false }, optionsSender);
    assert.equal(removeExRes.ok, true);
  });
});

describe('MV3 service-worker lifecycle', () => {
  it('persists desktop notice cooldown across simulated cold starts and caps/prunes entries', async () => {
    const h = createHarness({
      permissions: ['nativeMessaging'],
      local: {
        settingsV2: {
          version: 2,
          onboarding: { disclosureVersion: 3, confirmedAt: '2026-01-01T00:00:00.000Z', reuseResetNoticePending: false },
          continuousAccess: true,
          credentialProtection: true,
          adTrackerProtection: { enabled: false, blockAds: true, blockTrackers: true, disabledSites: {} },
          onlineServices: { enabled: false, hibp: false, feed: false, googleSafeBrowsing: false },
          history: { enabled: true, retentionDays: 30 },
          desktop: { sharingEnabled: true },
          sites: {},
        },
      },
    });
    const bg1 = h.loadBackground();
    await flush();

    const sender = {
      id: RUNTIME_ID,
      url: 'http://1.2.3.4/login',
      origin: 'http://1.2.3.4',
      tab: { id: 12, url: 'http://1.2.3.4/login', incognito: false },
    };

    const first = await h.sendRuntime('CHECK_SITE', {}, sender);
    assert.equal(first.ok, true);
    assert.equal(h.nativeMessages.length, 1);
    assert.ok(h.session.backing.desktopNoticeTimesV2);

    // Simulate MV3 worker eviction and cold restart with the same storage.session.
    h.loadBackground();
    await flush();
    const second = await h.sendRuntime('CHECK_SITE', {}, sender);
    assert.equal(second.ok, true);
    assert.equal(h.nativeMessages.length, 1);

    // Direct prune checks: expired, future-skewed, invalid, and cap at 200.
    const now = 2_000_000_000_000;
    const raw = {
      expired: now - 10 * 60 * 1000,
      future: now + 120_000,
      bad: 'not-a-timestamp',
    };
    for (let i = 0; i < 210; i += 1) raw[`k_${i}`] = now - i;
    const pruned = bg1.pruneDesktopNoticeTimes(raw, now);
    assert.equal(pruned.changed, true);
    assert.equal(Object.keys(pruned.entries).length, 200);
    assert.equal('expired' in pruned.entries, false);
    assert.equal('future' in pruned.entries, false);
    assert.equal('bad' in pruned.entries, false);
    assert.equal('k_0' in pruned.entries, true);
    assert.equal('k_209' in pruned.entries, false);
  });

  it('skips redundant storage writes on initializeStorage() cold starts', async () => {
    const h = createHarness();
    globalThis.chrome = h.chromeMock;
    delete require.cache[require.resolve(SETTINGS_PATH)];
    const { initializeStorage, DISPLAY_KEY } = require(SETTINGS_PATH);

    await initializeStorage();
    assert.equal(h.local.calls.set, 1);
    assert.equal(h.sync.calls.set, 1);
    assert.equal(h.local.calls.remove, 0);
    assert.equal(h.sync.calls.remove, 0);

    // Reorder keys in sync display object and ensure no write happens.
    h.sync.backing[DISPLAY_KEY] = { compactPopup: false, theme: 'system' };
    h.local.calls.set = 0;
    h.sync.calls.set = 0;
    h.local.calls.remove = 0;
    h.sync.calls.remove = 0;

    await initializeStorage();
    assert.equal(h.local.calls.set, 0);
    assert.equal(h.sync.calls.set, 0);
    assert.equal(h.local.calls.remove, 0);
    assert.equal(h.sync.calls.remove, 0);

    // Presence of one legacy key removes only that area's key.
    h.sync.backing.theme = 'dark';
    await initializeStorage();
    assert.equal(h.sync.calls.remove, 1);
    assert.equal(h.local.calls.remove, 0);
    assert.equal('theme' in h.sync.backing, false);
  });

  it('cleans up bypass session keys when a tab closes', async () => {
    const h = createHarness({
      session: {
        'bypass:42:example.com': { createdAt: '2026-01-01T00:00:00.000Z', expiresAt: '2026-01-01T00:15:00.000Z' },
        'bypass:99:other.example': { createdAt: '2026-01-01T00:00:00.000Z', expiresAt: '2026-01-01T00:15:00.000Z' },
      },
    });
    h.loadBackground();
    await flush();

    h.listeners.onTabsRemoved[0](42);
    await flush();
    assert.equal('bypass:42:example.com' in h.session.backing, false);
    assert.equal('bypass:99:other.example' in h.session.backing, true);
  });

  it('reconciles revoked nativeMessaging, provider origins, and continuous access on permissions.onRemoved', async () => {
    const h = createHarness({
      permissions: [],
      origins: [],
      local: {
        settingsV2: {
          version: 2,
          onboarding: { disclosureVersion: 3, confirmedAt: '2026-01-01T00:00:00.000Z', reuseResetNoticePending: false },
          continuousAccess: true,
          credentialProtection: true,
          adTrackerProtection: { enabled: false, blockAds: true, blockTrackers: true, disabledSites: {} },
          onlineServices: { enabled: true, hibp: true, feed: true, googleSafeBrowsing: false },
          history: { enabled: true, retentionDays: 30 },
          desktop: { sharingEnabled: true },
          sites: {},
        },
      },
    });
    h.registeredScripts.add('soterios-protection-v2');
    h.loadBackground();
    await flush();

    const beforeWrites = h.local.calls.set;
    h.listeners.onPermissionsRemoved[0]({ origins: ['https://unrelated.example/*'] });
    await flush();
    assert.equal(h.local.calls.set, beforeWrites);

    h.listeners.onPermissionsRemoved[0]({ permissions: ['nativeMessaging'] });
    await flush();
    assert.equal(h.local.backing.settingsV2.desktop.sharingEnabled, false);

    h.listeners.onPermissionsRemoved[0]({ origins: ['https://api.pwnedpasswords.com/*'] });
    await flush();
    assert.equal(h.local.backing.settingsV2.onlineServices.hibp, false);
    assert.equal(h.local.backing.settingsV2.onlineServices.feed, true);

    h.listeners.onPermissionsRemoved[0]({ origins: ['https://*/*'] });
    await flush();
    assert.equal(h.local.backing.settingsV2.continuousAccess, false);
    assert.equal(h.registeredScripts.has('soterios-protection-v2'), false);
  });

  it('checks the boolean return value of permissions.remove in options.ts', async () => {
    const optionsSource = fs.readFileSync(path.join(__dirname, '..', 'browser-extension', 'src', 'options.ts'), 'utf8');
    assert.doesNotMatch(optionsSource, /permissions\.remove\(\{ permissions: \['nativeMessaging'\] \}\)\.then\(\(\) => true\)/);
    assert.match(optionsSource, /if \(!checking && !ok\) \{[\s\S]*?input\.checked = true;/);

    const optionsBundle = fs.readFileSync(OPTIONS_DIST_PATH, 'utf8');
    const elements = new Map();
    const getEl = (id) => {
      if (!elements.has(id)) {
        const listeners = {};
        elements.set(id, {
          id,
          checked: id === 'desktop-sharing',
          value: '',
          textContent: '',
          className: '',
          hidden: true,
          disabled: false,
          dataset: {},
          style: { setProperty() {} },
          _listeners: listeners,
          addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
          appendChild() {},
          append() {},
          replaceChildren() {},
          setAttribute() {},
          querySelector() { return null; },
        });
      }
      return elements.get(id);
    };

    let removeResult = async () => false;
    let runtimeHandler = async (req) => {
      if (req.type === 'GET_PROVIDER_DESCRIPTORS') return { protocol: 2, requestId: req.requestId, ok: true, payload: [] };
      if (req.type === 'GET_ADBLOCK_STATE') return { protocol: 2, requestId: req.requestId, ok: true, payload: { available: true, enabled: false, blockAds: true, blockTrackers: true, adsActive: false, trackersActive: false, enabledRulesets: [] } };
      return { protocol: 2, requestId: req.requestId, ok: true, payload: { settings: { onboarding: { disclosureVersion: 3, confirmedAt: null, reuseResetNoticePending: false }, credentialProtection: true, continuousAccess: false, adTrackerProtection: { enabled: false, blockAds: true, blockTrackers: true, disabledSites: {} }, onlineServices: { enabled: false, hibp: false, feed: false, googleSafeBrowsing: false }, history: { enabled: true, retentionDays: 30 }, desktop: { sharingEnabled: true }, sites: {} }, display: { theme: 'system', compactPopup: false }, hosts: [] } };
    };

    const sandbox = {
      document: {
        documentElement: { dataset: {} },
        getElementById: getEl,
        createElement: () => getEl(`tmp_${Math.random()}`),
        querySelector: () => getEl('qs_dummy'),
        querySelectorAll: () => [],
      },
      window: { confirm: () => false },
      URL: { createObjectURL: () => 'blob:mock', revokeObjectURL: () => {} },
      crypto: require('node:crypto').webcrypto,
      TextEncoder,
      chrome: {
        runtime: {
          id: RUNTIME_ID,
          sendMessage: async (req) => runtimeHandler(req),
        },
        storage: { sync: { set: async () => {} } },
        permissions: {
          contains: async () => true,
          request: async () => true,
          remove: async () => removeResult(),
        },
      },
      setTimeout,
      clearTimeout,
      console,
    };
    vm.runInNewContext(optionsBundle, sandbox, { filename: 'options.js' });
    await flush();

    const toggle = getEl('desktop-sharing');
    const msg = getEl('provider-message');

    // Case 1: permissions.remove() returns false -> toggle reverts to checked.
    toggle.checked = false;
    removeResult = async () => false;
    toggle._listeners.change[0]({ target: toggle });
    await flush();
    assert.equal(toggle.checked, true);
    assert.match(msg.textContent, /Could not remove/);

    // Case 2: permissions.remove() succeeds (true), then update() fails -> toggle stays unchecked and error surfaces.
    toggle.checked = false;
    removeResult = async () => true;
    runtimeHandler = async (req) => {
      if (req.type === 'UPDATE_SETTINGS') {
        return { protocol: 2, requestId: req.requestId, ok: false, error: { code: 'INTERNAL_ERROR', message: 'descriptor refresh failed' } };
      }
      return { protocol: 2, requestId: req.requestId, ok: true, payload: { hosts: [] } };
    };
    toggle._listeners.change[0]({ target: toggle });
    await flush();
    assert.equal(toggle.checked, false);
    assert.match(msg.textContent, /descriptor refresh failed/);
  });

  it('does not delete legacy keys when migration writes reject', async () => {
    const h = createHarness({
      local: { safeBrowsingApiKey: 'legacy_key_value_123' },
      sync: { theme: 'dark' },
    });
    const origSet = h.local.set.bind(h.local);
    let failOnce = true;
    h.local.set = async (items) => {
      if (failOnce) {
        failOnce = false;
        throw new Error('quota exceeded');
      }
      return origSet(items);
    };
    globalThis.chrome = h.chromeMock;
    delete require.cache[require.resolve(SETTINGS_PATH)];
    const { initializeStorage, PROVIDER_SECRETS_KEY } = require(SETTINGS_PATH);

    await assert.rejects(() => initializeStorage(), /quota exceeded/);
    assert.equal(h.local.calls.remove, 0);
    assert.equal(h.sync.calls.remove, 0);
    assert.equal(h.local.backing.safeBrowsingApiKey, 'legacy_key_value_123');
    assert.equal(h.sync.backing.theme, 'dark');

    // Retry succeeds and migrates + deletes legacy keys cleanly.
    await initializeStorage();
    assert.equal(h.local.backing[PROVIDER_SECRETS_KEY].googleSafeBrowsingKey, 'legacy_key_value_123');
    assert.equal('safeBrowsingApiKey' in h.local.backing, false);
    assert.equal('theme' in h.sync.backing, false);
  });

  it('preserves concurrent cooldown entries for different keys and deduplicates overlapping same-key sends', async () => {
    const h = createHarness({
      permissions: ['nativeMessaging'],
      local: {
        settingsV2: {
          version: 2,
          onboarding: { disclosureVersion: 3, confirmedAt: '2026-01-01T00:00:00.000Z', reuseResetNoticePending: false },
          continuousAccess: true,
          credentialProtection: true,
          adTrackerProtection: { enabled: false, blockAds: true, blockTrackers: true, disabledSites: {} },
          onlineServices: { enabled: false, hibp: false, feed: false, googleSafeBrowsing: false },
          history: { enabled: true, retentionDays: 30 },
          desktop: { sharingEnabled: true },
          sites: {},
        },
      },
    });
    const pending = [];
    h.chromeMock.runtime.sendNativeMessage = (host, message) => new Promise((resolve) => {
      h.nativeMessages.push({ host, message });
      pending.push(() => resolve({ ok: true }));
    });
    h.loadBackground();
    await flush();

    const senderA = { id: RUNTIME_ID, url: 'http://1.2.3.4/login', origin: 'http://1.2.3.4', tab: { id: 21, url: 'http://1.2.3.4/login', incognito: false } };
    const senderB = { id: RUNTIME_ID, url: 'http://5.6.7.8/login', origin: 'http://5.6.7.8', tab: { id: 22, url: 'http://5.6.7.8/login', incognito: false } };

    // Fire A (twice concurrently) and B concurrently before any native reply resolves.
    const pA1 = h.sendRuntime('CHECK_SITE', {}, senderA);
    const pA2 = h.sendRuntime('CHECK_SITE', {}, senderA);
    const pB = h.sendRuntime('CHECK_SITE', {}, senderB);
    // The handlers reach sendNativeMessage only after initialization and
    // several async hops; wait for that observable state rather than a
    // fixed flush() interval, which can expire first under suite load.
    await waitFor(() => h.nativeMessages.length >= 2);

    // Same-key overlap sent only once; different-key overlap sent concurrently.
    assert.equal(h.nativeMessages.length, 2);
    // Resolve B before A to exercise out-of-order merge.
    pending[1]();
    pending[0]();
    await Promise.all([pA1, pA2, pB]);

    assert.equal(Object.keys(h.session.backing.desktopNoticeTimesV2).length, 2);
    // Both keys are now suppressed within the cooldown window.
    await h.sendRuntime('CHECK_SITE', {}, senderA);
    await h.sendRuntime('CHECK_SITE', {}, senderB);
    assert.equal(h.nativeMessages.length, 2);
  });

  it('serializes concurrent permissions.onRemoved read-check-write updates', async () => {
    const h = createHarness({
      permissions: [],
      origins: [],
      local: {
        settingsV2: {
          version: 2,
          onboarding: { disclosureVersion: 3, confirmedAt: '2026-01-01T00:00:00.000Z', reuseResetNoticePending: false },
          continuousAccess: false,
          credentialProtection: true,
          adTrackerProtection: { enabled: false, blockAds: true, blockTrackers: true, disabledSites: {} },
          onlineServices: { enabled: true, hibp: true, feed: true, googleSafeBrowsing: false },
          history: { enabled: true, retentionDays: 30 },
          desktop: { sharingEnabled: false },
          sites: {},
        },
      },
    });
    const origGet = h.local.get.bind(h.local);
    h.local.get = async (keys) => {
      const value = await origGet(keys);
      await new Promise((resolve) => setTimeout(resolve, 15));
      return value;
    };
    h.loadBackground();
    await flush();

    h.listeners.onPermissionsRemoved[0]({ origins: ['https://api.pwnedpasswords.com/*'] });
    h.listeners.onPermissionsRemoved[0]({ origins: ['https://chrisriv10.github.io/*'] });
    await new Promise((resolve) => setTimeout(resolve, 120));

    assert.equal(h.local.backing.settingsV2.onlineServices.hibp, false);
    assert.equal(h.local.backing.settingsV2.onlineServices.feed, false);
  });
});

describe('desktop companion bridge and themed content overlay', () => {
  const extSender = {
    id: RUNTIME_ID,
    url: `${EXT_ORIGIN}/popup.html`,
    origin: EXT_ORIGIN,
  };

  function enabledSettings(overrides = {}) {
    return {
      version: 2,
      onboarding: { disclosureVersion: 3, confirmedAt: '2026-01-01T00:00:00.000Z', reuseResetNoticePending: false },
      continuousAccess: true,
      credentialProtection: true,
      adTrackerProtection: { enabled: false, blockAds: true, blockTrackers: true, disabledSites: {} },
      onlineServices: { enabled: true, hibp: true, feed: true, googleSafeBrowsing: true },
      history: { enabled: true, retentionDays: 30 },
      desktop: { sharingEnabled: true },
      sites: {},
      ...overrides,
    };
  }

  it('handles GET_DESKTOP_STATUS via HELLO across disabled, permission_required, standalone, and connected states', async () => {
    const h = createHarness({
      permissions: [],
      local: { settingsV2: enabledSettings({ desktop: { sharingEnabled: false } }) },
    });
    h.loadBackground();
    await flush();

    // Disabled -> never touches nativeMessaging.
    const disabled = await h.sendRuntime('GET_DESKTOP_STATUS', {}, extSender);
    assert.deepEqual(disabled.payload, { state: 'disabled', privacyMode: false, capabilities: [] });
    assert.equal(h.nativeMessages.length, 0);

    // Enabled without permission -> permission_required, never sends.
    h.local.backing.settingsV2.desktop.sharingEnabled = true;
    const noPerm = await h.sendRuntime('GET_DESKTOP_STATUS', {}, extSender);
    assert.deepEqual(noPerm.payload, { state: 'permission_required', privacyMode: false, capabilities: [] });
    assert.equal(h.nativeMessages.length, 0);

    // Enabled + permitted, desktop closed -> standalone via HELLO (never OPEN_APP).
    h.permissions.add('nativeMessaging');
    h.chromeMock.runtime.sendNativeMessage = async (host, message) => {
      h.nativeMessages.push({ host, message });
      return { ok: false, error: { code: 'DESKTOP_NOT_RUNNING', message: 'closed' } };
    };
    const standalone = await h.sendRuntime('GET_DESKTOP_STATUS', {}, extSender);
    assert.deepEqual(standalone.payload, { state: 'standalone', privacyMode: false, capabilities: [] });
    assert.equal(h.nativeMessages[0].message.type, 'HELLO');

    // Explicit GET_DESKTOP_STATUS bypasses TTL and picks up live connected + privacyMode.
    h.chromeMock.runtime.sendNativeMessage = async (host, message) => {
      h.nativeMessages.push({ host, message });
      return { ok: true, payload: { desktopRunning: true, privacyMode: true, capabilities: ['finding-summaries', 'theme', 'open-app', 'privacy-mode'] } };
    };
    const connected = await h.sendRuntime('GET_DESKTOP_STATUS', {}, extSender);
    assert.equal(connected.payload.state, 'connected');
    assert.equal(connected.payload.privacyMode, true);
    assert.ok(connected.payload.capabilities.includes('privacy-mode'));
    assert.equal(h.nativeMessages.length, 2);
    assert.equal(h.nativeMessages[1].message.type, 'HELLO');
  });

  it('caches desktop Privacy Mode with TTL, deduplicates in-flight HELLO, and pauses optional online lookups', async () => {
    let resolveHello;
    let helloCount = 0;
    const h = createHarness({
      permissions: ['nativeMessaging'],
      origins: ['https://api.pwnedpasswords.com/*', 'https://chrisriv10.github.io/*', 'https://safebrowsing.googleapis.com/*'],
      local: { settingsV2: enabledSettings() },
    });
    h.chromeMock.runtime.sendNativeMessage = (host, message) => {
      helloCount += 1;
      h.nativeMessages.push({ host, message });
      return new Promise((resolve) => { resolveHello = resolve; });
    };
    const origFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = async () => { fetchCalls += 1; throw new Error('must not fetch'); };
    try {
      h.loadBackground();
      await flush();

      // Overlapping CHECK_PASSWORD and CHECK_SITE share a single in-flight HELLO.
      const p1 = h.sendRuntime('CHECK_PASSWORD', { password: 'correct-horse-battery' }, extSender);
      const p2 = h.sendRuntime('CHECK_SITE', {}, {
        id: RUNTIME_ID, url: 'https://example.com/', origin: 'https://example.com',
        tab: { id: 10, url: 'https://example.com/', incognito: false },
      });
      await flush();
      assert.equal(helloCount, 1);
      resolveHello({ ok: true, payload: { desktopRunning: true, privacyMode: true, capabilities: ['privacy-mode'] } });
      const [pwRes, siteRes] = await Promise.all([p1, p2]);
      assert.equal(pwRes.payload.serviceState, 'desktop_privacy_mode');
      assert.equal(pwRes.payload.hibp, null);
      assert.equal(siteRes.ok, true);
      assert.equal(fetchCalls, 0);

      // FEED_ALARM reuses cached desktop Privacy Mode without sending another HELLO or fetching.
      h.listeners.onAlarm[0]({ name: 'soterios-feed-update-v2' });
      await flush();
      assert.equal(helloCount, 1);
      assert.equal(fetchCalls, 0);

      // Disabling desktop.sharingEnabled clears the cached Privacy Mode entry immediately.
      await h.sendRuntime('UPDATE_SETTINGS', { desktop: { sharingEnabled: false } }, extSender);
      assert.equal('desktopPrivacyModeV2' in h.session.backing, false);

      // Re-enable and revoke nativeMessaging -> clears cache immediately too.
      h.local.backing.settingsV2.desktop.sharingEnabled = true;
      h.session.backing.desktopPrivacyModeV2 = { active: true, state: 'connected', capabilities: [], checkedAt: Date.now() };
      h.permissions.delete('nativeMessaging');
      h.listeners.onPermissionsRemoved[0]({ permissions: ['nativeMessaging'] });
      await flush();
      assert.equal('desktopPrivacyModeV2' in h.session.backing, false);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('syncs desktop theme via GET_THEME, broadcasts THEME_CHANGED, and handles invalid/offline states', async () => {
    const h = createHarness({
      permissions: ['nativeMessaging'],
      local: { settingsV2: enabledSettings() },
      sync: { displaySettingsV2: { theme: 'dark', compactPopup: true } },
    });
    h.chromeMock.runtime.sendNativeMessage = async () => ({ ok: true, payload: { theme: 'sand' } });
    h.loadBackground();
    await flush();

    const okRes = await h.sendRuntime('SYNC_DESKTOP_THEME', {}, extSender);
    assert.deepEqual(okRes.payload, { ok: true, theme: 'sand' });
    assert.deepEqual(h.sync.backing.displaySettingsV2, { theme: 'sand', compactPopup: true });
    assert.equal(h.sentTabMessages.length, 2);
    assert.equal(h.sentTabMessages[0].message.type, 'THEME_CHANGED');
    assert.deepEqual(h.sentTabMessages[0].message.payload, { theme: 'sand', compactPopup: true });

    h.chromeMock.runtime.sendNativeMessage = async () => ({ ok: true, payload: { theme: 'not-a-theme' } });
    const badRes = await h.sendRuntime('SYNC_DESKTOP_THEME', {}, extSender);
    assert.deepEqual(badRes.payload, { ok: false, reason: 'invalid_theme' });

    h.chromeMock.runtime.sendNativeMessage = async () => ({ ok: false, error: { code: 'DESKTOP_NOT_RUNNING' } });
    const offlineRes = await h.sendRuntime('SYNC_DESKTOP_THEME', {}, extSender);
    assert.deepEqual(offlineRes.payload, { ok: false, reason: 'desktop_closed' });
  });

  it('gates OPEN_DESKTOP_APP on sharingEnabled and nativeMessaging before invoking native messaging', async () => {
    const h = createHarness({
      permissions: [],
      local: { settingsV2: enabledSettings({ desktop: { sharingEnabled: false } }) },
    });
    h.loadBackground();
    await flush();

    assert.deepEqual((await h.sendRuntime('OPEN_DESKTOP_APP', {}, extSender)).payload, { ok: false, reason: 'disabled' });
    assert.equal(h.nativeMessages.length, 0);

    h.local.backing.settingsV2.desktop.sharingEnabled = true;
    assert.deepEqual((await h.sendRuntime('OPEN_DESKTOP_APP', {}, extSender)).payload, { ok: false, reason: 'permission_required' });
    assert.equal(h.nativeMessages.length, 0);

    h.permissions.add('nativeMessaging');
    h.chromeMock.runtime.sendNativeMessage = async (host, message) => {
      h.nativeMessages.push({ host, message });
      return { ok: true, payload: { opened: true } };
    };
    assert.deepEqual((await h.sendRuntime('OPEN_DESKTOP_APP', {}, extSender)).payload, { ok: true, opened: true });
    assert.equal(h.nativeMessages[0].message.type, 'OPEN_APP');

    h.chromeMock.runtime.sendNativeMessage = async () => ({ ok: false, error: { code: 'DESKTOP_NOT_INSTALLED' } });
    assert.deepEqual((await h.sendRuntime('OPEN_DESKTOP_APP', {}, extSender)).payload, { ok: false, reason: 'not_installed' });
  });

  it('applies light/dark/system surfaces in content.ts on initial state and THEME_CHANGED', async () => {
    const contentBundle = fs.readFileSync(CONTENT_DIST_PATH, 'utf8');
    let prefersLight = false;
    let mediaChangeListener = null;
    const messageListeners = [];
    const hostAttrs = {};
    const fakeEl = () => ({
      id: '',
      className: '',
      type: '',
      textContent: '',
      style: { cssText: '' },
      children: [],
      append(...nodes) { this.children.push(...nodes); },
      appendChild(node) { this.children.push(node); },
      setAttribute(name, value) { hostAttrs[name] = value; },
      remove() {},
      addEventListener() {},
      querySelector() { return null; },
      querySelectorAll() { return []; },
      attachShadow() {
        return {
          appendChild() {},
          querySelector() { return null; },
          querySelectorAll() { return []; },
        };
      },
    });
    const hostEl = fakeEl();
    const sandbox = {
      location: { href: 'https://example.com/' },
      history: { length: 1, back() {} },
      innerWidth: 1280,
      innerHeight: 800,
      crypto: require('node:crypto').webcrypto,
      AbortController,
      MutationObserver: class { observe() {} disconnect() {} },
      Element: class {},
      HTMLInputElement: class {},
      HTMLFormElement: class {},
      addEventListener() {},
      setInterval: () => 1,
      clearInterval() {},
      matchMedia: () => ({
        get matches() { return prefersLight; },
        addEventListener(_type, fn) { mediaChangeListener = fn; },
      }),
      document: {
        hidden: false,
        documentElement: { appendChild() {} },
        body: { appendChild() {} },
        createElement: (tag) => (tag === 'div' ? hostEl : fakeEl()),
        querySelectorAll: () => [],
        addEventListener() {},
      },
      chrome: {
        runtime: {
          getURL: (p) => `${EXT_ORIGIN}/${p}`,
          onMessage: { addListener: (fn) => messageListeners.push(fn) },
          sendMessage: async (req) => {
            if (req.type === 'GET_CONTENT_STATE') {
              return { ok: true, payload: { enabled: true, paused: false, bypassed: false, theme: 'sand' } };
            }
            return { ok: true, payload: { verdict: { verdict: 'clear', source: 'local', reasons: [] }, paused: false } };
          },
        },
      },
    };
    sandbox.window = sandbox;
    vm.runInNewContext(contentBundle, sandbox, { filename: 'content.js' });
    await flush();
    assert.equal(hostAttrs['data-surface'], 'light');

    messageListeners[0]({ type: 'THEME_CHANGED', payload: { theme: 'dark' } });
    assert.equal(hostAttrs['data-surface'], 'dark');

    messageListeners[0]({ type: 'THEME_CHANGED', payload: { theme: 'mint' } });
    assert.equal(hostAttrs['data-surface'], 'light');

    messageListeners[0]({ type: 'THEME_CHANGED', payload: { theme: 'cyber' } });
    assert.equal(hostAttrs['data-surface'], 'dark');

    prefersLight = true;
    messageListeners[0]({ type: 'THEME_CHANGED', payload: { theme: 'system' } });
    assert.equal(hostAttrs['data-surface'], 'light');

    prefersLight = false;
    mediaChangeListener();
    assert.equal(hostAttrs['data-surface'], 'dark');
  });

  it('does not let a stale in-flight HELLO repopulate cache after sharing is disabled', async () => {
    const resolvers = [];
    const h = createHarness({
      permissions: ['nativeMessaging'],
      origins: ['https://api.pwnedpasswords.com/*'],
      local: { settingsV2: enabledSettings() },
    });
    h.chromeMock.runtime.sendNativeMessage = (host, message) => {
      h.nativeMessages.push({ host, message });
      return new Promise((resolve) => { resolvers.push(resolve); });
    };
    h.loadBackground();
    await flush();

    // Start an initial HELLO probe via CHECK_PASSWORD and leave it pending.
    const staleProbe = h.sendRuntime('CHECK_PASSWORD', { password: 'correct-horse-battery' }, extSender);
    await flush();
    assert.equal(resolvers.length, 1);

    // Disable desktop sharing while HELLO is still pending (calls clearDesktopPrivacyCache()).
    await h.sendRuntime('UPDATE_SETTINGS', { desktop: { sharingEnabled: false } }, extSender);
    assert.equal('desktopPrivacyModeV2' in h.session.backing, false);

    // Resolving the invalidated probe must not write desktopPrivacyModeV2 back to session storage.
    resolvers[0]({ ok: true, payload: { desktopRunning: true, privacyMode: true, capabilities: ['privacy-mode'] } });
    await staleProbe;
    await flush();
    assert.equal('desktopPrivacyModeV2' in h.session.backing, false);

    // Re-enabling sharing must issue a fresh HELLO instead of reusing the invalidated probe.
    await h.sendRuntime('UPDATE_SETTINGS', { desktop: { sharingEnabled: true } }, extSender);
    const freshProbe = h.sendRuntime('CHECK_PASSWORD', { password: 'correct-horse-battery' }, extSender);
    await flush();
    assert.equal(resolvers.length, 2);
    resolvers[1]({ ok: true, payload: { desktopRunning: true, privacyMode: true, capabilities: ['privacy-mode'] } });
    const freshResult = await freshProbe;
    assert.equal(freshResult.payload.serviceState, 'desktop_privacy_mode');
    assert.equal(h.session.backing.desktopPrivacyModeV2.active, true);
  });

  it('gates CONFIRM_ONBOARDING feed update behind desktop Privacy Mode', async () => {
    let privacyMode = true;
    let helloCount = 0;
    let fetchCalls = 0;
    const h = createHarness({
      permissions: ['nativeMessaging'],
      origins: ['https://chrisriv10.github.io/*'],
      local: { settingsV2: enabledSettings() },
    });
    h.chromeMock.runtime.sendNativeMessage = async (host, message) => {
      helloCount += 1;
      h.nativeMessages.push({ host, message });
      return { ok: true, payload: { desktopRunning: true, privacyMode, capabilities: ['privacy-mode'] } };
    };
    const origFetch = globalThis.fetch;
    globalThis.fetch = async () => { fetchCalls += 1; throw new Error('stop_after_entry'); };
    try {
      h.loadBackground();
      await flush();

      const resPaused = await h.sendRuntime('CONFIRM_ONBOARDING', {
        hibp: false, feed: true, googleSafeBrowsing: false,
      }, extSender);
      assert.equal(resPaused.ok, true);
      await new Promise((resolve) => setTimeout(resolve, 25));
      assert.equal(helloCount, 1);
      assert.equal(fetchCalls, 0);

      // Once Privacy Mode is off and cache is cleared, CONFIRM_ONBOARDING proceeds to fetch the feed.
      privacyMode = false;
      delete h.session.backing.desktopPrivacyModeV2;
      const resActive = await h.sendRuntime('CONFIRM_ONBOARDING', {
        hibp: false, feed: true, googleSafeBrowsing: false,
      }, extSender);
      assert.equal(resActive.ok, true);
      await new Promise((resolve) => setTimeout(resolve, 25));
      assert.equal(helloCount, 2);
      assert.ok(fetchCalls >= 1);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

describe('filtering controls lifecycle (timed pauses, HTTPS-Only, custom blocklist, headroom)', () => {
  const popupSender = { id: RUNTIME_ID, url: `${EXT_ORIGIN}/popup.html`, origin: EXT_ORIGIN };

  function attachFullDnrAndAlarms(h, initial = {}) {
    let enabled = [...(initial.enabledRulesets || [])];
    let sessionRules = (initial.sessionRules || []).map((r) => ({ ...r }));
    let dynamicRules = (initial.dynamicRules || []).map((r) => ({ ...r }));
    let availableStatic = initial.availableStaticRuleCount ?? 15000;
    let staticError = initial.staticError || null;
    const alarmsCreated = [];
    const alarmsCleared = [];
    const calls = { sessionUpdate: 0, dynamicUpdate: 0 };

    h.chromeMock.alarms.create = async (name, info) => { alarmsCreated.push({ name, info }); };
    h.chromeMock.alarms.clear = async (name) => { alarmsCleared.push(name); return true; };
    h.chromeMock.declarativeNetRequest = {
      getEnabledRulesets: async () => [...enabled],
      updateEnabledRulesets: async (opts) => {
        if (staticError) throw staticError;
        const next = new Set(enabled);
        for (const id of opts.disableRulesetIds || []) next.delete(id);
        for (const id of opts.enableRulesetIds || []) next.add(id);
        enabled = [...next];
      },
      getAvailableStaticRuleCount: async () => availableStatic,
      getSessionRules: async () => sessionRules.map((r) => ({ ...r })),
      updateSessionRules: async (opts) => {
        calls.sessionUpdate += 1;
        const remaining = sessionRules.filter((r) => !(opts.removeRuleIds || []).includes(r.id));
        sessionRules = [...remaining, ...(opts.addRules || [])];
      },
      getDynamicRules: async () => dynamicRules.map((r) => ({ ...r })),
      updateDynamicRules: async (opts) => {
        calls.dynamicUpdate += 1;
        const remaining = dynamicRules.filter((r) => !(opts.removeRuleIds || []).includes(r.id));
        dynamicRules = [...remaining, ...(opts.addRules || [])];
      },
    };
    return {
      alarmsCreated,
      alarmsCleared,
      calls,
      sessionRules: () => sessionRules,
      dynamicRules: () => dynamicRules,
      setAvailableStatic: (n) => { availableStatic = n; },
      setStaticError: (err) => { staticError = err; },
    };
  }

  function baseSettings(overrides = {}) {
    return {
      version: 2,
      onboarding: { disclosureVersion: 3, confirmedAt: '2026-01-01T00:00:00.000Z', reuseResetNoticePending: false },
      continuousAccess: false,
      credentialProtection: true,
      adTrackerProtection: { enabled: true, blockAds: true, blockTrackers: true, disabledSites: {} },
      filteringControls: { httpsOnly: false, blockedDomains: {} },
      onlineServices: { enabled: false, hibp: false, feed: false, googleSafeBrowsing: false },
      history: { enabled: true, retentionDays: 30 },
      desktop: { sharingEnabled: false },
      sites: {},
      ...overrides,
    };
  }

  it('handles timed pause 15m/1h/session/resume, alarm expiry, and cold-start reconciliation', async () => {
    const h = createHarness({ local: { settingsV2: baseSettings() } });
    const dnr = attachFullDnrAndAlarms(h);
    h.chromeMock.tabs.query = async () => [{ id: 10, url: 'https://news.example/article', incognito: false }];
    h.loadBackground();
    await flush();

    // Pause for 15 min -> writes session storage, creates expiry alarm, adds session DNR rules.
    const paused15 = await h.sendRuntime('SET_TIMED_SITE_PAUSE', { hostname: 'news.example', duration: '15m' }, popupSender);
    assert.equal(paused15.ok, true);
    assert.ok(paused15.payload.timedPause && typeof paused15.payload.timedPause.expiresAt === 'number');
    assert.equal(dnr.sessionRules().filter((r) => r.id >= 101000 && r.id < 102000).length, 2);
    assert.ok(dnr.alarmsCreated.some((a) => a.name === 'soterios-temp-pause-expiry-v2'));

    // GET_ADBLOCK_SITE_STATE does NOT write session storage or update DNR when nothing expired.
    const sessionSetsBefore = h.session.calls.set;
    const dnrUpdatesBefore = dnr.calls.sessionUpdate;
    const check = await h.sendRuntime('GET_ADBLOCK_SITE_STATE', {}, popupSender);
    assert.equal(check.ok, true);
    assert.equal(h.session.calls.set, sessionSetsBefore);
    assert.equal(dnr.calls.sessionUpdate, dnrUpdatesBefore);

    // Expire pause, then fire TEMP_PAUSE_ALARM -> clears storage, clears alarm, removes session DNR rules.
    h.session.backing.tempAdblockPausesV2['news.example'].expiresAt = Date.now() - 1000;
    h.listeners.onAlarm[0]({ name: 'soterios-temp-pause-expiry-v2' });
    await flush();
    assert.equal('tempAdblockPausesV2' in h.session.backing, false);
    assert.equal(dnr.sessionRules().filter((r) => r.id >= 101000 && r.id < 102000).length, 0);
    assert.ok(dnr.alarmsCleared.includes('soterios-temp-pause-expiry-v2'));

    // Session pause survives worker restart inside storage.session and rebuilds rules on initialize().
    h.session.backing.tempAdblockPausesV2 = {
      'keep.example': { expiresAt: null, createdAt: new Date().toISOString() },
    };
    dnr.sessionRules().length = 0;
    h.loadBackground();
    await flush();
    assert.equal(dnr.sessionRules().filter((r) => r.id >= 101000 && r.id < 102000).length, 2);

    // Resume removes session pause cleanly.
    const resumed = await h.sendRuntime('SET_TIMED_SITE_PAUSE', { hostname: 'keep.example', duration: 'resume' }, popupSender);
    assert.equal(resumed.ok, true);
    assert.equal('tempAdblockPausesV2' in h.session.backing, false);
    assert.equal(dnr.sessionRules().filter((r) => r.id >= 101000 && r.id < 102000).length, 0);
  });

  it('rejects incognito timed pauses without persisting or scheduling alarms', async () => {
    const h = createHarness({ local: { settingsV2: baseSettings() } });
    const dnr = attachFullDnrAndAlarms(h);
    h.chromeMock.tabs.query = async () => [{ id: 20, url: 'https://private.example/', incognito: true }];
    h.loadBackground();
    await flush();

    const tabIncog = await h.sendRuntime('SET_TIMED_SITE_PAUSE', { hostname: 'private.example', duration: '15m' }, popupSender);
    assert.equal(tabIncog.ok, false);
    assert.equal(tabIncog.error.code, 'PERMISSION_REQUIRED');
    assert.equal('tempAdblockPausesV2' in h.session.backing, false);
    assert.equal(dnr.alarmsCreated.some((a) => a.name === 'soterios-temp-pause-expiry-v2'), false);

    // Split-incognito context flag also blocks persistence even if tab.incognito is false.
    h.chromeMock.tabs.query = async () => [{ id: 21, url: 'https://split.example/', incognito: false }];
    h.chromeMock.extension = { inIncognitoContext: true };
    const splitIncog = await h.sendRuntime('SET_TIMED_SITE_PAUSE', { hostname: 'split.example', duration: 'session' }, popupSender);
    assert.equal(splitIncog.ok, false);
    assert.equal(splitIncog.error.code, 'PERMISSION_REQUIRED');
    assert.equal('tempAdblockPausesV2' in h.session.backing, false);
  });

  it('serializes concurrent timed pause mutations without clobbering or duplicate rule IDs', async () => {
    const h = createHarness({ local: { settingsV2: baseSettings() } });
    const dnr = attachFullDnrAndAlarms(h);
    h.chromeMock.tabs.query = async () => [{ id: 10, url: 'https://a.example/', incognito: false }];
    h.loadBackground();
    await flush();

    await Promise.all([
      h.sendRuntime('SET_TIMED_SITE_PAUSE', { hostname: 'a.example', duration: '15m' }, popupSender),
      h.sendRuntime('SET_TIMED_SITE_PAUSE', { hostname: 'b.example', duration: '1h' }, popupSender),
    ]);

    assert.deepEqual(Object.keys(h.session.backing.tempAdblockPausesV2).sort(), ['a.example', 'b.example']);
    const pauseIds = dnr.sessionRules().filter((r) => r.id >= 101000 && r.id < 102000).map((r) => r.id);
    assert.equal(pauseIds.length, 4);
    assert.equal(new Set(pauseIds).size, 4);
  });

  it('clears timed pause on custom block, flags exception override, and runs HTTPS-Only independently', async () => {
    const h = createHarness({
      local: {
        settingsV2: baseSettings({
          adTrackerProtection: {
            enabled: false,
            blockAds: true,
            blockTrackers: true,
            disabledSites: { 'exc.example': { createdAt: '2026-01-01T00:00:00.000Z' } },
          },
        }),
      },
    });
    const dnr = attachFullDnrAndAlarms(h);
    h.chromeMock.tabs.query = async () => [{ id: 10, url: 'https://ads.example/', incognito: false }];
    h.loadBackground();
    await flush();

    // Enable HTTPS-Only while adTrackerProtection.enabled === false -> installs upgrade + exceptions.
    const httpsRes = await h.sendRuntime('UPDATE_SETTINGS', { filteringControls: { httpsOnly: true } }, popupSender);
    assert.equal(httpsRes.ok, true);
    assert.ok(dnr.dynamicRules().some((r) => r.id === 201000));
    assert.ok(dnr.sessionRules().some((r) => r.id === 100000));

    // Add timed pause, then custom-block the same host -> timed pause clears immediately.
    await h.sendRuntime('SET_TIMED_SITE_PAUSE', { hostname: 'ads.example', duration: '1h' }, popupSender);
    assert.ok('ads.example' in h.session.backing.tempAdblockPausesV2);
    const blockRes = await h.sendRuntime('SET_CUSTOM_BLOCKED_DOMAIN', { hostname: 'https://ADS.Example/track', blocked: true }, popupSender);
    assert.equal(blockRes.ok, true);
    assert.equal(blockRes.payload.hostname, 'ads.example');
    assert.equal(blockRes.payload.clearedTimedPause, true);
    assert.equal(blockRes.payload.overriddenByException, false);
    assert.equal('tempAdblockPausesV2' in h.session.backing, false);

    // Blocking a host with a permanent exception flags overriddenByException.
    const excBlock = await h.sendRuntime('SET_CUSTOM_BLOCKED_DOMAIN', { hostname: 'exc.example', blocked: true }, popupSender);
    assert.equal(excBlock.ok, true);
    assert.equal(excBlock.payload.overriddenByException, true);

    // Loopback host rejected.
    const loopRes = await h.sendRuntime('SET_CUSTOM_BLOCKED_DOMAIN', { hostname: 'localhost', blocked: true }, popupSender);
    assert.equal(loopRes.ok, false);
    assert.equal(loopRes.error.code, 'INVALID_MESSAGE');

    // GET_CUSTOM_BLOCKLIST lists sorted normalized hosts.
    const listRes = await h.sendRuntime('GET_CUSTOM_BLOCKLIST', {}, popupSender);
    assert.deepEqual(listRes.payload.hosts.map((e) => e.hostname), ['ads.example', 'exc.example']);
  });

  it('reports low static headroom and clears quotaError after a healthy reconcile', async () => {
    const h = createHarness({ local: { settingsV2: baseSettings() } });
    const dnr = attachFullDnrAndAlarms(h, {
      availableStaticRuleCount: 420,
      staticError: new Error('static rule quota exceeded'),
    });
    h.loadBackground();
    await flush();

    const degraded = await h.sendRuntime('GET_ADBLOCK_STATE', {}, popupSender);
    assert.equal(degraded.ok, true);
    assert.equal(degraded.payload.availableStaticRuleCount, 420);
    assert.equal(degraded.payload.lowHeadroom, true);
    assert.equal(degraded.payload.quotaError, true);

    dnr.setStaticError(null);
    dnr.setAvailableStatic(12000);
    await h.sendRuntime('UPDATE_SETTINGS', { adTrackerProtection: { enabled: true } }, popupSender);
    const recovered = await h.sendRuntime('GET_ADBLOCK_STATE', {}, popupSender);
    assert.equal(recovered.payload.lowHeadroom, false);
    assert.equal(recovered.payload.quotaError, false);
  });

  it('schedules a retry alarm when expired pause rule removal fails and surfaces dynamic errors', async () => {
    const h = createHarness({ local: { settingsV2: baseSettings() } });
    const dnr = attachFullDnrAndAlarms(h);
    h.chromeMock.tabs.query = async () => [{ id: 10, url: 'https://retry.example/', incognito: false }];
    h.loadBackground();
    await flush();

    await h.sendRuntime('SET_TIMED_SITE_PAUSE', { hostname: 'retry.example', duration: '15m' }, popupSender);
    h.session.backing.tempAdblockPausesV2['retry.example'].expiresAt = Date.now() - 1000;
    const origUpdateSession = h.chromeMock.declarativeNetRequest.updateSessionRules;
    h.chromeMock.declarativeNetRequest.updateSessionRules = async () => { throw new Error('session busy'); };
    dnr.alarmsCreated.length = 0;
    dnr.alarmsCleared.length = 0;

    h.listeners.onAlarm[0]({ name: 'soterios-temp-pause-expiry-v2' });
    await flush();
    assert.equal('tempAdblockPausesV2' in h.session.backing, false);
    assert.ok(dnr.alarmsCreated.some((a) => a.name === 'soterios-temp-pause-expiry-v2' && a.info.when > Date.now()));
    assert.equal(dnr.alarmsCleared.includes('soterios-temp-pause-expiry-v2'), false);

    // Restore session updates and verify dynamic rule failure surfaces dynamicError + applyWarning.
    h.chromeMock.declarativeNetRequest.updateSessionRules = origUpdateSession;
    const origUpdateDynamic = h.chromeMock.declarativeNetRequest.updateDynamicRules;
    h.chromeMock.declarativeNetRequest.updateDynamicRules = async () => { throw new Error('dynamic quota'); };
    const failBlock = await h.sendRuntime('SET_CUSTOM_BLOCKED_DOMAIN', { hostname: 'retry.example', blocked: true }, popupSender);
    assert.equal(failBlock.ok, true);
    assert.equal(failBlock.payload.ok, false);
    const adState = await h.sendRuntime('GET_ADBLOCK_STATE', {}, popupSender);
    assert.equal(adState.payload.dynamicError, true);
    const siteState = await h.sendRuntime('GET_ADBLOCK_SITE_STATE', {}, popupSender);
    assert.equal(siteState.payload.applyWarning, true);

    h.chromeMock.declarativeNetRequest.updateDynamicRules = origUpdateDynamic;
    await h.sendRuntime('UPDATE_SETTINGS', { filteringControls: { httpsOnly: false } }, popupSender);
    assert.equal((await h.sendRuntime('GET_ADBLOCK_STATE', {}, popupSender)).payload.dynamicError, false);
  });

  it('serializes overlapping whole-settings mutations without losing blocklist or httpsOnly updates', async () => {
    const h = createHarness({ local: { settingsV2: baseSettings() } });
    attachFullDnrAndAlarms(h);
    h.chromeMock.tabs.query = async () => [{ id: 10, url: 'https://news.example/', incognito: false }];
    const origGet = h.local.get.bind(h.local);
    h.local.get = async (keys) => {
      const value = await origGet(keys);
      await new Promise((resolve) => setTimeout(resolve, 10));
      return value;
    };
    h.loadBackground();
    await flush();

    await Promise.all([
      h.sendRuntime('UPDATE_SETTINGS', { filteringControls: { httpsOnly: true } }, popupSender),
      h.sendRuntime('SET_CUSTOM_BLOCKED_DOMAIN', { hostname: 'tracker.example', blocked: true }, popupSender),
      h.sendRuntime('PAUSE_SITE', { duration: 'hour' }, popupSender),
    ]);

    const saved = h.local.backing.settingsV2;
    assert.equal(saved.filteringControls.httpsOnly, true);
    assert.ok('tracker.example' in saved.filteringControls.blockedDomains);
    assert.ok('news.example' in saved.sites);
  });

  it('checks options/popup error preservation, override refresh, and custom-only status wiring', () => {
    const optionsSource = fs.readFileSync(path.join(__dirname, '..', 'browser-extension', 'src', 'options.ts'), 'utf8');
    assert.match(optionsSource, /if \(result\?\.ok === false\)[\s\S]*?showCustomBlockMessage\(result\.error/);
    assert.match(optionsSource, /const exceptionHosts = await renderAdblockSiteExceptions\(\);[\s\S]*?await renderCustomBlocklist\(exceptionHosts\);/);

    const popupSource = fs.readFileSync(path.join(__dirname, '..', 'browser-extension', 'src', 'popup.ts'), 'utf8');
    assert.match(popupSource, /!state\.applyWarning && !state\.adblockDesiredActive && \(state\.httpsOnly \|\| state\.customBlocked\)/);
    assert.match(popupSource, /if \(result\?\.ok === false\)[\s\S]*?actionError = result\.error/);
    assert.match(popupSource, /await Promise\.all\(\[loadAdblock\(\), loadAdblockSite\(\)\]\);[\s\S]*?if \(actionError\)/);
  });
});
