'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const {
  DRIFT_BASELINE_KEY,
  DRIFT_CHECKPOINT_KIND,
  PostUpdateDriftDetector,
  computeDrift,
} = require('../src/main/driftDetector');
const { MaintenanceSafetyVault, CONFIG_EXPIRES_SENTINEL } = require('../src/main/maintenanceSafetyVault');

function fakeDb() {
  const settings = new Map();
  const vaultItems = new Map();
  return {
    settings,
    vaultItems,
    getSetting(key, def) { return settings.has(key) ? settings.get(key) : def; },
    setSetting(key, val) { settings.set(key, structuredClone(val)); },
    addVaultItem(item) { vaultItems.set(item.id, structuredClone(item)); },
    updateVaultItem(id, status, metadata) {
      const cur = vaultItems.get(id);
      if (cur) vaultItems.set(id, { ...cur, status, ...(metadata ? { metadata: structuredClone(metadata) } : {}) });
    },
    deleteVaultItem(id) { vaultItems.delete(id); },
    getVaultItem(id) { return vaultItems.get(id) ? structuredClone(vaultItems.get(id)) : null; },
    getVaultItems({ status } = {}) {
      return [...vaultItems.values()].filter((i) => !status || i.status === status).map((i) => structuredClone(i));
    },
  };
}

function makeEnv(overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'soterios-drift-'));
  const db = fakeDb();
  const vault = new MaintenanceSafetyVault({ db, rootPath: path.join(dir, 'vault'), applicationDataPath: dir });
  const detector = new PostUpdateDriftDetector({
    db,
    maintenanceSafetyVault: vault,
    now: () => '2026-12-26T15:00:00.000Z',
    ...overrides,
  });
  vault.setConfigRestorer((item, payload) => {
    if (item.itemType === DRIFT_CHECKPOINT_KIND) return detector.rollbackCheckpoint(item, payload);
    return { restoredPath: item.originalPath };
  });
  return {
    db,
    vault,
    detector,
    cleanup() { fs.rmSync(dir, { recursive: true, force: true }); },
  };
}

const SOLITAIRE_ID = 'Microsoft.MicrosoftSolitaireCollection_8wekyb3d8bbwe';
const SOLITAIRE_FULL = 'Microsoft.MicrosoftSolitaireCollection_4.20.9120.0_x64__8wekyb3d8bbwe';

describe('PostUpdateDriftDetector baseline and diffing', () => {
  it('captures valid cataloged AppX and disabled startup items while rejecting unknown/protected IDs', () => {
    const env = makeEnv();
    try {
      env.db.setSetting('tools.disabledStartupItems.v1', {
        st1: {
          id: 'st1',
          source: 'registry',
          location: 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
          name: 'Steam',
          valueName: 'Steam',
          friendlyName: 'Steam',
          scope: 'Current user',
          command: '"C:\\Program Files (x86)\\Steam\\steam.exe" -silent',
        },
      });
      const res = env.detector.saveBaseline({
        debloatIds: [SOLITAIRE_ID, 'Microsoft.WindowsStore_8wekyb3d8bbwe', 'Not.In.Catalog'],
        includeDisabledStartup: true,
      });
      assert.equal(res.ok, true);
      assert.equal(res.baseline.debloat.length, 1);
      assert.equal(res.baseline.debloat[0].catalogId, SOLITAIRE_ID);
      assert.equal(res.rejected.length, 2);
      assert.equal(res.baseline.startup.length, 1);
      assert.equal(env.db.getSetting(DRIFT_BASELINE_KEY).debloat.length, 1);
    } finally {
      env.cleanup();
    }
  });

  it('detects reintroduced AppX packages, re-enabled startup items, and honestly skips ambiguous or protected entries', () => {
    const baseline = {
      debloat: [
        { catalogId: SOLITAIRE_ID, name: 'Solitaire', packageFamilyName: SOLITAIRE_ID },
        { catalogId: 'Microsoft.BingNews_8wekyb3d8bbwe', name: 'News', packageFamilyName: 'Microsoft.BingNews_8wekyb3d8bbwe' },
      ],
      startup: [
        { id: 'st1', source: 'registry', location: 'HKCU:\\Run', name: 'Steam', valueName: 'Steam', command: 'steam.exe' },
        { id: 'st2', source: 'registry', location: 'HKLM:\\Run', name: 'SecurityHealth', valueName: 'SecurityHealth', command: 'SecurityHealthSystray.exe' },
      ],
    };
    const diff = computeDrift(
      baseline,
      [
        { packageFamilyName: SOLITAIRE_ID, packageFullName: SOLITAIRE_FULL, name: 'Microsoft Solitaire Collection', canRemove: true, recommendation: 'recommended' },
        { packageFamilyName: 'Microsoft.BingNews_8wekyb3d8bbwe', packageFullName: 'News_1', name: 'News', canRemove: false, reason: 'Ambiguous family' },
        { packageFamilyName: 'Microsoft.BingNews_8wekyb3d8bbwe', packageFullName: 'News_2', name: 'News', canRemove: false, reason: 'Ambiguous family' },
      ],
      [
        { id: 'st1', source: 'registry', location: 'HKCU:\\Run', name: 'Steam', valueName: 'Steam', command: 'steam.exe', enabled: true, safetyGuidance: { tier: 'safe', canDisable: true } },
        { id: 'st2', source: 'registry', location: 'HKLM:\\Run', name: 'SecurityHealth', valueName: 'SecurityHealth', command: 'SecurityHealthSystray.exe', enabled: true, safetyGuidance: { tier: 'protected', canDisable: false } },
      ],
      {}
    );
    assert.equal(diff.reintroducedAppx.length, 1);
    assert.equal(diff.reintroducedAppx[0].packageFullName, SOLITAIRE_FULL);
    assert.equal(diff.reenabledStartup.length, 1);
    assert.equal(diff.reenabledStartup[0].name, 'Steam');
    assert.equal(diff.skipped.length, 2);
    assert.equal(diff.total, 2);
  });

  it('skips automatic scans when Privacy Mode is enabled while allowing explicit reads', async () => {
    let sampleCalls = 0;
    const env = makeEnv({
      isPrivacyMode: () => true,
      runWindowsDebloat: async () => { sampleCalls += 1; return { supported: true, packages: [] }; },
      runListStartupItems: async () => { sampleCalls += 1; return { items: [] }; },
    });
    try {
      env.detector.saveBaseline({ debloatIds: [SOLITAIRE_ID] });
      const autoRes = await env.detector.scan({ source: 'scheduled' });
      assert.equal(autoRes.skipped, true);
      assert.equal(autoRes.reason, 'privacy_mode');
      assert.equal(sampleCalls, 0);
      assert.equal(env.detector.getStatus().privacyMode, true);
    } finally {
      env.cleanup();
    }
  });
});

describe('PostUpdateDriftDetector reapply, restore gate, and Vault rollback', () => {
  it('blocks AppX re-apply when System Restore point creation fails unless user explicitly opts out', async () => {
    let removeCalled = false;
    const env = makeEnv({
      systemRestoreManager: { createRestorePoint: async () => ({ ok: false, message: 'System Protection disabled.' }) },
      runWindowsDebloat: async (args) => {
        if (args.mode === 'remove') removeCalled = true;
        return {
          supported: true,
          packages: [{ packageFamilyName: SOLITAIRE_ID, packageFullName: SOLITAIRE_FULL, name: 'Solitaire', canRemove: true, recommendation: 'recommended' }],
        };
      },
      runListStartupItems: async () => ({ items: [] }),
    });
    try {
      env.detector.saveBaseline({ debloatIds: [SOLITAIRE_ID] });
      const gated = await env.detector.reapply({ confirmed: true, selectedAppxIds: [SOLITAIRE_ID], createRestorePoint: true });
      assert.equal(gated.ok, false);
      assert.equal(gated.code, 'restore_point_failed');
      assert.equal(removeCalled, false);
    } finally {
      env.cleanup();
    }
  });

  it('re-applies drifted AppX + startup items, creates non-expiring Vault checkpoint, and rolls back startup entries cleanly', async () => {
    const disabledMap = {};
    const calls = [];
    const env = makeEnv({
      systemRestoreManager: { createRestorePoint: async () => ({ ok: true, point: { sequenceNumber: 12, description: 'Soterios Drift Re-apply' } }) },
      runWindowsDebloat: async (args) => {
        calls.push(['debloat', args.mode, args.selections, args.preview]);
        if (args.mode === 'remove') {
          return { removed: [{ id: SOLITAIRE_ID, packageFullName: SOLITAIRE_FULL, name: 'Solitaire' }], failed: [], skipped: [] };
        }
        return {
          supported: true,
          packages: [{ packageFamilyName: SOLITAIRE_ID, packageFullName: SOLITAIRE_FULL, name: 'Solitaire', canRemove: true, recommendation: 'recommended' }],
        };
      },
      runListStartupItems: async () => ({
        items: [{ id: 'st1', source: 'registry', location: 'HKCU:\\Run', name: 'Steam', valueName: 'Steam', friendlyName: 'Steam', command: 'steam.exe', enabled: true, safetyGuidance: { tier: 'safe', canDisable: true } }],
      }),
    });
    // Wire toggleStartup to record real Vault entries so rollback exercises Vault.restore().
    env.detector.toggleStartup = async (item, enable) => {
      calls.push(['startup', item.id, enable]);
      if (!enable) {
        const rec = env.vault.recordDisabledItem({
          kind: 'startup-registry',
          targetKey: 'startup:st1',
          displayName: item.friendlyName,
          operation: 'Startup disable',
          backup: { id: 'st1', name: 'Steam', command: item.command },
          metadata: { startupItemId: 'st1' },
        });
        disabledMap.st1 = { ...item, vaultId: rec.id };
        env.db.setSetting('tools.disabledStartupItems.v1', disabledMap);
        return { ok: true, vaultId: rec.id };
      }
      return { ok: true };
    };
    env.vault.setConfigRestorer((item, payload) => {
      if (item.itemType === DRIFT_CHECKPOINT_KIND) return env.detector.rollbackCheckpoint(item, payload);
      delete disabledMap.st1;
      env.db.setSetting('tools.disabledStartupItems.v1', disabledMap);
      return { restoredPath: 'startup:st1' };
    });

    try {
      env.db.setSetting('tools.disabledStartupItems.v1', {
        st1: { id: 'st1', source: 'registry', location: 'HKCU:\\Run', name: 'Steam', valueName: 'Steam', friendlyName: 'Steam', command: 'steam.exe' },
      });
      env.detector.saveBaseline({ debloatIds: [SOLITAIRE_ID], includeDisabledStartup: true });
      // Simulate post-update re-enablement by clearing disabled map.
      env.db.setSetting('tools.disabledStartupItems.v1', {});

      const res = await env.detector.reapply({
        confirmed: true,
        selectedAppxIds: [SOLITAIRE_ID],
        selectedStartupIds: ['st1'],
        createRestorePoint: true,
      });
      assert.equal(res.ok, true);
      assert.equal(res.removedAppx.length, 1);
      assert.equal(res.disabledStartup.length, 1);
      assert.equal(res.manualAppXNote, true);
      assert.ok(res.checkpointId);
      assert.equal(env.db.getVaultItem(res.checkpointId).expiresAt, CONFIG_EXPIRES_SENTINEL);
      assert.equal(calls.some((c) => c[0] === 'debloat' && c[1] === 'remove' && c[3][SOLITAIRE_ID] === SOLITAIRE_FULL), true);

      // Roll back checkpoint via MaintenanceSafetyVault.restore()
      const rolledBack = await env.vault.restore(res.checkpointId);
      assert.equal(rolledBack.status, 'restored');
      assert.equal(env.vault.listDisabledItems('startup-registry').length, 0);
      assert.equal(env.db.getSetting('tools.disabledStartupItems.v1', {}).st1, undefined);
      assert.equal(rolledBack.metadata.manualAppXNote, true);
    } finally {
      env.cleanup();
    }
  });
});

describe('UI cleanup checks (AI drawer dedupe & Spikes counter)', () => {
  it('omits duplicate offline summary inside embedded AI drawer when parent already renders it', () => {
    const en = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src', 'i18n', 'locales', 'en.json'), 'utf8'));
    const sandbox = {
      window: {
        Pages: {},
        I18n: { t: (k, v = {}) => Object.entries(v).reduce((s, [a, b]) => s.replaceAll(`{${a}}`, String(b)), en[k] || k) },
      },
    };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'js', 'pages', 'tools.js'), 'utf8'), sandbox);
    const p = sandbox.window.Pages.tools;
    const item = { id: 'st1', name: 'Steam', friendlyName: 'Steam', command: 'steam.exe', safetyGuidance: { tier: 'safe', summaryKey: 'tools.guidance.safe.summary', defaultSummary: 'Launcher summary.', breaksKey: 'tools.guidance.safe.breaks', defaultBreaks: 'Stops auto-launch.' } };
    p._expandedItemKey = 'startup:st1';
    p._aiExplain = { key: 'startup:st1', kind: 'startup', item, state: 'offline', text: '', error: '', requestId: null, model: '' };
    const html = p._renderItemDetailDrawer('startup', item);
    assert.equal(html.split('Launcher summary.').length - 1, 1, 'summary must appear only once');
    assert.equal(html.split('Stops auto-launch.').length - 1, 1, 'breaks note must appear only once');
  });
});

describe('drift:rollback IPC contract', () => {
  it('rejects non-drift-checkpoint vault records without invoking restore', async () => {
    const Module = require('node:module');
    const handlers = new Map();
    const restoreCalls = [];
    const items = new Map([
      ['file-1', { id: 'file-1', itemType: 'file', status: 'staged' }],
      ['startup-1', { id: 'startup-1', itemType: 'startup-registry', status: 'disabled' }],
      ['drift-1', { id: 'drift-1', itemType: DRIFT_CHECKPOINT_KIND, status: 'disabled' }],
    ]);
    const origLoad = Module._load;
    Module._load = function (request) {
      if (request === 'electron') {
        return {
          ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) },
          app: { getPath: () => os.tmpdir() },
          dialog: {},
          shell: {},
          BrowserWindow: { getFocusedWindow: () => null },
        };
      }
      return origLoad.apply(this, arguments);
    };
    try {
      const sysPath = require.resolve('../src/main/ipc/system');
      delete require.cache[sysPath];
      const { register } = require('../src/main/ipc/system');
      const fakeDb = {
        getSetting: (_k, d) => d,
        setSetting: () => {},
        getVaultItem: (id) => items.get(id) || null,
      };
      const fakeVault = {
        db: fakeDb,
        listDisabledItems: () => [],
        setConfigRestorer: () => {},
        restore: async (id) => {
          restoreCalls.push(id);
          return { id, status: 'restored' };
        },
      };
      register(null, { db: fakeDb, maintenanceSafetyVault: fakeVault });
      const rollback = handlers.get('drift:rollback');
      assert.equal(typeof rollback, 'function');

      const emptyRes = await rollback({}, '');
      assert.equal(emptyRes.ok, false);
      const fileRes = await rollback({}, 'file-1');
      assert.equal(fileRes.ok, false);
      assert.match(fileRes.error, /drift checkpoint/i);
      const startupRes = await rollback({}, 'startup-1');
      assert.equal(startupRes.ok, false);
      assert.match(startupRes.error, /drift checkpoint/i);
      assert.deepEqual(restoreCalls, []);

      const okRes = await rollback({}, 'drift-1');
      assert.equal(okRes.ok, true);
      assert.deepEqual(restoreCalls, ['drift-1']);
    } finally {
      Module._load = origLoad;
    }
  });

  it('tracks startup disables that omit vaultId in untrackedDisabledStartup and warns honestly', async () => {
    const warnings = [];
    const env = makeEnv({
      runWindowsDebloat: async () => ({ supported: true, packages: [] }),
      runListStartupItems: async () => ({
        items: [{
          id: 'st-no-vault',
          source: 'registry',
          location: 'HKCU:\\Run',
          name: 'Helper',
          valueName: 'Helper',
          friendlyName: 'Helper',
          command: 'helper.exe',
          enabled: true,
          safetyGuidance: { tier: 'safe', canDisable: true },
        }],
      }),
      logger: { info() {}, warn: (msg, meta) => warnings.push({ msg, meta }), error() {} },
    });
    env.detector.toggleStartup = async () => ({ ok: true });
    try {
      env.db.setSetting('tools.disabledStartupItems.v1', {
        'st-no-vault': { id: 'st-no-vault', source: 'registry', location: 'HKCU:\\Run', name: 'Helper', valueName: 'Helper', friendlyName: 'Helper', command: 'helper.exe' },
      });
      env.detector.saveBaseline({ includeDisabledStartup: true });
      env.db.setSetting('tools.disabledStartupItems.v1', {});

      const res = await env.detector.reapply({
        confirmed: true,
        selectedStartupIds: ['st-no-vault'],
        createRestorePoint: false,
      });
      assert.equal(res.ok, true);
      assert.equal(res.disabledStartup.length, 1);
      assert.deepEqual(res.untrackedDisabledStartup, [{ id: 'st-no-vault', name: 'Helper' }]);
      assert.equal(warnings.length, 1);
      assert.ok(res.checkpointId);
      assert.equal(env.detector.getLatestCheckpoint().untrackedStartupCount, 1);
    } finally {
      env.cleanup();
    }
  });
});
