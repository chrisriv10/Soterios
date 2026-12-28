'use strict';

const crypto = require('crypto');
const { findEntry, isProtectedFamily } = require('../scripts/safeScripts/windowsDebloatCatalog');
const defaultWindowsDebloat = require('../scripts/safeScripts/windowsDebloat');
const defaultListStartupItems = require('../scripts/safeScripts/listStartupItems');
const defaultLogger = require('../utils/logger');

const DRIFT_BASELINE_KEY = 'tools.driftBaseline.v1';
const DRIFT_LAST_SCAN_KEY = 'tools.driftLastScan.v1';
const DRIFT_CHECKPOINT_KIND = 'drift-checkpoint';
const MAX_BASELINE_ITEMS = 500;

function startupIdentityKey(item = {}) {
  const source = String(item.source || '').trim().toLowerCase();
  const location = String(item.location || '').trim().toLowerCase();
  const name = String(item.valueName || item.name || item.friendlyName || '').trim().toLowerCase();
  return `${source}|${location}|${name}`;
}

function hashText(value) {
  return crypto.createHash('sha256').update(String(value || '')).digest('hex');
}

function normalizeDebloatBaselineEntry(raw) {
  const id = typeof raw === 'string' ? raw.trim() : String(raw?.catalogId || raw?.id || '').trim();
  if (!id) return null;
  const entry = findEntry(id);
  if (!entry || entry.recommendation === 'protected' || isProtectedFamily(entry.id)) {
    return null;
  }
  return {
    catalogId: entry.id,
    name: entry.name || entry.id,
    packageFamilyName: entry.id,
  };
}

function normalizeStartupBaselineEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const source = String(raw.source || '').trim();
  const location = String(raw.location || '').trim();
  const name = String(raw.valueName || raw.name || '').trim();
  if (!source || !location || !name) return null;
  return {
    id: String(raw.id || hashText(startupIdentityKey(raw))),
    source,
    location,
    name,
    valueName: String(raw.valueName || raw.name || name),
    scope: String(raw.scope || ''),
    friendlyName: String(raw.friendlyName || raw.name || name),
    command: String(raw.command || ''),
    registryType: raw.registryType ? String(raw.registryType) : 'String',
  };
}

function computeDrift(baseline, currentAppxPackages = [], currentStartupItems = [], disabledStartupMap = {}) {
  const baseDebloat = Array.isArray(baseline?.debloat) ? baseline.debloat : [];
  const baseStartup = Array.isArray(baseline?.startup) ? baseline.startup : [];

  const reintroducedAppx = [];
  const reenabledStartup = [];
  const skipped = [];

  // Index live AppX packages by lowercase packageFamilyName and track duplicates.
  const appxCounts = new Map();
  const appxByFamily = new Map();
  for (const pkg of Array.isArray(currentAppxPackages) ? currentAppxPackages : []) {
    const family = String(pkg?.packageFamilyName || '').trim().toLowerCase();
    if (!family) continue;
    appxCounts.set(family, (appxCounts.get(family) || 0) + 1);
    if (!appxByFamily.has(family)) appxByFamily.set(family, pkg);
  }

  for (const entry of baseDebloat) {
    const family = String(entry.packageFamilyName || entry.catalogId || '').trim().toLowerCase();
    if (!family) continue;
    const count = appxCounts.get(family) || 0;
    if (count === 0) continue;
    if (count > 1) {
      skipped.push({
        kind: 'appx',
        id: entry.catalogId,
        name: entry.name || entry.catalogId,
        reason: 'Multiple installed packages share this family; manual review required.',
      });
      continue;
    }
    const live = appxByFamily.get(family);
    if (!live.canRemove) {
      skipped.push({
        kind: 'appx',
        id: entry.catalogId,
        name: live.name || entry.name || entry.catalogId,
        reason: live.reason || 'Package is currently protected or cannot be removed.',
      });
      continue;
    }
    reintroducedAppx.push({
      catalogId: entry.catalogId,
      name: live.name || entry.name || entry.catalogId,
      packageFamilyName: live.packageFamilyName,
      packageFullName: live.packageFullName,
      version: live.version || '',
      publisher: live.publisher || '',
      recommendation: live.recommendation || 'optional',
    });
  }

  // Index currently disabled startup items (by identity key AND by id).
  const disabledIds = new Set();
  const disabledKeys = new Set();
  if (disabledStartupMap && typeof disabledStartupMap === 'object') {
    for (const [id, item] of Object.entries(disabledStartupMap)) {
      disabledIds.add(String(id));
      if (item && typeof item === 'object') disabledKeys.add(startupIdentityKey(item));
    }
  }

  const liveStartupByKey = new Map();
  const liveStartupById = new Map();
  for (const item of Array.isArray(currentStartupItems) ? currentStartupItems : []) {
    if (!item || typeof item !== 'object' || item.enabled === false) continue;
    liveStartupByKey.set(startupIdentityKey(item), item);
    if (item.id != null) liveStartupById.set(String(item.id), item);
  }

  for (const entry of baseStartup) {
    const key = startupIdentityKey(entry);
    if (disabledIds.has(String(entry.id)) || disabledKeys.has(key)) continue;
    const live = liveStartupById.get(String(entry.id)) || liveStartupByKey.get(key);
    if (!live) continue;
    if (live.safetyGuidance?.tier === 'protected' || live.safetyGuidance?.canDisable === false) {
      skipped.push({
        kind: 'startup',
        id: entry.id,
        name: live.friendlyName || live.name || entry.friendlyName,
        reason: 'Entry is classified as protected and cannot be auto-disabled.',
      });
      continue;
    }
    reenabledStartup.push({
      id: String(live.id || entry.id),
      baselineId: entry.id,
      name: live.name || entry.name,
      valueName: live.valueName || entry.valueName,
      friendlyName: live.friendlyName || live.name || entry.friendlyName,
      source: live.source || entry.source,
      location: live.location || entry.location,
      scope: live.scope || entry.scope,
      command: live.command || entry.command,
      registryType: live.registryType || entry.registryType,
      publisher: live.publisher || '',
      signature: live.signature || 'Unknown',
      risk: live.risk || 'medium',
    });
  }

  return {
    reintroducedAppx,
    reenabledStartup,
    skipped,
    total: reintroducedAppx.length + reenabledStartup.length,
  };
}

class PostUpdateDriftDetector {
  constructor({
    db,
    maintenanceSafetyVault = null,
    systemRestoreManager = null,
    toggleStartup = null,
    restoreVaultConfigItem = null,
    runWindowsDebloat = defaultWindowsDebloat,
    runListStartupItems = defaultListStartupItems,
    isPrivacyMode = () => false,
    logger = defaultLogger,
    now = () => new Date().toISOString(),
  } = {}) {
    this.db = db;
    this.vault = maintenanceSafetyVault;
    this.systemRestoreManager = systemRestoreManager;
    this.toggleStartup = toggleStartup;
    this.restoreVaultConfigItem = restoreVaultConfigItem;
    this.runWindowsDebloat = runWindowsDebloat;
    this.runListStartupItems = runListStartupItems;
    this.isPrivacyMode = typeof isPrivacyMode === 'function' ? isPrivacyMode : () => false;
    this.logger = logger || defaultLogger;
    this.now = now;
  }

  _privacyOn() {
    try {
      return Boolean(this.isPrivacyMode());
    } catch (_) {
      return false;
    }
  }

  getBaseline() {
    const raw = this.db?.getSetting?.(DRIFT_BASELINE_KEY, null);
    if (!raw || typeof raw !== 'object') return null;
    return {
      version: 1,
      savedAt: raw.savedAt || null,
      debloat: Array.isArray(raw.debloat) ? raw.debloat : [],
      startup: Array.isArray(raw.startup) ? raw.startup : [],
    };
  }

  getLatestCheckpoint() {
    if (!this.vault || typeof this.vault.listDisabledItems !== 'function') return null;
    const rows = this.vault.listDisabledItems(DRIFT_CHECKPOINT_KIND);
    if (!rows.length) return null;
    rows.sort((a, b) => Date.parse(b.createdAt || 0) - Date.parse(a.createdAt || 0));
    const latest = rows[0];
    return {
      id: latest.id,
      createdAt: latest.createdAt,
      displayName: latest.metadata?.displayName || 'Post-update drift re-apply',
      startupCount: Array.isArray(latest.metadata?.startupVaultIds) ? latest.metadata.startupVaultIds.length : 0,
      untrackedStartupCount: Array.isArray(latest.metadata?.untrackedDisabledStartup) ? latest.metadata.untrackedDisabledStartup.length : 0,
      appxCount: Array.isArray(latest.metadata?.removedAppx) ? latest.metadata.removedAppx.length : 0,
      hasRestorePoint: Boolean(latest.metadata?.restorePoint),
      removedAppx: Array.isArray(latest.metadata?.removedAppx) ? latest.metadata.removedAppx : [],
    };
  }

  getStatus() {
    const baseline = this.getBaseline();
    const lastScan = this.db?.getSetting?.(DRIFT_LAST_SCAN_KEY, null) || null;
    return {
      baselineExists: Boolean(baseline),
      baseline,
      lastScan,
      latestCheckpoint: this.getLatestCheckpoint(),
      privacyMode: this._privacyOn(),
      externalLookupsUsed: false,
    };
  }

  saveBaseline({ debloatIds = null, appendDebloatIds = null, includeDisabledStartup = true } = {}) {
    const existing = this.getBaseline() || { version: 1, savedAt: null, debloat: [], startup: [] };
    const debloatMap = new Map(existing.debloat.map((entry) => [entry.catalogId.toLowerCase(), entry]));

    const rejected = [];
    if (Array.isArray(debloatIds)) {
      debloatMap.clear();
      for (const rawId of debloatIds.slice(0, MAX_BASELINE_ITEMS)) {
        const entry = normalizeDebloatBaselineEntry(rawId);
        if (entry) debloatMap.set(entry.catalogId.toLowerCase(), entry);
        else rejected.push(String(rawId || ''));
      }
    } else if (Array.isArray(appendDebloatIds)) {
      for (const rawId of appendDebloatIds.slice(0, MAX_BASELINE_ITEMS)) {
        const entry = normalizeDebloatBaselineEntry(rawId);
        if (entry) debloatMap.set(entry.catalogId.toLowerCase(), entry);
        else rejected.push(String(rawId || ''));
      }
    }

    const startupMap = new Map(existing.startup.map((entry) => [startupIdentityKey(entry), entry]));
    if (includeDisabledStartup) {
      const disabledMap = this.db?.getSetting?.('tools.disabledStartupItems.v1', {}) || {};
      for (const item of Object.values(disabledMap)) {
        const entry = normalizeStartupBaselineEntry(item);
        if (entry) startupMap.set(startupIdentityKey(entry), entry);
      }
    }

    const next = {
      version: 1,
      savedAt: this.now(),
      debloat: [...debloatMap.values()].slice(0, MAX_BASELINE_ITEMS),
      startup: [...startupMap.values()].slice(0, MAX_BASELINE_ITEMS),
    };
    this.db.setSetting(DRIFT_BASELINE_KEY, next);
    return {
      ok: true,
      baseline: next,
      rejected,
    };
  }

  clearBaseline() {
    this.db.setSetting(DRIFT_BASELINE_KEY, null);
    this.db.setSetting(DRIFT_LAST_SCAN_KEY, null);
    return { ok: true };
  }

  async _collectLive() {
    let appxPackages = [];
    let startupItems = [];
    const warnings = [];
    let appxSupported = true;

    try {
      const debloatRes = await this.runWindowsDebloat({ mode: 'analyze' });
      if (debloatRes && debloatRes.supported === false) {
        appxSupported = false;
      } else {
        appxPackages = Array.isArray(debloatRes?.packages) ? debloatRes.packages : [];
      }
    } catch (err) {
      warnings.push(`AppX inventory unavailable: ${err?.message || String(err)}`);
    }

    try {
      const startupRes = await this.runListStartupItems();
      startupItems = Array.isArray(startupRes?.items) ? startupRes.items : [];
    } catch (err) {
      warnings.push(`Startup inventory unavailable: ${err?.message || String(err)}`);
    }

    const disabledStartupMap = this.db?.getSetting?.('tools.disabledStartupItems.v1', {}) || {};
    return { appxPackages, startupItems, disabledStartupMap, appxSupported, warnings };
  }

  async scan({ source = 'manual' } = {}) {
    if (source !== 'manual' && this._privacyOn()) {
      return {
        ok: true,
        skipped: true,
        reason: 'privacy_mode',
        baselineExists: Boolean(this.getBaseline()),
        privacyMode: true,
        diff: { reintroducedAppx: [], reenabledStartup: [], skipped: [], total: 0 },
      };
    }

    const baseline = this.getBaseline();
    const scannedAt = this.now();
    if (!baseline) {
      const empty = {
        ok: true,
        baselineExists: false,
        scannedAt,
        source,
        privacyMode: this._privacyOn(),
        warnings: [],
        diff: { reintroducedAppx: [], reenabledStartup: [], skipped: [], total: 0 },
      };
      this.db.setSetting(DRIFT_LAST_SCAN_KEY, empty);
      return empty;
    }

    const live = await this._collectLive();
    const diff = computeDrift(baseline, live.appxPackages, live.startupItems, live.disabledStartupMap);
    const result = {
      ok: true,
      baselineExists: true,
      scannedAt,
      source,
      appxSupported: live.appxSupported,
      privacyMode: this._privacyOn(),
      warnings: live.warnings,
      diff,
    };
    this.db.setSetting(DRIFT_LAST_SCAN_KEY, result);
    return result;
  }

  async reapply({
    confirmed = false,
    selectedAppxIds = [],
    selectedStartupIds = [],
    createRestorePoint = true,
    allowWithoutRestorePoint = false,
  } = {}) {
    if (confirmed !== true) {
      return { ok: false, code: 'confirmation_required', error: 'Explicit confirmation is required before re-applying baseline choices.' };
    }

    const baseline = this.getBaseline();
    if (!baseline) {
      return { ok: false, code: 'no_baseline', error: 'Save a drift baseline before re-applying.' };
    }

    const wantedAppx = new Set(
      (Array.isArray(selectedAppxIds) ? selectedAppxIds : []).map((id) => String(id || '').trim().toLowerCase()).filter(Boolean)
    );
    const wantedStartup = new Set(
      (Array.isArray(selectedStartupIds) ? selectedStartupIds : []).map((id) => String(id || '').trim()).filter(Boolean)
    );
    if (!wantedAppx.size && !wantedStartup.size) {
      return { ok: false, code: 'empty_selection', error: 'Select at least one drifted item to re-apply.' };
    }

    // Revalidate live state immediately before any OS mutation.
    const live = await this._collectLive();
    const diff = computeDrift(baseline, live.appxPackages, live.startupItems, live.disabledStartupMap);

    const appxTargets = diff.reintroducedAppx.filter((pkg) => wantedAppx.has(pkg.catalogId.toLowerCase()));
    const startupTargets = diff.reenabledStartup.filter((item) => (
      wantedStartup.has(String(item.id)) || wantedStartup.has(String(item.baselineId))
    ));

    if (!appxTargets.length && !startupTargets.length) {
      return { ok: false, code: 'nothing_to_reapply', error: 'Selected items are no longer drifted. Refresh and try again.' };
    }

    // System Restore checkpoint gate when removing AppX packages.
    let restorePoint = null;
    if (appxTargets.length && createRestorePoint !== false) {
      if (!this.systemRestoreManager || typeof this.systemRestoreManager.createRestorePoint !== 'function') {
        if (!allowWithoutRestorePoint) {
          return {
            ok: false,
            code: 'restore_point_failed',
            error: 'System Restore is unavailable on this system.',
            preview: { appxTargets, startupTargets },
          };
        }
      } else {
        let rpRes;
        try {
          rpRes = await this.systemRestoreManager.createRestorePoint('Soterios Drift Re-apply');
        } catch (err) {
          rpRes = { ok: false, message: err?.message || String(err) };
        }
        if (rpRes && rpRes.ok) {
          restorePoint = rpRes.point || { createdAt: this.now(), description: 'Soterios Drift Re-apply' };
        } else if (!allowWithoutRestorePoint) {
          return {
            ok: false,
            code: 'restore_point_failed',
            error: (rpRes && rpRes.message) || 'Windows did not create a system restore point.',
            preview: { appxTargets, startupTargets },
          };
        }
      }
    }

    const disabledStartup = [];
    const startupVaultIds = [];
    const untrackedDisabledStartup = [];
    const failed = [];

    for (const item of startupTargets) {
      if (typeof this.toggleStartup !== 'function') {
        failed.push({ kind: 'startup', id: item.id, name: item.friendlyName, error: 'Startup toggle controller unavailable.' });
        continue;
      }
      const res = await this.toggleStartup(item, false);
      if (res && res.ok) {
        disabledStartup.push({ id: item.id, name: item.friendlyName, vaultId: res.vaultId || null });
        if (res.vaultId) {
          startupVaultIds.push(res.vaultId);
        } else {
          untrackedDisabledStartup.push({ id: item.id, name: item.friendlyName });
          this.logger.warn('Startup item disabled without Vault rollback ID during drift re-apply', {
            id: item.id,
            name: item.friendlyName,
          });
        }
      } else {
        failed.push({
          kind: 'startup',
          id: item.id,
          name: item.friendlyName,
          code: res?.code || 'failed',
          error: res?.error || 'Could not disable startup item.',
        });
      }
    }

    let removedAppx = [];
    if (appxTargets.length) {
      const preview = {};
      for (const pkg of appxTargets) preview[pkg.catalogId] = pkg.packageFullName;
      try {
        const debloatRes = await this.runWindowsDebloat({
          mode: 'remove',
          confirmed: true,
          selections: appxTargets.map((pkg) => pkg.catalogId),
          preview,
        });
        removedAppx = Array.isArray(debloatRes?.removed) ? debloatRes.removed : [];
        for (const item of Array.isArray(debloatRes?.failed) ? debloatRes.failed : []) {
          failed.push({ kind: 'appx', id: item.id, name: item.name || item.id, error: item.error || 'Removal failed.' });
        }
        for (const item of Array.isArray(debloatRes?.skipped) ? debloatRes.skipped : []) {
          failed.push({ kind: 'appx', id: item.id, name: item.id, error: item.reason || 'Skipped during revalidation.' });
        }
      } catch (err) {
        for (const pkg of appxTargets) {
          failed.push({ kind: 'appx', id: pkg.catalogId, name: pkg.name, error: err?.message || String(err) });
        }
      }
    }

    let checkpoint = null;
    if ((startupVaultIds.length || untrackedDisabledStartup.length || removedAppx.length) && this.vault && typeof this.vault.recordDisabledItem === 'function') {
      const appliedAt = this.now();
      checkpoint = this.vault.recordDisabledItem({
        kind: DRIFT_CHECKPOINT_KIND,
        targetKey: `drift:${appliedAt}`,
        displayName: `Post-update drift re-apply (${removedAppx.length} AppX, ${startupVaultIds.length} startup)`,
        operation: 'Drift re-apply checkpoint',
        backup: {
          previousBaseline: baseline,
          restorePoint,
          startupVaultIds,
          untrackedDisabledStartup,
          removedAppx,
          appliedAt,
        },
        metadata: {
          startupVaultIds,
          untrackedDisabledStartup,
          removedAppx,
          restorePoint,
          appliedAt,
        },
      });
    }

    // Refresh drift snapshot after mutation so UI reflects live state cleanly.
    let afterScan = null;
    try {
      afterScan = await this.scan({ source: 'manual' });
    } catch (_) {}

    return {
      ok: true,
      checkpointId: checkpoint ? checkpoint.id : null,
      restorePoint,
      removedAppx,
      disabledStartup,
      untrackedDisabledStartup,
      failed,
      manualAppXNote: removedAppx.length > 0,
      afterScan,
    };
  }

  async rollbackCheckpoint(vaultItem, payload) {
    const backup = payload?.backup || {};
    const startupVaultIds = Array.isArray(backup.startupVaultIds) ? backup.startupVaultIds : [];
    const removedAppx = Array.isArray(backup.removedAppx) ? backup.removedAppx : [];
    const restoredStartup = [];
    const errors = [];

    for (const childId of startupVaultIds) {
      if (!this.vault) break;
      try {
        const res = await this.vault.restore(childId);
        restoredStartup.push({ id: childId, restoredPath: res?.restoredPath || '' });
      } catch (err) {
        // Child item may already have been restored individually from Startup/Vault.
        const msg = err?.message || String(err);
        if (!/not available to restore/i.test(msg)) {
          errors.push({ id: childId, error: msg });
        }
      }
    }

    if (errors.length && !restoredStartup.length && startupVaultIds.length) {
      throw new Error(`Could not restore startup entries: ${errors.map((e) => e.error).join('; ')}`);
    }

    this.logger.info('Drift checkpoint rolled back', {
      checkpointId: vaultItem?.id || null,
      restoredStartup: restoredStartup.length,
      removedAppx: removedAppx.length,
      errors: errors.length,
    });

    return {
      restoredPath: vaultItem?.originalPath || 'drift-checkpoint',
      extraMeta: {
        restoredStartupCount: restoredStartup.length,
        manualAppXNote: removedAppx.length > 0,
      },
      restoredStartup,
      removedAppx,
      errors,
      manualAppXNote: removedAppx.length > 0,
    };
  }
}

module.exports = {
  DRIFT_BASELINE_KEY,
  DRIFT_LAST_SCAN_KEY,
  DRIFT_CHECKPOINT_KIND,
  PostUpdateDriftDetector,
  computeDrift,
  normalizeDebloatBaselineEntry,
  normalizeStartupBaselineEntry,
  startupIdentityKey,
};
