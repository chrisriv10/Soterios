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
      query: async () => [],
      create: async () => ({}),
      sendMessage: async () => ({}),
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
    local, sync, session, permissions, origins, nativeMessages, registeredScripts,
    listeners, chromeMock, loadBackground, sendRuntime,
  };
}

function flush() {
  return new Promise((resolve) => setTimeout(resolve, 25));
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
    await flush();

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
