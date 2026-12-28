'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const {
  BUCKET_MS,
  WINDOW_MS,
  MAX_BUCKETS,
  SpikeForensicsRecorder,
  classifyProcessAttribution,
  detectSpikeWindows,
} = require('../src/main/spikeForensics');
const { ProcessService } = require('../src/main/processService');

function makeClock(start = Date.parse('2026-12-26T10:00:00.000Z')) {
  let now = start;
  return {
    now: () => now,
    advance: (ms) => { now += ms; },
    iso: (offsetMs = 0) => new Date(now + offsetMs).toISOString(),
  };
}

function makeSnapshot(collectedAt, { cpu = 8, diskRead = 0, diskWrite = 0, processes = [], totals = null } = {}) {
  return {
    protocolVersion: 1,
    collectedAt,
    totalCpu: cpu,
    totalDiskIO: diskRead != null && diskWrite != null ? diskRead + diskWrite : null,
    totals: totals || {
      cpuPercent: cpu,
      diskReadBytesPerSec: diskRead,
      diskWriteBytesPerSec: diskWrite,
    },
    processes,
  };
}

function makeFakeService(extra = {}) {
  const emitter = new EventEmitter();
  emitter.subscribers = new Map();
  emitter.processHistory = {
    query: () => ({ rows: [], total: 0 }),
  };
  emitter.sample = async () => makeSnapshot(new Date().toISOString());
  return Object.assign(emitter, extra);
}

describe('spike attribution tiers', () => {
  it('classifies signed Windows maintenance and Defender components with tool hints', () => {
    const defender = classifyProcessAttribution({
      name: 'MsMpEng.exe',
      exePath: 'C:\\ProgramData\\Microsoft\\Windows Defender\\Platform\\4.18.0\\MsMpEng.exe',
      publisher: 'Microsoft Corporation',
      signatureStatus: 'Valid',
      riskScore: 0,
      riskLevel: 'no-concerns',
    });
    assert.equal(defender.tier, 'windows-maintenance');
    assert.equal(defender.signatureState, 'verified');
    assert.equal(defender.recommendedTool, 'windows-services-report');

    const telemetryTask = classifyProcessAttribution({
      name: 'CompatTelRunner.exe',
      exePath: 'C:\\Windows\\System32\\CompatTelRunner.exe',
      publisher: 'Microsoft Corporation',
      signatureStatus: 'Valid',
    });
    assert.equal(telemetryTask.tier, 'windows-maintenance');
    assert.equal(telemetryTask.recommendedTool, 'scheduled-tasks-report');
  });

  it('never classifies impostor, unsigned, or flagged binaries as Windows maintenance', () => {
    const tempImpostor = classifyProcessAttribution({
      name: 'MsMpEng.exe',
      exePath: 'C:\\Users\\alice\\AppData\\Local\\Temp\\MsMpEng.exe',
      publisher: '',
      signatureStatus: 'NotSigned',
      riskScore: 65,
      riskLevel: 'high-concern',
      riskReasons: ['Unusual executable location'],
    });
    assert.equal(tempImpostor.tier, 'unknown-or-risky');
    assert.equal(tempImpostor.signatureState, 'unsigned');
    assert.equal(tempImpostor.recommendedTool, null);

    const flaggedSvchost = classifyProcessAttribution({
      name: 'svchost.exe',
      exePath: 'C:\\Windows\\System32\\svchost.exe',
      publisher: 'Microsoft Corporation',
      signatureStatus: 'Valid',
      riskScore: 55,
      riskLevel: 'review-recommended',
    });
    assert.equal(flaggedSvchost.tier, 'unknown-or-risky');
    assert.equal(flaggedSvchost.recommendedTool, null);
  });

  it('classifies known third-party launchers, updaters, and RGB utilities', () => {
    const steam = classifyProcessAttribution({
      name: 'steam.exe',
      exePath: 'C:\\Program Files (x86)\\Steam\\steam.exe',
      publisher: 'Valve Corp.',
      signatureStatus: 'Valid',
    });
    assert.equal(steam.tier, 'third-party-utility');
    assert.equal(steam.recommendedTool, 'list-startup-items');

    const lghub = classifyProcessAttribution({
      name: 'lghub_updater.exe',
      exePath: 'C:\\Program Files\\LGHUB\\lghub_updater.exe',
      publisher: 'Logitech',
      signatureStatus: 'Valid',
    });
    assert.equal(lghub.tier, 'third-party-utility');
    assert.equal(lghub.recommendedTool, 'windows-services-report');

    const gupdate = classifyProcessAttribution({
      name: 'GoogleUpdate.exe',
      exePath: 'C:\\Program Files (x86)\\Google\\Update\\GoogleUpdate.exe',
      publisher: 'Google LLC',
      signatureStatus: 'Valid',
    });
    assert.equal(gupdate.tier, 'third-party-utility');
    assert.equal(gupdate.recommendedTool, 'scheduled-tasks-report');
  });

  it('defaults unknown third-party binaries conservatively to unknown-or-risky without fabricating signatures', () => {
    const unknown = classifyProcessAttribution({
      name: 'MysteryHelper.exe',
      exePath: 'C:\\Program Files\\Mystery\\MysteryHelper.exe',
      publisher: 'Mystery Soft',
      signatureStatus: '',
    });
    assert.equal(unknown.tier, 'unknown-or-risky');
    assert.equal(unknown.signatureState, 'unknown');
    assert.equal(unknown.recommendedTool, null);
  });
});

describe('spike detection, windowing, and correlation', () => {
  it('merges sustained CPU spike buckets, computes baseline delta, and ranks top culprits', async () => {
    const clock = makeClock();
    const service = makeFakeService();
    const recorder = new SpikeForensicsRecorder({
      processService: service,
      now: clock.now,
      enableBackground: false,
    });

    // Establish quiet 10% baseline across 6 buckets.
    for (let i = 0; i < 6; i += 1) {
      recorder.recordSnapshot(makeSnapshot(clock.iso(), {
        cpu: 10,
        processes: [{ pid: 100, startedAt: 't0', name: 'idle-app.exe', cpu: 5 }],
      }));
      clock.advance(BUCKET_MS);
    }

    // Two adjacent elevated CPU buckets -> should merge into 1 spike window.
    for (let i = 0; i < 2; i += 1) {
      recorder.recordSnapshot(makeSnapshot(clock.iso(), {
        cpu: 78 + i * 6,
        processes: [
          {
            pid: 4120,
            startedAt: 't1',
            name: 'TiWorker.exe',
            path: 'C:\\Windows\\WinSxS\\amd64\\TiWorker.exe',
            publisher: 'Microsoft Corporation',
            signature: { status: 'Valid' },
            cpu: 58,
            diskWriteBytesPerSec: 12 * 1024 * 1024,
          },
          {
            pid: 999,
            startedAt: 't2',
            name: 'steam.exe',
            path: 'C:\\Program Files (x86)\\Steam\\steam.exe',
            publisher: 'Valve',
            cpu: 18,
          },
        ],
      }));
      clock.advance(BUCKET_MS);
    }

    const result = await recorder.query({ windowMinutes: 15 });
    assert.equal(result.spikes.length, 1);
    const spike = result.spikes[0];
    assert.ok(spike.triggers.includes('cpu'));
    assert.equal(spike.cpu.peak, 84);
    assert.equal(spike.cpu.baseline, 10);
    assert.equal(spike.cpu.delta, 74);
    assert.equal(spike.culprits[0].name, 'TiWorker.exe');
    assert.equal(spike.culprits[0].attribution.tier, 'windows-maintenance');
    assert.equal(spike.culprits[1].name, 'steam.exe');
    assert.equal(spike.culprits[1].attribution.tier, 'third-party-utility');
    recorder.dispose();
  });

  it('falls back to per-process disk I/O sums when system totals are null', async () => {
    const clock = makeClock();
    const service = makeFakeService();
    const recorder = new SpikeForensicsRecorder({
      processService: service,
      now: clock.now,
      enableBackground: false,
    });

    for (let i = 0; i < 4; i += 1) {
      recorder.recordSnapshot(makeSnapshot(clock.iso(), {
        cpu: 12,
        totals: { cpuPercent: 12, diskReadBytesPerSec: null, diskWriteBytesPerSec: null },
        processes: [{ pid: 10, name: 'bg.exe', cpu: 2, diskReadBytesPerSec: 1024 * 1024, diskWriteBytesPerSec: 0 }],
      }));
      clock.advance(BUCKET_MS);
    }

    recorder.recordSnapshot(makeSnapshot(clock.iso(), {
      cpu: 18,
      totals: { cpuPercent: 18, diskReadBytesPerSec: null, diskWriteBytesPerSec: null },
      processes: [
        { pid: 55, name: 'Indexer.exe', path: 'C:\\Temp\\Indexer.exe', cpu: 6, diskReadBytesPerSec: 30 * 1024 * 1024, diskWriteBytesPerSec: 35 * 1024 * 1024 },
      ],
    }));

    const result = await recorder.query({ windowMinutes: 30 });
    assert.equal(result.spikes.length, 1);
    assert.deepEqual(result.spikes[0].triggers, ['disk']);
    assert.equal(result.spikes[0].primaryMetric, 'disk');
    assert.equal(result.spikes[0].disk.peakBytesPerSec, 65 * 1024 * 1024);
    assert.equal(result.spikes[0].culprits[0].name, 'Indexer.exe');
    recorder.dispose();
  });

  it('filters spikes cleanly across 15m, 30m, and 60m windows and prunes entries past 60m', async () => {
    const clock = makeClock();
    const service = makeFakeService();
    const recorder = new SpikeForensicsRecorder({
      processService: service,
      now: clock.now,
      enableBackground: false,
    });

    // Spike at t = 0
    recorder.recordSnapshot(makeSnapshot(clock.iso(), { cpu: 88, processes: [{ pid: 1, name: 'old.exe', cpu: 80 }] }));
    // Move forward 40 minutes -> old spike is inside 60m, outside 30m and 15m.
    clock.advance(40 * 60 * 1000);
    recorder.recordSnapshot(makeSnapshot(clock.iso(), { cpu: 10, processes: [{ pid: 2, name: 'calm.exe', cpu: 5 }] }));

    const r15 = await recorder.query({ windowMinutes: 15 });
    const r30 = await recorder.query({ windowMinutes: 30 });
    const r60 = await recorder.query({ windowMinutes: 60 });
    assert.equal(r15.spikes.length, 0);
    assert.equal(r30.spikes.length, 0);
    assert.equal(r60.spikes.length, 1);

    // Move past 60m -> old bucket gets pruned on next record.
    clock.advance(25 * 60 * 1000);
    recorder.recordSnapshot(makeSnapshot(clock.iso(), { cpu: 10, processes: [{ pid: 2, name: 'calm.exe', cpu: 5 }] }));
    const r60After = await recorder.query({ windowMinutes: 60 });
    assert.equal(r60After.spikes.length, 0);
    assert.ok(recorder._buckets.size <= MAX_BUCKETS);
    recorder.dispose();
  });

  it('detects standalone thermal spikes using detectSpikeWindows', () => {
    const base = 1_000_000;
    const buckets = [
      { startAt: base, endAt: base + BUCKET_MS, samples: 1, cpuPeak: 12, diskIoPeak: 0, thermalCpuC: 50, thermalGpuC: 45, processes: [] },
      { startAt: base + BUCKET_MS, endAt: base + 2 * BUCKET_MS, samples: 1, cpuPeak: 14, diskIoPeak: 0, thermalCpuC: 51, thermalGpuC: 46, processes: [] },
      { startAt: base + 2 * BUCKET_MS, endAt: base + 3 * BUCKET_MS, samples: 1, cpuPeak: 20, diskIoPeak: 0, thermalCpuC: 74, thermalGpuC: 60, processes: [{ key: '7@a', pid: 7, name: 'render.exe', cpuPeak: 18, cpuSum: 18, cpuSamples: 1 }] },
    ];
    const { windows } = detectSpikeWindows(buckets, WINDOW_MS, base + 3 * BUCKET_MS);
    assert.equal(windows.length, 1);
    assert.ok(windows[0].triggers.includes('thermal'));
    assert.equal(windows[0].thermal.peakCpuC, 74);
    assert.equal(windows[0].thermal.deltaCpuC, 23);
  });
});

describe('honest degraded states and privacy mode', () => {
  it('returns honest empty and unavailable states with no fake zeros on fresh launch', async () => {
    const service = makeFakeService({
      processHistory: {
        query: () => ({
          rows: [{ id: 1, pid: 222, processName: 'transient.exe', exeBasename: 'transient.exe', riskScore: 0, riskLevel: 'no-concerns' }],
          total: 1,
        }),
      },
    });
    const recorder = new SpikeForensicsRecorder({
      processService: service,
      sampleThermal: async () => ({ cpu: { available: false, mainC: null, maxC: null, coresC: [] }, gpus: [], sampledAt: new Date().toISOString() }),
      sampleDiskHealth: async () => ({ available: false, disks: [], sampledAt: new Date().toISOString() }),
      enableBackground: false,
    });

    const result = await recorder.query({ windowMinutes: 60 });
    assert.equal(result.spikes.length, 0);
    assert.equal(result.coverage.sampleCount, 0);
    assert.equal(result.coverage.coverageMs, 0);
    assert.equal(result.coverage.thermalAvailable, false);
    assert.equal(result.thermal.available, false);
    assert.equal(result.thermal.cpuC, null);
    assert.equal(result.diskHealth.available, false);
    assert.equal(result.recentLifecycle.length, 1);
    assert.equal(result.recentLifecycle[0].processName, 'transient.exe');
    recorder.dispose();
  });

  it('pauses background sampling, recording, and sensor polling when Privacy Mode is on', async () => {
    let privacy = true;
    let sampleCalls = 0;
    let thermalCalls = 0;
    const service = makeFakeService({
      sample: async () => {
        sampleCalls += 1;
        return makeSnapshot(new Date().toISOString(), { cpu: 80, processes: [{ pid: 1, name: 'x.exe', cpu: 80 }] });
      },
    });
    const recorder = new SpikeForensicsRecorder({
      processService: service,
      sampleThermal: async () => {
        thermalCalls += 1;
        return { cpu: { available: true, mainC: 60, maxC: 60, coresC: [60] }, gpus: [], sampledAt: new Date().toISOString() };
      },
      isPrivacyMode: () => privacy,
      enableBackground: false,
    });

    assert.equal(await recorder._runBackgroundTick(), false);
    assert.equal(recorder.recordSnapshot(makeSnapshot(new Date().toISOString(), { cpu: 90, processes: [] })), false);
    const pausedQuery = await recorder.query({ windowMinutes: 60 });
    assert.equal(pausedQuery.coverage.privacyMode, true);
    assert.equal(sampleCalls, 0);
    assert.equal(thermalCalls, 0);

    privacy = false;
    recorder.start();
    assert.equal(await recorder._runBackgroundTick(), true);
    assert.equal(sampleCalls, 1);
    recorder.dispose();
  });
});

describe('background tray capture and conservative thermal polling', () => {
  it('samples at low frequency only with 0 UI subscribers, passes skipAuxMetrics, and cleans up on dispose', async () => {
    const sampleOpts = [];
    const clock = makeClock();
    let thermalCalls = 0;
    const service = makeFakeService({
      sample: async (opts) => {
        sampleOpts.push(opts);
        const snap = makeSnapshot(clock.iso(), { cpu: 8, processes: [{ pid: 1, name: 'idle.exe', cpu: 3 }] });
        service.emit('snapshot', snap);
        return snap;
      },
    });

    const recorder = new SpikeForensicsRecorder({
      processService: service,
      sampleThermal: async () => {
        thermalCalls += 1;
        return { cpu: { available: true, mainC: 48, maxC: 48, coresC: [48] }, gpus: [], sampledAt: clock.iso() };
      },
      now: clock.now,
      backgroundIntervalMs: 60_000,
      thermalBaselineMs: 60_000,
      thermalSpikeCooldownMs: 10_000,
      enableBackground: true,
    });

    recorder.start();
    assert.equal(recorder.isBackgroundTimerActive(), true);
    assert.equal(service.listenerCount('snapshot'), 1);

    // Background tick with 0 subscribers runs with skipAuxMetrics: true.
    assert.equal(await recorder._runBackgroundTick(), true);
    assert.deepEqual(sampleOpts, [{ skipAuxMetrics: true }]);
    // First quiet sample takes initial baseline thermal reading.
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(thermalCalls, 1);

    // Another quiet tick 15s later skips thermal (60s baseline).
    clock.advance(15_000);
    assert.equal(await recorder._runBackgroundTick(), true);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(thermalCalls, 1);

    // A spike bucket triggers thermal immediately after cooldown (10s).
    recorder.recordSnapshot(makeSnapshot(clock.iso(), { cpu: 88, processes: [{ pid: 4, name: 'burst.exe', cpu: 82 }] }));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(thermalCalls, 2);

    // When a UI subscriber attaches, background tick skips calling sample().
    service.subscribers.set(1, { sender: { send: () => {} } });
    const before = sampleOpts.length;
    assert.equal(await recorder._runBackgroundTick(), false);
    assert.equal(sampleOpts.length, before);

    recorder.dispose();
    assert.equal(recorder.isBackgroundTimerActive(), false);
    assert.equal(service.listenerCount('snapshot'), 0);
  });

  it('ProcessService skips _refreshAuxMetrics when skipAuxMetrics is true', async () => {
    let auxCalled = 0;
    const service = new ProcessService({
      collector: {
        capabilities: { provider: 'test', intervalFloorMs: 500 },
        async start() {},
        async stop() {},
        async sample() {
          return {
            protocolVersion: 1,
            collectedAt: '2026-12-26T10:00:00.000Z',
            totals: { cpuPercent: 10 },
            processes: [{ pid: 10, ppid: 4, startedAt: 's1', name: 'demo.exe', cpu: 10 }],
          };
        },
      },
      auxMetricsEnabled: true,
    });
    service._refreshAuxMetrics = async () => { auxCalled += 1; return service._auxMetrics; };
    const emitted = [];
    service.on('snapshot', (snap) => emitted.push(snap));

    await service.sample({ skipAuxMetrics: true });
    assert.equal(auxCalled, 0);
    assert.equal(emitted.length, 1);

    await service.sample();
    assert.equal(auxCalled, 1);
    await service.stop();
  });
});

describe('IPC endpoints and vanished binary handling', () => {
  it('registers process:spikes:query and process:spikes:checkExecutable cleanly', async () => {
    const handlers = new Map();
    const electronPath = require.resolve('electron');
    const ipcProcessPath = require.resolve('../src/main/ipc/process');
    const prevElectron = require.cache[electronPath];
    const prevIpcProcess = require.cache[ipcProcessPath];
    require.cache[electronPath] = {
      id: electronPath,
      filename: electronPath,
      loaded: true,
      exports: {
        ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) },
        shell: { openExternal: async () => {} },
        dialog: { showSaveDialog: async () => ({ canceled: true }) },
      },
    };
    delete require.cache[ipcProcessPath];
    try {
      const { register: registerProcessIpc } = require('../src/main/ipc/process');
      registerProcessIpc({}, {
        processService: makeFakeService(),
        spikeForensics: {
          query: async (opts) => ({ ok: true, windowMinutes: opts.windowMinutes }),
        },
      });
    } finally {
      if (prevElectron) require.cache[electronPath] = prevElectron;
      else delete require.cache[electronPath];
      if (prevIpcProcess) require.cache[ipcProcessPath] = prevIpcProcess;
      else delete require.cache[ipcProcessPath];
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'soterios-spike-test-'));
    const tmpExe = path.join(tmpDir, 'updater.exe');
    fs.writeFileSync(tmpExe, 'stub');
    try {
      const qRes = await handlers.get('process:spikes:query')({}, { windowMinutes: 30 });
      assert.deepEqual(qRes, { ok: true, windowMinutes: 30 });

      await assert.rejects(
        () => handlers.get('process:spikes:query')({}, { windowMinutes: 999 }),
        /Invalid spike window/i
      );

      const exists = await handlers.get('process:spikes:checkExecutable')({}, tmpExe);
      assert.equal(exists.ok, true);
      assert.equal(exists.exists, true);

      const rawTraversalPath = `${tmpDir}\\..\\${path.basename(tmpDir)}\\updater.exe`;
      const traversalCheck = await handlers.get('process:spikes:checkExecutable')({}, rawTraversalPath);
      assert.deepEqual(traversalCheck, { ok: false, exists: false, reason: 'missing' });

      fs.unlinkSync(tmpExe);
      const gone = await handlers.get('process:spikes:checkExecutable')({}, tmpExe);
      assert.deepEqual(gone, { ok: false, exists: false, reason: 'missing' });

      const dirCheck = await handlers.get('process:spikes:checkExecutable')({}, tmpDir);
      assert.deepEqual(dirCheck, { ok: false, exists: false, reason: 'missing' });

      const relCheck = await handlers.get('process:spikes:checkExecutable')({}, 'relative.exe');
      assert.deepEqual(relCheck, { ok: false, exists: false, reason: 'missing' });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('Processes UI Spikes tab lifecycle and vanished binary UX', () => {
  it('clears timers/listeners on view switch and destroy, and blocks vanished scan with localized message', async () => {
    const source = fs.readFileSync(path.join(__dirname, '../src/ui/js/pages/processes.js'), 'utf8');
    const alerts = [];
    const invokes = [];
    const listeners = new Map();
    const doc = {
      hidden: false,
      addEventListener: (ev, fn) => listeners.set(ev, fn),
      removeEventListener: (ev, fn) => { if (listeners.get(ev) === fn) listeners.delete(ev); },
      querySelectorAll: () => [],
    };
    const sandbox = {
      window: {
        Pages: {},
        I18n: { t: (k, v) => v ? `${k}:${JSON.stringify(v)}` : k },
        escapeHtml: (s) => String(s),
        api: { invoke: async (ch, ...args) => { invokes.push([ch, ...args]); return {}; } },
        soterios: {
          process: {
            stopSubscription: async () => {},
            getSpikes: async () => ({ coverage: { sampleCount: 0, coverageMs: 0, requestedWindowMs: 3600000 }, spikes: [], recentLifecycle: [], diskHealth: { available: false, disks: [] } }),
            checkSpikeExecutable: async () => ({ ok: false, exists: false, reason: 'missing' }),
          },
        },
        confirm: () => { throw new Error('confirm must not run for vanished binary'); },
        AppRouter: { navigate: () => { throw new Error('navigate must not run for vanished binary'); } },
      },
      document: doc,
      alert: (msg) => alerts.push(msg),
      setTimeout,
      clearTimeout,
      requestAnimationFrame: () => 0,
      console,
    };
    vm.runInNewContext(source, sandbox);
    const page = sandbox.window.Pages.processes;
    const nodeMap = new Map();
    const fakeNode = () => ({ innerHTML: '', textContent: '', hidden: false, value: '60', classList: { toggle() {} }, addEventListener() {} });
    page._container = {
      querySelector: (sel) => {
        if (!nodeMap.has(sel)) nodeMap.set(sel, fakeNode());
        return nodeMap.get(sel);
      },
      querySelectorAll: () => [],
    };
    page._spikesVisHandler = () => {};
    doc.addEventListener('visibilitychange', page._spikesVisHandler);

    page._setView('spikes');
    assert.ok(page._spikesTimer, 'spikes refresh timer should start in spikes view');
    await new Promise((r) => setTimeout(r, 10));

    page._setView('live');
    assert.equal(page._spikesTimer, null, 'switching away from spikes must clear refresh timer');

    page._setView('spikes');
    assert.ok(page._spikesTimer);
    page.destroy();
    assert.equal(page._spikesTimer, null, 'destroy must clear spikes refresh timer');
    assert.equal(listeners.size, 0, 'destroy must remove visibilitychange listener');

    // Vanished executable check alerts localized key and never calls scan:custom.
    await page._handleSpikeAction({
      target: {
        closest: () => ({
          disabled: false,
          dataset: { spikeAction: 'scan', path: 'C:\\Temp\\gone-updater.exe' },
        }),
      },
    });
    assert.equal(alerts.length, 1);
    assert.ok(alerts[0].startsWith('processes.spikesScanMissing:'));
    assert.equal(invokes.filter(([ch]) => ch === 'scan:custom').length, 0);
  });
});
