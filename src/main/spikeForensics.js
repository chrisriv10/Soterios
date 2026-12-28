'use strict';

const {
  isMicrosoftPublisher,
  isWindowsSystemPath,
} = require('../scripts/safeScripts/disableSafetyGuidance');
const defaultLogger = require('../utils/logger');

const BUCKET_MS = 10_000;
const WINDOW_MS = 60 * 60 * 1000;
const MAX_BUCKETS = 360;
const TOP_PROCESSES_PER_BUCKET = 8;
const MAX_SPIKE_WINDOWS = 25;
const MAX_CULPRITS_PER_WINDOW = 5;
const BACKGROUND_INTERVAL_MS = 15_000;
const THERMAL_BASELINE_MS = 60_000;
const THERMAL_SPIKE_COOLDOWN_MS = 10_000;
const DISK_HEALTH_REFRESH_MS = 10 * 60 * 1000;
const ALLOWED_WINDOWS_MIN = new Set([15, 30, 60]);

const CPU_SPIKE_MIN_PCT = 25;
const CPU_SPIKE_ABS_PCT = 65;
const CPU_SPIKE_DELTA_PCT = 25;
const DISK_MB = 1024 * 1024;
const DISK_SPIKE_MIN_BPS = 10 * DISK_MB;
const DISK_SPIKE_ABS_BPS = 50 * DISK_MB;
const DISK_SPIKE_DELTA_BPS = 15 * DISK_MB;
const THERMAL_SPIKE_MIN_C = 60;
const THERMAL_SPIKE_ABS_C = 85;
const THERMAL_SPIKE_DELTA_C = 12;

const WINDOWS_MAINTENANCE_NAMES = new Map([
  ['msmpeng.exe', 'defender'],
  ['nissrv.exe', 'defender'],
  ['mpcmdrun.exe', 'defender'],
  ['securityhealthservice.exe', 'defender'],
  ['tiworker.exe', 'windows-update'],
  ['trustedinstaller.exe', 'windows-update'],
  ['wuauclt.exe', 'windows-update'],
  ['usoclient.exe', 'windows-update'],
  ['mousocoreworker.exe', 'windows-update'],
  ['dismhost.exe', 'windows-update'],
  ['searchindexer.exe', 'search-indexing'],
  ['searchprotocolhost.exe', 'search-indexing'],
  ['searchfilterhost.exe', 'search-indexing'],
  ['defrag.exe', 'maintenance'],
  ['compattelrunner.exe', 'maintenance'],
  ['cleanmgr.exe', 'maintenance'],
  ['mscorsvw.exe', 'maintenance'],
  ['ngen.exe', 'maintenance'],
  ['system', 'os-kernel'],
  ['memory compression', 'os-kernel'],
  ['svchost.exe', 'windows-service'],
  ['taskhostw.exe', 'scheduled-task'],
  ['runtimebroker.exe', 'windows-service'],
  ['explorer.exe', 'windows-shell'],
  ['dwm.exe', 'windows-shell'],
]);

const WINDOWS_SERVICE_TOOLS = new Set([
  'msmpeng.exe', 'nissrv.exe', 'securityhealthservice.exe', 'tiworker.exe',
  'trustedinstaller.exe', 'searchindexer.exe', 'searchprotocolhost.exe',
  'searchfilterhost.exe', 'svchost.exe', 'wuauclt.exe',
]);

const WINDOWS_TASK_TOOLS = new Set([
  'compattelrunner.exe', 'defrag.exe', 'usoclient.exe', 'mousocoreworker.exe',
  'dismhost.exe', 'mscorsvw.exe', 'ngen.exe', 'taskhostw.exe', 'mpcmdrun.exe',
]);

const THIRD_PARTY_UTILITY_CATALOG = new Map([
  // Launchers
  ['steam.exe', { category: 'launcher', tool: 'list-startup-items' }],
  ['steamwebhelper.exe', { category: 'launcher', tool: 'list-startup-items' }],
  ['steamservice.exe', { category: 'launcher', tool: 'windows-services-report' }],
  ['epicgameslauncher.exe', { category: 'launcher', tool: 'list-startup-items' }],
  ['battle.net.exe', { category: 'launcher', tool: 'list-startup-items' }],
  ['riotclientservices.exe', { category: 'launcher', tool: 'list-startup-items' }],
  ['gog galaxy.exe', { category: 'launcher', tool: 'list-startup-items' }],
  ['galaxyclient.exe', { category: 'launcher', tool: 'list-startup-items' }],
  ['eadesktop.exe', { category: 'launcher', tool: 'list-startup-items' }],
  ['ubisoftconnect.exe', { category: 'launcher', tool: 'list-startup-items' }],
  ['discord.exe', { category: 'launcher', tool: 'list-startup-items' }],
  // Updaters & cloud sync
  ['googleupdate.exe', { category: 'updater', tool: 'scheduled-tasks-report' }],
  ['microsoftedgeupdate.exe', { category: 'updater', tool: 'scheduled-tasks-report' }],
  ['adobearm.exe', { category: 'updater', tool: 'scheduled-tasks-report' }],
  ['adobeupdateservice.exe', { category: 'updater', tool: 'windows-services-report' }],
  ['creative cloud.exe', { category: 'updater', tool: 'list-startup-items' }],
  ['ccxprocess.exe', { category: 'updater', tool: 'list-startup-items' }],
  ['onedrive.exe', { category: 'sync', tool: 'list-startup-items' }],
  ['dropbox.exe', { category: 'sync', tool: 'list-startup-items' }],
  ['googledrivefs.exe', { category: 'sync', tool: 'list-startup-items' }],
  ['firefox.exe', { category: 'updater', tool: 'list-startup-items' }],
  // OEM / RGB / driver companions
  ['nvcontainer.exe', { category: 'oem', tool: 'windows-services-report' }],
  ['nvidia share.exe', { category: 'oem', tool: 'list-startup-items' }],
  ['nvdisplay.container.exe', { category: 'oem', tool: 'windows-services-report' }],
  ['radeonsoftware.exe', { category: 'oem', tool: 'list-startup-items' }],
  ['amdrsserv.exe', { category: 'oem', tool: 'windows-services-report' }],
  ['igfxem.exe', { category: 'oem', tool: 'list-startup-items' }],
  ['lghub.exe', { category: 'rgb', tool: 'list-startup-items' }],
  ['lghub_agent.exe', { category: 'rgb', tool: 'list-startup-items' }],
  ['lghub_updater.exe', { category: 'updater', tool: 'windows-services-report' }],
  ['icue.exe', { category: 'rgb', tool: 'list-startup-items' }],
  ['razercentral.exe', { category: 'rgb', tool: 'list-startup-items' }],
  ['razersynapse3.exe', { category: 'rgb', tool: 'list-startup-items' }],
  ['armourycrate.exe', { category: 'rgb', tool: 'list-startup-items' }],
  ['armourycrate.service.exe', { category: 'rgb', tool: 'windows-services-report' }],
  ['lightingservice.exe', { category: 'rgb', tool: 'windows-services-report' }],
  ['msi.centralserver.exe', { category: 'oem', tool: 'windows-services-report' }],
  ['dell.techhub.exe', { category: 'oem', tool: 'windows-services-report' }],
  ['hpcommrecovery.exe', { category: 'oem', tool: 'windows-services-report' }],
  ['lenovovantageservice.exe', { category: 'oem', tool: 'windows-services-report' }],
]);

function finiteNonNeg(value) {
  if (value == null || typeof value === 'boolean') return null;
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? num : null;
}

function validTempC(value) {
  if (value == null || typeof value === 'boolean') return null;
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : null;
}

function median(values) {
  const sorted = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function normalizeSignatureState(rawStatus) {
  const text = String(rawStatus || '').trim().toLowerCase();
  if (!text || text === 'unknown' || text === 'unavailable') return 'unknown';
  if (text === 'valid' || text === 'signed' || text === 'trusted') return 'verified';
  if (text.includes('notsigned') || text.includes('unsigned') || text.includes('invalid') || text.includes('mismatch') || text.includes('revoked')) {
    return 'unsigned';
  }
  return 'unknown';
}

function isTrustedWindowsLocation(exePath) {
  if (!exePath || typeof exePath !== 'string') return false;
  if (isWindowsSystemPath(exePath)) return true;
  const lower = exePath.trim().toLowerCase().replace(/\//g, '\\');
  return (
    lower.startsWith('c:\\programdata\\microsoft\\windows defender\\platform\\') ||
    lower.startsWith('c:\\program files\\windows defender\\') ||
    lower.startsWith('c:\\program files (x86)\\windows defender\\') ||
    lower.startsWith('c:\\windows\\servicing\\') ||
    lower.startsWith('c:\\windows\\winsxs\\') ||
    lower === 'c:\\windows\\explorer.exe'
  );
}

function processKeyString(proc) {
  const pid = Number(proc?.key?.pid ?? proc?.pid ?? -1);
  const startedAt = proc?.key?.startedAt ?? proc?.startedAt ?? '';
  return `${pid}@${startedAt == null ? '' : String(startedAt)}`;
}

function isAbsoluteWindowsPath(value) {
  return typeof value === 'string' && /^[A-Za-z]:[\\/]/.test(value.trim());
}

function classifyProcessAttribution(proc = {}) {
  const name = String(proc.name || '').trim();
  const lower = name.toLowerCase();
  const exePath = typeof proc.exePath === 'string' ? proc.exePath : (typeof proc.path === 'string' ? proc.path : '');
  const publisher = typeof proc.publisher === 'string' ? proc.publisher : '';
  const signatureState = normalizeSignatureState(proc.signatureStatus);
  const riskScore = Number(proc.riskScore) || 0;
  const riskLevel = String(proc.riskLevel || 'no-concerns');
  const riskReasons = Array.isArray(proc.riskReasons) ? proc.riskReasons.slice(0, 3) : [];

  const isFlagged = (
    riskLevel === 'high-concern' ||
    riskLevel === 'review-recommended' ||
    riskScore >= 35 ||
    signatureState === 'unsigned'
  );

  if (isFlagged) {
    return {
      tier: 'unknown-or-risky',
      category: riskLevel === 'high-concern' ? 'risky' : (signatureState === 'unsigned' ? 'unsigned' : 'review'),
      signatureState,
      riskScore,
      riskLevel,
      riskReasons,
      recommendedTool: null,
    };
  }

  const microsoftPub = isMicrosoftPublisher(publisher);
  const windowsPath = isTrustedWindowsLocation(exePath);
  const maintenanceCategory = WINDOWS_MAINTENANCE_NAMES.get(lower);

  if ((maintenanceCategory && (microsoftPub || windowsPath || lower === 'system' || lower === 'memory compression')) || (microsoftPub && windowsPath)) {
    let recommendedTool = null;
    if (WINDOWS_SERVICE_TOOLS.has(lower)) recommendedTool = 'windows-services-report';
    else if (WINDOWS_TASK_TOOLS.has(lower)) recommendedTool = 'scheduled-tasks-report';
    return {
      tier: 'windows-maintenance',
      category: maintenanceCategory || 'windows-component',
      signatureState,
      riskScore,
      riskLevel,
      riskReasons,
      recommendedTool,
    };
  }

  const thirdParty = THIRD_PARTY_UTILITY_CATALOG.get(lower);
  if (thirdParty) {
    return {
      tier: 'third-party-utility',
      category: thirdParty.category,
      signatureState,
      riskScore,
      riskLevel,
      riskReasons,
      recommendedTool: thirdParty.tool,
    };
  }

  // Fallback for updater/installer/helper style third-party names stays conservative (unknown-or-risky).
  return {
    tier: 'unknown-or-risky',
    category: 'unknown',
    signatureState,
    riskScore,
    riskLevel,
    riskReasons,
    recommendedTool: null,
  };
}

function contributionScore(entry) {
  const cpu = Number.isFinite(entry.cpuPeak) ? entry.cpuPeak : 0;
  const diskMb = Number.isFinite(entry.diskIoPeak) ? entry.diskIoPeak / DISK_MB : 0;
  return cpu + diskMb * 1.5;
}

function isSpikeBucket(bucket, baselines) {
  const cpuSpike = bucket.cpuPeak != null &&
    bucket.cpuPeak >= CPU_SPIKE_MIN_PCT &&
    (bucket.cpuPeak >= CPU_SPIKE_ABS_PCT || (baselines.cpu != null && bucket.cpuPeak - baselines.cpu >= CPU_SPIKE_DELTA_PCT));

  const diskSpike = bucket.diskIoPeak != null &&
    bucket.diskIoPeak >= DISK_SPIKE_MIN_BPS &&
    (bucket.diskIoPeak >= DISK_SPIKE_ABS_BPS || (baselines.disk != null && bucket.diskIoPeak - baselines.disk >= DISK_SPIKE_DELTA_BPS));

  const thermalSpike = bucket.thermalCpuC != null &&
    (bucket.thermalCpuC >= THERMAL_SPIKE_ABS_C ||
      (baselines.thermal != null && bucket.thermalCpuC >= THERMAL_SPIKE_MIN_C && bucket.thermalCpuC - baselines.thermal >= THERMAL_SPIKE_DELTA_C));

  const triggers = [];
  if (cpuSpike) triggers.push('cpu');
  if (diskSpike) triggers.push('disk');
  if (thermalSpike) triggers.push('thermal');
  return triggers;
}

function pickPrimaryMetric(windowStats, triggers) {
  if (triggers.length === 1) return triggers[0];
  let best = triggers[0] || 'cpu';
  let bestRatio = -1;
  if (triggers.includes('cpu')) {
    const ratio = (windowStats.cpuPeak ?? 0) / CPU_SPIKE_ABS_PCT;
    if (ratio > bestRatio) { bestRatio = ratio; best = 'cpu'; }
  }
  if (triggers.includes('disk')) {
    const ratio = (windowStats.diskIoPeak ?? 0) / DISK_SPIKE_ABS_BPS;
    if (ratio > bestRatio) { bestRatio = ratio; best = 'disk'; }
  }
  if (triggers.includes('thermal')) {
    const ratio = (windowStats.thermalPeakCpuC ?? 0) / THERMAL_SPIKE_ABS_C;
    if (ratio > bestRatio) { bestRatio = ratio; best = 'thermal'; }
  }
  return best;
}

function summarizeCulprits(buckets, triggers) {
  const merged = new Map();
  for (const bucket of buckets) {
    for (const proc of bucket.processes) {
      const existing = merged.get(proc.key) || {
        key: proc.key,
        pid: proc.pid,
        startedAt: proc.startedAt,
        name: proc.name,
        exePath: proc.exePath || null,
        publisher: proc.publisher || null,
        signatureStatus: proc.signatureStatus || null,
        riskScore: proc.riskScore || 0,
        riskLevel: proc.riskLevel || 'no-concerns',
        riskReasons: proc.riskReasons || [],
        cpuPeak: null,
        cpuSum: 0,
        cpuSamples: 0,
        diskReadPeak: null,
        diskWritePeak: null,
        diskIoPeak: null,
        memoryBytesPeak: null,
      };
      if (!existing.exePath && proc.exePath) existing.exePath = proc.exePath;
      if (!existing.publisher && proc.publisher) existing.publisher = proc.publisher;
      if ((!existing.signatureStatus || existing.signatureStatus === 'unknown') && proc.signatureStatus) {
        existing.signatureStatus = proc.signatureStatus;
      }
      if ((proc.riskScore || 0) >= existing.riskScore) {
        existing.riskScore = proc.riskScore || 0;
        existing.riskLevel = proc.riskLevel || existing.riskLevel;
        if (proc.riskReasons?.length) existing.riskReasons = proc.riskReasons;
      }
      if (proc.cpuPeak != null) {
        existing.cpuPeak = existing.cpuPeak == null ? proc.cpuPeak : Math.max(existing.cpuPeak, proc.cpuPeak);
      }
      existing.cpuSum += proc.cpuSum || 0;
      existing.cpuSamples += proc.cpuSamples || 0;
      if (proc.diskReadPeak != null) {
        existing.diskReadPeak = existing.diskReadPeak == null ? proc.diskReadPeak : Math.max(existing.diskReadPeak, proc.diskReadPeak);
      }
      if (proc.diskWritePeak != null) {
        existing.diskWritePeak = existing.diskWritePeak == null ? proc.diskWritePeak : Math.max(existing.diskWritePeak, proc.diskWritePeak);
      }
      if (proc.diskIoPeak != null) {
        existing.diskIoPeak = existing.diskIoPeak == null ? proc.diskIoPeak : Math.max(existing.diskIoPeak, proc.diskIoPeak);
      }
      if (proc.memoryBytesPeak != null) {
        existing.memoryBytesPeak = existing.memoryBytesPeak == null ? proc.memoryBytesPeak : Math.max(existing.memoryBytesPeak, proc.memoryBytesPeak);
      }
      merged.set(proc.key, existing);
    }
  }

  const diskFocused = triggers.includes('disk') && !triggers.includes('cpu');
  const scoreFor = (entry) => {
    const cpu = Number.isFinite(entry.cpuPeak) ? entry.cpuPeak : 0;
    const diskMb = Number.isFinite(entry.diskIoPeak) ? entry.diskIoPeak / DISK_MB : 0;
    return diskFocused ? (diskMb * 4 + cpu * 0.5) : (cpu * 1.5 + diskMb);
  };

  return [...merged.values()]
    .filter((entry) => (entry.cpuPeak != null && entry.cpuPeak > 0) || (entry.diskIoPeak != null && entry.diskIoPeak > 0))
    .sort((a, b) => scoreFor(b) - scoreFor(a))
    .slice(0, MAX_CULPRITS_PER_WINDOW)
    .map((entry) => {
      const attribution = classifyProcessAttribution(entry);
      const hasPath = isAbsoluteWindowsPath(entry.exePath);
      return {
        key: entry.key,
        pid: entry.pid,
        startedAt: entry.startedAt,
        name: entry.name,
        exePath: hasPath ? entry.exePath : null,
        hasExecutablePath: hasPath,
        publisher: entry.publisher,
        cpuPeak: entry.cpuPeak != null ? Number(entry.cpuPeak.toFixed(1)) : null,
        cpuAvg: entry.cpuSamples > 0 ? Number((entry.cpuSum / entry.cpuSamples).toFixed(1)) : null,
        diskReadPeakBytesPerSec: entry.diskReadPeak != null ? Math.round(entry.diskReadPeak) : null,
        diskWritePeakBytesPerSec: entry.diskWritePeak != null ? Math.round(entry.diskWritePeak) : null,
        diskIoPeakBytesPerSec: entry.diskIoPeak != null ? Math.round(entry.diskIoPeak) : null,
        memoryBytesPeak: entry.memoryBytesPeak != null ? Math.round(entry.memoryBytesPeak) : null,
        attribution,
      };
    });
}

function detectSpikeWindows(buckets, requestedWindowMs, now) {
  const cutoff = now - requestedWindowMs;
  const inWindow = buckets
    .filter((bucket) => bucket.endAt >= cutoff)
    .sort((a, b) => a.startAt - b.startAt);

  if (!inWindow.length) {
    return {
      windows: [],
      baselines: { cpu: null, disk: null, thermal: null },
      inWindow,
    };
  }

  const baselines = {
    cpu: median(inWindow.map((b) => b.cpuPeak).filter((v) => v != null)),
    disk: median(inWindow.map((b) => b.diskIoPeak).filter((v) => v != null)),
    thermal: median(inWindow.map((b) => b.thermalCpuC).filter((v) => v != null)),
  };

  const groups = [];
  let current = null;

  for (const bucket of inWindow) {
    const triggers = isSpikeBucket(bucket, baselines);
    if (!triggers.length) continue;
    if (current && bucket.startAt - current.endAt <= BUCKET_MS * 2) {
      current.endAt = Math.max(current.endAt, bucket.endAt);
      current.buckets.push(bucket);
      for (const trigger of triggers) current.triggers.add(trigger);
    } else {
      current = {
        startAt: bucket.startAt,
        endAt: bucket.endAt,
        buckets: [bucket],
        triggers: new Set(triggers),
      };
      groups.push(current);
    }
  }

  const windows = groups
    .map((group) => {
      const triggers = [...group.triggers];
      const cpuValues = group.buckets.map((b) => b.cpuPeak).filter((v) => v != null);
      const readValues = group.buckets.map((b) => b.diskReadPeak).filter((v) => v != null);
      const writeValues = group.buckets.map((b) => b.diskWritePeak).filter((v) => v != null);
      const diskValues = group.buckets.map((b) => b.diskIoPeak).filter((v) => v != null);
      const cpuTemps = group.buckets.map((b) => b.thermalCpuC).filter((v) => v != null);
      const gpuTemps = group.buckets.map((b) => b.thermalGpuC).filter((v) => v != null);

      const cpuPeak = cpuValues.length ? Math.max(...cpuValues) : null;
      const diskReadPeak = readValues.length ? Math.max(...readValues) : null;
      const diskWritePeak = writeValues.length ? Math.max(...writeValues) : null;
      const diskIoPeak = diskValues.length ? Math.max(...diskValues) : null;
      const thermalPeakCpuC = cpuTemps.length ? Math.max(...cpuTemps) : null;
      const thermalPeakGpuC = gpuTemps.length ? Math.max(...gpuTemps) : null;

      return {
        id: `${group.startAt}-${group.endAt}`,
        startAt: new Date(group.startAt).toISOString(),
        endAt: new Date(group.endAt).toISOString(),
        startMs: group.startAt,
        endMs: group.endAt,
        durationMs: Math.max(BUCKET_MS, group.endAt - group.startAt),
        triggers,
        primaryMetric: pickPrimaryMetric({ cpuPeak, diskIoPeak, thermalPeakCpuC }, triggers),
        cpu: {
          peak: cpuPeak != null ? Number(cpuPeak.toFixed(1)) : null,
          baseline: baselines.cpu != null ? Number(baselines.cpu.toFixed(1)) : null,
          delta: cpuPeak != null && baselines.cpu != null ? Number((cpuPeak - baselines.cpu).toFixed(1)) : null,
        },
        disk: {
          peakBytesPerSec: diskIoPeak != null ? Math.round(diskIoPeak) : null,
          readPeakBytesPerSec: diskReadPeak != null ? Math.round(diskReadPeak) : null,
          writePeakBytesPerSec: diskWritePeak != null ? Math.round(diskWritePeak) : null,
          baselineBytesPerSec: baselines.disk != null ? Math.round(baselines.disk) : null,
          deltaBytesPerSec: diskIoPeak != null && baselines.disk != null ? Math.round(diskIoPeak - baselines.disk) : null,
        },
        thermal: {
          available: thermalPeakCpuC != null || thermalPeakGpuC != null,
          peakCpuC: thermalPeakCpuC != null ? Number(thermalPeakCpuC.toFixed(1)) : null,
          baselineCpuC: baselines.thermal != null ? Number(baselines.thermal.toFixed(1)) : null,
          deltaCpuC: thermalPeakCpuC != null && baselines.thermal != null ? Number((thermalPeakCpuC - baselines.thermal).toFixed(1)) : null,
          peakGpuC: thermalPeakGpuC != null ? Number(thermalPeakGpuC.toFixed(1)) : null,
        },
        culprits: summarizeCulprits(group.buckets, triggers),
        lifecycleEvents: [],
      };
    })
    .sort((a, b) => b.endMs - a.endMs)
    .slice(0, MAX_SPIKE_WINDOWS);

  return { windows, baselines, inWindow };
}

class SpikeForensicsRecorder {
  constructor(options = {}) {
    this._processService = options.processService || null;
    this._sampleThermal = typeof options.sampleThermal === 'function' ? options.sampleThermal : null;
    this._sampleDiskHealth = typeof options.sampleDiskHealth === 'function' ? options.sampleDiskHealth : null;
    this._isPrivacyMode = typeof options.isPrivacyMode === 'function' ? options.isPrivacyMode : () => false;
    this._hasSubscribers = typeof options.hasSubscribers === 'function'
      ? options.hasSubscribers
      : () => Number(this._processService?.subscribers?.size || 0) > 0;
    this._now = typeof options.now === 'function' ? options.now : () => Date.now();
    this._logger = options.logger || defaultLogger;
    this._backgroundIntervalMs = Number(options.backgroundIntervalMs) > 0
      ? Number(options.backgroundIntervalMs)
      : BACKGROUND_INTERVAL_MS;
    this._thermalBaselineMs = Number(options.thermalBaselineMs) > 0
      ? Number(options.thermalBaselineMs)
      : THERMAL_BASELINE_MS;
    this._thermalSpikeCooldownMs = Number(options.thermalSpikeCooldownMs) > 0
      ? Number(options.thermalSpikeCooldownMs)
      : THERMAL_SPIKE_COOLDOWN_MS;
    this._enableBackground = options.enableBackground !== false;

    this._buckets = new Map();
    this._sampleCount = 0;
    this._started = false;
    this._disposed = false;
    this._bgTimer = null;
    this._bgInFlight = false;
    this._bgFailures = 0;
    this._lastThermalAt = 0;
    this._lastThermalSnapshot = null;
    this._thermalPromise = null;
    this._lastDiskHealthAt = 0;
    this._lastDiskHealthSnapshot = null;
    this._onSnapshotBound = (snapshot) => this.recordSnapshot(snapshot);
  }

  start() {
    if (this._started || this._disposed) return;
    this._started = true;
    if (this._processService && typeof this._processService.on === 'function') {
      this._processService.on('snapshot', this._onSnapshotBound);
    }
    if (this._enableBackground && this._processService && typeof this._processService.sample === 'function') {
      this._bgTimer = setInterval(() => {
        this._runBackgroundTick().catch(() => {});
      }, this._backgroundIntervalMs);
      if (typeof this._bgTimer.unref === 'function') this._bgTimer.unref();
    }
  }

  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    if (this._bgTimer) {
      clearInterval(this._bgTimer);
      this._bgTimer = null;
    }
    if (this._processService) {
      if (typeof this._processService.off === 'function') {
        this._processService.off('snapshot', this._onSnapshotBound);
      } else if (typeof this._processService.removeListener === 'function') {
        this._processService.removeListener('snapshot', this._onSnapshotBound);
      }
    }
    this._started = false;
  }

  isBackgroundTimerActive() {
    return Boolean(this._bgTimer);
  }

  _privacyOn() {
    try {
      return Boolean(this._isPrivacyMode());
    } catch (_) {
      return false;
    }
  }

  async _runBackgroundTick() {
    if (this._disposed || this._bgInFlight) return false;
    if (this._privacyOn()) return false;
    if (this._hasSubscribers()) return false;
    if (!this._processService || typeof this._processService.sample !== 'function') return false;

    this._bgInFlight = true;
    try {
      await this._processService.sample({ skipAuxMetrics: true });
      this._bgFailures = 0;
      return true;
    } catch (error) {
      this._bgFailures += 1;
      if (this._bgFailures === 1 || this._bgFailures % 10 === 0) {
        try {
          this._logger.warn('Background spike capture failed', {
            error: error?.message || String(error),
            consecutiveFailures: this._bgFailures,
          });
        } catch (_) {}
      }
      return false;
    } finally {
      this._bgInFlight = false;
    }
  }

  _getOrCreateBucket(bucketStart) {
    let bucket = this._buckets.get(bucketStart);
    if (!bucket) {
      bucket = {
        startAt: bucketStart,
        endAt: bucketStart + BUCKET_MS,
        samples: 0,
        cpuPeak: null,
        cpuSum: 0,
        cpuSamples: 0,
        diskReadPeak: null,
        diskWritePeak: null,
        diskIoPeak: null,
        thermalCpuC: null,
        thermalGpuC: null,
        thermalSampledAt: null,
        processes: new Map(),
      };
      this._buckets.set(bucketStart, bucket);
    }
    return bucket;
  }

  _pruneBuckets(now) {
    const cutoff = now - WINDOW_MS;
    for (const [startAt] of this._buckets) {
      if (startAt + BUCKET_MS < cutoff) this._buckets.delete(startAt);
    }
    if (this._buckets.size > MAX_BUCKETS) {
      const keys = [...this._buckets.keys()].sort((a, b) => a - b);
      while (keys.length > MAX_BUCKETS) {
        this._buckets.delete(keys.shift());
      }
    }
  }

  _trimBucketProcesses(bucket) {
    if (bucket.processes.size <= TOP_PROCESSES_PER_BUCKET * 2) return;
    const sorted = [...bucket.processes.values()].sort((a, b) => contributionScore(b) - contributionScore(a));
    const keep = new Map();
    for (const entry of sorted.slice(0, TOP_PROCESSES_PER_BUCKET)) {
      keep.set(entry.key, entry);
    }
    bucket.processes = keep;
  }

  recordSnapshot(snapshot) {
    if (this._disposed || this._privacyOn()) return false;
    if (!snapshot || !Array.isArray(snapshot.processes)) return false;

    const parsed = Date.parse(snapshot.collectedAt);
    const at = Number.isFinite(parsed) ? parsed : this._now();
    const bucketStart = Math.floor(at / BUCKET_MS) * BUCKET_MS;
    const bucket = this._getOrCreateBucket(bucketStart);
    bucket.endAt = Math.max(bucket.endAt, at);
    bucket.samples += 1;
    this._sampleCount += 1;

    let procReadSum = 0;
    let procWriteSum = 0;
    let hasProcDisk = false;
    let procCpuSum = 0;
    let hasProcCpu = false;

    for (const proc of snapshot.processes) {
      const cpu = finiteNonNeg(proc.cpu);
      const diskRead = finiteNonNeg(proc.diskReadBytesPerSec);
      const diskWrite = finiteNonNeg(proc.diskWriteBytesPerSec);
      const diskIo = diskRead != null || diskWrite != null ? (diskRead || 0) + (diskWrite || 0) : null;
      const mem = finiteNonNeg(proc.workingSetBytes);

      if (cpu != null) { procCpuSum += cpu; hasProcCpu = true; }
      if (diskRead != null || diskWrite != null) {
        hasProcDisk = true;
        procReadSum += diskRead || 0;
        procWriteSum += diskWrite || 0;
      }

      if ((cpu == null || cpu <= 0) && (diskIo == null || diskIo <= 0)) continue;

      const key = processKeyString(proc);
      const existing = bucket.processes.get(key) || {
        key,
        pid: Number(proc?.key?.pid ?? proc?.pid ?? -1),
        startedAt: proc?.key?.startedAt ?? proc?.startedAt ?? null,
        name: typeof proc.name === 'string' && proc.name ? proc.name.slice(0, 128) : 'unknown',
        exePath: typeof proc.path === 'string' ? proc.path : null,
        publisher: typeof proc.publisher === 'string' && proc.publisher
          ? proc.publisher.slice(0, 128)
          : (typeof proc.signature?.publisher === 'string' && proc.signature.publisher ? proc.signature.publisher.slice(0, 128) : null),
        signatureStatus: typeof proc.signature?.status === 'string' ? proc.signature.status.slice(0, 64) : null,
        riskScore: Number(proc.risk?.score) || 0,
        riskLevel: typeof proc.risk?.severity === 'string' ? proc.risk.severity : 'no-concerns',
        riskReasons: Array.isArray(proc.risk?.evidence)
          ? proc.risk.evidence.slice(0, 3).map((item) => String(item?.title || item?.detail || '').slice(0, 140)).filter(Boolean)
          : [],
        cpuPeak: null,
        cpuSum: 0,
        cpuSamples: 0,
        diskReadPeak: null,
        diskWritePeak: null,
        diskIoPeak: null,
        memoryBytesPeak: null,
      };
      if (cpu != null) {
        existing.cpuPeak = existing.cpuPeak == null ? cpu : Math.max(existing.cpuPeak, cpu);
        existing.cpuSum += cpu;
        existing.cpuSamples += 1;
      }
      if (diskRead != null) existing.diskReadPeak = existing.diskReadPeak == null ? diskRead : Math.max(existing.diskReadPeak, diskRead);
      if (diskWrite != null) existing.diskWritePeak = existing.diskWritePeak == null ? diskWrite : Math.max(existing.diskWritePeak, diskWrite);
      if (diskIo != null) existing.diskIoPeak = existing.diskIoPeak == null ? diskIo : Math.max(existing.diskIoPeak, diskIo);
      if (mem != null) existing.memoryBytesPeak = existing.memoryBytesPeak == null ? mem : Math.max(existing.memoryBytesPeak, mem);
      if (!existing.exePath && typeof proc.path === 'string') existing.exePath = proc.path;
      if (!existing.publisher && (proc.publisher || proc.signature?.publisher)) {
        existing.publisher = String(proc.publisher || proc.signature?.publisher).slice(0, 128);
      }
      if (!existing.signatureStatus && typeof proc.signature?.status === 'string') {
        existing.signatureStatus = proc.signature.status.slice(0, 64);
      }
      if ((Number(proc.risk?.score) || 0) >= existing.riskScore) {
        existing.riskScore = Number(proc.risk?.score) || 0;
        if (typeof proc.risk?.severity === 'string') existing.riskLevel = proc.risk.severity;
      }
      bucket.processes.set(key, existing);
    }

    this._trimBucketProcesses(bucket);

    const sysCpuRaw = finiteNonNeg(snapshot.totalCpu ?? snapshot.totals?.cpuPercent);
    const sysCpu = sysCpuRaw != null ? Math.min(100, sysCpuRaw) : (hasProcCpu ? Math.min(100, procCpuSum) : null);
    if (sysCpu != null) {
      bucket.cpuPeak = bucket.cpuPeak == null ? sysCpu : Math.max(bucket.cpuPeak, sysCpu);
      bucket.cpuSum += sysCpu;
      bucket.cpuSamples += 1;
    }

    const totRead = finiteNonNeg(snapshot.totals?.diskReadBytesPerSec);
    const totWrite = finiteNonNeg(snapshot.totals?.diskWriteBytesPerSec);
    const sysTotalDisk = finiteNonNeg(snapshot.totalDiskIO);
    let readRate = totRead;
    let writeRate = totWrite;
    let ioRate = null;
    if (totRead != null || totWrite != null) {
      ioRate = (totRead || 0) + (totWrite || 0);
    } else if (sysTotalDisk != null && sysTotalDisk > 0) {
      ioRate = sysTotalDisk;
    } else if (hasProcDisk) {
      readRate = procReadSum;
      writeRate = procWriteSum;
      ioRate = procReadSum + procWriteSum;
    } else if (sysTotalDisk != null) {
      ioRate = sysTotalDisk;
    }
    if (readRate != null) bucket.diskReadPeak = bucket.diskReadPeak == null ? readRate : Math.max(bucket.diskReadPeak, readRate);
    if (writeRate != null) bucket.diskWritePeak = bucket.diskWritePeak == null ? writeRate : Math.max(bucket.diskWritePeak, writeRate);
    if (ioRate != null) bucket.diskIoPeak = bucket.diskIoPeak == null ? ioRate : Math.max(bucket.diskIoPeak, ioRate);

    this._pruneBuckets(at);

    const isElevatedBucket = (
      (bucket.cpuPeak != null && bucket.cpuPeak >= CPU_SPIKE_MIN_PCT && bucket.cpuPeak >= CPU_SPIKE_ABS_PCT) ||
      (bucket.cpuPeak != null && bucket.cpuPeak >= 45) ||
      (bucket.diskIoPeak != null && bucket.diskIoPeak >= DISK_SPIKE_MIN_BPS)
    );
    this._maybeSampleThermal(at, { isSpike: isElevatedBucket });
    return true;
  }

  _applyThermalReading(at, snapshot) {
    if (!snapshot || typeof snapshot !== 'object') return;
    this._lastThermalSnapshot = snapshot;
    this._lastThermalAt = at;

    const cpuTemp = snapshot.cpu?.available ? validTempC(snapshot.cpu.mainC) : null;
    const gpuTemps = Array.isArray(snapshot.gpus)
      ? snapshot.gpus.filter((g) => g?.available).map((g) => validTempC(g.temperatureC)).filter((v) => v != null)
      : [];
    const gpuTemp = gpuTemps.length ? Math.max(...gpuTemps) : null;
    if (cpuTemp == null && gpuTemp == null) return;

    const bucketStart = Math.floor(at / BUCKET_MS) * BUCKET_MS;
    const bucket = this._buckets.get(bucketStart);
    if (bucket) {
      if (cpuTemp != null) bucket.thermalCpuC = bucket.thermalCpuC == null ? cpuTemp : Math.max(bucket.thermalCpuC, cpuTemp);
      if (gpuTemp != null) bucket.thermalGpuC = bucket.thermalGpuC == null ? gpuTemp : Math.max(bucket.thermalGpuC, gpuTemp);
      bucket.thermalSampledAt = at;
    }
  }

  _maybeSampleThermal(at, { isSpike = false } = {}) {
    if (!this._sampleThermal || this._thermalPromise || this._disposed || this._privacyOn()) return null;
    const minInterval = isSpike ? this._thermalSpikeCooldownMs : this._thermalBaselineMs;
    if (this._lastThermalAt > 0 && at - this._lastThermalAt < minInterval) return null;

    this._lastThermalAt = at;
    this._thermalPromise = Promise.resolve()
      .then(() => this._sampleThermal())
      .then((snap) => {
        if (!this._disposed && !this._privacyOn()) this._applyThermalReading(this._now(), snap);
        return snap;
      })
      .catch(() => null)
      .finally(() => { this._thermalPromise = null; });
    return this._thermalPromise;
  }

  async _refreshDiskHealthIfNeeded(now) {
    if (!this._sampleDiskHealth || this._privacyOn()) return this._lastDiskHealthSnapshot;
    if (this._lastDiskHealthSnapshot && now - this._lastDiskHealthAt < DISK_HEALTH_REFRESH_MS) {
      return this._lastDiskHealthSnapshot;
    }
    try {
      const snap = await this._sampleDiskHealth();
      this._lastDiskHealthSnapshot = snap;
      this._lastDiskHealthAt = now;
      return snap;
    } catch (_) {
      return this._lastDiskHealthSnapshot;
    }
  }

  _serializedBuckets() {
    return [...this._buckets.values()].map((bucket) => ({
      startAt: bucket.startAt,
      endAt: bucket.endAt,
      samples: bucket.samples,
      cpuPeak: bucket.cpuPeak,
      cpuSum: bucket.cpuSum,
      cpuSamples: bucket.cpuSamples,
      diskReadPeak: bucket.diskReadPeak,
      diskWritePeak: bucket.diskWritePeak,
      diskIoPeak: bucket.diskIoPeak,
      thermalCpuC: bucket.thermalCpuC,
      thermalGpuC: bucket.thermalGpuC,
      processes: [...bucket.processes.values()]
        .sort((a, b) => contributionScore(b) - contributionScore(a))
        .slice(0, TOP_PROCESSES_PER_BUCKET),
    }));
  }

  _queryLifecycleEvents(fromMs, toMs, limit = 30) {
    const store = this._processService?.processHistory;
    if (!store || typeof store.query !== 'function') return [];
    try {
      const result = store.query({
        from: new Date(fromMs).toISOString(),
        to: new Date(toMs).toISOString(),
        limit,
        offset: 0,
      });
      const rows = Array.isArray(result?.rows) ? result.rows : [];
      return rows.map((row) => ({
        id: row.id,
        pid: row.pid,
        startedAt: row.startedAt || null,
        processName: row.processName || 'unknown',
        exeBasename: row.exeBasename || null,
        publisher: row.publisher || null,
        signatureStatus: row.signatureStatus || null,
        riskScore: Number(row.riskScore) || 0,
        riskLevel: row.riskLevel || 'no-concerns',
        firstSeen: row.firstSeen || null,
        lastSeen: row.lastSeen || null,
        exitTime: row.exitTime || null,
        attribution: classifyProcessAttribution({
          name: row.processName || row.exeBasename || '',
          exePath: '',
          publisher: row.publisher || '',
          signatureStatus: row.signatureStatus || '',
          riskScore: row.riskScore || 0,
          riskLevel: row.riskLevel || 'no-concerns',
        }),
      }));
    } catch (_) {
      return [];
    }
  }

  async query(options = {}) {
    const requestedMin = Number(options.windowMinutes);
    const windowMinutes = ALLOWED_WINDOWS_MIN.has(requestedMin) ? requestedMin : 60;
    const requestedWindowMs = windowMinutes * 60 * 1000;
    const now = this._now();
    const privacyMode = this._privacyOn();

    // Wait briefly for a stale thermal snapshot only on explicit UI query when
    // Privacy Mode is off; never wakes sensors in the background loop.
    if (!privacyMode && this._sampleThermal && (this._lastThermalAt === 0 || now - this._lastThermalAt >= this._thermalBaselineMs)) {
      const pending = this._thermalPromise || this._maybeSampleThermal(now, { isSpike: false });
      if (pending) await pending;
    }

    const diskHealthSnap = await this._refreshDiskHealthIfNeeded(now);
    const serialized = this._serializedBuckets();
    const { windows, baselines, inWindow } = detectSpikeWindows(serialized, requestedWindowMs, now);

    // Attach lifecycle events observed around each spike window.
    for (const win of windows) {
      win.lifecycleEvents = this._queryLifecycleEvents(win.startMs - BUCKET_MS, win.endMs + BUCKET_MS, 20);
      delete win.startMs;
      delete win.endMs;
    }

    const earliest = inWindow.length ? inWindow[0].startAt : null;
    const latest = inWindow.length ? inWindow[inWindow.length - 1].endAt : null;
    const coverageMs = earliest != null && latest != null ? Math.max(0, Math.min(requestedWindowMs, latest - earliest)) : 0;
    const bucketSampleCount = inWindow.reduce((sum, b) => sum + b.samples, 0);
    const hasThermalSamples = inWindow.some((b) => b.thermalCpuC != null || b.thermalGpuC != null);
    const latestThermalAvailable = Boolean(
      this._lastThermalSnapshot?.cpu?.available ||
      (Array.isArray(this._lastThermalSnapshot?.gpus) && this._lastThermalSnapshot.gpus.some((g) => g?.available))
    );

    const diskContext = diskHealthSnap && diskHealthSnap.available
      ? {
          available: true,
          sampledAt: diskHealthSnap.sampledAt || null,
          disks: (diskHealthSnap.disks || []).map((disk) => ({
            id: disk.id,
            name: disk.name,
            type: disk.type || null,
            health: disk.health || 'unknown',
            temperatureC: validTempC(disk.temperatureC),
          })),
        }
      : { available: false, sampledAt: null, disks: [] };

    const recentLifecycle = !windows.length
      ? this._queryLifecycleEvents(now - requestedWindowMs, now, 25)
      : [];

    return {
      windowMinutes,
      generatedAt: new Date(now).toISOString(),
      coverage: {
        requestedWindowMs,
        coverageMs,
        sampleCount: bucketSampleCount,
        bucketCount: inWindow.length,
        earliestAt: earliest != null ? new Date(earliest).toISOString() : null,
        latestAt: latest != null ? new Date(latest).toISOString() : null,
        telemetryActive: this._started && !this._disposed && !privacyMode,
        backgroundCaptureActive: this.isBackgroundTimerActive() && !privacyMode && !this._hasSubscribers(),
        thermalAvailable: hasThermalSamples || latestThermalAvailable,
        diskHealthAvailable: diskContext.available,
        privacyMode,
      },
      baselines: {
        cpu: baselines.cpu != null ? Number(baselines.cpu.toFixed(1)) : null,
        diskBytesPerSec: baselines.disk != null ? Math.round(baselines.disk) : null,
        thermalCpuC: baselines.thermal != null ? Number(baselines.thermal.toFixed(1)) : null,
      },
      thermal: {
        available: latestThermalAvailable,
        cpuC: this._lastThermalSnapshot?.cpu?.available ? validTempC(this._lastThermalSnapshot.cpu.mainC) : null,
        gpus: Array.isArray(this._lastThermalSnapshot?.gpus)
          ? this._lastThermalSnapshot.gpus.map((g) => ({
              name: g.name || '',
              available: Boolean(g.available),
              temperatureC: g.available ? validTempC(g.temperatureC) : null,
            }))
          : [],
        sampledAt: this._lastThermalSnapshot?.sampledAt || null,
      },
      diskHealth: diskContext,
      spikes: windows,
      recentLifecycle,
    };
  }
}

module.exports = {
  BUCKET_MS,
  WINDOW_MS,
  MAX_BUCKETS,
  TOP_PROCESSES_PER_BUCKET,
  BACKGROUND_INTERVAL_MS,
  THERMAL_BASELINE_MS,
  THERMAL_SPIKE_COOLDOWN_MS,
  DISK_HEALTH_REFRESH_MS,
  SpikeForensicsRecorder,
  classifyProcessAttribution,
  detectSpikeWindows,
  isSpikeBucket,
  isAbsoluteWindowsPath,
  normalizeSignatureState,
};
