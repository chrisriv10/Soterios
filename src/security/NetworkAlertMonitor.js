'use strict';

const { classifyProcessAttribution } = require('../main/spikeForensics');
const defaultPerformanceModes = require('../main/performanceModes');
const defaultLogger = require('../utils/logger');

const COALESCE_SETTING_KEY = 'networkAlerts.coalesceWindowMs';
const SNOOZE_SETTING_KEY = 'networkAlerts.snooze.v1';
const MIN_COALESCE_MINUTES = 1;
const MAX_COALESCE_MINUTES = 60;
const DEFAULT_MAX_COALESCED = 500;
const MAX_IGNORED_ENTRIES = 500;
const MAX_IGNORED_KEY_LENGTH = 512;
const MAX_TIMEOUT_MS = 2_147_483_647;

/**
 * Polls outbound network connections and alerts when a remote IP matches
 * the BlocklistService. Coalesces repeats within a configurable rolling window,
 * attaches lazy process attribution, respects Privacy Mode, and supports
 * auto-expiring Focus/Gaming Snooze integrated with performanceModes.
 */
class NetworkAlertMonitor {
  /**
   * @param {object} options
   * @param {import('./NetworkMonitor')} options.networkMonitor
   * @param {import('./BlocklistService').BlocklistService} options.blocklistService
   * @param {import('./ProcessInspector')} [options.processInspector]
   * @param {object} [options.processService]
   * @param {import('../core/database')} [options.db]
   * @param {(title: string, body: string, level?: string) => void} [options.notify]
   * @param {() => boolean} [options.isPrivacyMode]
   * @param {() => number} [options.now]
   * @param {object} [options.logger]
   * @param {object} [options.performanceModes]
   * @param {(snooze: object) => void} [options.onSnoozeChange]
   * @param {number} [options.pollMs]
   * @param {number} [options.cooldownMs]
   * @param {number} [options.maxCoalescedEntries]
   */
  constructor(options = {}) {
    this.networkMonitor = options.networkMonitor;
    this.blocklistService = options.blocklistService;
    this.processInspector = options.processInspector || null;
    this.processService = options.processService || this.processInspector || null;
    this.db = options.db || null;
    this.notify = options.notify || (() => {});
    this._isPrivacyModeFn = typeof options.isPrivacyMode === 'function' ? options.isPrivacyMode : () => false;
    this._now = typeof options.now === 'function' ? options.now : () => Date.now();
    this.logger = options.logger || defaultLogger;
    this.performanceModes = options.performanceModes || defaultPerformanceModes;
    this.onSnoozeChange = typeof options.onSnoozeChange === 'function' ? options.onSnoozeChange : () => {};
    this.pollMs = options.pollMs || 15_000;
    this.maxCoalescedEntries = Math.max(10, Number(options.maxCoalescedEntries) || DEFAULT_MAX_COALESCED);

    const persistedWindow = this._readSetting(COALESCE_SETTING_KEY, null);
    if (options.cooldownMs !== undefined) {
      this.cooldownMs = Number(options.cooldownMs);
    } else if (Number.isFinite(Number(persistedWindow)) && Number(persistedWindow) >= MIN_COALESCE_MINUTES * 60_000) {
      this.cooldownMs = Math.min(MAX_COALESCE_MINUTES * 60_000, Math.round(Number(persistedWindow)));
    } else {
      this.cooldownMs = 5 * 60_000;
    }

    this._timer = null;
    this._snoozeTimer = null;
    this._running = false;
    this._lastAlerted = new Map();
    this._coalesced = new Map();
    this._coalescedTotal = 0;
    this._suppressedBySnooze = 0;
    this._ignored = new Set();
    this._lastHits = [];
    this._snooze = this._loadPersistedSnooze();
    // O(1) lifecycle generation: invalidated on every real stop/start so an
    // in-flight lifecycle poll can never write alerts, notify, or mutate
    // state after its generation ended. Never exposed outside the class.
    this._lifecycleGeneration = 0;
  }

  _readSetting(key, fallback) {
    if (!this.db || typeof this.db.getSetting !== 'function') return fallback;
    try {
      return this.db.getSetting(key, fallback);
    } catch (_) {
      return fallback;
    }
  }

  _writeSetting(key, value) {
    if (!this.db || typeof this.db.setSetting !== 'function') return;
    try {
      this.db.setSetting(key, value);
    } catch (err) {
      this.logger.warn('Failed to persist network alert setting', { key, error: err && err.message });
    }
  }

  _isPrivacyMode() {
    try {
      return Boolean(this._isPrivacyModeFn());
    } catch (_) {
      return false;
    }
  }

  _loadPersistedSnooze() {
    const raw = this._readSetting(SNOOZE_SETTING_KEY, null);
    if (!raw || typeof raw !== 'object') return null;
    const until = Number(raw.until);
    if (!Number.isFinite(until) || until <= this._now()) {
      const expiredPrevMode = typeof raw.previousPowerMode === 'string' && raw.previousPowerMode
        ? raw.previousPowerMode
        : null;
      this._writeSetting(SNOOZE_SETTING_KEY, null);
      if (expiredPrevMode) {
        void this._restorePowerMode(expiredPrevMode);
      }
      return null;
    }
    return {
      until,
      durationMinutes: Number(raw.durationMinutes) || 60,
      startedAt: Number(raw.startedAt) || this._now(),
      reason: typeof raw.reason === 'string' ? raw.reason : 'focus',
      previousPowerMode: typeof raw.previousPowerMode === 'string' ? raw.previousPowerMode : null,
      suppressedCount: Math.max(0, Number(raw.suppressedCount) || 0)
    };
  }

  _clearSnoozeTimer() {
    if (this._snoozeTimer) {
      clearTimeout(this._snoozeTimer);
      this._snoozeTimer = null;
    }
  }

  _scheduleSnoozeExpiry() {
    this._clearSnoozeTimer();
    if (!this._snooze) return;
    const remaining = this._snooze.until - this._now();
    if (remaining <= 0) {
      this._expireSnooze();
      return;
    }
    this._snoozeTimer = setTimeout(() => {
      this._expireSnooze();
    }, Math.min(remaining, MAX_TIMEOUT_MS));
    if (typeof this._snoozeTimer.unref === 'function') this._snoozeTimer.unref();
  }

  async _restorePowerMode(previousPowerMode) {
    if (!previousPowerMode || !this.performanceModes || typeof this.performanceModes.setMode !== 'function') {
      return false;
    }
    try {
      const res = await this.performanceModes.setMode(previousPowerMode);
      return Boolean(res && res.ok);
    } catch (err) {
      this.logger.warn('Failed to restore previous power plan after snooze', {
        previousPowerMode,
        error: err && err.message
      });
      return false;
    }
  }

  _expireSnooze() {
    if (!this._snooze) return;
    const prevMode = this._snooze.previousPowerMode;
    this._clearSnoozeTimer();
    this._snooze = null;
    this._writeSetting(SNOOZE_SETTING_KEY, null);
    if (prevMode) {
      void this._restorePowerMode(prevMode);
    }
    try { this.onSnoozeChange(this.getSnoozeStatus()); } catch (_) {}
  }

  _activeSnooze(now = this._now()) {
    if (!this._snooze) return null;
    if (now >= this._snooze.until) {
      this._expireSnooze();
      return null;
    }
    return this._snooze;
  }

  getSnoozeStatus(now = this._now()) {
    const active = this._activeSnooze(now);
    if (!active) return { active: false };
    return {
      active: true,
      until: active.until,
      untilIso: new Date(active.until).toISOString(),
      startedAt: active.startedAt,
      durationMinutes: active.durationMinutes,
      reason: active.reason,
      previousPowerMode: active.previousPowerMode || null,
      suppressedCount: active.suppressedCount || 0,
      remainingMs: Math.max(0, active.until - now)
    };
  }

  async startSnooze({ minutes = 60, reason = 'focus', switchToGaming = false } = {}) {
    const expiry = this.performanceModes.computeSnoozeExpiry(minutes, this._now());
    let previousPowerMode = null;
    let powerModeSwitched = false;

    // Strictly opt-in: never touch the Windows power plan unless explicitly requested.
    if (switchToGaming === true && this.performanceModes
      && typeof this.performanceModes.getActiveMode === 'function'
      && typeof this.performanceModes.setMode === 'function') {
      try {
        const current = await this.performanceModes.getActiveMode();
        if (current && current.ok && current.modeId && current.modeId !== 'gaming') {
          const applied = await this.performanceModes.setMode('gaming');
          if (applied && applied.ok) {
            previousPowerMode = current.modeId;
            powerModeSwitched = true;
          }
        }
      } catch (err) {
        this.logger.warn('Optional gaming power mode switch failed during snooze', {
          error: err && err.message
        });
      }
    }

    const existingActive = this._activeSnooze(this._now());
    this._snooze = {
      until: expiry.until,
      durationMinutes: expiry.durationMinutes,
      startedAt: expiry.startedAt,
      reason: reason === 'gaming' ? 'gaming' : 'focus',
      previousPowerMode: previousPowerMode || (existingActive && existingActive.previousPowerMode) || null,
      suppressedCount: existingActive ? (Number(existingActive.suppressedCount) || 0) : 0
    };
    this._writeSetting(SNOOZE_SETTING_KEY, this._snooze);
    this._scheduleSnoozeExpiry();
    const status = this.getSnoozeStatus();
    try { this.onSnoozeChange(status); } catch (_) {}
    return { ...status, powerModeSwitched };
  }

  async clearSnooze({ restorePowerMode = true } = {}) {
    const previous = this._snooze;
    this._clearSnoozeTimer();
    this._snooze = null;
    this._writeSetting(SNOOZE_SETTING_KEY, null);
    let powerModeRestored = false;
    let restoredMode = null;
    if (restorePowerMode && previous && previous.previousPowerMode) {
      powerModeRestored = await this._restorePowerMode(previous.previousPowerMode);
      if (powerModeRestored) restoredMode = previous.previousPowerMode;
    }
    const status = this.getSnoozeStatus();
    try { this.onSnoozeChange(status); } catch (_) {}
    return { ...status, powerModeRestored, restoredMode };
  }

  setCoalesceWindowMinutes(minutes) {
    const mins = Number(minutes);
    if (!Number.isInteger(mins) || mins < MIN_COALESCE_MINUTES || mins > MAX_COALESCE_MINUTES) {
      throw new Error(`Coalescing window must be between ${MIN_COALESCE_MINUTES} and ${MAX_COALESCE_MINUTES} minutes.`);
    }
    this.cooldownMs = mins * 60_000;
    this._writeSetting(COALESCE_SETTING_KEY, this.cooldownMs);
    return { ok: true, coalesceWindowMs: this.cooldownMs, coalesceWindowMinutes: mins };
  }

  _pruneCoalesced(now) {
    if (this._coalesced.size <= this.maxCoalescedEntries) return;
    const expiryCutoff = now - Math.max(this.cooldownMs, 60_000);
    for (const [k, entry] of this._coalesced) {
      if (entry.alertSentAt < expiryCutoff) {
        this._coalesced.delete(k);
        this._lastAlerted.delete(k);
      }
      if (this._coalesced.size <= this.maxCoalescedEntries) return;
    }
    while (this._coalesced.size > this.maxCoalescedEntries) {
      const oldestKey = this._coalesced.keys().next().value;
      if (oldestKey === undefined) break;
      this._coalesced.delete(oldestKey);
      this._lastAlerted.delete(oldestKey);
    }
  }

  async _resolveProcessMap() {
    const map = new Map();
    if (!this.processService || typeof this.processService.getProcesses !== 'function') {
      return map;
    }
    try {
      const list = await this.processService.getProcesses();
      if (Array.isArray(list)) {
        for (const proc of list) {
          const pid = Number(proc && (proc.pid ?? proc.Pid ?? proc.PID));
          if (Number.isInteger(pid) && pid > 0) map.set(pid, proc);
        }
      }
    } catch (err) {
      this.logger.debug('Process metadata lookup skipped for network alert', { error: err && err.message });
    }
    return map;
  }

  _buildAttribution(proc) {
    if (!proc || typeof proc !== 'object') {
      return {
        tier: 'unknown-or-risky',
        category: 'unknown',
        signatureState: 'unknown',
        riskScore: 0,
        riskLevel: 'no-concerns',
        publisher: null,
        exePath: null,
        processName: null
      };
    }
    const exePath = proc.path || proc.exePath || proc.ExecutablePath || proc.executablePath || null;
    const signatureObj = proc.signature && typeof proc.signature === 'object' ? proc.signature : {};
    const publisher = proc.publisher || signatureObj.publisher || null;
    const signatureStatus = signatureObj.status || proc.signatureStatus || 'unknown';
    const riskObj = proc.risk && typeof proc.risk === 'object' ? proc.risk : {};
    const classified = classifyProcessAttribution({
      name: proc.name || proc.processName || '',
      exePath: typeof exePath === 'string' ? exePath : '',
      publisher: typeof publisher === 'string' ? publisher : '',
      signatureStatus,
      riskScore: riskObj.score ?? proc.riskScore ?? 0,
      riskLevel: riskObj.severity || proc.riskLevel || 'no-concerns',
      riskReasons: Array.isArray(proc.suspiciousReasons) ? proc.suspiciousReasons : []
    });
    return {
      ...classified,
      publisher: publisher || null,
      exePath: typeof exePath === 'string' ? exePath : null,
      processName: proc.name || proc.processName || null
    };
  }

  getStatus() {
    const now = this._now();
    return {
      running: this._running,
      ignored: this._ignored.size,
      coalesceWindowMs: this.cooldownMs,
      coalesceWindowMinutes: Math.max(1, Math.round(this.cooldownMs / 60_000)),
      coalescedTotal: this._coalescedTotal,
      suppressedBySnooze: this._suppressedBySnooze,
      privacyMode: this._isPrivacyMode(),
      snooze: this.getSnoozeStatus(now),
      recentHits: this._lastHits.slice(0, 20)
    };
  }

  start() {
    if (this._running) return this.getStatus();
    this._running = true;
    // A real lifecycle transition: invalidate every in-flight poll from the
    // previous generation. Idempotent restarts return above and never
    // manufacture a new generation. Exactly one interval still exists.
    this._lifecycleGeneration += 1;
    const generation = this._lifecycleGeneration;
    if (this._snooze) this._scheduleSnoozeExpiry();
    this._timer = setInterval(() => {
      this.poll(generation).catch(() => {});
    }, this.pollMs);
    if (typeof this._timer.unref === 'function') this._timer.unref();
    this.poll(generation).catch(() => {});
    return this.getStatus();
  }

  stop() {
    this._running = false;
    // Invalidate the current lifecycle before clearing: every in-flight
    // poll captured the old generation and must discard its outcome.
    this._lifecycleGeneration += 1;
    if (this._timer) clearInterval(this._timer);
    this._timer = null;
    this._clearSnoozeTimer();
    return this.getStatus();
  }

  ignore(key) {
    if (typeof key !== 'string') return { success: false, error: 'Invalid ignore key.' };
    const trimmed = key.trim();
    if (!trimmed || trimmed.length > MAX_IGNORED_KEY_LENGTH) {
      return { success: false, error: 'Invalid ignore key.' };
    }
    this._ignored.delete(trimmed);
    this._ignored.add(trimmed);
    while (this._ignored.size > MAX_IGNORED_ENTRIES) {
      const oldest = this._ignored.values().next().value;
      if (oldest === undefined) break;
      this._ignored.delete(oldest);
    }
    return { success: true, ignored: this._ignored.size };
  }

  async kill(pid) {
    const n = Number(pid);
    if (!Number.isInteger(n) || n <= 0) return { success: false, error: 'Invalid PID' };
    if (!this.processInspector || typeof this.processInspector.killProcess !== 'function') {
      return { success: false, error: 'Process kill is unavailable.' };
    }
    return this.processInspector.killProcess(n);
  }

  _key(conn) {
    return `${conn.OwningProcess || 0}|${conn.RemoteAddress || ''}|${conn.RemotePort || ''}`;
  }

  // Direct/manual poll() calls pass no generation and keep today's
  // behavior. Lifecycle-scheduled polls (timer + start's immediate poll)
  // carry their start generation and are discarded after stop/restart.
  async poll(lifecycleGeneration = null) {
    if (!this.networkMonitor || !this.blocklistService) return [];
    if (this._isPrivacyMode()) return [];
    let connections = [];
    try {
      connections = await this.networkMonitor.getConnections();
    } catch (_) {
      return [];
    }
    // Old lifecycle (stop, or stop/start since this poll began): return
    // without DB writes, notifications, or _lastAlerted/_lastHits mutation.
    if (lifecycleGeneration !== null &&
        (!this._running || this._lifecycleGeneration !== lifecycleGeneration)) {
      return [];
    }
    if (this._isPrivacyMode()) return [];

    const hits = [];
    const now = this._now();
    const nowIso = new Date(now).toISOString();
    const snooze = this._activeSnooze(now);
    let processMap = null;
    let snoozeDirty = false;

    for (const conn of connections) {
      const remote = conn && conn.RemoteAddress;
      if (!remote || remote === '0.0.0.0' || remote === '::' || remote === '127.0.0.1' || remote === '::1') {
        continue;
      }
      if (!this.blocklistService.isListed(remote)) continue;
      const key = this._key(conn);
      if (this._ignored.has(key) || this._ignored.has(String(remote))) continue;

      const last = this._lastAlerted.get(key) || 0;
      if (now - last < this.cooldownMs) {
        const existing = this._coalesced.get(key);
        if (existing) {
          existing.count += 1;
          existing.lastSeen = nowIso;
          if (conn.State) existing.state = conn.State;
          this._coalescedTotal += 1;
          const idx = this._lastHits.findIndex((h) => h.key === key);
          if (idx !== -1) {
            this._lastHits[idx] = {
              ...this._lastHits[idx],
              count: existing.count,
              lastSeen: nowIso,
              state: existing.state
            };
          }
        }
        continue;
      }

      if (processMap === null) {
        processMap = await this._resolveProcessMap();
        if (lifecycleGeneration !== null &&
            (!this._running || this._lifecycleGeneration !== lifecycleGeneration)) {
          return [];
        }
        if (this._isPrivacyMode()) return [];
      }

      const pid = conn.OwningProcess || null;
      const proc = pid ? processMap.get(Number(pid)) : null;
      const attribution = this._buildAttribution(proc);

      this._lastAlerted.set(key, now);
      const hit = {
        key,
        pid,
        remoteAddress: remote,
        remotePort: conn.RemotePort || null,
        state: conn.State || null,
        at: nowIso,
        firstSeen: nowIso,
        lastSeen: nowIso,
        count: 1,
        suppressed: Boolean(snooze),
        processName: attribution.processName,
        exePath: attribution.exePath,
        attribution
      };

      this._coalesced.delete(key);
      this._coalesced.set(key, { ...hit, alertSentAt: now });
      this._pruneCoalesced(now);

      hits.push(hit);
      const msg = `Suspicious connection to ${remote}` +
        (hit.remotePort ? `:${hit.remotePort}` : '') +
        (hit.pid ? ` (PID ${hit.pid})` : '');
      if (snooze) {
        snooze.suppressedCount = (snooze.suppressedCount || 0) + 1;
        this._suppressedBySnooze += 1;
        snoozeDirty = true;
        if (this.db) this.db.addAlert('danger', `${msg} (alerts snoozed)`);
      } else {
        if (this.db) this.db.addAlert('danger', msg);
        this.notify(
          'Suspicious network connection',
          `${msg}. Open Network Monitor to kill the process or ignore this alert.`,
          'danger'
        );
      }
    }

    if (snoozeDirty && this._snooze) {
      this._writeSetting(SNOOZE_SETTING_KEY, this._snooze);
    }

    if (hits.length) {
      const hitKeys = new Set(hits.map((h) => h.key));
      const remaining = this._lastHits.filter((h) => !hitKeys.has(h.key));
      this._lastHits = [...hits, ...remaining].slice(0, 50);
    }
    return hits;
  }
}

module.exports = NetworkAlertMonitor;
module.exports.COALESCE_SETTING_KEY = COALESCE_SETTING_KEY;
module.exports.SNOOZE_SETTING_KEY = SNOOZE_SETTING_KEY;
