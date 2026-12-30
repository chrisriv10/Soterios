'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Module = require('node:module');

const FirewallManager = require('../src/security/FirewallManager');
const { validateExecutablePath, isSystemExecutablePath, APP_RULE_PREFIX } = FirewallManager;
const NetworkAlertMonitor = require('../src/security/NetworkAlertMonitor');
const performanceModes = require('../src/main/performanceModes');

class FakeDb {
  constructor(initial = {}) {
    this.settings = new Map(Object.entries(initial));
    this.alerts = [];
  }
  getSetting(key, fallback = null) {
    return this.settings.has(key) ? this.settings.get(key) : fallback;
  }
  setSetting(key, value) {
    this.settings.set(key, value);
  }
  addAlert(severity, message) {
    this.alerts.push({ severity, message });
  }
}

class MockFirewallManager extends FirewallManager {
  constructor(existing = []) {
    super();
    this.existing = existing.map((r) => ({ ...r }));
    this.created = [];
    this.deleted = [];
    this.commands = [];
    this.failCreateFor = null;
    this.failDeleteFor = null;
  }
  async runPowerShell(cmd) {
    this.commands.push(cmd);
    return '';
  }
  async listRules() {
    return this.existing.slice();
  }
  async createRule(spec) {
    validateExecutablePath(spec.program);
    const fullName = spec.name.startsWith(APP_RULE_PREFIX) ? spec.name : `${APP_RULE_PREFIX}${spec.name}`;
    if (this.failCreateFor && this.failCreateFor(spec, fullName)) {
      throw new Error('Access denied. Try running the app as Administrator.');
    }
    if (this.existing.some((r) => r.name === fullName)) {
      throw new Error('A rule with that name already exists.');
    }
    this.existing.push({
      name: fullName,
      direction: spec.direction,
      action: spec.action,
      enabled: true,
      managedByApp: true,
      program: spec.program
    });
    this.created.push(fullName);
    return { success: true, name: fullName };
  }
  async deleteRule(name) {
    if (this.failDeleteFor && this.failDeleteFor(name)) {
      throw new Error('Rollback delete failed.');
    }
    this.deleted.push(name);
    this.existing = this.existing.filter((r) => r.name !== name);
    return { success: true };
  }
}

describe('FirewallManager strict per-executable validation & rollback', () => {
  it('accepts valid local absolute .exe paths and normalizes slashes', () => {
    assert.equal(
      validateExecutablePath('C:/Program Files/Example/app.exe'),
      'C:\\Program Files\\Example\\app.exe'
    );
    assert.equal(
      validateExecutablePath('  D:\\Tools\\helper.EXE  '),
      'D:\\Tools\\helper.EXE'
    );
  });

  it('rejects wildcards, regex/shell chars, relative paths, traversal, UNC, args, and non-exe targets', () => {
    const invalid = [
      '',
      null,
      'app.exe',
      '.\\app.exe',
      'C:\\Program Files\\App\\..\\other\\app.exe',
      '\\\\server\\share\\app.exe',
      'C:\\Program Files\\App\\*.exe',
      'C:\\Program Files\\App\\app?.exe',
      'C:\\Program Files\\App\\[a].exe',
      'C:\\Program Files\\App\\app.exe --flag',
      '"C:\\Program Files\\App\\app.exe"',
      'C:\\Program Files\\App\\app.exe; Remove-NetFirewallRule',
      'C:\\Program Files\\App\\script.ps1',
      'C:\\Program Files\\App\\'
    ];
    for (const candidate of invalid) {
      assert.throws(() => validateExecutablePath(candidate), /executable|wildcards|absolute|traversal|single \.exe/i, String(candidate));
    }
  });

  it('rejects invalid program paths inside createRule before invoking PowerShell', async () => {
    const mgr = new MockFirewallManager();
    await assert.rejects(
      () => mgr.createRule({ name: 'Bad', direction: 'Outbound', action: 'Block', program: 'C:\\Temp\\*.exe' }),
      /wildcards/i
    );
    assert.equal(mgr.commands.length, 0);
  });

  it('previewAppRule reports conflicts and system-path caution accurately', async () => {
    const mgr = new MockFirewallManager([
      { name: `${APP_RULE_PREFIX}Block App app.exe (Out)`, direction: 'Outbound', action: 'Block', managedByApp: true }
    ]);
    const userPreview = await mgr.previewAppRule({
      program: 'C:\\Program Files\\Vendor\\app.exe',
      action: 'Block',
      direction: 'Both'
    });
    assert.equal(userPreview.systemPathCaution, false);
    assert.equal(userPreview.hasConflicts, true);
    assert.equal(userPreview.rules[0].exists, true);
    assert.equal(userPreview.rules[1].exists, false);

    const sysPreview = await mgr.previewAppRule({
      program: 'C:\\Windows\\System32\\svchost.exe',
      action: 'Block',
      direction: 'Outbound'
    });
    assert.equal(sysPreview.systemPathCaution, true);
    assert.equal(isSystemExecutablePath('C:\\Windows\\System32\\svchost.exe'), true);
    assert.equal(isSystemExecutablePath('C:\\Program Files\\Vendor\\app.exe'), false);
  });

  it('createAppRule creates Both directions cleanly and exposes rollbackNames', async () => {
    const mgr = new MockFirewallManager();
    const res = await mgr.createAppRule({
      program: 'C:\\Program Files\\Vendor\\app.exe',
      action: 'Allow',
      direction: 'Both',
      processName: 'VendorApp'
    });
    assert.equal(res.success, true);
    assert.deepEqual(res.rollbackNames, [
      `${APP_RULE_PREFIX}Allow App VendorApp (Out)`,
      `${APP_RULE_PREFIX}Allow App VendorApp (In)`
    ]);
    assert.equal(mgr.existing.length, 2);
  });

  it('createAppRule rejects pre-existing conflicts without creating or deleting any rule', async () => {
    const preExisting = `${APP_RULE_PREFIX}Block App VendorApp (Out)`;
    const mgr = new MockFirewallManager([
      { name: preExisting, direction: 'Outbound', action: 'Block', managedByApp: true }
    ]);
    await assert.rejects(
      () => mgr.createAppRule({
        program: 'C:\\Program Files\\Vendor\\app.exe',
        action: 'Block',
        direction: 'Both',
        processName: 'VendorApp'
      }),
      /already exists/i
    );
    assert.deepEqual(mgr.created, []);
    assert.deepEqual(mgr.deleted, []);
    assert.equal(mgr.existing.length, 1);
    assert.equal(mgr.existing[0].name, preExisting);
  });

  it('createAppRule rolls back only rules created during a failed Both transaction', async () => {
    const unrelated = `${APP_RULE_PREFIX}Existing Rule`;
    const mgr = new MockFirewallManager([
      { name: unrelated, direction: 'Outbound', action: 'Allow', managedByApp: true }
    ]);
    mgr.failCreateFor = (spec) => spec.direction === 'Inbound';

    await assert.rejects(
      () => mgr.createAppRule({
        program: 'C:\\Program Files\\Vendor\\app.exe',
        action: 'Block',
        direction: 'Both',
        processName: 'VendorApp'
      }),
      /Failed to create rule/i
    );
    assert.deepEqual(mgr.created, [`${APP_RULE_PREFIX}Block App VendorApp (Out)`]);
    assert.deepEqual(mgr.deleted, [`${APP_RULE_PREFIX}Block App VendorApp (Out)`]);
    assert.deepEqual(mgr.existing.map((r) => r.name), [unrelated]);
  });

  it('createAppRule surfaces partial rollback failure clearly', async () => {
    const mgr = new MockFirewallManager();
    mgr.failCreateFor = (spec) => spec.direction === 'Inbound';
    mgr.failDeleteFor = () => true;

    await assert.rejects(
      () => mgr.createAppRule({
        program: 'C:\\Program Files\\Vendor\\app.exe',
        action: 'Block',
        direction: 'Both',
        processName: 'VendorApp'
      }),
      /Partial rollback failed/i
    );
  });
});

describe('NetworkAlertMonitor coalescing, attribution, snooze, and Privacy Mode', () => {
  it('coalesces repeated retries within window without firing duplicate alerts or toasts', async () => {
    let nowMs = 1_000_000;
    const db = new FakeDb();
    const notifications = [];
    let procCalls = 0;
    const monitor = new NetworkAlertMonitor({
      now: () => nowMs,
      cooldownMs: 5 * 60_000,
      db,
      notify: (title, body, level) => notifications.push({ title, body, level }),
      networkMonitor: {
        async getConnections() {
          return [{ RemoteAddress: '203.0.113.9', RemotePort: 443, OwningProcess: 500, State: 'Established' }];
        }
      },
      blocklistService: { isListed: (ip) => ip === '203.0.113.9' },
      processService: {
        async getProcesses() {
          procCalls += 1;
          return [{
            pid: 500,
            name: 'steam.exe',
            path: 'C:\\Program Files (x86)\\Steam\\steam.exe',
            publisher: 'Valve Corp.',
            signature: { status: 'Valid', publisher: 'Valve Corp.' },
            risk: { score: 0, severity: 'no-concerns' }
          }];
        }
      }
    });

    const first = await monitor.poll();
    assert.equal(first.length, 1);
    assert.equal(first[0].count, 1);
    assert.equal(first[0].attribution.tier, 'third-party-utility');
    assert.equal(db.alerts.length, 1);
    assert.equal(notifications.length, 1);

    nowMs += 30_000;
    const retry1 = await monitor.poll();
    nowMs += 30_000;
    const retry2 = await monitor.poll();
    assert.deepEqual(retry1, []);
    assert.deepEqual(retry2, []);
    assert.equal(db.alerts.length, 1);
    assert.equal(notifications.length, 1);
    assert.equal(procCalls, 1, 'coalesced retries avoid redundant process enumeration');

    const status = monitor.getStatus();
    assert.equal(status.coalescedTotal, 2);
    assert.equal(status.recentHits[0].count, 3);
  });

  it('skips process enumeration when no blocklist hits occur and validates window minutes', async () => {
    let procCalls = 0;
    const db = new FakeDb();
    const monitor = new NetworkAlertMonitor({
      db,
      networkMonitor: { async getConnections() { return [{ RemoteAddress: '8.8.8.8', RemotePort: 443, OwningProcess: 100 }]; } },
      blocklistService: { isListed: () => false },
      processService: { async getProcesses() { procCalls += 1; return []; } }
    });
    await monitor.poll();
    assert.equal(procCalls, 0);

    assert.throws(() => monitor.setCoalesceWindowMinutes(0), /between 1 and 60/i);
    assert.throws(() => monitor.setCoalesceWindowMinutes(90), /between 1 and 60/i);
    const updated = monitor.setCoalesceWindowMinutes(15);
    assert.equal(updated.coalesceWindowMinutes, 15);
    assert.equal(monitor.cooldownMs, 15 * 60_000);
    assert.equal(db.getSetting(NetworkAlertMonitor.COALESCE_SETTING_KEY), 15 * 60_000);
  });

  it('bounds the coalesced map to maxCoalescedEntries', async () => {
    let nowMs = 1_000_000;
    const monitor = new NetworkAlertMonitor({
      now: () => nowMs,
      maxCoalescedEntries: 10,
      cooldownMs: 60_000,
      networkMonitor: {
        async getConnections() {
          return Array.from({ length: 15 }, (_, i) => ({
            RemoteAddress: `203.0.113.${i + 1}`,
            RemotePort: 443,
            OwningProcess: 1000 + i
          }));
        }
      },
      blocklistService: { isListed: () => true }
    });
    await monitor.poll();
    assert.ok(monitor._coalesced.size <= 10);
  });

  it('classifies Windows components and unknown/unsigned binaries distinctly', async () => {
    const monitor = new NetworkAlertMonitor({
      networkMonitor: {
        async getConnections() {
          return [
            { RemoteAddress: '203.0.113.10', RemotePort: 443, OwningProcess: 10, State: 'Established' },
            { RemoteAddress: '203.0.113.11', RemotePort: 8443, OwningProcess: 11, State: 'Established' }
          ];
        }
      },
      blocklistService: { isListed: () => true },
      processService: {
        async getProcesses() {
          return [
            {
              pid: 10,
              name: 'SearchIndexer.exe',
              path: 'C:\\Windows\\System32\\SearchIndexer.exe',
              publisher: 'Microsoft Windows',
              signature: { status: 'Valid', publisher: 'Microsoft Windows' },
              risk: { score: 0, severity: 'no-concerns' }
            },
            {
              pid: 11,
              name: 'weird.exe',
              path: 'C:\\Users\\demo\\AppData\\Local\\Temp\\weird.exe',
              signature: { status: 'NotSigned', publisher: null },
              risk: { score: 50, severity: 'review-recommended' }
            }
          ];
        }
      }
    });
    const hits = await monitor.poll();
    const byPid = new Map(hits.map((h) => [h.pid, h.attribution]));
    assert.equal(byPid.get(10).tier, 'windows-maintenance');
    assert.equal(byPid.get(11).tier, 'unknown-or-risky');
    assert.equal(byPid.get(11).signatureState, 'unsigned');
  });

  it('keeps gaming power-plan switching strictly opt-in, suppresses toasts during snooze, auto-expires, and restores mode', async () => {
    let nowMs = 1_000_000;
    const db = new FakeDb();
    const notifications = [];
    const setModeCalls = [];
    let currentPowerMode = 'balanced';
    const fakePerf = {
      ...performanceModes,
      async getActiveMode() { return { ok: true, modeId: currentPowerMode }; },
      async setMode(id) {
        setModeCalls.push(id);
        currentPowerMode = id;
        return { ok: true, modeId: id };
      }
    };

    const monitor = new NetworkAlertMonitor({
      now: () => nowMs,
      cooldownMs: 60_000,
      db,
      performanceModes: fakePerf,
      notify: (title, body, level) => notifications.push({ title, body, level }),
      networkMonitor: {
        async getConnections() {
          return [{ RemoteAddress: '203.0.113.9', RemotePort: 443, OwningProcess: 99, State: 'Established' }];
        }
      },
      blocklistService: { isListed: () => true }
    });

    // Default (switchToGaming omitted): power plan must NOT be touched.
    const snoozeDefault = await monitor.startSnooze({ minutes: 15 });
    assert.equal(snoozeDefault.active, true);
    assert.equal(snoozeDefault.powerModeSwitched, false);
    assert.deepEqual(setModeCalls, []);
    await monitor.clearSnooze();

    // Explicit opt-in: switches to gaming and restores balanced on cancel.
    const snoozeOptIn = await monitor.startSnooze({ minutes: 30, reason: 'gaming', switchToGaming: true });
    assert.equal(snoozeOptIn.active, true);
    assert.equal(snoozeOptIn.powerModeSwitched, true);
    assert.equal(snoozeOptIn.until, nowMs + 30 * 60_000);
    assert.deepEqual(setModeCalls, ['gaming']);

    const hits = await monitor.poll();
    assert.equal(hits.length, 1);
    assert.equal(hits[0].suppressed, true);
    assert.equal(notifications.length, 0);
    assert.equal(monitor.getStatus().suppressedBySnooze, 1);
    assert.equal(monitor.getStatus().snooze.suppressedCount, 1);

    const cleared = await monitor.clearSnooze({ restorePowerMode: true });
    assert.equal(cleared.active, false);
    assert.equal(cleared.powerModeRestored, true);
    assert.equal(cleared.restoredMode, 'balanced');
    assert.deepEqual(setModeCalls, ['gaming', 'balanced']);

    // Auto-expiry restores previous power mode and clears persisted snooze.
    await monitor.startSnooze({ minutes: 15, reason: 'gaming', switchToGaming: true });
    nowMs += 16 * 60_000;
    const statusAfterExpiry = monitor.getStatus();
    assert.equal(statusAfterExpiry.snooze.active, false);
    assert.equal(db.getSetting(NetworkAlertMonitor.SNOOZE_SETTING_KEY), null);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(currentPowerMode, 'balanced');

    // stop() clears both timers.
    monitor.start();
    await monitor.startSnooze({ minutes: 15 });
    assert.ok(monitor._timer);
    assert.ok(monitor._snoozeTimer);
    monitor.stop();
    assert.equal(monitor._timer, null);
    assert.equal(monitor._snoozeTimer, null);
  });

  it('pauses polling and alerts when Privacy Mode is enabled', async () => {
    let privacyOn = true;
    const notifications = [];
    let connCalls = 0;
    const monitor = new NetworkAlertMonitor({
      isPrivacyMode: () => privacyOn,
      notify: (t, b, l) => notifications.push({ t, b, l }),
      networkMonitor: {
        async getConnections() {
          connCalls += 1;
          return [{ RemoteAddress: '203.0.113.9', RemotePort: 443, OwningProcess: 99 }];
        }
      },
      blocklistService: { isListed: () => true }
    });
    assert.equal(monitor.getStatus().privacyMode, true);
    const blocked = await monitor.poll();
    assert.deepEqual(blocked, []);
    assert.equal(connCalls, 0);
    assert.equal(notifications.length, 0);

    privacyOn = false;
    const hits = await monitor.poll();
    assert.equal(hits.length, 1);
    assert.equal(connCalls, 1);
  });
});

describe('performanceModes snooze helpers & mode listener', () => {
  it('computes valid snooze expiry and notifies mode listeners on setMode', async () => {
    assert.deepEqual(performanceModes.ALLOWED_SNOOZE_MINUTES, [15, 30, 60, 120]);
    const expiry = performanceModes.computeSnoozeExpiry(30, 1000);
    assert.equal(expiry.until, 1000 + 30 * 60_000);
    assert.throws(() => performanceModes.computeSnoozeExpiry(7, 1000), /15, 30, 60, or 120/);

    const seen = [];
    const unsub = performanceModes.onModeChange((modeId) => seen.push(modeId));
    await performanceModes.setMode('gaming', async () => ({ stdout: '' }));
    unsub();
    await performanceModes.setMode('balanced', async () => ({ stdout: '' }));
    assert.deepEqual(seen, ['gaming']);
  });
});

function setupFirewallIpc(settings = {}) {
  const handlers = new Map();
  const db = new FakeDb(settings);
  const requests = [];
  const ipcPath = require.resolve('../src/main/ipc/firewall');
  const cached = require.cache[ipcPath];
  const origLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') {
      return {
        ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) },
        dialog: {},
        BrowserWindow: { getFocusedWindow: () => null }
      };
    }
    if (request === '../ipc/_shared') {
      return {
        async requestText(url) {
          requests.push(url);
          return { statusCode: 200, body: '{"success":true}' };
        }
      };
    }
    return origLoad.apply(this, arguments);
  };
  try {
    delete require.cache[ipcPath];
    const { register } = require('../src/main/ipc/firewall');
    register(null, { db, firewallManager: new MockFirewallManager() });
    return { handlers, db, requests };
  } finally {
    Module._load = origLoad;
    if (cached) require.cache[ipcPath] = cached;
    else delete require.cache[ipcPath];
  }
}

describe('ipc/firewall IP validation', () => {
  for (const ip of ['999.999.999.999', ':::', '', '   ', 42, null, ['192.0.2.1']]) {
    it(`rejects ${JSON.stringify(ip)} without trusting it`, () => {
      const { handlers, db } = setupFirewallIpc();
      assert.throws(() => handlers.get('firewall:trustConnection')({}, ip), {
        message: 'Invalid address.'
      });
      assert.deepEqual(db.getSetting('firewall.trustedIps', []), []);
    });

    it(`rejects ${JSON.stringify(ip)} before WHOIS lookup`, async () => {
      const { handlers, requests } = setupFirewallIpc();
      await assert.rejects(handlers.get('network:whois')({}, ip), {
        message: 'Invalid address.'
      });
      assert.deepEqual(requests, []);
    });
  }

  for (const ip of ['192.0.2.1', '2001:db8::1']) {
    it(`stores ${ip} once even with surrounding whitespace`, () => {
      const { handlers, db } = setupFirewallIpc();
      const trust = handlers.get('firewall:trustConnection');
      assert.deepEqual(trust({}, ip), [ip]);
      assert.deepEqual(trust({}, `  ${ip}  `), [ip]);
      assert.deepEqual(db.getSetting('firewall.trustedIps'), [ip]);
    });

    it(`looks up ${ip} without surrounding whitespace`, async () => {
      const { handlers, requests } = setupFirewallIpc();
      const whois = handlers.get('network:whois');
      const url = `https://ipwho.is/${encodeURIComponent(ip)}`;
      assert.equal((await whois({}, ip)).found, true);
      assert.equal((await whois({}, `  ${ip}  `)).found, true);
      assert.deepEqual(requests, [url, url]);
    });
  }
});

describe('ipc/firewall Privacy Mode gate on network:whois', () => {
  it('blocks WHOIS lookup when Privacy Mode is on or externalLookups is off', async () => {
    const { handlers, db } = setupFirewallIpc({
      'feature.privacyMode': true, 'feature.externalLookups': true
    });
    assert.ok(handlers.has('firewall:previewAppRule'));
    assert.ok(handlers.has('firewall:createAppRule'));

    await assert.rejects(
      () => handlers.get('network:whois')({}, '8.8.8.8'),
      /Privacy Mode|external lookups/i
    );

    db.setSetting('feature.privacyMode', false);
    db.setSetting('feature.externalLookups', false);
    await assert.rejects(
      () => handlers.get('network:whois')({}, '8.8.8.8'),
      /Privacy Mode|external lookups/i
    );
  });
});

describe('firewall.js UI hygiene & safety invariants', () => {
  function loadFirewallPage() {
    const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'js', 'pages', 'firewall.js'), 'utf8');
    const sandbox = {
      window: {
        Pages: {},
        I18n: {
          t: (key, vars = {}) => Object.entries(vars).reduce((acc, [k, v]) => acc.replaceAll(`{${k}}`, String(v)), key)
        }
      },
      document: { body: { contains: () => false }, hidden: false },
      escapeHtml: (v) => String(v ?? ''),
      clearInterval: () => {},
      cancelAnimationFrame: () => {},
      Map,
      Set,
      Date,
      Math
    };
    vm.runInNewContext(source, sandbox, { filename: 'firewall.js' });
    return sandbox.window.Pages.firewall;
  }

  it('uses the localized error for empty, long and stack-like messages without a fallback', () => {
    const page = loadFirewallPage();
    assert.equal(page._friendlyError(new Error(''), ''), 'common.error');
    assert.equal(page._friendlyError(new Error('x'.repeat(161))), 'common.error');
    assert.equal(page._friendlyError(new Error('Stack trace')), 'common.error');
    assert.equal(page._friendlyError(new Error('Stack trace'), 'fallback'), 'fallback');
    assert.equal(page._friendlyError(new Error('Error: short message')), 'short message');
  });

  it('keeps gaming switch unchecked by default, shows explicit expiry time, drops CommandLine fallback, and clears state on destroy', () => {
    const page = loadFirewallPage();
    assert.equal(page._findProcessPath({ CommandLine: 'C:\\evil\\app.exe --arg' }), null);
    assert.equal(page._findProcessPath({ path: 'C:\\Apps\\app.exe' }), 'C:\\Apps\\app.exe');

    const until = Date.now() + 20 * 60_000;
    const html = page._renderHygieneHtml({
      running: true,
      coalesceWindowMinutes: 5,
      coalescedTotal: 4,
      privacyMode: false,
      snooze: { active: true, until, remainingMs: 20 * 60_000, suppressedCount: 2 },
      recentHits: [{
        key: '99|203.0.113.9|443',
        pid: 99,
        remoteAddress: '203.0.113.9',
        remotePort: 443,
        state: 'Established',
        count: 5,
        suppressed: true,
        processName: 'updater.exe',
        exePath: 'C:\\Apps\\updater.exe',
        lastSeen: new Date().toISOString(),
        attribution: { tier: 'third-party-utility', signatureState: 'verified', riskLevel: 'no-concerns' }
      }]
    }, (k, vars = {}) => `${k}:${JSON.stringify(vars)}`);

    assert.match(html, /id="snoozeSwitchGaming"(?![^>]*checked)/);
    assert.match(html, /firewall\.snooze\.activeBanner/);
    assert.match(html, /"time":"/);
    assert.match(html, /firewall\.hygiene\.retryCount:\{"count":5\}/);
    assert.match(html, /firewall\.attribution\.thirdParty/);

    page._hygieneStatus = { running: true };
    page._hygieneNotice = 'notice';
    page._appRulePreview = { program: 'C:\\Apps\\a.exe' };
    page._appRuleNotice = { text: 'ok' };
    page._lastCreatedRollback = ['Soterios - test'];
    page.destroy();
    assert.equal(page._hygieneStatus, null);
    assert.equal(page._hygieneNotice, '');
    assert.equal(page._appRulePreview, null);
    assert.equal(page._appRuleNotice, null);
    assert.equal(page._lastCreatedRollback, null);
  });

  it('does not stack duplicate filter/search listeners when _initRuleList is called repeatedly and detaches on destroy', async () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'js', 'pages', 'firewall.js'), 'utf8');
    function makeEl(id) {
      const listeners = new Map();
      return {
        id,
        value: '',
        innerHTML: '',
        checked: false,
        indeterminate: false,
        disabled: false,
        textContent: '',
        addEventListener(type, fn) {
          if (!listeners.has(type)) listeners.set(type, new Set());
          listeners.get(type).add(fn);
        },
        removeEventListener(type, fn) {
          listeners.get(type)?.delete(fn);
        },
        count(type) {
          return listeners.get(type)?.size || 0;
        },
        querySelectorAll() { return []; }
      };
    }
    const els = {
      '#ruleListContainer': makeEl('ruleListContainer'),
      '#ruleSearchInput': makeEl('ruleSearchInput'),
      '#ruleActionFilter': makeEl('ruleActionFilter'),
      '#ruleDirectionFilter': makeEl('ruleDirectionFilter'),
    };
    const container = { querySelector: (sel) => els[sel] || null };
    const sandbox = {
      window: {
        Pages: {},
        I18n: { t: (k) => k },
        api: { invoke: async () => [{ name: 'Soterios - Test', direction: 'Outbound', action: 'Block', enabled: true, managedByApp: true }] }
      },
      document: { body: { contains: () => true }, hidden: false },
      escapeHtml: (v) => String(v ?? ''),
      clearInterval: () => {},
      cancelAnimationFrame: () => {},
      Map,
      Set,
      Date,
      Math
    };
    vm.runInNewContext(source, sandbox, { filename: 'firewall.js' });
    const page = sandbox.window.Pages.firewall;
    await page._initRuleList(container);
    await page._initRuleList(container);
    await page._initRuleList(container);
    assert.equal(els['#ruleSearchInput'].count('input'), 1);
    assert.equal(els['#ruleActionFilter'].count('change'), 1);
    assert.equal(els['#ruleDirectionFilter'].count('change'), 1);

    page.destroy();
    assert.equal(els['#ruleSearchInput'].count('input'), 0);
    assert.equal(els['#ruleActionFilter'].count('change'), 0);
    assert.equal(els['#ruleDirectionFilter'].count('change'), 0);
  });
});

describe('Pre-merge hardening regressions', () => {
  it('restores previousPowerMode when loading an expired persisted snooze on boot', async () => {
    const nowMs = 5_000_000;
    const restored = [];
    const warnings = [];
    const db = new FakeDb({
      [NetworkAlertMonitor.SNOOZE_SETTING_KEY]: {
        until: nowMs - 60_000,
        durationMinutes: 30,
        startedAt: nowMs - 31 * 60_000,
        reason: 'gaming',
        previousPowerMode: 'balanced',
        suppressedCount: 2
      }
    });
    const fakePerf = {
      ...performanceModes,
      async setMode(id) {
        restored.push(id);
        return { ok: true, modeId: id };
      }
    };
    const monitor = new NetworkAlertMonitor({
      now: () => nowMs,
      db,
      performanceModes: fakePerf,
      logger: { debug() {}, info() {}, warn: (msg, meta) => warnings.push({ msg, meta }), error() {} }
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(monitor.getStatus().snooze.active, false);
    assert.equal(db.getSetting(NetworkAlertMonitor.SNOOZE_SETTING_KEY), null);
    assert.deepEqual(restored, ['balanced']);
    assert.equal(warnings.length, 0);
  });

  it('preserves suppressedCount on re-snooze, re-checks Privacy Mode after process lookup, and bounds _ignored', async () => {
    const nowMs = 2_000_000;
    const db = new FakeDb();
    let privacyOn = false;
    const notifications = [];
    const monitor = new NetworkAlertMonitor({
      now: () => nowMs,
      db,
      isPrivacyMode: () => privacyOn,
      notify: (t, b, l) => notifications.push({ t, b, l }),
      networkMonitor: {
        async getConnections() {
          return [{ RemoteAddress: '203.0.113.9', RemotePort: 443, OwningProcess: 99, State: 'Established' }];
        }
      },
      blocklistService: { isListed: () => true },
      processService: {
        async getProcesses() {
          // Simulate toggling Privacy Mode on mid-poll.
          privacyOn = true;
          return [];
        }
      }
    });

    const midPollBlocked = await monitor.poll();
    assert.deepEqual(midPollBlocked, []);
    assert.equal(notifications.length, 0);

    privacyOn = false;
    monitor.processService = null;
    await monitor.startSnooze({ minutes: 15 });
    await monitor.poll();
    assert.equal(monitor.getStatus().snooze.suppressedCount, 1);

    // Extending an active snooze must preserve suppressedCount.
    await monitor.startSnooze({ minutes: 30 });
    assert.equal(monitor.getStatus().snooze.suppressedCount, 1);
    await monitor.clearSnooze();

    // ignore() validates input and bounds _ignored to 500 entries with oldest eviction.
    assert.equal(monitor.ignore('').success, false);
    assert.equal(monitor.ignore(123).success, false);
    assert.equal(monitor.ignore('x'.repeat(600)).success, false);
    for (let i = 0; i < 505; i += 1) {
      assert.equal(monitor.ignore(`key-${i}`).success, true);
    }
    assert.equal(monitor._ignored.size, 500);
    assert.equal(monitor._ignored.has('key-0'), false);
    assert.equal(monitor._ignored.has('key-504'), true);
  });

  it('detects case-insensitive duplicates, marks existingKnown=false on enumeration failure, and handles null spec cleanly', async () => {
    const mgr = new MockFirewallManager([
      { name: `${APP_RULE_PREFIX}Block App app.exe (Out)`, direction: 'Outbound', action: 'Block', managedByApp: true }
    ]);
    const preview = await mgr.previewAppRule({
      program: 'C:\\Program Files\\Vendor\\App.exe',
      action: 'Block',
      direction: 'Both',
      processName: 'APP.EXE'
    });
    assert.equal(preview.hasConflicts, true);
    assert.equal(preview.rules[0].exists, true);
    assert.equal(preview.rules[1].exists, false);

    await assert.rejects(() => mgr.previewAppRule(null), /executable path is required/i);
    await assert.rejects(() => mgr.createAppRule(null), /executable path is required/i);

    const failingMgr = new FirewallManager();
    failingMgr.runPowerShell = async () => { throw new Error('Access denied'); };
    assert.deepEqual(await failingMgr.listRules(), []);
    const unknownPreview = await failingMgr.previewAppRule({
      program: 'C:\\Program Files\\Vendor\\app.exe',
      action: 'Block',
      direction: 'Outbound'
    });
    assert.equal(unknownPreview.existingKnown, false);
  });
});
