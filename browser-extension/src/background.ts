import {
  DISCLOSURE_VERSION, DisplaySettings, ProtectionEvent, ProtectionVerdict, RuntimeRequest, SettingsV2,
  ThemeKey, failure, isRuntimeRequest, isThemeKey, response
} from './contracts';
import {
  MAX_CUSTOM_BLOCKED_DOMAINS, MAX_TEMP_PAUSES, TEMP_PAUSE_DURATIONS_MS, TempPauseDuration, TempPauseMap,
  applyAdTrackerPatch, applyFilteringControlsPatch, exceptionHostnameFromUrl, getAdblockSiteState,
  getAdblockState, normalizeExceptionHostname, pruneTempPauses, reconcileAdblock,
  setCustomBlockedDomain, setSiteException
} from './adblock';
import { analyzePassword, checkAndRememberReuse, checkHibpPassword, generateCredential } from './credential';
import { registrableDomain } from './domains';
import { checkFeed, feedStatus } from './feed';
import { clearHistory, getHistory, recordFinding } from './history';
import { inspectCredentialDestination, inspectUrl } from './heuristics';
import {
  PROVIDERS, beginProviderRequest, cancelAllProviders, cancelProvider, checkGoogleUrl,
  finishProviderRequest, noteProviderContact, providerDescriptors,
  revokeProviderPermission, scheduledFeedUpdate, setGoogleKey
} from './providers';
import {
  DEFAULT_SETTINGS, DISPLAY_KEY, SETTINGS_KEY, getDisplaySettings, getSettings,
  initializeStorage, providerEnabled, setSettings
} from './settings';

const CONTENT_SCRIPT_ID = 'soterios-protection-v2';
const CONTENT_ORIGINS = ['http://*/*', 'https://*/*'];
const FEED_ALARM = 'soterios-feed-update-v2';
const RETENTION_ALARM = 'soterios-history-retention-v2';
const TEMP_PAUSE_ALARM = 'soterios-temp-pause-expiry-v2';
const TEMP_PAUSES_KEY = 'tempAdblockPausesV2';
const NATIVE_HOST = 'com.soterios.credential_safety';
const DESKTOP_NOTICE_COOLDOWN_MS = 10 * 60 * 1000;
const DESKTOP_NOTICE_COOLDOWN_KEY = 'desktopNoticeTimesV2';
const MAX_DESKTOP_NOTICE_ENTRIES = 200;
const DESKTOP_PRIVACY_MODE_KEY = 'desktopPrivacyModeV2';
const DESKTOP_PRIVACY_TTL_MS = 45 * 1000;

export interface DesktopStatus {
  state: 'connected' | 'standalone' | 'disabled' | 'permission_required';
  privacyMode: boolean;
  capabilities: string[];
}

export const CONTENT_SCRIPT_REQUEST_TYPES = new Set([
  'GET_CONTENT_STATE',
  'CHECK_SITE',
  'CHECK_FORM_DESTINATION',
  'CHECK_PASSWORD',
  'CHECK_REUSE',
  'CONTINUE_ONCE',
]);

let ready = initialize();

const TEMP_PAUSE_RETRY_MS = 60 * 1000;

let mutationQueue: Promise<void> = Promise.resolve();
let lastStaticQuotaError = false;
let lastDynamicReconcileFailed = false;

function withMutationLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = mutationQueue.then(fn, fn);
  mutationQueue = next.then(() => undefined, () => undefined);
  return next;
}

async function readRawTempPauses(): Promise<unknown> {
  const stored = await chrome.storage.session.get(TEMP_PAUSES_KEY);
  return stored[TEMP_PAUSES_KEY];
}

async function writeTempPauses(entries: TempPauseMap): Promise<void> {
  if (Object.keys(entries).length === 0) {
    await chrome.storage.session.remove(TEMP_PAUSES_KEY);
    return;
  }
  await chrome.storage.session.set({ [TEMP_PAUSES_KEY]: entries });
}

async function scheduleNextTempPauseAlarm(entries: TempPauseMap, now = Date.now(), retryAt: number | null = null): Promise<void> {
  let earliest = retryAt !== null && Number.isFinite(retryAt) ? retryAt : Infinity;
  for (const entry of Object.values(entries)) {
    if (typeof entry.expiresAt === 'number' && Number.isFinite(entry.expiresAt) && entry.expiresAt > now) {
      if (entry.expiresAt < earliest) earliest = entry.expiresAt;
    }
  }
  if (Number.isFinite(earliest)) {
    await chrome.alarms.create(TEMP_PAUSE_ALARM, { when: earliest });
  } else if (typeof chrome.alarms.clear === 'function') {
    await chrome.alarms.clear(TEMP_PAUSE_ALARM);
  }
}

function recordReconcileState(report: { staticOk: boolean; quotaError: boolean; customBlockOk: boolean; httpsOnlyOk: boolean }): void {
  if (report.quotaError) lastStaticQuotaError = true;
  else if (report.staticOk) lastStaticQuotaError = false;
  lastDynamicReconcileFailed = !(report.customBlockOk && report.httpsOnlyOk);
}

// Inner unlocked helper: must only be called while holding withMutationLock.
async function reconcileUnlocked(
  settings: SettingsV2,
  options: { alwaysScheduleAlarm?: boolean; now?: number } = {}
): Promise<{ report: Awaited<ReturnType<typeof reconcileAdblock>>; tempPauses: TempPauseMap }> {
  const now = options.now ?? Date.now();
  const raw = await readRawTempPauses();
  const pruned = pruneTempPauses(raw, now);
  if (pruned.changed) {
    await writeTempPauses(pruned.entries);
  }
  const report = await reconcileAdblock(settings, undefined, pruned.entries, now);
  recordReconcileState(report);
  if (!report.timedPausesOk) {
    await scheduleNextTempPauseAlarm(pruned.entries, now, now + TEMP_PAUSE_RETRY_MS);
  } else if (pruned.changed || options.alwaysScheduleAlarm) {
    await scheduleNextTempPauseAlarm(pruned.entries, now);
  }
  return { report, tempPauses: pruned.entries };
}

async function reconcileSerialized(
  settings: SettingsV2,
  options: { alwaysScheduleAlarm?: boolean; now?: number } = {}
): Promise<{ report: Awaited<ReturnType<typeof reconcileAdblock>>; tempPauses: TempPauseMap }> {
  return withMutationLock(() => reconcileUnlocked(settings, options));
}

function customBlocklistResponse(settings: SettingsV2) {
  const domains = settings.filteringControls?.blockedDomains || {};
  const hosts = Object.keys(domains).sort().map((hostname) => ({
    hostname,
    createdAt: typeof domains[hostname]?.createdAt === 'string' ? domains[hostname].createdAt : null,
  }));
  return { hosts, count: hosts.length, max: MAX_CUSTOM_BLOCKED_DOMAINS };
}

async function initialize(): Promise<void> {
  const { settings } = await initializeStorage();
  await chrome.alarms.create(FEED_ALARM, { periodInMinutes: 6 * 60 });
  await chrome.alarms.create(RETENTION_ALARM, { periodInMinutes: 24 * 60 });
  // Reconcile static, session, and dynamic DNR rules with stored settings.
  // Never throws: reconcileAdblock reports failures instead so startup cannot crash.
  await reconcileSerialized(settings, { alwaysScheduleAlarm: true });
  const hasSiteAccess = await chrome.permissions.contains({ origins: CONTENT_ORIGINS });
  if (settings.continuousAccess && hasSiteAccess) {
    await syncContentScriptRegistration(true);
  } else if (settings.continuousAccess && settings.onboarding.confirmedAt && !hasSiteAccess) {
    await withMutationLock(async () => {
      const fresh = await getSettings();
      if (fresh.continuousAccess && fresh.onboarding.confirmedAt) {
        fresh.continuousAccess = false;
        await setSettings(fresh);
      }
    });
    await syncContentScriptRegistration(false);
  }
}

async function syncContentScriptRegistration(enabled: boolean): Promise<void> {
  const existing = await chrome.scripting.getRegisteredContentScripts();
  const registered = existing.some((entry) => entry.id === CONTENT_SCRIPT_ID);
  if (enabled && !registered) {
    await chrome.scripting.registerContentScripts([{
      id: CONTENT_SCRIPT_ID,
      matches: CONTENT_ORIGINS,
      js: ['content.js'],
      allFrames: true,
      runAt: 'document_idle',
      persistAcrossSessions: true
    }]);
  } else if (!enabled && registered) {
    await chrome.scripting.unregisterContentScripts({ ids: [CONTENT_SCRIPT_ID] });
  }
}

function randomRequestId(prefix = 'evt'): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '')}`;
}

export function isExtensionPageSender(sender: chrome.runtime.MessageSender): boolean {
  const runtimeId = chrome.runtime.id;
  if (!runtimeId || sender.id !== runtimeId || typeof sender.url !== 'string') return false;
  const extensionOrigin = `chrome-extension://${runtimeId}`;
  const extensionPrefix = `${extensionOrigin}/`;
  try {
    const parsed = new URL(sender.url);
    // Use protocol + host (which includes any port) rather than parsed.origin
    // because non-special schemes return "null" in Node's WHATWG URL parser.
    if (parsed.protocol !== 'chrome-extension:' || parsed.host !== runtimeId || !sender.url.startsWith(extensionPrefix)) {
      return false;
    }
  } catch (_) {
    return false;
  }
  if (sender.origin !== undefined && sender.origin !== extensionOrigin) return false;
  // options.html, onboarding.html, and activity.html open in extension tabs,
  // so sender.tab is populated for them. Reject tab senders only when tab.url
  // is missing or outside this extension's exact origin.
  if (sender.tab !== undefined) {
    if (typeof sender.tab?.url !== 'string' || !sender.tab.url.startsWith(extensionPrefix)) return false;
  }
  return true;
}

function senderAllowed(sender: chrome.runtime.MessageSender): boolean {
  if (sender.id !== chrome.runtime.id) return false;
  if (!sender.url) return false;
  try {
    const url = new URL(sender.url);
    return url.protocol === 'chrome-extension:' || url.protocol === 'http:' || url.protocol === 'https:';
  } catch (_) { return false; }
}

async function activeTab(): Promise<chrome.tabs.Tab | null> {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs[0] || null;
}

async function senderUrl(sender: chrome.runtime.MessageSender): Promise<{ url: string; incognito: boolean }> {
  if (sender.tab?.url) return { url: sender.tab.url, incognito: Boolean(sender.tab.incognito) };
  const tab = await activeTab();
  return { url: tab?.url || '', incognito: Boolean(tab?.incognito) };
}

function sitePauseState(settings: SettingsV2, domain: string): 'active' | 'paused' {
  const rule = settings.sites[domain];
  if (!rule) return 'active';
  if (rule.pausedUntil === null) return 'paused';
  return Date.parse(rule.pausedUntil) > Date.now() ? 'paused' : 'active';
}

async function makeVerdict(urlValue: string, settings: SettingsV2, includeGoogle: boolean): Promise<ProtectionVerdict> {
  const now = new Date().toISOString();
  let url: URL;
  try { url = new URL(urlValue); } catch (_) {
    return { verdict: 'unknown', confidence: 'none', source: 'local', reasons: ['UNSUPPORTED_PAGE'], checkedAt: now, expiresAt: null, feedVersion: null };
  }
  const domain = registrableDomain(url.hostname);
  if (sitePauseState(settings, domain) === 'paused') {
    return { verdict: 'unknown', confidence: 'none', source: 'local', reasons: ['SITE_PAUSED'], checkedAt: now, expiresAt: settings.sites[domain]?.pausedUntil || null, feedVersion: null };
  }

  const status = await feedStatus();
  const feedMatch = await checkFeed(urlValue);
  if (feedMatch) {
    return {
      verdict: 'danger', confidence: 'high', source: 'feed',
      reasons: [feedMatch.category === 'phishing' ? 'SIGNED_FEED_PHISHING' : 'SIGNED_FEED_MALWARE'],
      checkedAt: now, expiresAt: status.expiresAt, feedVersion: feedMatch.version
    };
  }
  const heuristicFindings = inspectUrl(urlValue);
  let googleReasons: string[] = [];
  if (includeGoogle && providerEnabled(settings, 'googleSafeBrowsing') && !(await refreshDesktopPrivacyMode(settings)).privacyMode) {
    const permitted = await chrome.permissions.contains({ origins: [...PROVIDERS.googleSafeBrowsing.origins] });
    if (permitted) {
      try { googleReasons = (await checkGoogleUrl(urlValue)).map((type) => `GOOGLE_${type}`); }
      catch (_) { googleReasons = ['GOOGLE_CHECK_FAILED']; }
    }
  }
  if (googleReasons.some((reason) => reason !== 'GOOGLE_CHECK_FAILED')) {
    return { verdict: 'danger', confidence: 'high', source: 'googleSafeBrowsing', reasons: googleReasons, checkedAt: now, expiresAt: null, feedVersion: status.version };
  }
  if (heuristicFindings.length) {
    return { verdict: 'warning', confidence: 'medium', source: 'local', reasons: heuristicFindings.map(({ code }) => code), checkedAt: now, expiresAt: null, feedVersion: status.version };
  }
  if (settings.onboarding.confirmedAt && settings.onlineServices.enabled && settings.onlineServices.feed) {
    const feedProvider = (await providerDescriptors(settings)).find((provider) => provider.id === 'feed');
    if (feedProvider?.health === 'error' || feedProvider?.health === 'permission_required') {
      return { verdict: 'unknown', confidence: 'none', source: 'feed', reasons: [feedProvider.health === 'error' ? 'FEED_UPDATE_FAILED' : 'FEED_PERMISSION_REQUIRED'], checkedAt: now, expiresAt: status.expiresAt, feedVersion: status.version };
    }
  }
  if (status.stale || (settings.onlineServices.feed && !settings.onboarding.confirmedAt)) {
    return { verdict: 'unknown', confidence: 'none', source: 'feed', reasons: [status.stale ? 'FEED_STALE' : 'ONLINE_SETUP_REQUIRED'], checkedAt: now, expiresAt: status.expiresAt, feedVersion: status.version };
  }
  if (googleReasons.includes('GOOGLE_CHECK_FAILED')) {
    return { verdict: 'unknown', confidence: 'none', source: 'combined', reasons: googleReasons, checkedAt: now, expiresAt: status.expiresAt, feedVersion: status.version };
  }
  return { verdict: 'clear', confidence: 'medium', source: 'combined', reasons: [], checkedAt: now, expiresAt: status.expiresAt, feedVersion: status.version };
}

function eventFromVerdict(verdict: ProtectionVerdict, domain: string): ProtectionEvent | null {
  if (verdict.verdict !== 'warning' && verdict.verdict !== 'danger') return null;
  return {
    id: randomRequestId(), timestamp: new Date().toISOString(),
    category: verdict.verdict === 'danger' ? 'phishing' : 'site_advisory',
    severity: verdict.verdict, domain, reasonCodes: verdict.reasons, resolution: 'open'
  };
}

export function pruneDesktopNoticeTimes(
  raw: unknown,
  now = Date.now()
): { entries: Record<string, number>; changed: boolean } {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
  const sourceKeys = Object.keys(source);
  const valid: Array<[string, number]> = [];
  let changed = !raw || typeof raw !== 'object' || Array.isArray(raw);
  for (const key of sourceKeys) {
    const timestamp = source[key];
    if (typeof timestamp !== 'number' || !Number.isFinite(timestamp)
      || now - timestamp >= DESKTOP_NOTICE_COOLDOWN_MS || timestamp > now + 60_000) {
      changed = true;
      continue;
    }
    valid.push([key, timestamp]);
  }
  valid.sort((a, b) => b[1] - a[1]);
  if (valid.length > MAX_DESKTOP_NOTICE_ENTRIES) {
    changed = true;
    valid.length = MAX_DESKTOP_NOTICE_ENTRIES;
  }
  const entries: Record<string, number> = {};
  for (const [key, timestamp] of valid) entries[key] = timestamp;
  return { entries, changed };
}

let desktopNoticeQueue: Promise<void> = Promise.resolve();
const inFlightDesktopNotices = new Set<string>();
let permissionReconcileQueue: Promise<void> = Promise.resolve();
let desktopStatusInFlight: Promise<DesktopStatus> | null = null;
let desktopStatusInFlightGen = -1;
let desktopStatusGeneration = 0;

async function clearDesktopPrivacyCache(): Promise<void> {
  desktopStatusGeneration += 1;
  desktopStatusInFlight = null;
  desktopStatusInFlightGen = -1;
  await chrome.storage.session.remove(DESKTOP_PRIVACY_MODE_KEY);
}

async function sendNativeEnvelope(type: 'HELLO' | 'GET_THEME' | 'OPEN_APP'): Promise<{ ok: boolean; payload?: Record<string, unknown>; error?: { code?: string; message?: string } }> {
  const result = await chrome.runtime.sendNativeMessage(NATIVE_HOST, {
    protocol: 2, requestId: randomRequestId('native'), type, payload: {}
  }) as { ok?: boolean; payload?: Record<string, unknown>; error?: { code?: string; message?: string } } | undefined;
  return { ok: result?.ok !== false, payload: result?.payload, error: result?.error };
}

async function refreshDesktopPrivacyMode(
  settings: SettingsV2,
  options: { force?: boolean } = {}
): Promise<DesktopStatus> {
  if (!settings.desktop.sharingEnabled) {
    await clearDesktopPrivacyCache();
    return { state: 'disabled', privacyMode: false, capabilities: [] };
  }
  const permitted = await chrome.permissions.contains({ permissions: ['nativeMessaging'] });
  if (!permitted) {
    await clearDesktopPrivacyCache();
    return { state: 'permission_required', privacyMode: false, capabilities: [] };
  }
  if (!options.force) {
    const stored = await chrome.storage.session.get(DESKTOP_PRIVACY_MODE_KEY);
    const cached = stored[DESKTOP_PRIVACY_MODE_KEY] as { active?: unknown; checkedAt?: unknown; state?: unknown; capabilities?: unknown } | undefined;
    const now = Date.now();
    if (cached && typeof cached.checkedAt === 'number' && Number.isFinite(cached.checkedAt)
      && now - cached.checkedAt < DESKTOP_PRIVACY_TTL_MS && cached.checkedAt <= now + 60_000
      && (cached.state === 'connected' || cached.state === 'standalone')) {
      return {
        state: cached.state,
        privacyMode: cached.active === true,
        capabilities: Array.isArray(cached.capabilities) ? cached.capabilities.map(String) : []
      };
    }
  }
  const gen = desktopStatusGeneration;
  if (desktopStatusInFlight && desktopStatusInFlightGen === gen) return desktopStatusInFlight;
  const current = (async (): Promise<DesktopStatus> => {
    try {
      const res = await sendNativeEnvelope('HELLO');
      if (res.ok && res.payload?.desktopRunning === true) {
        const privacyMode = res.payload.privacyMode === true;
        const capabilities = Array.isArray(res.payload.capabilities) ? res.payload.capabilities.map(String) : [];
        if (desktopStatusGeneration === gen) {
          await chrome.storage.session.set({
            [DESKTOP_PRIVACY_MODE_KEY]: { active: privacyMode, state: 'connected', capabilities, checkedAt: Date.now() }
          });
        }
        return { state: 'connected', privacyMode, capabilities };
      }
    } catch (_) {}
    if (desktopStatusGeneration === gen) {
      await chrome.storage.session.set({
        [DESKTOP_PRIVACY_MODE_KEY]: { active: false, state: 'standalone', capabilities: [], checkedAt: Date.now() }
      });
    }
    return { state: 'standalone', privacyMode: false, capabilities: [] };
  })();
  const tracked = current.finally(() => {
    if (desktopStatusInFlight === tracked) {
      desktopStatusInFlight = null;
      desktopStatusInFlightGen = -1;
    }
  });
  desktopStatusInFlight = tracked;
  desktopStatusInFlightGen = gen;
  return tracked;
}

async function broadcastThemeChanged(display: DisplaySettings): Promise<void> {
  const tabs = await chrome.tabs.query({});
  await Promise.allSettled(tabs.filter((tab) => tab.id).map((tab) => (
    chrome.tabs.sendMessage(tab.id!, { protocol: 2, requestId: randomRequestId('theme'), type: 'THEME_CHANGED', payload: display })
  )));
}

function withDesktopNoticeQueue<T>(task: () => Promise<T>): Promise<T> {
  const run = desktopNoticeQueue.then(task, task);
  desktopNoticeQueue = run.then(() => undefined, () => undefined);
  return run;
}

async function notifyDesktop(event: ProtectionEvent, settings: SettingsV2): Promise<void> {
  if (!settings.desktop.sharingEnabled) return;
  const permitted = await chrome.permissions.contains({ permissions: ['nativeMessaging'] });
  if (!permitted) return;
  const key = `${event.category}|${event.severity}|${event.domain}|${[...event.reasonCodes].sort().join(',')}`;
  const shouldSend = await withDesktopNoticeQueue(async () => {
    const now = Date.now();
    const stored = await chrome.storage.session.get(DESKTOP_NOTICE_COOLDOWN_KEY);
    const { entries: noticeTimes, changed } = pruneDesktopNoticeTimes(stored[DESKTOP_NOTICE_COOLDOWN_KEY], now);
    if (changed) await chrome.storage.session.set({ [DESKTOP_NOTICE_COOLDOWN_KEY]: noticeTimes });
    if (Object.prototype.hasOwnProperty.call(noticeTimes, key)) return false;
    if (inFlightDesktopNotices.has(key)) return false;
    inFlightDesktopNotices.add(key);
    return true;
  });
  if (!shouldSend) return;
  try {
    await chrome.runtime.sendNativeMessage(NATIVE_HOST, {
      protocol: 2, requestId: randomRequestId('native'), type: 'REPORT_FINDING',
      payload: {
        category: event.category, severity: event.severity, domain: event.domain,
        ...(event.prevalenceCount ? { prevalenceCount: event.prevalenceCount } : {})
      }
    });
    await withDesktopNoticeQueue(async () => {
      const now = Date.now();
      const stored = await chrome.storage.session.get(DESKTOP_NOTICE_COOLDOWN_KEY);
      const { entries: fresh } = pruneDesktopNoticeTimes(stored[DESKTOP_NOTICE_COOLDOWN_KEY], now);
      const next = pruneDesktopNoticeTimes({ ...fresh, [key]: now }, now).entries;
      await chrome.storage.session.set({ [DESKTOP_NOTICE_COOLDOWN_KEY]: next });
    });
  } catch (_) {
    await withDesktopNoticeQueue(async () => {
      const now = Date.now();
      const stored = await chrome.storage.session.get(DESKTOP_NOTICE_COOLDOWN_KEY);
      const { entries: fresh, changed } = pruneDesktopNoticeTimes(stored[DESKTOP_NOTICE_COOLDOWN_KEY], now);
      if (changed) await chrome.storage.session.set({ [DESKTOP_NOTICE_COOLDOWN_KEY]: fresh });
    });
  } finally {
    inFlightDesktopNotices.delete(key);
  }
}

async function applySettingsPatchUnlocked(payload: unknown): Promise<SettingsV2> {
  if (!payload || typeof payload !== 'object') throw new Error('Settings payload is required.');
  const prior = await getSettings();
  const patch = payload as Record<string, unknown>;
  const next: SettingsV2 = JSON.parse(JSON.stringify(prior));
  if (typeof patch.credentialProtection === 'boolean') next.credentialProtection = patch.credentialProtection;
  if (typeof patch.continuousAccess === 'boolean') next.continuousAccess = patch.continuousAccess;
  if (patch.onlineServices && typeof patch.onlineServices === 'object') {
    for (const key of ['enabled', 'hibp', 'feed', 'googleSafeBrowsing'] as const) {
      const value = (patch.onlineServices as Record<string, unknown>)[key];
      if (typeof value === 'boolean') next.onlineServices[key] = value;
    }
  }
  if (patch.history && typeof patch.history === 'object' && typeof (patch.history as Record<string, unknown>).enabled === 'boolean') {
    next.history.enabled = (patch.history as { enabled: boolean }).enabled;
  }
  if (patch.desktop && typeof patch.desktop === 'object' && typeof (patch.desktop as Record<string, unknown>).sharingEnabled === 'boolean') {
    next.desktop.sharingEnabled = (patch.desktop as { sharingEnabled: boolean }).sharingEnabled;
  }
  if (patch.adTrackerProtection && typeof patch.adTrackerProtection === 'object') {
    next.adTrackerProtection = applyAdTrackerPatch(next.adTrackerProtection, patch.adTrackerProtection);
  }
  if (patch.filteringControls && typeof patch.filteringControls === 'object') {
    next.filteringControls = applyFilteringControlsPatch(next.filteringControls, patch.filteringControls);
  }
  // The legacy-pause notice can only be dismissed, never raised by a patch.
  if (patch.onboarding && typeof patch.onboarding === 'object'
    && (patch.onboarding as Record<string, unknown>).legacyPauseNoticePending === false) {
    next.onboarding.legacyPauseNoticePending = false;
  }

  // Persist the network gate before cancelling/removing permissions so alarms
  // and restarted workers observe the disabled state immediately.
  await setSettings(next);
  if (!next.desktop.sharingEnabled) await clearDesktopPrivacyCache();
  await reconcileUnlocked(next);
  return next;
}

async function cleanupDisabledProviders(next: SettingsV2): Promise<void> {
  if (!next.onlineServices.enabled) {
    cancelAllProviders();
    await Promise.allSettled((Object.keys(PROVIDERS) as Array<keyof typeof PROVIDERS>).map(revokeProviderPermission));
  } else {
    for (const id of Object.keys(PROVIDERS) as Array<keyof typeof PROVIDERS>) {
      if (!next.onlineServices[id]) {
        cancelProvider(id);
        await revokeProviderPermission(id).catch(() => false);
      }
    }
  }
}

async function updateSettingsFromPayload(payload: unknown): Promise<SettingsV2> {
  const next = await withMutationLock(() => applySettingsPatchUnlocked(payload));
  await cleanupDisabledProviders(next);
  return next;
}

async function handleRequest(request: RuntimeRequest, sender: chrome.runtime.MessageSender): Promise<unknown> {
  if (!isExtensionPageSender(sender) && !CONTENT_SCRIPT_REQUEST_TYPES.has(request.type)) {
    throw Object.assign(new Error('This request is restricted to extension pages.'), { code: 'INVALID_SENDER' });
  }
  const settings = await getSettings();
  switch (request.type) {
    case 'GET_SETTINGS':
      return { settings, display: await getDisplaySettings() };
    case 'GET_PROVIDER_DESCRIPTORS':
      return providerDescriptors(settings);
    case 'GET_STATE': {
      const location = await senderUrl(sender);
      const domain = (() => { try { return registrableDomain(new URL(location.url).hostname); } catch (_) { return ''; } })();
      const verdict = location.url ? await makeVerdict(location.url, settings, true) : null;
      const providers = await providerDescriptors(settings);
      const feed = await feedStatus();
      let desktop = 'not_enabled';
      if (settings.desktop.sharingEnabled) {
        const permission = await chrome.permissions.contains({ permissions: ['nativeMessaging'] });
        desktop = permission ? 'configured' : 'permission_required';
      }
      return { settings, display: await getDisplaySettings(), domain, verdict, providers, feed, desktop };
    }
    case 'UPDATE_SETTINGS':
      return { settings: await updateSettingsFromPayload(request.payload), providers: await providerDescriptors(await getSettings()) };
    case 'CONFIRM_ONBOARDING': {
      const payload = (request.payload || {}) as { hibp?: boolean; feed?: boolean; googleSafeBrowsing?: boolean; continuousAccess?: boolean };
      const continuousGranted = typeof payload.continuousAccess === 'boolean'
        ? payload.continuousAccess && await chrome.permissions.contains({ origins: CONTENT_ORIGINS })
        : undefined;
      const next = await withMutationLock(async () => {
        const updated = await applySettingsPatchUnlocked({ onlineServices: {
          enabled: true, hibp: payload.hibp !== false, feed: payload.feed !== false,
          googleSafeBrowsing: payload.googleSafeBrowsing === true
        }, ...(continuousGranted !== undefined ? { continuousAccess: continuousGranted } : {}) });
        // Explicit onboarding acceptance enables local ad/tracker blocking under
        // the v3 disclosure (migrated installs stay off until opted in).
        updated.adTrackerProtection.enabled = true;
        if (continuousGranted !== undefined) updated.continuousAccess = continuousGranted;
        updated.onboarding.confirmedAt = new Date().toISOString();
        updated.onboarding.disclosureVersion = DISCLOSURE_VERSION;
        updated.onboarding.reuseResetNoticePending = false;
        await setSettings(updated);
        await reconcileUnlocked(updated);
        return updated;
      });
      await cleanupDisabledProviders(next);
      if (continuousGranted !== undefined) await syncContentScriptRegistration(continuousGranted);
      if (providerEnabled(next, 'feed')) {
        void (async () => {
          if ((await refreshDesktopPrivacyMode(next)).privacyMode) return;
          await scheduledFeedUpdate(next);
        })();
      }
      return { settings: next, providers: await providerDescriptors(next) };
    }
    case 'REQUEST_CONTINUOUS_ACCESS': {
      const requested = (request.payload as { granted?: unknown } | undefined)?.granted === true;
      const granted = requested && await chrome.permissions.contains({ origins: CONTENT_ORIGINS });
      await withMutationLock(async () => {
        const next = await getSettings();
        next.continuousAccess = granted;
        await setSettings(next);
      });
      await syncContentScriptRegistration(granted);
      return { granted };
    }
    case 'REVOKE_CONTINUOUS_ACCESS': {
      await syncContentScriptRegistration(false);
      const removed = await chrome.permissions.remove({ origins: CONTENT_ORIGINS });
      await withMutationLock(async () => {
        const next = await getSettings();
        next.continuousAccess = false;
        await setSettings(next);
      });
      return { removed };
    }
    case 'RUN_ON_DEMAND': {
      const tab = await activeTab();
      if (!tab?.id || !tab.url || !/^https?:/.test(tab.url)) throw Object.assign(new Error('Open an HTTP or HTTPS page first.'), { code: 'NOT_FOUND' });
      await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: ['content.js'] });
      return { injected: true };
    }
    case 'ANALYZE_PASSWORD': {
      const password = String((request.payload as { password?: string })?.password || '');
      if (password.length > 1024) throw new Error('Password input is too long.');
      return analyzePassword(password);
    }
    case 'GENERATE_PASSWORD':
      return { value: generateCredential((request.payload || {}) as Parameters<typeof generateCredential>[0]) };
    case 'CHECK_PASSWORD': {
      const password = String((request.payload as { password?: string })?.password || '');
      if (!password || password.length > 1024) throw new Error('Enter a password of 1–1024 characters.');
      const strength = analyzePassword(password);
      if (!providerEnabled(settings, 'hibp')) return { strength, hibp: null, serviceState: 'suspended' };
      if ((await refreshDesktopPrivacyMode(settings)).privacyMode) return { strength, hibp: null, serviceState: 'desktop_privacy_mode' };
      const permitted = await chrome.permissions.contains({ origins: [...PROVIDERS.hibp.origins] });
      if (!permitted) return { strength, hibp: null, serviceState: 'permission_required' };
      const controller = beginProviderRequest('hibp');
      try {
        const hibp = await checkHibpPassword(password, controller.signal);
        await noteProviderContact('hibp');
        if (hibp.found) {
          const location = await senderUrl(sender);
          const domain = (() => { try { return registrableDomain(new URL(location.url).hostname); } catch (_) { return ''; } })();
          const event: ProtectionEvent = {
            id: randomRequestId(), timestamp: new Date().toISOString(), category: 'credential_breach',
            severity: 'danger', domain, reasonCodes: ['HIBP_PASSWORD_MATCH'], resolution: 'open', prevalenceCount: hibp.count
          };
          await recordFinding(event, location.incognito, settings.history.enabled);
          await notifyDesktop(event, settings);
        }
        return { strength, hibp, serviceState: 'ready' };
      } catch (error) {
        if (!controller.signal.aborted) await noteProviderContact('hibp', error instanceof Error ? error.message : String(error));
        throw error;
      } finally { finishProviderRequest('hibp', controller); }
    }
    case 'CHECK_REUSE': {
      const password = String((request.payload as { password?: string })?.password || '');
      const location = await senderUrl(sender);
      if (!password || password.length > 1024 || !location.url) throw new Error('A password and site context are required.');
      if (location.incognito) return { reused: false, domains: [], incognito: true };
      const hostname = new URL(location.url).hostname;
      const result = await checkAndRememberReuse(password, hostname);
      if (result.reused) {
        const event: ProtectionEvent = { id: randomRequestId(), timestamp: new Date().toISOString(), category: 'credential_reuse', severity: 'warning', domain: registrableDomain(hostname), reasonCodes: ['PASSWORD_REUSED_ACROSS_SITES'], resolution: 'open' };
        await recordFinding(event, location.incognito, settings.history.enabled);
        await notifyDesktop(event, settings);
      }
      return result;
    }
    case 'CHECK_SITE': {
      const location = await senderUrl(sender);
      const verdict = await makeVerdict(location.url, settings, true);
      const domain = (() => { try { return registrableDomain(new URL(location.url).hostname); } catch (_) { return ''; } })();
      const event = eventFromVerdict(verdict, domain);
      if (event) {
        await recordFinding(event, location.incognito, settings.history.enabled);
        await notifyDesktop(event, settings);
      }
      return { verdict, domain, paused: sitePauseState(settings, domain) === 'paused' };
    }
    case 'CHECK_FORM_DESTINATION': {
      const location = await senderUrl(sender);
      const action = String((request.payload as { action?: string })?.action || '');
      if (action.length > 2048) throw new Error('Form destination is too long.');
      const findings = inspectCredentialDestination(location.url, action);
      const domain = (() => { try { return registrableDomain(new URL(location.url).hostname); } catch (_) { return ''; } })();
      if (findings.length) {
        const event: ProtectionEvent = { id: randomRequestId(), timestamp: new Date().toISOString(), category: 'site_advisory', severity: 'warning', domain, reasonCodes: findings.map(({ code }) => code), resolution: 'open' };
        await recordFinding(event, location.incognito, settings.history.enabled); await notifyDesktop(event, settings);
      }
      return { reasons: findings.map(({ code }) => code) };
    }
    case 'GET_ADBLOCK_STATE': {
      const now = Date.now();
      const raw = await readRawTempPauses();
      const pruned = pruneTempPauses(raw, now);
      const state = await getAdblockState(settings);
      const timedPauses = Object.keys(pruned.entries).sort().map((hostname) => ({
        hostname,
        expiresAt: pruned.entries[hostname].expiresAt,
        createdAt: pruned.entries[hostname].createdAt,
      }));
      return { ...state, quotaError: lastStaticQuotaError, dynamicError: lastDynamicReconcileFailed, timedPauses };
    }
    case 'GET_ADBLOCK_SITE_STATE': {
      const now = Date.now();
      const location = await senderUrl(sender);
      const raw = await readRawTempPauses();
      const pruned = pruneTempPauses(raw, now);
      let tempPauses = pruned.entries;
      if (pruned.changed) {
        const reconciled = await reconcileSerialized(settings, { now });
        tempPauses = reconciled.tempPauses;
      }
      return getAdblockSiteState(location.url, settings, location.incognito, undefined, tempPauses, now, lastDynamicReconcileFailed);
    }
    case 'GET_ADBLOCK_SITE_EXCEPTIONS': {
      const sites = settings.adTrackerProtection?.disabledSites;
      const hosts = (sites && typeof sites === 'object' && !Array.isArray(sites)) ? sites : {};
      return {
        hosts: Object.keys(hosts).sort().map((hostname) => ({
          hostname,
          createdAt: typeof hosts[hostname]?.createdAt === 'string' ? hosts[hostname].createdAt : null,
        })),
      };
    }
    case 'SET_ADBLOCK_SITE_EXCEPTION': {
      const payload = (request.payload || {}) as { hostname?: unknown; disabled?: unknown };
      const disabled = payload.disabled === true;
      const location = await senderUrl(sender);
      // Incognito hostnames are never persisted.
      if (location.incognito) throw Object.assign(new Error('Site exceptions are unavailable in incognito.'), { code: 'PERMISSION_REQUIRED' });
      const normalized = normalizeExceptionHostname(payload.hostname);
      if (!normalized) throw Object.assign(new Error('A valid hostname is required.'), { code: 'INVALID_MESSAGE' });
      // Only extension pages reach this handler; options.html runs in an
      // extension tab with a chrome-extension:// URL, so lock hostnames only
      // when sender.tab.url is an http(s) page URL.
      if (location.url && sender.tab?.url && exceptionHostnameFromUrl(sender.tab.url) !== null) {
        const tabHost = exceptionHostnameFromUrl(location.url);
        if (tabHost !== normalized) {
          throw Object.assign(new Error('Site exception does not match the current tab.'), { code: 'INVALID_MESSAGE' });
        }
      }
      return withMutationLock(async () => {
        const now = Date.now();
        const applied = setSiteException(await getSettings(), normalized, disabled);
        if ('error' in applied) throw Object.assign(new Error(applied.error), { code: 'INVALID_MESSAGE' });
        const updated = applied.settings as SettingsV2;
        await setSettings(updated);
        const { report, tempPauses } = await reconcileUnlocked(updated, { now });
        return getAdblockSiteState(location.url || null, updated, location.incognito, undefined, tempPauses, now, lastDynamicReconcileFailed || !(report.customBlockOk && report.httpsOnlyOk));
      });
    }
    case 'SET_TIMED_SITE_PAUSE': {
      const payload = (request.payload || {}) as { hostname?: unknown; duration?: unknown };
      const duration = payload.duration;
      if (duration !== '15m' && duration !== '1h' && duration !== 'session' && duration !== 'resume') {
        throw Object.assign(new Error('Invalid pause duration.'), { code: 'INVALID_MESSAGE' });
      }
      const location = await senderUrl(sender);
      if (location.incognito || chrome.extension?.inIncognitoContext === true) {
        throw Object.assign(new Error('Timed site pauses are not persisted in incognito.'), { code: 'PERMISSION_REQUIRED' });
      }
      const normalized = normalizeExceptionHostname(payload.hostname);
      if (!normalized) throw Object.assign(new Error('A valid hostname is required.'), { code: 'INVALID_MESSAGE' });
      if (location.url && sender.tab?.url && exceptionHostnameFromUrl(sender.tab.url) !== null) {
        const tabHost = exceptionHostnameFromUrl(location.url);
        if (tabHost !== normalized) {
          throw Object.assign(new Error('Timed pause does not match the current tab.'), { code: 'INVALID_MESSAGE' });
        }
      }
      return withMutationLock(async () => {
        const now = Date.now();
        const fresh = await getSettings();
        const pruned = pruneTempPauses(await readRawTempPauses(), now);
        const entries: TempPauseMap = { ...pruned.entries };
        const typedDuration = duration as TempPauseDuration;
        if (typedDuration === 'resume') {
          delete entries[normalized];
        } else {
          if (!(normalized in entries) && Object.keys(entries).length >= MAX_TEMP_PAUSES) {
            throw Object.assign(new Error(`Timed pause limit reached (maximum ${MAX_TEMP_PAUSES}).`), { code: 'INVALID_MESSAGE' });
          }
          const expiresAt = typedDuration === 'session'
            ? null
            : now + TEMP_PAUSE_DURATIONS_MS[typedDuration];
          entries[normalized] = { expiresAt, createdAt: new Date(now).toISOString() };
        }
        await writeTempPauses(entries);
        const report = await reconcileAdblock(fresh, undefined, entries, now);
        recordReconcileState(report);
        await scheduleNextTempPauseAlarm(entries, now, report.timedPausesOk ? null : now + TEMP_PAUSE_RETRY_MS);
        return getAdblockSiteState(location.url || null, fresh, location.incognito, undefined, entries, now, lastDynamicReconcileFailed);
      });
    }
    case 'GET_CUSTOM_BLOCKLIST':
      return customBlocklistResponse(settings);
    case 'SET_CUSTOM_BLOCKED_DOMAIN': {
      const payload = (request.payload || {}) as { hostname?: unknown; blocked?: unknown };
      const blocked = payload.blocked === true;
      return withMutationLock(async () => {
        const now = Date.now();
        const applied = setCustomBlockedDomain(await getSettings(), payload.hostname, blocked);
        if ('error' in applied) throw Object.assign(new Error(applied.error), { code: 'INVALID_MESSAGE' });
        const updated = applied.settings as SettingsV2;
        await setSettings(updated);
        const pruned = pruneTempPauses(await readRawTempPauses(), now);
        const entries: TempPauseMap = { ...pruned.entries };
        let clearedTimedPause = false;
        if (blocked && Object.prototype.hasOwnProperty.call(entries, applied.hostname)) {
          delete entries[applied.hostname];
          clearedTimedPause = true;
        }
        if (clearedTimedPause || pruned.changed) {
          await writeTempPauses(entries);
        }
        const report = await reconcileAdblock(updated, undefined, entries, now);
        recordReconcileState(report);
        if (!report.timedPausesOk) {
          await scheduleNextTempPauseAlarm(entries, now, now + TEMP_PAUSE_RETRY_MS);
        } else if (clearedTimedPause || pruned.changed) {
          await scheduleNextTempPauseAlarm(entries, now);
        }
        return {
          hostname: applied.hostname,
          ...customBlocklistResponse(updated),
          ok: report.ok,
          error: report.error,
          clearedTimedPause,
          overriddenByException: blocked && Object.prototype.hasOwnProperty.call(
            updated.adTrackerProtection?.disabledSites || {}, applied.hostname
          ),
        };
      });
    }
    case 'GET_CONTENT_STATE': {
      const location = await senderUrl(sender);
      const domain = (() => { try { return registrableDomain(new URL(location.url).hostname); } catch (_) { return ''; } })();
      const bypassKey = `bypass:${sender.tab?.id || 0}:${domain}`;
      const bypass = await chrome.storage.session.get(bypassKey);
      const bypassValue = bypass[bypassKey] as { expiresAt?: string } | undefined;
      const bypassed = Boolean(bypassValue?.expiresAt && Date.parse(bypassValue.expiresAt) > Date.now());
      if (bypassValue && !bypassed) await chrome.storage.session.remove(bypassKey);
      return { enabled: settings.credentialProtection, paused: sitePauseState(settings, domain) === 'paused', bypassed, onboardingConfirmed: Boolean(settings.onboarding.confirmedAt), theme: (await getDisplaySettings()).theme };
    }
    case 'GET_DESKTOP_STATUS':
      return refreshDesktopPrivacyMode(settings, { force: true });
    case 'SYNC_DESKTOP_THEME': {
      if (!settings.desktop.sharingEnabled) return { ok: false, reason: 'disabled' };
      if (!await chrome.permissions.contains({ permissions: ['nativeMessaging'] })) return { ok: false, reason: 'permission_required' };
      try {
        const res = await sendNativeEnvelope('GET_THEME');
        if (!res.ok) return { ok: false, reason: 'desktop_closed' };
        const theme = res.payload?.theme;
        if (!isThemeKey(theme)) return { ok: false, reason: 'invalid_theme' };
        const currentDisplay = await getDisplaySettings();
        const nextDisplay: DisplaySettings = { ...currentDisplay, theme: theme as ThemeKey };
        await chrome.storage.sync.set({ [DISPLAY_KEY]: nextDisplay });
        await broadcastThemeChanged(nextDisplay);
        return { ok: true, theme };
      } catch (_) {
        return { ok: false, reason: 'desktop_closed' };
      }
    }
    case 'OPEN_DESKTOP_APP': {
      if (!settings.desktop.sharingEnabled) return { ok: false, reason: 'disabled' };
      if (!await chrome.permissions.contains({ permissions: ['nativeMessaging'] })) return { ok: false, reason: 'permission_required' };
      try {
        const res = await sendNativeEnvelope('OPEN_APP');
        if (!res.ok) {
          const code = res.error?.code;
          return { ok: false, reason: code === 'DESKTOP_NOT_INSTALLED' ? 'not_installed' : 'unavailable' };
        }
        return { ok: true, opened: true };
      } catch (_) {
        return { ok: false, reason: 'unavailable' };
      }
    }
    case 'PAUSE_SITE': {
      const location = await senderUrl(sender);
      const domain = registrableDomain(new URL(location.url).hostname);
      const duration = (request.payload as { duration?: string })?.duration;
      return withMutationLock(async () => {
        const fresh = await getSettings();
        fresh.sites[domain] = { pausedUntil: duration === 'hour' ? new Date(Date.now() + 60 * 60 * 1000).toISOString() : null, createdAt: new Date().toISOString() };
        await setSettings(fresh);
        return { domain, rule: fresh.sites[domain] };
      });
    }
    case 'RESUME_SITE': {
      const payloadDomain = String((request.payload as { domain?: string })?.domain || '');
      const location = await senderUrl(sender);
      const domain = payloadDomain && sender.url?.startsWith(`chrome-extension://${chrome.runtime.id}/`) ? registrableDomain(payloadDomain) : registrableDomain(new URL(location.url).hostname);
      return withMutationLock(async () => {
        const fresh = await getSettings();
        delete fresh.sites[domain];
        await setSettings(fresh);
        return { domain };
      });
    }
    case 'CONTINUE_ONCE': {
      const location = await senderUrl(sender);
      const domain = registrableDomain(new URL(location.url).hostname);
      await chrome.storage.session.set({ [`bypass:${sender.tab?.id || 0}:${domain}`]: { createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString() } });
      return { domain };
    }
    case 'GET_HISTORY':
    case 'EXPORT_HISTORY':
      return { events: await getHistory(), exportedAt: new Date().toISOString(), schema: 2 };
    case 'CLEAR_HISTORY':
      await clearHistory(); return { cleared: true };
    case 'SET_GOOGLE_KEY':
      await setGoogleKey(String((request.payload as { key?: string })?.key || '')); return { saved: true };
    case 'REPORT_FINDING':
      throw Object.assign(new Error('Content scripts cannot submit arbitrary findings.'), { code: 'INVALID_SENDER' });
    default:
      throw Object.assign(new Error('Unsupported request type.'), { code: 'INVALID_MESSAGE' });
  }
}

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  void (async () => {
    if (!isRuntimeRequest(message)) return failure('invalid_request', 'INVALID_MESSAGE', 'The runtime message is invalid.');
    if (!senderAllowed(sender)) return failure(message.requestId, 'INVALID_SENDER', 'The message sender is not trusted.');
    try {
      await ready;
      return response(message.requestId, await handleRequest(message, sender));
    } catch (error) {
      const candidate = error as { code?: string; message?: string };
      const known = ['INVALID_MESSAGE', 'INVALID_SENDER', 'NOT_READY', 'PERMISSION_REQUIRED', 'SERVICE_DISABLED', 'TIMEOUT', 'RATE_LIMITED', 'PROVIDER_ERROR', 'NOT_FOUND', 'INTERNAL_ERROR'].includes(candidate.code || '');
      return failure(message.requestId, (known ? candidate.code : 'INTERNAL_ERROR') as any, candidate.message || 'The request failed.');
    }
  })().then(sendResponse);
  return true;
});

chrome.runtime.onInstalled.addListener((details) => {
  void (async () => {
    await ready;
    const settings = await getSettings();
    if (details.reason === 'install' || !settings.onboarding.confirmedAt) {
      await chrome.tabs.create({ url: chrome.runtime.getURL('onboarding.html') });
    }
  })();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  void (async () => {
    await ready;
    if (alarm.name === FEED_ALARM) {
      const settings = await getSettings();
      if ((await refreshDesktopPrivacyMode(settings)).privacyMode) return;
      await scheduledFeedUpdate(settings);
    }
    if (alarm.name === RETENTION_ALARM) await getHistory();
    if (alarm.name === TEMP_PAUSE_ALARM) {
      await reconcileSerialized(await getSettings(), { alwaysScheduleAlarm: true });
    }
  })();
});

chrome.permissions.onRemoved.addListener((permissions) => {
  const removedOrigins = permissions.origins || [];
  const removedPermissions = permissions.permissions || [];
  const touchesContent = removedOrigins.some((origin) => CONTENT_ORIGINS.includes(origin));
  const touchesNative = removedPermissions.includes('nativeMessaging');
  const touchedProviders = (Object.keys(PROVIDERS) as Array<keyof typeof PROVIDERS>).filter((id) => (
    removedOrigins.some((origin) => (PROVIDERS[id].origins as readonly string[]).includes(origin))
  ));
  if (!touchesContent && !touchesNative && !touchedProviders.length) return;
  const run = permissionReconcileQueue.then(async () => {
    await ready;
    let shouldUnregisterContent = false;
    await withMutationLock(async () => {
      const settings = await getSettings();
      let changed = false;
      if (touchesContent) {
        const hasAllSites = await chrome.permissions.contains({ origins: CONTENT_ORIGINS });
        if (!hasAllSites) {
          if (settings.continuousAccess) {
            settings.continuousAccess = false;
            changed = true;
          }
          shouldUnregisterContent = true;
        }
      }
      if (touchesNative) {
        const hasNative = await chrome.permissions.contains({ permissions: ['nativeMessaging'] });
        if (!hasNative) {
          await clearDesktopPrivacyCache();
          if (settings.desktop.sharingEnabled) {
            settings.desktop.sharingEnabled = false;
            changed = true;
          }
        }
      }
      for (const id of touchedProviders) {
        const hasOrigin = await chrome.permissions.contains({ origins: [...PROVIDERS[id].origins] });
        if (!hasOrigin) {
          cancelProvider(id);
          if (settings.onlineServices[id]) {
            settings.onlineServices[id] = false;
            changed = true;
          }
        }
      }
      if (changed) await setSettings(settings);
    });
    if (shouldUnregisterContent) await syncContentScriptRegistration(false);
  });
  permissionReconcileQueue = run.then(() => undefined, () => undefined);
});

async function clearTabBypasses(tabId: number): Promise<void> {
  const stored = await chrome.storage.session.get(null);
  const keys = Object.keys(stored).filter((key) => key.startsWith(`bypass:${tabId}:`));
  if (keys.length) await chrome.storage.session.remove(keys);
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (!changeInfo.url) return;
  void clearTabBypasses(tabId);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void clearTabBypasses(tabId);
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'sync' && changes[DISPLAY_KEY]) {
    void broadcastThemeChanged(changes[DISPLAY_KEY].newValue as DisplaySettings);
  }
  if (area === 'local' && changes[SETTINGS_KEY]) {
    const nextSettings = changes[SETTINGS_KEY].newValue as SettingsV2 | undefined;
    if (!nextSettings?.onlineServices.enabled) cancelAllProviders();
    // Reconcile ad/tracker, pause, blocklist, and HTTPS-Only runtime state;
    // the serialized sync diffs and no-ops when nothing changed, and never throws.
    if (nextSettings) void reconcileSerialized(nextSettings);
    void chrome.tabs.query({}).then((tabs) => Promise.allSettled(tabs.filter((tab) => tab.id).map((tab) => chrome.tabs.sendMessage(tab.id!, { type: 'SETTINGS_CHANGED' }))));
  }
});
