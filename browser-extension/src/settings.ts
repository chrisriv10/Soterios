import {
  AdTrackerProtection, DISCLOSURE_VERSION, DisplaySettings, FilteringControls, HISTORY_RETENTION_DAYS, SETTINGS_VERSION,
  SettingsV2, isThemeKey
} from './contracts';
import { normalizeDisabledSites, normalizeExceptionHostname } from './adblock';
import { isLegacySuffixDomain } from './domains';

export const SETTINGS_KEY = 'settingsV2';
export const DISPLAY_KEY = 'displaySettingsV2';
export const PROVIDER_STATE_KEY = 'providerStateV2';
export const PROVIDER_SECRETS_KEY = 'providerSecretsV2';
export const HMAC_SECRET_KEY = 'reuseHmacSecretV2';

export const DEFAULT_SETTINGS: SettingsV2 = {
  version: SETTINGS_VERSION,
  onboarding: {
    disclosureVersion: DISCLOSURE_VERSION,
    confirmedAt: null,
    reuseResetNoticePending: false,
    legacyPauseNoticePending: false,
    legacyPauseMigrationDone: false
  },
  continuousAccess: false,
  credentialProtection: true,
  // Fresh installs start with ad/tracker blocking off; onboarding
  // confirmation enables it explicitly, and migrated installs keep it off
  // so upgrades never silently change site behavior.
  adTrackerProtection: { enabled: false, blockAds: true, blockTrackers: true, disabledSites: {} },
  filteringControls: { httpsOnly: false, blockedDomains: {} },
  onlineServices: {
    enabled: true,
    hibp: true,
    feed: true,
    googleSafeBrowsing: false
  },
  history: { enabled: true, retentionDays: HISTORY_RETENTION_DAYS },
  desktop: { sharingEnabled: false },
  sites: {}
};

export const DEFAULT_DISPLAY: DisplaySettings = { theme: 'system', compactPopup: false };

export interface MigrationResult {
  settings: SettingsV2;
  display: DisplaySettings;
  googleKey: string;
  deleteLocalKeys: string[];
  deleteSyncKeys: string[];
}

function cloneDefaults(): SettingsV2 {
  return JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as SettingsV2;
}

export function migrateSettings(local: Record<string, unknown>, sync: Record<string, unknown>): MigrationResult {
  const current = local[SETTINGS_KEY] as Partial<SettingsV2> | undefined;
  const settings = cloneDefaults();
  if (current?.version === SETTINGS_VERSION) {
    Object.assign(settings, current);
    settings.onboarding = { ...DEFAULT_SETTINGS.onboarding, ...(current.onboarding || {}) };
    settings.onlineServices = { ...DEFAULT_SETTINGS.onlineServices, ...(current.onlineServices || {}) };
    settings.history = { ...DEFAULT_SETTINGS.history, ...(current.history || {}), retentionDays: HISTORY_RETENTION_DAYS };
    settings.desktop = { ...DEFAULT_SETTINGS.desktop, ...(current.desktop || {}) };
    // Existing installs predate ad/tracker protection: normalize any stored
    // value but keep blocking off unless the user explicitly enabled it.
    settings.adTrackerProtection = normalizeAdTrackerProtection(current.adTrackerProtection);
    settings.filteringControls = normalizeFilteringControls(current.filteringControls);
    settings.sites = current.sites && typeof current.sites === 'object' ? { ...current.sites } : {};
    // Pauses stored under a bare newly covered suffix (e.g. 'co.kr') were
    // recorded for one unknown site under that suffix. They cannot be mapped
    // to that site, and keeping them would either never match again or, if
    // matched by suffix, pause every site under it. Clear only those entries
    // and flag a notice so the pause is not silently invalidated; every
    // other site entry and preference is preserved.
    // One-time only: migrateSettings runs on every getSettings(), so gate
    // the clearing behind a persisted flag. Without it, a bare-suffix pause
    // saved after upgrade (e.g. pausing 'gov.uk' itself) would be deleted
    // on the next read and the notice re-raised.
    if (!settings.onboarding.legacyPauseMigrationDone) {
      const legacyPauses = Object.keys(settings.sites).filter(isLegacySuffixDomain);
      for (const domain of legacyPauses) delete settings.sites[domain];
      if (legacyPauses.length) settings.onboarding.legacyPauseNoticePending = true;
      settings.onboarding.legacyPauseMigrationDone = true;
    }
  } else {
    const privacyMode = local.privacyMode ?? sync.privacyMode;
    const hibpEnabled = local.hibpEnabled ?? sync.hibpEnabled;
    const safeBrowsingEnabled = local.safeBrowsingEnabled ?? sync.safeBrowsingEnabled;
    settings.onlineServices.enabled = privacyMode !== true;
    settings.onlineServices.hibp = hibpEnabled !== false;
    settings.onlineServices.feed = true;
    settings.onlineServices.googleSafeBrowsing = safeBrowsingEnabled === true;
    settings.credentialProtection = local.enabled !== false && sync.enabled !== false;
    settings.onboarding.reuseResetNoticePending = Boolean(local.reuseMap || local.passwordHashes);
    // Fresh / pre-v2 installs have no legacy suffix pauses to clear.
    settings.onboarding.legacyPauseMigrationDone = true;
  }

  const priorDisplay = sync[DISPLAY_KEY] as Partial<DisplaySettings> | undefined;
  const legacyTheme = priorDisplay?.theme ?? sync.theme ?? local.theme;
  const display: DisplaySettings = {
    theme: isThemeKey(legacyTheme) ? legacyTheme : DEFAULT_DISPLAY.theme,
    compactPopup: priorDisplay?.compactPopup === true
  };
  const googleKey = String((local[PROVIDER_SECRETS_KEY] as { googleSafeBrowsingKey?: string } | undefined)?.googleSafeBrowsingKey
    || local.safeBrowsingApiKey || sync.safeBrowsingApiKey || '');

  return {
    settings,
    display,
    googleKey,
    deleteLocalKeys: ['reuseMap', 'passwordHashes', 'passwordHashMap', 'safeBrowsingApiKey'],
    deleteSyncKeys: ['safeBrowsingApiKey', 'privacyMode', 'hibpEnabled', 'safeBrowsingEnabled', 'enabled', 'theme']
  };
}

function stableValue(value: unknown): string {
  const normalize = (entry: unknown): unknown => {
    if (Array.isArray(entry)) return entry.map(normalize);
    if (entry && typeof entry === 'object') {
      const sorted: Record<string, unknown> = {};
      for (const key of Object.keys(entry as Record<string, unknown>).sort()) {
        const child = (entry as Record<string, unknown>)[key];
        if (child !== undefined) sorted[key] = normalize(child);
      }
      return sorted;
    }
    return entry;
  };
  return JSON.stringify(normalize(value));
}

function valuesEqual(left: unknown, right: unknown): boolean {
  return stableValue(left) === stableValue(right);
}

export async function initializeStorage(): Promise<{ settings: SettingsV2; display: DisplaySettings }> {
  if (chrome.storage.local.setAccessLevel) {
    await chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
  }
  const [local, sync] = await Promise.all([chrome.storage.local.get(null), chrome.storage.sync.get(null)]);
  const migrated = migrateSettings(local, sync);
  const localUpdates: Record<string, unknown> = {};
  const nextSecrets = { googleSafeBrowsingKey: migrated.googleKey };
  if (!Object.prototype.hasOwnProperty.call(local, SETTINGS_KEY) || !valuesEqual(local[SETTINGS_KEY], migrated.settings)) {
    localUpdates[SETTINGS_KEY] = migrated.settings;
  }
  if (!Object.prototype.hasOwnProperty.call(local, PROVIDER_SECRETS_KEY) || !valuesEqual(local[PROVIDER_SECRETS_KEY], nextSecrets)) {
    localUpdates[PROVIDER_SECRETS_KEY] = nextSecrets;
  }
  const syncUpdates: Record<string, unknown> = {};
  if (!Object.prototype.hasOwnProperty.call(sync, DISPLAY_KEY) || !valuesEqual(sync[DISPLAY_KEY], migrated.display)) {
    syncUpdates[DISPLAY_KEY] = migrated.display;
  }
  const writes: Promise<unknown>[] = [];
  if (Object.keys(localUpdates).length) writes.push(chrome.storage.local.set(localUpdates));
  if (Object.keys(syncUpdates).length) writes.push(chrome.storage.sync.set(syncUpdates));
  if (writes.length) await Promise.all(writes);
  const removals: Promise<unknown>[] = [];
  const deleteLocal = migrated.deleteLocalKeys.filter((key) => Object.prototype.hasOwnProperty.call(local, key));
  const deleteSync = migrated.deleteSyncKeys.filter((key) => Object.prototype.hasOwnProperty.call(sync, key));
  if (deleteLocal.length) removals.push(chrome.storage.local.remove(deleteLocal));
  if (deleteSync.length) removals.push(chrome.storage.sync.remove(deleteSync));
  if (removals.length) await Promise.all(removals);
  return { settings: migrated.settings, display: migrated.display };
}

export async function getSettings(): Promise<SettingsV2> {
  const stored = await chrome.storage.local.get(SETTINGS_KEY);
  return migrateSettings(stored, {}).settings;
}

export async function setSettings(settings: SettingsV2): Promise<void> {
  await chrome.storage.local.set({ [SETTINGS_KEY]: settings });
}

export async function getDisplaySettings(): Promise<DisplaySettings> {
  const stored = await chrome.storage.sync.get(DISPLAY_KEY);
  const value = stored[DISPLAY_KEY] as Partial<DisplaySettings> | undefined;
  return {
    theme: isThemeKey(value?.theme) ? value.theme : 'system',
    compactPopup: value?.compactPopup === true
  };
}

export function normalizeAdTrackerProtection(value: unknown): AdTrackerProtection {
  const fallback = cloneDefaults().adTrackerProtection;
  if (!value || typeof value !== 'object') {
    return { ...fallback, disabledSites: { ...fallback.disabledSites } };
  }
  const candidate = value as Record<string, unknown>;
  return {
    enabled: typeof candidate.enabled === 'boolean' ? candidate.enabled : fallback.enabled,
    blockAds: typeof candidate.blockAds === 'boolean' ? candidate.blockAds : fallback.blockAds,
    blockTrackers: typeof candidate.blockTrackers === 'boolean' ? candidate.blockTrackers : fallback.blockTrackers,
    disabledSites: normalizeDisabledSites(candidate.disabledSites),
  };
}

export function normalizeFilteringControls(value: unknown): FilteringControls {
  const fallback = cloneDefaults().filteringControls;
  if (!value || typeof value !== 'object') {
    return { ...fallback, blockedDomains: { ...fallback.blockedDomains } };
  }
  const candidate = value as Record<string, unknown>;
  return {
    httpsOnly: typeof candidate.httpsOnly === 'boolean' ? candidate.httpsOnly : fallback.httpsOnly,
    blockedDomains: normalizeDisabledSites(candidate.blockedDomains),
  };
}

export function onlineProtectionReady(settings: SettingsV2): boolean {
  return Boolean(settings.onboarding.confirmedAt && settings.onlineServices.enabled);
}

export function providerEnabled(settings: SettingsV2, provider: 'hibp' | 'feed' | 'googleSafeBrowsing'): boolean {
  return onlineProtectionReady(settings) && settings.onlineServices[provider];
}
