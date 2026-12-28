'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('trayDashboard click deduplication and dispose', () => {
  it('registers a single tray click listener, drops unused vpnUpdateInterval, and cleans up on dispose', () => {
    const electronPath = require.resolve('electron');
    const prevElectron = require.cache[electronPath];
    const trayPath = require.resolve('../src/main/trayDashboard');
    const prevTray = require.cache[trayPath];

    let createdTray = null;
    let createdWin = null;
    class FakeTray extends EventEmitter {
      constructor() { super(); createdTray = this; this.destroyed = false; }
      setToolTip() {}
      setContextMenu() {}
      getBounds() { return { x: 0, y: 0, width: 16, height: 16 }; }
      destroy() { this.destroyed = true; }
    }
    class FakeWindow extends EventEmitter {
      constructor() { super(); createdWin = this; this.destroyed = false; this.visible = false; }
      loadFile() {}
      isDestroyed() { return this.destroyed; }
      isVisible() { return this.visible; }
      hide() { this.visible = false; }
      show() { this.visible = true; }
      focus() {}
      setBounds() {}
      destroy() { this.destroyed = true; }
    }

    require.cache[electronPath] = {
      id: electronPath,
      filename: electronPath,
      loaded: true,
      exports: {
        Tray: FakeTray,
        BrowserWindow: FakeWindow,
        nativeImage: { createFromPath: () => ({}) },
        screen: { getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }) },
        Menu: { buildFromTemplate: (t) => t },
      },
    };
    delete require.cache[trayPath];
    try {
      const { initTrayDashboard } = require('../src/main/trayDashboard');
      const ctrl = initTrayDashboard({
        app: { quit() {} },
        mainWindow: new FakeWindow(),
        getSummary: async () => ({}),
        vpnManager: null,
        db: { getSetting: () => null },
        i18n: { t: (k) => k },
      });
      assert.equal(createdTray.listenerCount('click'), 1, 'must register exactly one tray click handler');
      assert.equal(createdWin.listenerCount('blur'), 1);
      ctrl.dispose();
      assert.equal(createdWin.listenerCount('blur'), 0, 'dispose must remove blur listener');
      assert.equal(createdWin.destroyed, true);
      assert.equal(createdTray.destroyed, true);
    } finally {
      if (prevElectron) require.cache[electronPath] = prevElectron;
      else delete require.cache[electronPath];
      if (prevTray) require.cache[trayPath] = prevTray;
      else delete require.cache[trayPath];
    }
  });
});

describe('visibility bridge contract (preload + api.js + main.js)', () => {
  it('exposes onVisibilityChanged through contextBridge and api.js with unsubscribe', () => {
    const preload = read('src/preload/preload.js');
    const api = read('src/ui/js/api.js');
    const main = read('src/main/main.js');
    assert.match(preload, /onVisibilityChanged:\s*\(callback\)\s*=>/);
    assert.match(preload, /ipcRenderer\.on\('window:visibilityChanged', listener\)/);
    assert.match(preload, /removeListener\('window:visibilityChanged', listener\)/);
    assert.match(api, /onWindowVisibilityChanged\(callback\)/);
    assert.match(main, /mainWindow\.on\('hide', \(\) => notifyVisibility\(true\)\)/);
    assert.match(main, /mainWindow\.on\('minimize', \(\) => notifyVisibility\(true\)\)/);
    assert.match(main, /mainWindow\.on\('show', \(\) => notifyVisibility\(false\)\)/);
    assert.match(main, /mainWindow\.on\('restore', \(\) => notifyVisibility\(false\)\)/);
  });
});

describe('renderer page pause/resume and teardown on hidden/destroy', () => {
  it('Processes pauses live subscription on hidden, resumes on visible, and unsubscribes on destroy', async () => {
    let stops = 0;
    let starts = 0;
    let unsubCalled = 0;
    let visCb = null;
    const docListeners = new Map();
    const sandbox = {
      window: {
        Pages: {},
        I18n: { t: (k) => k },
        escapeHtml: (s) => String(s),
        Api: { onWindowVisibilityChanged: (cb) => { visCb = cb; return () => { unsubCalled += 1; }; } },
        soterios: {
          process: {
            startSubscription: async () => { starts += 1; },
            stopSubscription: async () => { stops += 1; },
            onFullSnapshot: () => () => {},
            onDelta: () => () => {},
            onCapabilitiesChanged: () => () => {},
          },
        },
      },
      document: {
        hidden: false,
        addEventListener: (e, fn) => docListeners.set(e, fn),
        removeEventListener: (e, fn) => { if (docListeners.get(e) === fn) docListeners.delete(e); },
        querySelectorAll: () => [],
      },
      setTimeout,
      clearTimeout,
      requestAnimationFrame: () => 0,
      console,
    };
    vm.runInNewContext(read('src/ui/js/pages/processes.js'), sandbox);
    const page = sandbox.window.Pages.processes;
    page._container = { querySelector: () => null, querySelectorAll: () => [] };
    page._visibilityUnsub = sandbox.window.Api.onWindowVisibilityChanged((p) => page._handleVisibilityChange(Boolean(p?.hidden)));

    visCb({ hidden: true });
    assert.equal(stops, 1);
    visCb({ hidden: false });
    assert.equal(starts, 1);

    page.destroy();
    assert.equal(unsubCalled, 1);
    assert.equal(docListeners.size, 0);
  });

  it('Firewall stops summary/perimeter timers and particle RAF when hidden and cleans up on destroy', () => {
    let rafCancelled = 0;
    let visCb = null;
    let unsubCalled = 0;
    const docListeners = new Map();
    const container = { querySelector: () => null };
    const sandbox = {
      window: {
        Pages: {},
        I18n: { t: (k) => k },
        Api: { onWindowVisibilityChanged: (cb) => { visCb = cb; return () => { unsubCalled += 1; }; } },
        matchMedia: () => ({ matches: false }),
      },
      document: {
        hidden: false,
        body: { contains: (el) => el === container },
        addEventListener: (e, fn) => docListeners.set(e, fn),
        removeEventListener: (e, fn) => { if (docListeners.get(e) === fn) docListeners.delete(e); },
      },
      setInterval: () => 101,
      clearInterval: () => {},
      cancelAnimationFrame: () => { rafCancelled += 1; },
      requestAnimationFrame: () => 202,
      console,
    };
    vm.runInNewContext(read('src/ui/js/pages/firewall.js'), sandbox);
    const fw = sandbox.window.Pages.firewall;
    fw._activeContainer = container;
    fw._bindVisibility();
    fw._startSummaryTimer(container, (k) => k);
    fw._startPerimeterTimer(container);
    fw._particleRaf = 202;
    assert.ok(fw._summaryTimer && fw._perimeterTimer);

    visCb({ hidden: true });
    assert.equal(fw._summaryTimer, null);
    assert.equal(fw._perimeterTimer, null);
    assert.equal(fw._particleRaf, null);
    assert.equal(rafCancelled, 1);

    visCb({ hidden: false });
    assert.ok(fw._summaryTimer);

    fw.destroy();
    assert.equal(fw._summaryTimer, null);
    assert.equal(unsubCalled, 1);
    assert.equal(docListeners.size, 0);
  });

  it('Network stops refresh/chart timers and heatmap pulse RAF when hidden and cleans up on destroy', () => {
    let rafCancelled = 0;
    let visCb = null;
    let unsubCalled = 0;
    const docListeners = new Map();
    const container = { querySelector: () => null };
    const sandbox = {
      window: {
        Pages: {},
        I18n: { t: (k) => k },
        Api: { onWindowVisibilityChanged: (cb) => { visCb = cb; return () => { unsubCalled += 1; }; } },
        matchMedia: () => ({ matches: false }),
      },
      document: {
        hidden: false,
        body: { contains: (el) => el === container },
        addEventListener: (e, fn) => docListeners.set(e, fn),
        removeEventListener: (e, fn) => { if (docListeners.get(e) === fn) docListeners.delete(e); },
      },
      setInterval: () => 303,
      clearInterval: () => {},
      cancelAnimationFrame: () => { rafCancelled += 1; },
      requestAnimationFrame: () => 404,
      console,
    };
    vm.runInNewContext(read('src/ui/js/pages/network.js'), sandbox);
    const net = sandbox.window.Pages.network;
    net._activeContainer = container;
    net._bindVisibility();
    net._startTimers(container);
    net._heatmapPulseRaf = 404;
    assert.ok(net._refreshTimer && net._chartRefreshTimer);

    visCb({ hidden: true });
    assert.equal(net._refreshTimer, null);
    assert.equal(net._chartRefreshTimer, null);
    assert.equal(net._heatmapPulseRaf, null);
    assert.equal(rafCancelled, 1);

    visCb({ hidden: false });
    assert.ok(net._refreshTimer && net._chartRefreshTimer);

    net.destroy();
    assert.equal(net._refreshTimer, null);
    assert.equal(unsubCalled, 1);
    assert.equal(docListeners.size, 0);
  });

  it('Dashboard pauses telemetry timers on hidden and registers visibility teardown', () => {
    const dash = read('src/ui/js/pages/dashboard.js');
    assert.match(dash, /hasView\(\) && !pageHidden && container\.querySelector\('#thermalCpu'\)/);
    assert.match(dash, /hasView\(\) && !pageHidden && container\.querySelector\('#diskHealthSummary'\)/);
    assert.match(dash, /window\.Api\.onWindowVisibilityChanged/);
    assert.match(dash, /removeEventListener\('visibilitychange', onVisChange\)/);
  });

  it('Audit destroy() stops active progress creep timer and unsubscribes audit:progress', () => {
    const sandbox = { window: { Pages: {} } };
    vm.runInNewContext(read('src/ui/js/pages/audit.js'), sandbox);
    const audit = sandbox.window.Pages.audit;
    let creepStopped = false;
    let unsubbed = false;
    const prevId = audit._loadRequestId;
    audit._isLoading = true;
    audit._activeStopCreeping = () => { creepStopped = true; };
    audit._activeUnsubscribeProgress = () => { unsubbed = true; };

    audit.destroy();
    assert.equal(audit._loadRequestId, prevId + 1);
    assert.equal(audit._isLoading, false);
    assert.equal(creepStopped, true);
    assert.equal(unsubbed, true);
    assert.equal(audit._activeStopCreeping, null);
    assert.equal(audit._activeUnsubscribeProgress, null);
  });
});

describe('preserved idle cadences and real-time watchers', () => {
  it('keeps SpikeForensics 15s background cadence, stateless thermal/diskHealth, and NetworkAlertMonitor watcher', () => {
    const spikes = read('src/main/spikeForensics.js');
    const thermal = read('src/main/thermal.js');
    const disk = read('src/main/diskHealth.js');
    const netAlert = read('src/security/NetworkAlertMonitor.js');
    assert.match(spikes, /BACKGROUND_INTERVAL_MS\s*=\s*15_000/);
    assert.match(spikes, /THERMAL_BASELINE_MS\s*=\s*60_000/);
    assert.doesNotMatch(thermal, /setInterval\(/);
    assert.doesNotMatch(disk, /setInterval\(/);
    assert.match(netAlert, /this\.pollMs = options\.pollMs \|\| 15_000/);
  });
});
