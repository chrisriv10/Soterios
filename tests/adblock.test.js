'use strict';

// Tests for Phase 2A ad/tracker ruleset control:
//   - browser-extension/dist/test/adblock.js (controller, mocked chrome DNR)
//   - browser-extension/dist/test/settings.js (migration/normalization)
// Requires `npm run extension:build` first (npm test runs it via pretest).

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const {
  AD_RULESET_ID,
  TRACKER_RULESET_ID,
  desiredRulesets,
  syncAdblockRulesets,
  getAdblockState,
  applyAdTrackerPatch,
  adblockViewState,
  normalizeDisabledSites,
  normalizeExceptionHostname,
  exceptionHostnameFromUrl,
  siteExceptionRulesFor,
  desiredSiteExceptionRules,
  setSiteException,
  syncSiteExceptions,
  reconcileAdblock,
  getAdblockSiteState,
  SITE_EXCEPTION_ID_BASE,
  SITE_EXCEPTION_PRIORITY,
  MAX_SITE_EXCEPTIONS,
} = require('../browser-extension/dist/test/adblock.js');
const {
  DEFAULT_SETTINGS,
  migrateSettings,
  normalizeAdTrackerProtection,
} = require('../browser-extension/dist/test/settings.js');

function mockDnr(initiallyEnabled = []) {
  const calls = [];
  let enabled = [...initiallyEnabled];
  return {
    calls,
    api: {
      getEnabledRulesets: async () => [...enabled],
      updateEnabledRulesets: async (options) => {
        calls.push(options);
        const next = new Set(enabled);
        for (const id of options.disableRulesetIds || []) next.delete(id);
        for (const id of options.enableRulesetIds || []) next.add(id);
        enabled = [...next];
        return undefined;
      },
    },
    current: () => enabled,
  };
}

const ON_BOTH = { adTrackerProtection: { enabled: true, blockAds: true, blockTrackers: true } };

describe('adblock desired rulesets', () => {
  it('enables nothing when globally off', () => {
    assert.deepEqual(desiredRulesets({ adTrackerProtection: { enabled: false, blockAds: true, blockTrackers: true } }), []);
    assert.deepEqual(desiredRulesets({}), []);
    assert.deepEqual(desiredRulesets(null), []);
  });

  it('enables both rulesets when fully on', () => {
    assert.deepEqual(desiredRulesets(ON_BOTH), [AD_RULESET_ID, TRACKER_RULESET_ID]);
  });

  it('enables ads only or trackers only', () => {
    assert.deepEqual(
      desiredRulesets({ adTrackerProtection: { enabled: true, blockAds: true, blockTrackers: false } }),
      [AD_RULESET_ID]
    );
    assert.deepEqual(
      desiredRulesets({ adTrackerProtection: { enabled: true, blockAds: false, blockTrackers: true } }),
      [TRACKER_RULESET_ID]
    );
  });

  it('enables nothing when both child toggles are off', () => {
    assert.deepEqual(
      desiredRulesets({ adTrackerProtection: { enabled: true, blockAds: false, blockTrackers: false } }),
      []
    );
  });

  it('uses stable ruleset IDs', () => {
    assert.equal(AD_RULESET_ID, 'soterios-ads');
    assert.equal(TRACKER_RULESET_ID, 'soterios-trackers');
  });
});

describe('adblock ruleset synchronization', () => {
  it('enables both rulesets from a clean state with exact arrays', async () => {
    const mock = mockDnr([]);
    const result = await syncAdblockRulesets(ON_BOTH, mock.api);
    assert.equal(result.ok, true);
    assert.deepEqual(result.enabledRulesets, [AD_RULESET_ID, TRACKER_RULESET_ID]);
    assert.equal(mock.calls.length, 1);
    assert.deepEqual(mock.calls[0], {
      enableRulesetIds: [AD_RULESET_ID, TRACKER_RULESET_ID],
      disableRulesetIds: [],
    });
  });

  it('disables the tracker ruleset while keeping ads', async () => {
    const mock = mockDnr([AD_RULESET_ID, TRACKER_RULESET_ID]);
    const result = await syncAdblockRulesets(
      { adTrackerProtection: { enabled: true, blockAds: true, blockTrackers: false } },
      mock.api
    );
    assert.equal(result.ok, true);
    assert.deepEqual(mock.calls[0], { enableRulesetIds: [], disableRulesetIds: [TRACKER_RULESET_ID] });
    assert.deepEqual(mock.current(), [AD_RULESET_ID]);
  });

  it('disables everything when globally off without touching foreign rulesets', async () => {
    const mock = mockDnr([AD_RULESET_ID, 'third-party-ruleset']);
    const result = await syncAdblockRulesets(
      { adTrackerProtection: { enabled: false, blockAds: true, blockTrackers: true } },
      mock.api
    );
    assert.equal(result.ok, true);
    assert.deepEqual(mock.calls[0], { enableRulesetIds: [], disableRulesetIds: [AD_RULESET_ID] });
    assert.deepEqual(mock.current(), ['third-party-ruleset']);
  });

  it('skips the API write when already in sync', async () => {
    const mock = mockDnr([AD_RULESET_ID, TRACKER_RULESET_ID]);
    const result = await syncAdblockRulesets(ON_BOTH, mock.api);
    assert.equal(result.ok, true);
    assert.equal(mock.calls.length, 0);
  });

  it('reports failure without throwing when the API rejects', async () => {
    const failing = {
      getEnabledRulesets: async () => [],
      updateEnabledRulesets: async () => { throw new Error('denied'); },
    };
    const result = await syncAdblockRulesets(ON_BOTH, failing);
    assert.equal(result.ok, false);
    assert.ok(result.error);
  });

  it('reports unavailable when DNR is missing', async () => {
    const result = await syncAdblockRulesets(ON_BOTH, null);
    assert.equal(result.ok, false);
    assert.match(result.error || '', /unavailable/i);
  });
});

describe('adblock state helper', () => {
  it('reports flags and live enabled rulesets', async () => {
    const mock = mockDnr([AD_RULESET_ID]);
    const state = await getAdblockState(ON_BOTH, mock.api);
    assert.equal(state.available, true);
    assert.equal(state.enabled, true);
    assert.equal(state.blockAds, true);
    assert.equal(state.blockTrackers, true);
    assert.equal(state.adsActive, true);
    assert.equal(state.trackersActive, false);
    assert.deepEqual(state.enabledRulesets, [AD_RULESET_ID]);
  });

  it('reports unavailable without DNR access', async () => {
    const state = await getAdblockState(ON_BOTH, null);
    assert.equal(state.available, false);
    assert.equal(state.adsActive, false);
    assert.equal(state.trackersActive, false);
    assert.deepEqual(state.enabledRulesets, []);
  });
});

describe('adblock lifecycle', () => {
  it('fresh installs start with no rulesets desired', () => {
    assert.deepEqual(desiredRulesets(DEFAULT_SETTINGS), []);
  });

  it('onboarding confirmation enables blocking from a clean browser state', async () => {
    // Mirrors CONFIRM_ONBOARDING: explicit acceptance flips the stored flag,
    // then startup-style synchronization enables the selected rulesets.
    const settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
    settings.adTrackerProtection.enabled = true;
    const mock = mockDnr([]);
    const result = await syncAdblockRulesets(settings, mock.api);
    assert.equal(result.ok, true);
    assert.deepEqual(result.enabledRulesets, [AD_RULESET_ID, TRACKER_RULESET_ID]);
  });

  it('startup with previously enabled settings enables both rulesets', async () => {
    // Manifest ships disabled; the background reconciles persisted intent.
    const mock = mockDnr([]);
    const result = await syncAdblockRulesets(ON_BOTH, mock.api);
    assert.equal(result.ok, true);
    assert.deepEqual(mock.current().sort(), [AD_RULESET_ID, TRACKER_RULESET_ID]);
  });

  it('failed synchronization leaves the safe state and reports inactive', async () => {
    const failing = {
      getEnabledRulesets: async () => { throw new Error('unavailable'); },
      updateEnabledRulesets: async () => { throw new Error('denied'); },
    };
    const result = await syncAdblockRulesets(ON_BOTH, failing);
    assert.equal(result.ok, false);
    const state = await getAdblockState(ON_BOTH, failing);
    assert.equal(state.available, false);
    assert.deepEqual(state.enabledRulesets, []);
  });
});

describe('adblock settings patch validation', () => {
  const current = { enabled: false, blockAds: true, blockTrackers: true, disabledSites: {} };

  it('applies supported boolean fields', () => {
    assert.deepEqual(applyAdTrackerPatch(current, { enabled: true }), { enabled: true, blockAds: true, blockTrackers: true, disabledSites: {} });
    assert.deepEqual(applyAdTrackerPatch(current, { blockAds: false }), { enabled: false, blockAds: false, blockTrackers: true, disabledSites: {} });
  });

  it('rejects invalid values without changing stored state', () => {
    assert.deepEqual(applyAdTrackerPatch(current, { enabled: 'yes' }), current);
    assert.deepEqual(applyAdTrackerPatch(current, { blockAds: 1 }), current);
    assert.deepEqual(applyAdTrackerPatch(current, null), current);
    assert.deepEqual(applyAdTrackerPatch(current, 'enabled'), current);
  });

  it('ignores unknown fields and arbitrary DNR operations', () => {
    assert.deepEqual(
      applyAdTrackerPatch(current, { enabled: true, disabledSites: ['example.com'], rulesetIds: ['x'], updateDynamicRules: [] }),
      { enabled: true, blockAds: true, blockTrackers: true, disabledSites: {} }
    );
  });

  it('preserves existing site exceptions across boolean patches', () => {
    const withException = { ...current, disabledSites: { 'example.com': { createdAt: '2026-09-01T00:00:00.000Z' } } };
    assert.deepEqual(applyAdTrackerPatch(withException, { blockAds: false }), {
      enabled: false, blockAds: false, blockTrackers: true,
      disabledSites: { 'example.com': { createdAt: '2026-09-01T00:00:00.000Z' } },
    });
  });
});

describe('adblock runtime status', () => {
  function stateWith(overrides) {
    return {
      available: true, enabled: false, blockAds: true, blockTrackers: true,
      adsActive: false, trackersActive: false, enabledRulesets: [], ...overrides,
    };
  }

  it('reports active only when desired and live rulesets match with protection on', () => {
    const { adblockRuntimeStatus } = require('../browser-extension/dist/test/adblock.js');
    assert.equal(
      adblockRuntimeStatus(stateWith({ enabled: true, enabledRulesets: [AD_RULESET_ID, TRACKER_RULESET_ID] })),
      'active'
    );
  });

  it('reports off when globally disabled with nothing live', () => {
    const { adblockRuntimeStatus } = require('../browser-extension/dist/test/adblock.js');
    assert.equal(adblockRuntimeStatus(stateWith({ enabled: false })), 'off');
  });

  it('reports inactive when enabled but no child preference is selected', () => {
    const { adblockRuntimeStatus } = require('../browser-extension/dist/test/adblock.js');
    assert.equal(
      adblockRuntimeStatus(stateWith({ enabled: true, blockAds: false, blockTrackers: false })),
      'inactive'
    );
  });

  it('reports attention when a desired ruleset failed to enable', () => {
    const { adblockRuntimeStatus } = require('../browser-extension/dist/test/adblock.js');
    assert.equal(
      adblockRuntimeStatus(stateWith({ enabled: true, enabledRulesets: [TRACKER_RULESET_ID] })),
      'attention'
    );
  });

  it('reports attention when a ruleset failed to disable', () => {
    const { adblockRuntimeStatus } = require('../browser-extension/dist/test/adblock.js');
    assert.equal(
      adblockRuntimeStatus(stateWith({ enabled: false, enabledRulesets: [AD_RULESET_ID] })),
      'attention'
    );
  });

  it('reports unavailable without DNR access', () => {
    const { adblockRuntimeStatus } = require('../browser-extension/dist/test/adblock.js');
    assert.equal(adblockRuntimeStatus({ ...stateWith({ enabled: true }), available: false }), 'unavailable');
    assert.equal(adblockRuntimeStatus(null), 'unavailable');
  });
});

describe('adblock view state', () => {
  it('shows on with available controls when fully active', () => {
    assert.deepEqual(
      adblockViewState({ available: true, enabled: true, blockAds: true, blockTrackers: true, adsActive: true, trackersActive: true, enabledRulesets: [AD_RULESET_ID, TRACKER_RULESET_ID] }),
      { status: 'active', controlsDisabled: false, globalChecked: true, adsChecked: true, trackersChecked: true, showApplyWarning: false }
    );
  });

  it('disables child controls but preserves prefs when globally off', () => {
    assert.deepEqual(
      adblockViewState({ available: true, enabled: false, blockAds: true, blockTrackers: false, adsActive: false, trackersActive: false, enabledRulesets: [] }),
      { status: 'off', controlsDisabled: true, globalChecked: false, adsChecked: true, trackersChecked: false, showApplyWarning: false }
    );
  });

  it('keeps the global toggle checked for the inactive state', () => {
    assert.deepEqual(
      adblockViewState({ available: true, enabled: true, blockAds: false, blockTrackers: false, adsActive: false, trackersActive: false, enabledRulesets: [] }),
      { status: 'inactive', controlsDisabled: false, globalChecked: true, adsChecked: false, trackersChecked: false, showApplyWarning: false }
    );
  });

  it('shows unavailable with disabled controls but preserves stored prefs', () => {
    // DNR unreachable: interaction stays off, yet the persisted preferences
    // remain visibly represented instead of blanked controls.
    assert.deepEqual(
      adblockViewState({ available: false, enabled: true, blockAds: true, blockTrackers: false, adsActive: false, trackersActive: false, enabledRulesets: [] }),
      { status: 'unavailable', controlsDisabled: true, globalChecked: true, adsChecked: true, trackersChecked: false, showApplyWarning: false }
    );
    assert.deepEqual(
      adblockViewState({ available: false, enabled: false, blockAds: false, blockTrackers: false, adsActive: false, trackersActive: false, enabledRulesets: [] }),
      { status: 'unavailable', controlsDisabled: true, globalChecked: false, adsChecked: false, trackersChecked: false, showApplyWarning: false }
    );
    assert.deepEqual(
      adblockViewState(null),
      { status: 'unavailable', controlsDisabled: true, globalChecked: false, adsChecked: false, trackersChecked: false, showApplyWarning: false }
    );
  });

  it('warns instead of claiming protection when intent diverges from live state', () => {
    const view = adblockViewState({ available: true, enabled: true, blockAds: true, blockTrackers: true, adsActive: false, trackersActive: true, enabledRulesets: [TRACKER_RULESET_ID] });
    assert.equal(view.status, 'attention');
    assert.equal(view.showApplyWarning, true);
  });

  it('labels every runtime status distinctly', () => {
    const { adblockStatusPresentation } = require('../browser-extension/dist/test/adblock.js');
    assert.deepEqual(adblockStatusPresentation('active'), { label: 'On', className: 'healthy' });
    assert.deepEqual(adblockStatusPresentation('off'), { label: 'Off', className: 'unknown' });
    assert.deepEqual(adblockStatusPresentation('inactive'), { label: 'Inactive', className: 'unknown' });
    assert.deepEqual(adblockStatusPresentation('attention'), { label: 'Needs attention', className: 'warn' });
    assert.deepEqual(adblockStatusPresentation('unavailable'), { label: 'Unavailable', className: 'degraded' });
  });
});

describe('adblock settings model', () => {
  it('ships conservative fresh-install defaults', () => {
    assert.deepEqual(DEFAULT_SETTINGS.adTrackerProtection, {
      enabled: false,
      blockAds: true,
      blockTrackers: true,
      disabledSites: {},
    });
  });

  it('normalizes missing, partial, and invalid stored values', () => {
    assert.deepEqual(normalizeAdTrackerProtection(undefined), { enabled: false, blockAds: true, blockTrackers: true, disabledSites: {} });
    assert.deepEqual(normalizeAdTrackerProtection(null), { enabled: false, blockAds: true, blockTrackers: true, disabledSites: {} });
    assert.deepEqual(normalizeAdTrackerProtection({ enabled: true }), { enabled: true, blockAds: true, blockTrackers: true, disabledSites: {} });
    assert.deepEqual(
      normalizeAdTrackerProtection({ enabled: 'yes', blockAds: 0, blockTrackers: null }),
      { enabled: false, blockAds: true, blockTrackers: true, disabledSites: {} }
    );
  });

  it('migrates missing disabledSites to empty without touching flags', () => {
    assert.deepEqual(
      normalizeAdTrackerProtection({ enabled: true, blockAds: false, blockTrackers: true }),
      { enabled: true, blockAds: false, blockTrackers: true, disabledSites: {} }
    );
    const normalized = normalizeDisabledSites({
      'Example.COM.': { createdAt: '2026-09-01T00:00:00.000Z' },
      'not a host!!': { createdAt: '2026-09-01T00:00:00.000Z' },
      'b.example': { createdAt: '2026-09-02T00:00:00.000Z' },
      'a.example': { createdAt: 'not-a-date-but-kept' },
    });
    assert.deepEqual(Object.keys(normalized), ['a.example', 'b.example', 'example.com']);
    assert.equal(normalized['example.com'].createdAt, '2026-09-01T00:00:00.000Z');
  });

  it('keeps blocking off for migrated installs while preserving the rest', () => {
    const current = {
      version: 2,
      credentialProtection: false,
      onlineServices: { enabled: true, hibp: true, feed: true, googleSafeBrowsing: false },
      sites: { 'example.com': { pausedUntil: null, createdAt: '2026-01-01T00:00:00.000Z' } },
    };
    const { settings } = migrateSettings({ settingsV2: current }, {});
    assert.deepEqual(settings.adTrackerProtection, { enabled: false, blockAds: true, blockTrackers: true, disabledSites: {} });
    assert.equal(settings.credentialProtection, false);
    assert.deepEqual(settings.sites, current.sites);
    assert.equal(settings.version, 2);
  });

  it('preserves an explicitly enabled stored value', () => {
    const current = {
      version: 2,
      adTrackerProtection: { enabled: true, blockAds: false, blockTrackers: true },
    };
    const { settings } = migrateSettings({ settingsV2: current }, {});
    assert.deepEqual(settings.adTrackerProtection, { enabled: true, blockAds: false, blockTrackers: true, disabledSites: {} });
  });
});

describe('adblock exact-host normalization', () => {
  it('normalizes exact hostnames without folding subdomains', () => {
    assert.equal(normalizeExceptionHostname('Example.COM'), 'example.com');
    assert.equal(normalizeExceptionHostname('  www.example.com. '), 'www.example.com');
    assert.equal(normalizeExceptionHostname('münchen.de'), 'xn--mnchen-3ya.de');
    assert.equal(normalizeExceptionHostname('127.0.0.1'), '127.0.0.1');
    assert.equal(normalizeExceptionHostname('localhost'), 'localhost');
    assert.equal(normalizeExceptionHostname('[::1]'), '[::1]');
    // Exactness proof: related hostnames stay distinct strings.
    assert.notEqual(normalizeExceptionHostname('example.com'), normalizeExceptionHostname('www.example.com'));
    assert.notEqual(normalizeExceptionHostname('www.example.com'), normalizeExceptionHostname('example.com'));
    assert.notEqual(normalizeExceptionHostname('a.example.com'), normalizeExceptionHostname('b.example.com'));
  });

  it('rejects empty, malformed, and non-web hostnames', () => {
    for (const bad of ['', '   ', null, undefined, 42, 'not a host!!', 'foo_bar.com', 'http://example.com/path']) {
      assert.equal(normalizeExceptionHostname(bad), null, JSON.stringify(bad));
    }
  });

  it('derives exact hosts from http/https URLs only', () => {
    assert.equal(exceptionHostnameFromUrl('https://example.com/'), 'example.com');
    assert.equal(exceptionHostnameFromUrl('http://example.com:8080/path?q=1'), 'example.com');
    assert.equal(exceptionHostnameFromUrl('https://WWW.Example.COM/a/b'), 'www.example.com');
    assert.equal(exceptionHostnameFromUrl('http://127.0.0.1:8901/x'), '127.0.0.1');
    assert.equal(exceptionHostnameFromUrl('chrome://settings/'), null);
    assert.equal(exceptionHostnameFromUrl('edge://settings/'), null);
    assert.equal(exceptionHostnameFromUrl('chrome-extension://abc/popup.html'), null);
    assert.equal(exceptionHostnameFromUrl('file:///C:/x.html'), null);
    assert.equal(exceptionHostnameFromUrl('javascript:void(0)'), null);
    assert.equal(exceptionHostnameFromUrl('data:text/plain,x'), null);
    assert.equal(exceptionHostnameFromUrl(''), null);
    assert.equal(exceptionHostnameFromUrl(null), null);
    assert.equal(exceptionHostnameFromUrl('not a url'), null);
  });
});

describe('adblock site exception settings', () => {
  function baseSettings() {
    return {
      version: 2,
      credentialProtection: true,
      continuousAccess: false,
      onlineServices: { enabled: true, hibp: true, feed: true, googleSafeBrowsing: false },
      adTrackerProtection: { enabled: true, blockAds: true, blockTrackers: true, disabledSites: {} },
      sites: { 'paused.example': { pausedUntil: null, createdAt: '2026-01-01T00:00:00.000Z' } },
    };
  }

  it('adds an exception with only hostname and timestamp persisted', () => {
    const result = setSiteException(baseSettings(), 'Example.COM', true, '2026-09-16T00:00:00.000Z');
    assert.ok(!('error' in result));
    assert.equal(result.hostname, 'example.com');
    assert.deepEqual(result.settings.adTrackerProtection.disabledSites, {
      'example.com': { createdAt: '2026-09-16T00:00:00.000Z' },
    });
    // Privacy: no URL, path, query, or title persisted.
    assert.ok(!JSON.stringify(result.settings).includes('http'));
  });

  it('removes an exception while keeping others', () => {
    const settings = baseSettings();
    settings.adTrackerProtection.disabledSites = {
      'a.example': { createdAt: '2026-09-01T00:00:00.000Z' },
      'b.example': { createdAt: '2026-09-02T00:00:00.000Z' },
    };
    const result = setSiteException(settings, 'a.example', false);
    assert.ok(!('error' in result));
    assert.deepEqual(result.settings.adTrackerProtection.disabledSites, {
      'b.example': { createdAt: '2026-09-02T00:00:00.000Z' },
    });
  });

  it('is idempotent for repeated add/remove', () => {
    const first = setSiteException(baseSettings(), 'example.com', true, '2026-09-01T00:00:00.000Z');
    assert.ok(!('error' in first));
    const second = setSiteException(first.settings, 'example.com', true, '2026-09-02T00:00:00.000Z');
    assert.ok(!('error' in second));
    // Original timestamp preserved, not overwritten.
    assert.equal(second.settings.adTrackerProtection.disabledSites['example.com'].createdAt, '2026-09-01T00:00:00.000Z');
    const removed = setSiteException(second.settings, 'example.com', false);
    assert.ok(!('error' in removed));
    assert.deepEqual(removed.settings.adTrackerProtection.disabledSites, {});
    const removedAgain = setSiteException(removed.settings, 'example.com', false);
    assert.ok(!('error' in removedAgain));
    assert.deepEqual(removedAgain.settings.adTrackerProtection.disabledSites, {});
  });

  it('rejects invalid hostnames cleanly', () => {
    for (const bad of ['', 'not a host!!', 'chrome://settings', null]) {
      const result = setSiteException(baseSettings(), bad, true);
      assert.ok('error' in result, JSON.stringify(bad));
    }
  });

  it('rejects new exceptions past the capacity cap', () => {
    const settings = baseSettings();
    for (let i = 0; i < MAX_SITE_EXCEPTIONS; i += 1) {
      settings.adTrackerProtection.disabledSites[`host${i}.example`] = { createdAt: '2026-09-01T00:00:00.000Z' };
    }
    const over = setSiteException(settings, 'one-more.example', true);
    assert.ok('error' in over);
    // Removing still works at capacity.
    const removed = setSiteException(settings, 'host0.example', false);
    assert.ok(!('error' in removed));
  });

  it('never touches non-adblock protection state', () => {
    const before = baseSettings();
    const snapshot = JSON.parse(JSON.stringify(before));
    const result = setSiteException(before, 'example.com', true, '2026-09-01T00:00:00.000Z');
    assert.ok(!('error' in result));
    const { adTrackerProtection: _changed, ...restAfter } = result.settings;
    const { adTrackerProtection: _original, ...restBefore } = snapshot;
    assert.deepEqual(restAfter, restBefore);
    assert.deepEqual(result.settings.sites, snapshot.sites);
    assert.equal(result.settings.credentialProtection, true);
    assert.equal(result.settings.continuousAccess, false);
    assert.deepEqual(result.settings.onlineServices, snapshot.onlineServices);
  });
});

describe('adblock session exception rules', () => {
  it('builds deterministic http+https allowAllRequests rules per host', () => {
    const rules = siteExceptionRulesFor('example.com', 3);
    assert.equal(rules.length, 2);
    assert.deepEqual(rules[0], {
      id: SITE_EXCEPTION_ID_BASE + 6,
      priority: SITE_EXCEPTION_PRIORITY,
      action: { type: 'allowAllRequests' },
      condition: { urlFilter: '|http://example.com^', resourceTypes: ['main_frame'] },
    });
    assert.deepEqual(rules[1], {
      id: SITE_EXCEPTION_ID_BASE + 7,
      priority: SITE_EXCEPTION_PRIORITY,
      action: { type: 'allowAllRequests' },
      condition: { urlFilter: '|https://example.com^', resourceTypes: ['main_frame'] },
    });
  });

  it('uses exact left-anchored filters that cannot match subdomains', () => {
    const rules = siteExceptionRulesFor('example.com', 0);
    for (const rule of rules) {
      assert.ok(rule.condition.urlFilter.startsWith('|http'));
      assert.ok(!rule.condition.urlFilter.includes('||'));
      assert.ok(!rule.condition.urlFilter.includes('*'));
    }
  });

  it('assigns stable IDs independent of settings ordering', () => {
    const { desiredSiteExceptionRules } = require('../browser-extension/dist/test/adblock.js');
    const first = desiredSiteExceptionRules({ 'b.example': { createdAt: 'x' }, 'a.example': { createdAt: 'y' } });
    const second = desiredSiteExceptionRules({ 'a.example': { createdAt: 'y' }, 'b.example': { createdAt: 'x' } });
    assert.deepEqual(first, second);
    assert.deepEqual(first.map((rule) => rule.id), [
      SITE_EXCEPTION_ID_BASE, SITE_EXCEPTION_ID_BASE + 1,
      SITE_EXCEPTION_ID_BASE + 2, SITE_EXCEPTION_ID_BASE + 3,
    ]);
  });

  it('proves exception priority exceeds the real static maximum', () => {
    const fs = require('fs');
    const path = require('path');
    let maxStatic = 0;
    for (const file of ['ads.json', 'trackers.json']) {
      const rules = JSON.parse(fs.readFileSync(
        path.join(__dirname, '..', 'browser-extension', 'dist', 'chromium', 'rules', file), 'utf8'));
      for (const rule of rules) {
        assert.ok(Number.isInteger(rule.priority) && rule.priority >= 1);
        maxStatic = Math.max(maxStatic, rule.priority);
      }
    }
    assert.ok(maxStatic > 0);
    assert.ok(SITE_EXCEPTION_PRIORITY > maxStatic,
      `SITE_EXCEPTION_PRIORITY (${SITE_EXCEPTION_PRIORITY}) must exceed static max (${maxStatic})`);
  });
});

describe('adblock session reconciliation', () => {
  function sessionMock(initial = [], initiallyEnabled = ['soterios-ads', 'soterios-trackers']) {
    const calls = [];
    let rules = initial.map((rule) => ({ ...rule }));
    let enabled = [...initiallyEnabled];
    return {
      calls,
      api: {
        getEnabledRulesets: async () => [...enabled],
        updateEnabledRulesets: async (options) => {
          calls.push({ static: options });
          const next = new Set(enabled);
          for (const id of options.disableRulesetIds || []) next.delete(id);
          for (const id of options.enableRulesetIds || []) next.add(id);
          enabled = [...next];
        },
        getSessionRules: async () => rules.map((rule) => ({ ...rule })),
        updateSessionRules: async (options) => {
          calls.push({ session: options });
          const remaining = rules.filter((rule) => !(options.removeRuleIds || []).includes(rule.id));
          rules = [...remaining, ...(options.addRules || [])];
        },
      },
      current: () => rules,
    };
  }

  function enabledSettings(disabledSites) {
    return { adTrackerProtection: { enabled: true, blockAds: true, blockTrackers: true, disabledSites } };
  }

  it('installs nothing for zero disabled sites', async () => {
    const { reconcileAdblock } = require('../browser-extension/dist/test/adblock.js');
    const mock = sessionMock([]);
    const report = await reconcileAdblock(enabledSettings({}), mock.api);
    assert.equal(report.ok, true);
    assert.equal(report.exceptionsOk, true);
    assert.deepEqual(report.exceptionHosts, []);
    assert.equal(mock.calls.length, 0);
  });

  it('installs exact rules for one disabled site', async () => {
    const { reconcileAdblock } = require('../browser-extension/dist/test/adblock.js');
    const mock = sessionMock([]);
    const report = await reconcileAdblock(
      enabledSettings({ 'example.com': { createdAt: '2026-09-01T00:00:00.000Z' } }), mock.api);
    assert.equal(report.ok, true);
    assert.deepEqual(report.exceptionHosts, ['example.com']);
    assert.equal(mock.calls.length, 1);
    assert.deepEqual(mock.calls[0].session.removeRuleIds, []);
    assert.equal(mock.calls[0].session.addRules.length, 2);
    assert.deepEqual(mock.calls[0].session.addRules[0].condition, { urlFilter: '|http://example.com^', resourceTypes: ['main_frame'] });
  });

  it('rebuilds rules on service-worker restart from empty session state', async () => {
    const { reconcileAdblock } = require('../browser-extension/dist/test/adblock.js');
    const settings = enabledSettings({
      'b.example': { createdAt: '2026-09-01T00:00:00.000Z' },
      'a.example': { createdAt: '2026-09-02T00:00:00.000Z' },
    });
    const mock = sessionMock([]);
    const report = await reconcileAdblock(settings, mock.api);
    assert.equal(report.ok, true);
    assert.deepEqual(report.exceptionHosts, ['a.example', 'b.example']);
    assert.equal(mock.calls[0].session.addRules.length, 4);
  });

  it('removes one exception while leaving others intact', async () => {
    const { reconcileAdblock } = require('../browser-extension/dist/test/adblock.js');
    const full = enabledSettings({
      'a.example': { createdAt: '2026-09-01T00:00:00.000Z' },
      'b.example': { createdAt: '2026-09-02T00:00:00.000Z' },
    });
    const mock = sessionMock([]);
    await reconcileAdblock(full, mock.api);
    assert.equal(mock.current().length, 4);
    const reduced = enabledSettings({ 'b.example': { createdAt: '2026-09-02T00:00:00.000Z' } });
    const report = await reconcileAdblock(reduced, mock.api);
    assert.equal(report.ok, true);
    const remaining = mock.current();
    assert.equal(remaining.length, 2);
    assert.ok(remaining.every((rule) => rule.condition.urlFilter.includes('b.example')));
  });

  it('removes runtime exception rules when global protection turns off', async () => {
    const { reconcileAdblock } = require('../browser-extension/dist/test/adblock.js');
    const mock = sessionMock([]);
    await reconcileAdblock(enabledSettings({ 'example.com': { createdAt: '2026-09-01T00:00:00.000Z' } }), mock.api);
    assert.equal(mock.current().length, 2);
    const off = { adTrackerProtection: { enabled: false, blockAds: true, blockTrackers: true, disabledSites: { 'example.com': { createdAt: '2026-09-01T00:00:00.000Z' } } } };
    const report = await reconcileAdblock(off, mock.api);
    assert.equal(report.ok, true);
    assert.deepEqual(mock.current(), []);
    // Persisted intent survives for the next enable.
    assert.deepEqual(report.exceptionHosts, []);
  });

  it('restores persisted exceptions when protection turns back on', async () => {
    const { reconcileAdblock } = require('../browser-extension/dist/test/adblock.js');
    const mock = sessionMock([]);
    const report = await reconcileAdblock(
      enabledSettings({ 'example.com': { createdAt: '2026-09-01T00:00:00.000Z' } }), mock.api);
    assert.equal(report.ok, true);
    assert.deepEqual(report.exceptionHosts, ['example.com']);
    assert.equal(mock.current().length, 2);
  });

  it('leaves unrelated session rules untouched', async () => {
    const { reconcileAdblock } = require('../browser-extension/dist/test/adblock.js');
    const foreign = { id: 42, priority: 1, action: { type: 'block' }, condition: { urlFilter: 'other' } };
    const mock = sessionMock([foreign]);
    const report = await reconcileAdblock(enabledSettings({ 'example.com': { createdAt: '2026-09-01T00:00:00.000Z' } }), mock.api);
    assert.equal(report.ok, true);
    assert.ok(mock.current().some((rule) => rule.id === 42));
    const sessionCalls = mock.calls.filter((call) => call.session);
    assert.equal(sessionCalls.length, 1);
    assert.equal(sessionCalls[0].session.removeRuleIds.includes(42), false);
  });

  it('skips writes when session state already matches', async () => {
    const { reconcileAdblock, desiredSiteExceptionRules } = require('../browser-extension/dist/test/adblock.js');
    const sites = { 'example.com': { createdAt: '2026-09-01T00:00:00.000Z' } };
    const mock = sessionMock(desiredSiteExceptionRules(sites));
    const report = await reconcileAdblock(enabledSettings(sites), mock.api);
    assert.equal(report.ok, true);
    assert.equal(mock.calls.length, 0);
  });

  it('reports DNR failure without throwing', async () => {
    const { reconcileAdblock } = require('../browser-extension/dist/test/adblock.js');
    const failing = {
      getEnabledRulesets: async () => { throw new Error('down'); },
      updateEnabledRulesets: async () => {},
      getSessionRules: async () => { throw new Error('down'); },
      updateSessionRules: async () => {},
    };
    const report = await reconcileAdblock(enabledSettings({}), failing);
    assert.equal(report.ok, false);
    assert.equal(report.staticOk, false);
    assert.equal(report.exceptionsOk, false);
    assert.ok(report.error);
  });
});

describe('adblock site state', () => {
  function siteMock(sessionRules, enabledRulesets = ['soterios-ads', 'soterios-trackers']) {
    return {
      getEnabledRulesets: async () => [...enabledRulesets],
      updateEnabledRulesets: async () => undefined,
      getSessionRules: async () => sessionRules.map((rule) => ({ ...rule })),
      updateSessionRules: async () => undefined,
    };
  }

  function onSettings(sites) {
    return { adTrackerProtection: { enabled: true, blockAds: true, blockTrackers: true, disabledSites: sites } };
  }

  it('marks non-web URLs ineligible without inventing hostnames', async () => {
    const { getAdblockSiteState } = require('../browser-extension/dist/test/adblock.js');
    for (const url of ['chrome://settings/', 'about:blank', '', null, 'file:///C:/x.html']) {
      const state = await getAdblockSiteState(url, onSettings({}), false, siteMock([]));
      assert.equal(state.eligible, false, String(url));
      assert.equal(state.hostname, null);
    }
  });

  it('is unavailable in incognito without persisting anything', async () => {
    const { getAdblockSiteState } = require('../browser-extension/dist/test/adblock.js');
    const state = await getAdblockSiteState('https://example.com/', onSettings({}), true, siteMock([]));
    assert.equal(state.eligible, false);
    assert.equal(state.hostname, 'example.com');
  });

  it('reports active protection with no exception', async () => {
    const { getAdblockSiteState } = require('../browser-extension/dist/test/adblock.js');
    const state = await getAdblockSiteState('https://example.com/path?q=1', onSettings({}), false, siteMock([]));
    assert.equal(state.eligible, true);
    assert.equal(state.hostname, 'example.com');
    assert.equal(state.disabledByUser, false);
    assert.equal(state.exceptionActive, false);
    assert.equal(state.protectionActive, true);
    assert.equal(state.applyWarning, false);
  });

  it('reports an active exception only with both session rules live', async () => {
    const { desiredSiteExceptionRules, getAdblockSiteState } = require('../browser-extension/dist/test/adblock.js');
    const full = desiredSiteExceptionRules({ 'example.com': { createdAt: '2026-09-01T00:00:00.000Z' } });
    const both = await getAdblockSiteState(
      'https://example.com/', onSettings({ 'example.com': { createdAt: '2026-09-01T00:00:00.000Z' } }), false,
      siteMock(full));
    assert.equal(both.disabledByUser, true);
    assert.equal(both.exceptionActive, true);
    assert.equal(both.protectionActive, false);
    assert.equal(both.applyWarning, false);
    const partial = await getAdblockSiteState(
      'https://example.com/', onSettings({ 'example.com': { createdAt: '2026-09-01T00:00:00.000Z' } }), false,
      siteMock([full[0]]));
    assert.equal(partial.exceptionActive, false);
    assert.equal(partial.applyWarning, true);
  });

  it('warns when the preference was removed but rules remain', async () => {
    const { desiredSiteExceptionRules, getAdblockSiteState } = require('../browser-extension/dist/test/adblock.js');
    const lingering = desiredSiteExceptionRules({ 'example.com': { createdAt: '2026-09-01T00:00:00.000Z' } });
    const state = await getAdblockSiteState('https://example.com/', onSettings({}), false, siteMock(lingering));
    assert.equal(state.disabledByUser, false);
    assert.equal(state.exceptionActive, true);
    assert.equal(state.protectionActive, false);
    assert.equal(state.applyWarning, true);
  });
});

describe('filtering controls: rule isolation, timed pauses, HTTPS-Only, blocklist, headroom', () => {
  const {
    TEMP_PAUSE_ID_BASE,
    MAX_TEMP_PAUSES,
    CUSTOM_BLOCK_ID_BASE,
    CUSTOM_BLOCK_PRIORITY,
    MAX_CUSTOM_BLOCKED_DOMAINS,
    HTTPS_ONLY_RULE_ID,
    HTTPS_ONLY_EXCLUSION_ID_BASE,
    HTTPS_ONLY_PRIORITY,
    HTTPS_ONLY_EXCLUSION_PRIORITY,
    HTTPS_ONLY_EXCLUDED_DOMAINS,
    HTTPS_ONLY_LOCAL_IP_REGEXES,
    ALL_CUSTOM_BLOCK_RESOURCE_TYPES,
    LOW_STATIC_RULE_HEADROOM,
    isLoopbackHost,
    normalizeBlockedDomainInput,
    setCustomBlockedDomain,
    applyFilteringControlsPatch,
    pruneTempPauses,
    desiredTempPauseRules,
    desiredCustomBlockRules,
    desiredHttpsOnlyRules,
    syncTempPauses,
    syncCustomBlocklist,
    syncHttpsOnlyUpgrade,
    getStaticRuleHeadroom,
  } = require('../browser-extension/dist/test/adblock.js');
  const { normalizeFilteringControls } = require('../browser-extension/dist/test/settings.js');

  function fullMock(initial = {}) {
    let enabled = [...(initial.enabledRulesets || [])];
    let sessionRules = (initial.sessionRules || []).map((r) => ({ ...r }));
    let dynamicRules = (initial.dynamicRules || []).map((r) => ({ ...r }));
    let availableStatic = initial.availableStaticRuleCount;
    const calls = { static: [], session: [], dynamic: [] };
    return {
      calls,
      api: {
        getEnabledRulesets: async () => [...enabled],
        updateEnabledRulesets: async (opts) => {
          calls.static.push(opts);
          if (initial.staticError) throw initial.staticError;
          const next = new Set(enabled);
          for (const id of opts.disableRulesetIds || []) next.delete(id);
          for (const id of opts.enableRulesetIds || []) next.add(id);
          enabled = [...next];
        },
        getAvailableStaticRuleCount: availableStatic === undefined
          ? undefined
          : async () => availableStatic,
        getSessionRules: async () => sessionRules.map((r) => ({ ...r })),
        updateSessionRules: async (opts) => {
          calls.session.push(opts);
          const remaining = sessionRules.filter((r) => !(opts.removeRuleIds || []).includes(r.id));
          sessionRules = [...remaining, ...(opts.addRules || [])];
        },
        getDynamicRules: async () => dynamicRules.map((r) => ({ ...r })),
        updateDynamicRules: async (opts) => {
          calls.dynamic.push(opts);
          const remaining = dynamicRules.filter((r) => !(opts.removeRuleIds || []).includes(r.id));
          dynamicRules = [...remaining, ...(opts.addRules || [])];
        },
      },
      session: () => sessionRules,
      dynamic: () => dynamicRules,
      enabled: () => enabled,
    };
  }

  it('keeps rule ID namespaces strictly disjoint and enforces priority ordering', () => {
    const fs = require('fs');
    const path = require('path');
    let maxStatic = 0;
    for (const file of ['ads.json', 'trackers.json']) {
      const rules = JSON.parse(fs.readFileSync(
        path.join(__dirname, '..', 'browser-extension', 'dist', 'chromium', 'rules', file), 'utf8'));
      for (const rule of rules) maxStatic = Math.max(maxStatic, rule.priority);
    }

    assert.equal(SITE_EXCEPTION_ID_BASE + MAX_SITE_EXCEPTIONS * 2, TEMP_PAUSE_ID_BASE);
    assert.ok(TEMP_PAUSE_ID_BASE + MAX_TEMP_PAUSES * 2 < CUSTOM_BLOCK_ID_BASE);
    assert.equal(CUSTOM_BLOCK_ID_BASE + MAX_CUSTOM_BLOCKED_DOMAINS, HTTPS_ONLY_RULE_ID);
    assert.equal(HTTPS_ONLY_EXCLUSION_ID_BASE, HTTPS_ONLY_RULE_ID + 1);
    assert.ok(HTTPS_ONLY_EXCLUSION_ID_BASE + HTTPS_ONLY_LOCAL_IP_REGEXES.length <= 201032);
    assert.ok(MAX_CUSTOM_BLOCKED_DOMAINS + 1 + HTTPS_ONLY_LOCAL_IP_REGEXES.length < 5000);

    assert.ok(SITE_EXCEPTION_PRIORITY > CUSTOM_BLOCK_PRIORITY);
    assert.ok(CUSTOM_BLOCK_PRIORITY > maxStatic);
    assert.ok(HTTPS_ONLY_EXCLUSION_PRIORITY > HTTPS_ONLY_PRIORITY);
  });

  it('prunes expired/malformed timed pauses, preserves session pauses, and respects cap', () => {
    const now = 2_000_000_000_000;
    const raw = {
      'Expired.Example': { expiresAt: now - 1000, createdAt: '2026-01-01T00:00:00.000Z' },
      'active.example': { expiresAt: now + 60_000, createdAt: '2026-01-01T00:00:01.000Z' },
      'session.example': { expiresAt: null, createdAt: '2026-01-01T00:00:02.000Z' },
      'not a host!!': { expiresAt: null, createdAt: '2026-01-01T00:00:03.000Z' },
    };
    const pruned = pruneTempPauses(raw, now);
    assert.equal(pruned.changed, true);
    assert.deepEqual(Object.keys(pruned.entries), ['active.example', 'session.example']);
    assert.equal(pruned.entries['session.example'].expiresAt, null);

    const overflow = {};
    for (let i = 0; i < MAX_TEMP_PAUSES + 10; i += 1) {
      overflow[`h${i}.example`] = { expiresAt: null, createdAt: new Date(now + i * 1000).toISOString() };
    }
    const capped = pruneTempPauses(overflow, now);
    assert.equal(capped.changed, true);
    assert.equal(Object.keys(capped.entries).length, MAX_TEMP_PAUSES);
    assert.equal('h0.example' in capped.entries, false);
    assert.equal(`h${MAX_TEMP_PAUSES + 9}.example` in capped.entries, true);

    const rules = desiredTempPauseRules(pruned.entries, now);
    assert.deepEqual(rules.map((r) => r.id), [
      TEMP_PAUSE_ID_BASE, TEMP_PAUSE_ID_BASE + 1,
      TEMP_PAUSE_ID_BASE + 2, TEMP_PAUSE_ID_BASE + 3,
    ]);
    assert.ok(rules.every((r) => r.priority === SITE_EXCEPTION_PRIORITY && r.action.type === 'allowAllRequests'));
  });

  it('syncs exceptions and timed pauses when only HTTPS-Only or custom blocklist is active', async () => {
    const now = 2_000_000_000_000;
    const settings = {
      adTrackerProtection: {
        enabled: false,
        blockAds: true,
        blockTrackers: true,
        disabledSites: { 'exc.example': { createdAt: '2026-01-01T00:00:00.000Z' } },
      },
      filteringControls: { httpsOnly: true, blockedDomains: {} },
    };
    const pauses = { 'pause.example': { expiresAt: now + 60_000, createdAt: '2026-01-01T00:00:00.000Z' } };
    const foreign = { id: 42, priority: 1, action: { type: 'block' }, condition: { urlFilter: 'keep' } };
    const mock = fullMock({ sessionRules: [foreign] });

    const report = await reconcileAdblock(settings, mock.api, pauses, now);
    assert.equal(report.ok, true);
    assert.deepEqual(report.exceptionHosts, ['exc.example']);
    assert.deepEqual(report.timedPauseHosts, ['pause.example']);
    assert.equal(report.httpsOnlyActive, true);
    assert.ok(mock.session().some((r) => r.id === 42));
    assert.ok(mock.session().some((r) => r.id === SITE_EXCEPTION_ID_BASE));
    assert.ok(mock.session().some((r) => r.id === TEMP_PAUSE_ID_BASE));
    assert.ok(mock.dynamic().some((r) => r.id === HTTPS_ONLY_RULE_ID));
  });

  it('builds HTTPS-Only upgrade and authority-anchored private-IP regex exclusions', async () => {
    assert.deepEqual(desiredHttpsOnlyRules(false), []);
    const rules = desiredHttpsOnlyRules(true);
    assert.equal(rules[0].id, HTTPS_ONLY_RULE_ID);
    assert.equal(rules[0].priority, HTTPS_ONLY_PRIORITY);
    assert.deepEqual(rules[0].action, { type: 'upgradeScheme' });
    assert.equal(rules[0].condition.urlFilter, '|http://*');
    assert.deepEqual(rules[0].condition.resourceTypes, ['main_frame']);
    assert.deepEqual(rules[0].condition.excludedRequestDomains, [...HTTPS_ONLY_EXCLUDED_DOMAINS]);

    const exclusions = rules.slice(1);
    assert.equal(exclusions.length, HTTPS_ONLY_LOCAL_IP_REGEXES.length);
    const regexes = exclusions.map((r) => {
      assert.equal(r.priority, HTTPS_ONLY_EXCLUSION_PRIORITY);
      assert.equal(r.action.type, 'allow');
      assert.equal(r.condition.isUrlFilterCaseSensitive, false);
      assert.deepEqual(r.condition.resourceTypes, ['main_frame']);
      return new RegExp(r.condition.regexFilter, 'i');
    });
    const matchesPrivateIp = (url) => regexes.some((re) => re.test(url));
    for (const priv of [
      'http://127.0.0.1/',
      'http://127.0.0.1:8080/app',
      'http://10.0.0.1',
      'http://192.168.1.1/',
      'http://169.254.169.254/latest',
      'http://172.16.0.1/',
      'http://172.31.255.254:9000/',
      'http://[::1]:8080/',
      'http://[fc00::1]/',
      'http://[fd12:3456::1]/',
      'http://[FE80::1]/',
    ]) {
      assert.equal(matchesPrivateIp(priv), true, `expected private IP match: ${priv}`);
    }
    for (const pub of [
      'http://10.public.example/',
      'http://10.0.0.1.example.com/',
      'http://172.16.example.com/',
      'http://172.15.0.1/',
      'http://172.32.0.1/',
      'http://192.168.1.999/',
      'http://[fc.example]/',
      'http://example.com/',
    ]) {
      assert.equal(matchesPrivateIp(pub), false, `must still upgrade public URL: ${pub}`);
    }

    const foreign = { id: 77, priority: 1, action: { type: 'block' }, condition: { urlFilter: 'foreign' } };
    const customRule = desiredCustomBlockRules({ 'bad.example': { createdAt: 'x' } })[0];
    assert.ok(customRule.condition.resourceTypes.includes('main_frame'));
    assert.deepEqual(customRule.condition.resourceTypes, [...ALL_CUSTOM_BLOCK_RESOURCE_TYPES]);
    const mock = fullMock({ dynamicRules: [foreign, customRule] });
    await syncHttpsOnlyUpgrade({ filteringControls: { httpsOnly: true, blockedDomains: {} } }, mock.api);
    assert.equal(mock.dynamic().length, 2 + rules.length);
    await syncHttpsOnlyUpgrade({ filteringControls: { httpsOnly: false, blockedDomains: {} } }, mock.api);
    assert.deepEqual(mock.dynamic().map((r) => r.id).sort((a, b) => a - b), [77, CUSTOM_BLOCK_ID_BASE]);
  });

  it('validates custom blocklist inputs, blocks loopback self-lockout, deduplicates, and isolates namespaces', async () => {
    assert.equal(normalizeBlockedDomainInput('ADS.Example.COM.'), 'ads.example.com');
    assert.equal(normalizeBlockedDomainInput('https://sub.ads.example:8443/path?x=1'), 'sub.ads.example');
    assert.equal(normalizeBlockedDomainInput('http://tracker.example/pixel.gif'), 'tracker.example');
    assert.equal(normalizeBlockedDomainInput('chrome://settings/'), null);
    assert.equal(normalizeBlockedDomainInput('ftp://example.com/'), null);
    assert.equal(normalizeBlockedDomainInput('not a host!!'), null);

    for (const loop of ['localhost', 'dev.localhost', '127.0.0.1', 'http://[::1]:3000/', '::1']) {
      const blocked = setCustomBlockedDomain({ filteringControls: { httpsOnly: false, blockedDomains: {} } }, loop, true);
      assert.ok('error' in blocked, `must reject loopback ${loop}`);
    }
    assert.equal(isLoopbackHost('example.com'), false);

    const first = setCustomBlockedDomain(DEFAULT_SETTINGS, 'https://Ads.Example/banner', true, '2026-09-01T00:00:00.000Z');
    assert.ok(!('error' in first));
    assert.equal(first.hostname, 'ads.example');
    const dup = setCustomBlockedDomain(first.settings, 'ads.example.', true, '2026-09-02T00:00:00.000Z');
    assert.ok(!('error' in dup));
    assert.equal(dup.settings.filteringControls.blockedDomains['ads.example'].createdAt, '2026-09-01T00:00:00.000Z');
    assert.deepEqual(first.settings.adTrackerProtection, DEFAULT_SETTINGS.adTrackerProtection);

    // Patch rejects blockedDomains and wrong types.
    assert.deepEqual(
      applyFilteringControlsPatch(
        { httpsOnly: false, blockedDomains: { 'a.example': { createdAt: 'x' } } },
        { httpsOnly: 'yes', blockedDomains: {} }
      ),
      { httpsOnly: false, blockedDomains: { 'a.example': { createdAt: 'x' } } }
    );
    assert.deepEqual(
      normalizeFilteringControls({ httpsOnly: true, blockedDomains: { 'B.example.': { createdAt: 'y' } } }),
      { httpsOnly: true, blockedDomains: { 'b.example': { createdAt: 'y' } } }
    );

    const mock = fullMock({ dynamicRules: desiredHttpsOnlyRules(true) });
    const res = await syncCustomBlocklist(first.settings, mock.api);
    assert.equal(res.ok, true);
    assert.deepEqual(res.activeHosts, ['ads.example']);
    assert.ok(mock.dynamic().some((r) => r.id === CUSTOM_BLOCK_ID_BASE && r.priority === CUSTOM_BLOCK_PRIORITY));
    assert.ok(mock.dynamic().some((r) => r.id === HTTPS_ONLY_RULE_ID));

    // Removing custom block leaves HTTPS-Only untouched.
    const cleared = setCustomBlockedDomain(first.settings, 'ads.example', false);
    assert.ok(!('error' in cleared));
    await syncCustomBlocklist(cleared.settings, mock.api);
    assert.ok(!mock.dynamic().some((r) => r.id === CUSTOM_BLOCK_ID_BASE));
    assert.ok(mock.dynamic().some((r) => r.id === HTTPS_ONLY_RULE_ID));

    // Cap enforcement.
    const full = { filteringControls: { httpsOnly: false, blockedDomains: {} } };
    for (let i = 0; i < MAX_CUSTOM_BLOCKED_DOMAINS; i += 1) {
      full.filteringControls.blockedDomains[`d${i}.example`] = { createdAt: 'x' };
    }
    assert.ok('error' in setCustomBlockedDomain(full, 'one-more.example', true));
  });

  it('reports static ruleset headroom and quota errors accurately', async () => {
    assert.deepEqual(await getStaticRuleHeadroom(null), { availableStaticRuleCount: null, lowHeadroom: false });
    const healthy = fullMock({ availableStaticRuleCount: 5000 });
    assert.deepEqual(await getStaticRuleHeadroom(healthy.api), { availableStaticRuleCount: 5000, lowHeadroom: false });
    const low = fullMock({ availableStaticRuleCount: LOW_STATIC_RULE_HEADROOM - 1 });
    assert.deepEqual(await getStaticRuleHeadroom(low.api), { availableStaticRuleCount: LOW_STATIC_RULE_HEADROOM - 1, lowHeadroom: true });

    const quota = fullMock({
      availableStaticRuleCount: 0,
      staticError: new Error('Rule quota exceeded for static rulesets'),
    });
    const state = await getAdblockState(ON_BOTH, quota.api);
    assert.equal(state.lowHeadroom, true);
    assert.equal(state.availableStaticRuleCount, 0);
    const syncRes = await syncAdblockRulesets(ON_BOTH, quota.api);
    assert.equal(syncRes.ok, false);
    assert.equal(syncRes.quotaError, true);
  });

  it('reports timedPause, customBlocked, exception override, and independent eligibility in getAdblockSiteState', async () => {
    const now = 2_000_000_000_000;
    const pauses = { 'example.com': { expiresAt: now + 15 * 60 * 1000, createdAt: '2026-01-01T00:00:00.000Z' } };
    const settings = {
      adTrackerProtection: {
        enabled: false,
        blockAds: true,
        blockTrackers: true,
        disabledSites: { 'example.com': { createdAt: '2026-01-01T00:00:00.000Z' } },
      },
      filteringControls: {
        httpsOnly: false,
        blockedDomains: { 'example.com': { createdAt: '2026-01-01T00:00:00.000Z' } },
      },
    };
    const mock = fullMock({
      sessionRules: [
        ...desiredSiteExceptionRules(settings.adTrackerProtection.disabledSites),
        ...desiredTempPauseRules(pauses, now),
      ],
      dynamicRules: desiredCustomBlockRules(settings.filteringControls.blockedDomains),
    });
    const state = await getAdblockSiteState('https://example.com/', settings, false, mock.api, pauses, now);
    assert.equal(state.eligible, true);
    assert.equal(state.customBlocked, true);
    assert.equal(state.customBlockedOverriddenByException, true);
    assert.equal(state.canQuickBlock, true);
    assert.equal(state.adblockDesiredActive, false);
    assert.deepEqual(state.timedPause, { expiresAt: now + 15 * 60 * 1000 });
    assert.equal(state.applyWarning, false);

    // Missing dynamic block rule or dynamicFailed surfaces applyWarning.
    const missingDynMock = fullMock({
      sessionRules: [
        ...desiredSiteExceptionRules(settings.adTrackerProtection.disabledSites),
        ...desiredTempPauseRules(pauses, now),
      ],
      dynamicRules: [],
    });
    const missingState = await getAdblockSiteState('https://example.com/', settings, false, missingDynMock.api, pauses, now);
    assert.equal(missingState.applyWarning, true);

    const catsOffSettings = {
      adTrackerProtection: { enabled: true, blockAds: false, blockTrackers: false, disabledSites: {} },
      filteringControls: { httpsOnly: true, blockedDomains: {} },
    };
    const catsOffMock = fullMock({ dynamicRules: desiredHttpsOnlyRules(true) });
    const catsOffState = await getAdblockSiteState('https://example.com/', catsOffSettings, false, catsOffMock.api, {}, now);
    assert.equal(catsOffState.adblockDesiredActive, false);
    assert.equal(catsOffState.applyWarning, false);

    // Loopback hosts cannot be quick-blocked.
    const localState = await getAdblockSiteState('http://127.0.0.1:8080/', settings, false, mock.api, {}, now);
    assert.equal(localState.canQuickBlock, false);
  });

  it('keeps dynamic/headroom DNR APIs out of popup.ts and options.ts', () => {
    const fs = require('fs');
    const path = require('path');
    for (const file of ['popup.ts', 'options.ts']) {
      const source = fs.readFileSync(
        path.join(__dirname, '..', 'browser-extension', 'src', file), 'utf8');
      assert.ok(!source.includes('updateDynamicRules') && !source.includes('getAvailableStaticRuleCount'),
        `${file} must not call dynamic/headroom DNR APIs directly`);
    }
  });
});

describe('adblock renderer wiring', () => {
  it('keeps DNR access inside background/adblock modules only', () => {
    const fs = require('fs');
    const path = require('path');
    for (const file of ['popup.ts', 'options.ts']) {
      const source = fs.readFileSync(
        path.join(__dirname, '..', 'browser-extension', 'src', file), 'utf8');
      assert.ok(!source.includes('chrome.declarativeNetRequest'),
        `${file} must not touch DNR directly`);
      assert.ok(!source.includes('updateSessionRules') && !source.includes('updateEnabledRulesets'),
        `${file} must not call rule APIs directly`);
    }
  });

  it('wires the site toggle to narrow messages with labelled controls', () => {
    const fs = require('fs');
    const path = require('path');
    const popupHtml = fs.readFileSync(
      path.join(__dirname, '..', 'browser-extension', 'popup.html'), 'utf8');
    assert.ok(popupHtml.includes('id="adblock-site-toggle"'));
    assert.ok(popupHtml.includes('id="adblock-site-status"'));
    const popupTs = fs.readFileSync(
      path.join(__dirname, '..', 'browser-extension', 'src', 'popup.ts'), 'utf8');
    assert.ok(popupTs.includes('GET_ADBLOCK_SITE_STATE'));
    assert.ok(popupTs.includes('SET_ADBLOCK_SITE_EXCEPTION'));
    assert.ok(!popupTs.includes('window.api.invoke'));
  });

  it('refreshes global and per-site state together after settings updates', () => {
    // A global/category toggle can flip per-site eligibility, so the update
    // path must reload both authoritative states — on success and on
    // failure (the refresh lives in `finally`, and both loaders degrade
    // internally instead of assuming the mutation worked).
    const fs = require('fs');
    const path = require('path');
    const popupTs = fs.readFileSync(
      path.join(__dirname, '..', 'browser-extension', 'src', 'popup.ts'), 'utf8');
    const updateFn = popupTs.slice(popupTs.indexOf('async function updateAdblock'));
    assert.ok(updateFn.includes('UPDATE_SETTINGS'), 'update path sends the settings patch');
    const refreshAt = updateFn.indexOf('await Promise.all([loadAdblock(), loadAdblockSite()])');
    assert.ok(refreshAt !== -1,
      'update path refreshes global and per-site state together');
    assert.ok(updateFn.indexOf('finally') !== -1 && updateFn.indexOf('finally') < refreshAt,
      'refresh runs on success and on failure');
  });
});
