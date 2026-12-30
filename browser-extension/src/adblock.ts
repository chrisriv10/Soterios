import { AdTrackerProtection, FilteringControls } from './contracts';

// Static ruleset IDs registered in the generated manifest. These strings are
// part of the packaged contract: build-extension.mjs, this controller, and
// tests assert them, so renaming requires updating all three.
export const AD_RULESET_ID = 'soterios-ads';
export const TRACKER_RULESET_ID = 'soterios-trackers';

// Session-rule ID namespace reserved for Soterios exact-host site
// exceptions. Only IDs inside this range are ever removed or replaced;
// unrelated session rules are left untouched.
export const SITE_EXCEPTION_ID_BASE = 100000;
export const SITE_EXCEPTION_RULES_PER_HOST = 2;
export const MAX_SITE_EXCEPTIONS = 500;
const SITE_EXCEPTION_ID_END = SITE_EXCEPTION_ID_BASE + MAX_SITE_EXCEPTIONS * SITE_EXCEPTION_RULES_PER_HOST;

// Session-rule ID namespace reserved for temporary per-host site pauses.
// Distinct from permanent disabledSites (100000-100999); auto-cleared on
// alarm expiry or browser restart.
export const TEMP_PAUSE_ID_BASE = 101000;
export const TEMP_PAUSE_RULES_PER_HOST = 2;
export const MAX_TEMP_PAUSES = 500;
const TEMP_PAUSE_ID_END = TEMP_PAUSE_ID_BASE + MAX_TEMP_PAUSES * TEMP_PAUSE_RULES_PER_HOST;
export const TEMP_PAUSE_DURATIONS_MS = {
  '15m': 15 * 60 * 1000,
  '1h': 60 * 60 * 1000,
} as const;

// Dynamic-rule ID namespace reserved for the personal domain blocklist.
export const CUSTOM_BLOCK_ID_BASE = 200000;
export const MAX_CUSTOM_BLOCKED_DOMAINS = 1000;
const CUSTOM_BLOCK_ID_END = CUSTOM_BLOCK_ID_BASE + MAX_CUSTOM_BLOCKED_DOMAINS;
export const CUSTOM_BLOCK_PRIORITY = 2000;

// Dynamic-rule ID namespace reserved for opt-in HTTPS-Only upgrade and its
// RE2-safe numeric local/private IP exclusions.
export const HTTPS_ONLY_RULE_ID = 201000;
export const HTTPS_ONLY_EXCLUSION_ID_BASE = 201001;
const HTTPS_ONLY_ID_END = 201100;
export const HTTPS_ONLY_PRIORITY = 500;
export const HTTPS_ONLY_EXCLUSION_PRIORITY = 600;
const HTTP_SCHEME_PREFIX = ['http:', '', ''].join('/');
const HTTP_FILTER_BASE = `|${HTTP_SCHEME_PREFIX}`;
const HTTP_REGEX_BASE = `^${HTTP_SCHEME_PREFIX.replace(/\//g, '\\/')}`;
const IPV4_OCTET = '(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])';
export const HTTPS_ONLY_EXCLUDED_DOMAINS = ['localhost', 'local', 'lan', 'home.arpa', 'internal'] as const;
export const HTTPS_ONLY_LOCAL_IP_REGEXES: readonly string[] = [
  `${HTTP_REGEX_BASE}(?:127\\.${IPV4_OCTET}\\.${IPV4_OCTET}\\.${IPV4_OCTET}|10\\.${IPV4_OCTET}\\.${IPV4_OCTET}\\.${IPV4_OCTET}|192\\.168\\.${IPV4_OCTET}\\.${IPV4_OCTET}|169\\.254\\.${IPV4_OCTET}\\.${IPV4_OCTET}|172\\.(?:1[6-9]|2[0-9]|3[01])\\.${IPV4_OCTET}\\.${IPV4_OCTET})(?::[0-9]+)?(?:/|$)`,
  `${HTTP_REGEX_BASE}\\[(?:\\:\\:1|f[cd][0-9a-f]{0,2}:[0-9a-f:]*|fe80:[0-9a-f:]*)\\](?::[0-9]+)?(?:/|$)`,
];

export const ALL_CUSTOM_BLOCK_RESOURCE_TYPES = [
  'main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font',
  'object', 'xmlhttprequest', 'ping', 'csp_report', 'media',
  'websocket', 'webbundle', 'other',
] as const;

export const LOW_STATIC_RULE_HEADROOM = 1000;

// The exception must outrank every Soterios static rule it can override.
// Static priorities observed in the generated rulesets top out at
// allow+important; a dedicated test asserts this constant stays above the
// real static maximum. Never rely on same-priority action ordering.
export const SITE_EXCEPTION_PRIORITY = 10000;

const HOSTNAME_PATTERN = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;

export type TempPauseDuration = '15m' | '1h' | 'session' | 'resume';

export interface TempPauseEntry {
  expiresAt: number | null;
  createdAt: string;
}

export type TempPauseMap = Record<string, TempPauseEntry>;

export interface AdblockState {
  available: boolean;
  enabled: boolean;
  blockAds: boolean;
  blockTrackers: boolean;
  adsActive: boolean;
  trackersActive: boolean;
  enabledRulesets: string[];
  httpsOnly: boolean;
  customBlockedCount: number;
  availableStaticRuleCount: number | null;
  lowHeadroom: boolean;
  quotaError?: boolean;
  dynamicError?: boolean;
  timedPauses?: Array<{ hostname: string; expiresAt: number | null; createdAt: string }>;
}

export interface AdblockSyncResult {
  ok: boolean;
  enabledRulesets: string[];
  quotaError?: boolean;
  error?: string;
}

type DeclarativeNetRequestApi = Pick<typeof chrome.declarativeNetRequest, 'getEnabledRulesets' | 'updateEnabledRulesets'> & {
  getAvailableStaticRuleCount?: () => Promise<number>;
};

type SessionRulesApi = {
  getSessionRules: () => Promise<Array<{ id?: unknown; condition?: { urlFilter?: unknown } | null }>>;
  updateSessionRules: (options: { removeRuleIds?: number[]; addRules?: unknown[] }) => Promise<void>;
};

type DynamicRulesApi = {
  getDynamicRules: () => Promise<Array<{ id?: unknown; priority?: unknown; action?: { type?: unknown } | null; condition?: { urlFilter?: unknown; regexFilter?: unknown; resourceTypes?: unknown; isUrlFilterCaseSensitive?: unknown; requestDomains?: unknown; excludedRequestDomains?: unknown } | null }>>;
  updateDynamicRules: (options: { removeRuleIds?: number[]; addRules?: unknown[] }) => Promise<void>;
};

export type AdblockApiOverride = Partial<DeclarativeNetRequestApi & SessionRulesApi & DynamicRulesApi> | null;

// ---------------------------------------------------------------------------
// Exact-host normalization. Exceptions key on the exact normalized hostname:
// subdomains never fold together (no registrableDomain(), no eTLD+1, no
// requestDomains semantics). Only http/https hostnames normalize; everything
// else is rejected so the caller marks the site ineligible.
export function normalizeExceptionHostname(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  let host = input.trim().toLowerCase();
  if (!host) return null;
  // A hostname never contains URL structure; such input is a caller error
  // (use exceptionHostnameFromUrl for URLs) and must not parse further.
  if (/[\s/?#@]/.test(host)) return null;
  if (host.endsWith('.')) host = host.slice(0, -1);
  if (!host) return null;
  if (/[^\x00-\x7F]/.test(host)) {
    // Internationalized hostname: fold to ASCII through standards-based URL
    // parsing, built from parts (never a pasted URL string). ASCII hosts
    // skip this entirely and validate below.
    try {
      host = new URL(['http:', '', host].join('/')).hostname;
    } catch (_) {
      return null;
    }
  }
  if (host.startsWith('[')) {
    // IPv6 literal in URL.hostname bracket form.
    if (!/^\[[0-9a-f:]+\]$/i.test(host)) return null;
    return host.toLowerCase();
  }
  if (!host || !HOSTNAME_PATTERN.test(host)) return null;
  return host.toLowerCase();
}

// Normalize the hostname of an http(s) URL for exception purposes, or null
// for browser-internal, non-web, missing, or malformed URLs. Ports are
// intentionally not part of the key: DNR `|scheme://host^` separator matching
// covers every port of the exact host, so exceptions stay host-scoped.
export function exceptionHostnameFromUrl(urlValue: unknown): string | null {
  if (typeof urlValue !== 'string' || !urlValue) return null;
  let url: URL;
  try {
    url = new URL(urlValue);
  } catch (_) {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  return normalizeExceptionHostname(url.hostname);
}

// ---------------------------------------------------------------------------
// Session exception rules. One exact-host exception becomes two deterministic
// urlFilter rules (http + https), main_frame only, allowAllRequests. Exact
// left-anchored `|scheme://host^` patterns match only that host (never
// subdomains — unlike `||host^` or requestDomains, which do).
export interface SiteExceptionRule {
  id: number;
  priority: number;
  action: { type: 'allowAllRequests' };
  condition: { urlFilter: string; resourceTypes: ['main_frame'] };
}

export function siteExceptionRuleFilters(hostname: string): [string, string] {
  // Exact left-anchored match for the host across all ports and paths.
  // Built from parts (never a pasted URL) so the only variable input is the
  // already-normalized hostname.
  return (['http', 'https'] as const).map(
    (scheme) => `|${scheme}://${hostname}^`
  ) as [string, string];
}

export function siteExceptionRulesFor(hostname: string, index: number): SiteExceptionRule[] {
  const [httpFilter, httpsFilter] = siteExceptionRuleFilters(hostname);
  return [
    {
      id: SITE_EXCEPTION_ID_BASE + index * SITE_EXCEPTION_RULES_PER_HOST,
      priority: SITE_EXCEPTION_PRIORITY,
      action: { type: 'allowAllRequests' },
      condition: { urlFilter: httpFilter, resourceTypes: ['main_frame'] },
    },
    {
      id: SITE_EXCEPTION_ID_BASE + index * SITE_EXCEPTION_RULES_PER_HOST + 1,
      priority: SITE_EXCEPTION_PRIORITY,
      action: { type: 'allowAllRequests' },
      condition: { urlFilter: httpsFilter, resourceTypes: ['main_frame'] },
    },
  ];
}

function isSiteExceptionId(id: unknown): id is number {
  return typeof id === 'number' && Number.isInteger(id)
    && id >= SITE_EXCEPTION_ID_BASE && id < SITE_EXCEPTION_ID_END;
}

function isTempPauseId(id: unknown): id is number {
  return typeof id === 'number' && Number.isInteger(id)
    && id >= TEMP_PAUSE_ID_BASE && id < TEMP_PAUSE_ID_END;
}

function isCustomBlockId(id: unknown): id is number {
  return typeof id === 'number' && Number.isInteger(id)
    && id >= CUSTOM_BLOCK_ID_BASE && id < CUSTOM_BLOCK_ID_END;
}

function isHttpsOnlyId(id: unknown): id is number {
  return typeof id === 'number' && Number.isInteger(id)
    && id >= HTTPS_ONLY_RULE_ID && id < HTTPS_ONLY_ID_END;
}

export function isLoopbackHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase();
  return host === 'localhost'
    || host.endsWith('.localhost')
    || host === '127.0.0.1'
    || host === '[::1]'
    || host === '::1';
}

// Accepts either a bare hostname or a pasted http(s):// URL and returns a
// validated normalized hostname, rejecting non-web schemes and malformed input.
export function normalizeBlockedDomainInput(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) return exceptionHostnameFromUrl(trimmed);
  return normalizeExceptionHostname(trimmed);
}

export function isQuotaError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error || '');
  return /quota|rule limit|maximum|available.*rule|exceeded/i.test(message);
}

export function pruneTempPauses(raw: unknown, now = Date.now()): { entries: TempPauseMap; changed: boolean } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { entries: {}, changed: Boolean(raw !== undefined && raw !== null) };
  }
  const source = raw as Record<string, unknown>;
  const normalized: Array<[string, TempPauseEntry]> = [];
  let changed = false;
  for (const rawKey of Object.keys(source)) {
    const hostname = normalizeExceptionHostname(rawKey);
    const entry = source[rawKey];
    if (!hostname || !entry || typeof entry !== 'object' || Array.isArray(entry)) {
      changed = true;
      continue;
    }
    if (hostname !== rawKey) changed = true;
    const candidate = entry as Record<string, unknown>;
    const expiresAt = candidate.expiresAt;
    if (expiresAt !== null && (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt) || expiresAt <= now)) {
      changed = true;
      continue;
    }
    const createdAt = typeof candidate.createdAt === 'string' && candidate.createdAt
      ? candidate.createdAt
      : new Date(now).toISOString();
    normalized.push([hostname, { expiresAt, createdAt }]);
  }
  // Keep newest entries when enforcing MAX_TEMP_PAUSES, then canonicalize order.
  normalized.sort((a, b) => Date.parse(b[1].createdAt) - Date.parse(a[1].createdAt));
  const deduped = new Map<string, TempPauseEntry>();
  for (const [hostname, entry] of normalized) {
    if (deduped.has(hostname)) { changed = true; continue; }
    deduped.set(hostname, entry);
  }
  if (deduped.size > MAX_TEMP_PAUSES) {
    changed = true;
    const kept = [...deduped.entries()].slice(0, MAX_TEMP_PAUSES);
    deduped.clear();
    for (const [k, v] of kept) deduped.set(k, v);
  }
  const entries: TempPauseMap = {};
  for (const hostname of [...deduped.keys()].sort()) entries[hostname] = deduped.get(hostname)!;
  return { entries, changed };
}

export function tempPauseRulesFor(hostname: string, index: number): SiteExceptionRule[] {
  const [httpFilter, httpsFilter] = siteExceptionRuleFilters(hostname);
  return [
    {
      id: TEMP_PAUSE_ID_BASE + index * TEMP_PAUSE_RULES_PER_HOST,
      priority: SITE_EXCEPTION_PRIORITY,
      action: { type: 'allowAllRequests' },
      condition: { urlFilter: httpFilter, resourceTypes: ['main_frame'] },
    },
    {
      id: TEMP_PAUSE_ID_BASE + index * TEMP_PAUSE_RULES_PER_HOST + 1,
      priority: SITE_EXCEPTION_PRIORITY,
      action: { type: 'allowAllRequests' },
      condition: { urlFilter: httpsFilter, resourceTypes: ['main_frame'] },
    },
  ];
}

export function desiredTempPauseRules(tempPauses: TempPauseMap | null | undefined, now = Date.now()): SiteExceptionRule[] {
  const { entries } = pruneTempPauses(tempPauses, now);
  const hosts = Object.keys(entries).sort();
  if (hosts.length > MAX_TEMP_PAUSES) {
    throw new Error(`Too many timed pauses (maximum ${MAX_TEMP_PAUSES}).`);
  }
  const rules: SiteExceptionRule[] = [];
  hosts.forEach((hostname, index) => {
    rules.push(...tempPauseRulesFor(hostname, index));
  });
  return rules;
}

export interface CustomBlockRule {
  id: number;
  priority: number;
  action: { type: 'block' };
  condition: { requestDomains: [string]; resourceTypes: string[] };
}

export function desiredCustomBlockRules(
  blockedDomains: Record<string, { createdAt: string }> | null | undefined
): CustomBlockRule[] {
  const hosts = Object.keys(blockedDomains || {}).sort();
  if (hosts.length > MAX_CUSTOM_BLOCKED_DOMAINS) {
    throw new Error(`Too many blocked domains (maximum ${MAX_CUSTOM_BLOCKED_DOMAINS}).`);
  }
  const rules: CustomBlockRule[] = [];
  hosts.forEach((hostname, index) => {
    if (normalizeExceptionHostname(hostname) !== hostname) {
      throw new Error(`Stored blocked domain is not a normalized hostname: ${hostname}.`);
    }
    rules.push({
      id: CUSTOM_BLOCK_ID_BASE + index,
      priority: CUSTOM_BLOCK_PRIORITY,
      action: { type: 'block' },
      condition: { requestDomains: [hostname], resourceTypes: [...ALL_CUSTOM_BLOCK_RESOURCE_TYPES] },
    });
  });
  return rules;
}

export type HttpsOnlyRule =
  | {
    id: number;
    priority: number;
    action: { type: 'upgradeScheme' };
    condition: { urlFilter: string; resourceTypes: ['main_frame']; excludedRequestDomains: string[] };
  }
  | {
    id: number;
    priority: number;
    action: { type: 'allow' };
    condition: { regexFilter: string; isUrlFilterCaseSensitive: false; resourceTypes: ['main_frame'] };
  };

export function desiredHttpsOnlyRules(enabled: boolean): HttpsOnlyRule[] {
  if (!enabled) return [];
  const rules: HttpsOnlyRule[] = [{
    id: HTTPS_ONLY_RULE_ID,
    priority: HTTPS_ONLY_PRIORITY,
    action: { type: 'upgradeScheme' },
    condition: {
      urlFilter: `${HTTP_FILTER_BASE}*`,
      resourceTypes: ['main_frame'],
      excludedRequestDomains: [...HTTPS_ONLY_EXCLUDED_DOMAINS],
    },
  }];
  HTTPS_ONLY_LOCAL_IP_REGEXES.forEach((regexFilter, index) => {
    rules.push({
      id: HTTPS_ONLY_EXCLUSION_ID_BASE + index,
      priority: HTTPS_ONLY_EXCLUSION_PRIORITY,
      action: { type: 'allow' },
      condition: { regexFilter, isUrlFilterCaseSensitive: false, resourceTypes: ['main_frame'] },
    });
  });
  return rules;
}

// Deterministic rules for every persisted exception: hostnames sorted so
// settings ordering never changes output. Throws past the cap instead of
// silently discarding entries (the SET path validates first, so this is a
// defensive invariant, not a user flow).
export function desiredSiteExceptionRules(
  disabledSites: Record<string, { createdAt: string }> | null | undefined
): SiteExceptionRule[] {
  const hosts = Object.keys(disabledSites || {}).sort();
  if (hosts.length > MAX_SITE_EXCEPTIONS) {
    throw new Error(`Too many site exceptions (maximum ${MAX_SITE_EXCEPTIONS}).`);
  }
  const rules: SiteExceptionRule[] = [];
  hosts.forEach((hostname, index) => {
    if (normalizeExceptionHostname(hostname) !== hostname) {
      throw new Error(`Stored site exception is not a normalized hostname: ${hostname}.`);
    }
    rules.push(...siteExceptionRulesFor(hostname, index));
  });
  return rules;
}

// Pure settings mutation for exactly one exception. Returns the updated
// settings (sharing every untouched branch) or a clean error. Never touches
// phishing/credential/provider/host-permission state by construction: only
// adTrackerProtection.disabledSites is rebuilt.
export function setSiteException(
  settings: AdblockSettingsView | null | undefined,
  rawHostname: unknown,
  disabled: boolean,
  createdAt: string = new Date().toISOString()
): { settings: AdblockSettingsView; hostname: string } | { error: string } {
  const hostname = normalizeExceptionHostname(rawHostname);
  if (!hostname) return { error: 'Invalid hostname for a site exception.' };
  const current = settings?.adTrackerProtection?.disabledSites;
  const sites: Record<string, { createdAt: string }> =
    current && typeof current === 'object' && !Array.isArray(current) ? { ...current } : {};
  if (disabled) {
    if (!sites[hostname] && Object.keys(sites).length >= MAX_SITE_EXCEPTIONS) {
      return { error: `Site exception limit reached (maximum ${MAX_SITE_EXCEPTIONS}).` };
    }
    if (!sites[hostname]) sites[hostname] = { createdAt };
  } else if (sites[hostname]) {
    delete sites[hostname];
  }
  const protection = settings?.adTrackerProtection || {};
  return {
    hostname,
    settings: {
      ...settings,
      adTrackerProtection: {
        enabled: protection.enabled === true,
        blockAds: protection.blockAds !== false,
        blockTrackers: protection.blockTrackers !== false,
        disabledSites: sites,
      },
    },
  };
}

export function setCustomBlockedDomain(
  settings: AdblockSettingsView | null | undefined,
  rawInput: unknown,
  blocked: boolean,
  createdAt: string = new Date().toISOString()
): { settings: AdblockSettingsView; hostname: string } | { error: string } {
  const hostname = normalizeBlockedDomainInput(rawInput);
  if (!hostname) return { error: 'Enter a valid domain name or HTTP/HTTPS URL.' };
  if (blocked && isLoopbackHost(hostname)) {
    return { error: 'Loopback hosts (localhost, 127.0.0.1, ::1) cannot be blocked.' };
  }
  const current = settings?.filteringControls?.blockedDomains;
  const domains: Record<string, { createdAt: string }> =
    current && typeof current === 'object' && !Array.isArray(current) ? { ...current } : {};
  if (blocked) {
    if (!domains[hostname] && Object.keys(domains).length >= MAX_CUSTOM_BLOCKED_DOMAINS) {
      return { error: `Personal blocklist limit reached (maximum ${MAX_CUSTOM_BLOCKED_DOMAINS}).` };
    }
    if (!domains[hostname]) domains[hostname] = { createdAt };
  } else if (domains[hostname]) {
    delete domains[hostname];
  }
  return {
    hostname,
    settings: {
      ...settings,
      filteringControls: {
        httpsOnly: settings?.filteringControls?.httpsOnly === true,
        blockedDomains: domains,
      },
    },
  };
}

// Structural view of the settings every helper in this module accepts. Both
// the full SettingsV2 and partial shapes satisfy it (no index signature, so
// interfaces remain assignable).
export interface AdblockSettingsView {
  adTrackerProtection?: {
    enabled?: boolean;
    blockAds?: boolean;
    blockTrackers?: boolean;
    disabledSites?: Record<string, { createdAt: string }> | null;
  } | null;
  filteringControls?: {
    httpsOnly?: boolean;
    blockedDomains?: Record<string, { createdAt: string }> | null;
  } | null;
}

function readFlags(settings: AdblockSettingsView | null | undefined): { enabled: boolean; blockAds: boolean; blockTrackers: boolean } {
  const value = settings?.adTrackerProtection || {};
  return {
    enabled: value.enabled === true,
    blockAds: value.blockAds !== false,
    blockTrackers: value.blockTrackers !== false,
  };
}

function readFilteringControls(settings: AdblockSettingsView | null | undefined): { httpsOnly: boolean; blockedDomains: Record<string, { createdAt: string }> } {
  const value = settings?.filteringControls || {};
  const rawDomains = value.blockedDomains;
  const blockedDomains = rawDomains && typeof rawDomains === 'object' && !Array.isArray(rawDomains)
    ? rawDomains
    : {};
  return {
    httpsOnly: value.httpsOnly === true,
    blockedDomains,
  };
}

export function hasAnyFilteringLayer(settings: AdblockSettingsView | null | undefined): boolean {
  const flags = readFlags(settings);
  const filtering = readFilteringControls(settings);
  return flags.enabled || filtering.httpsOnly || Object.keys(filtering.blockedDomains).length > 0;
}

// Pure mapping from settings to the exact static rulesets that must be on.
// No Chrome API access; fully unit-testable.
export function desiredRulesets(settings: AdblockSettingsView | null | undefined): string[] {
  const flags = readFlags(settings);
  if (!flags.enabled) return [];
  const ids: string[] = [];
  if (flags.blockAds) ids.push(AD_RULESET_ID);
  if (flags.blockTrackers) ids.push(TRACKER_RULESET_ID);
  return ids;
}

export interface SiteExceptionSyncResult {
  ok: boolean;
  activeHosts: string[];
  error?: string;
}

// Reconcile exact-host exception session rules with persisted intent whenever
// any filtering layer is active. Only rules inside the reserved Soterios ID
// range are ever removed or replaced; unrelated session rules stay untouched.
export async function syncSiteExceptions(
  settings: AdblockSettingsView | null | undefined,
  apiOverride?: Partial<SessionRulesApi> | null
): Promise<SiteExceptionSyncResult> {
  const api = resolveSessionApi(apiOverride);
  if (!api) return { ok: false, activeHosts: [], error: 'Declarative Net Request is unavailable.' };
  const anyLayer = hasAnyFilteringLayer(settings);
  try {
    const live = await api.getSessionRules();
    const owned = (Array.isArray(live) ? live : []).filter((rule) => isSiteExceptionId(rule?.id));
    const ownedFilters = new Map<number, string>();
    for (const rule of owned) {
      const filter = (rule.condition && typeof rule.condition.urlFilter === 'string') ? rule.condition.urlFilter : null;
      if (filter) ownedFilters.set(rule.id as number, filter);
    }
    let desired: SiteExceptionRule[] = [];
    if (anyLayer) {
      desired = desiredSiteExceptionRules(settings?.adTrackerProtection?.disabledSites);
    }
    const desiredById = new Map(desired.map((rule) => [rule.id, rule.condition.urlFilter]));
    const removeRuleIds = [...ownedFilters.keys()].filter(
      (id) => desiredById.get(id) !== ownedFilters.get(id)
    );
    const liveIds = new Set(ownedFilters.keys());
    const addRules = desired.filter((rule) => !liveIds.has(rule.id) || removeRuleIds.includes(rule.id));
    if (removeRuleIds.length || addRules.length) {
      await api.updateSessionRules({ removeRuleIds, addRules });
    }
    const hosts = anyLayer ? Object.keys(settings?.adTrackerProtection?.disabledSites || {}).sort() : [];
    return { ok: true, activeHosts: hosts };
  } catch (error) {
    return { ok: false, activeHosts: [], error: error instanceof Error ? error.message : String(error) };
  }
}

export async function syncTempPauses(
  settings: AdblockSettingsView | null | undefined,
  tempPauses: TempPauseMap | null | undefined,
  apiOverride?: Partial<SessionRulesApi> | null,
  now = Date.now()
): Promise<SiteExceptionSyncResult> {
  const api = resolveSessionApi(apiOverride);
  if (!api) return { ok: false, activeHosts: [], error: 'Declarative Net Request is unavailable.' };
  const anyLayer = hasAnyFilteringLayer(settings);
  try {
    const live = await api.getSessionRules();
    const owned = (Array.isArray(live) ? live : []).filter((rule) => isTempPauseId(rule?.id));
    const ownedFilters = new Map<number, string>();
    for (const rule of owned) {
      const filter = (rule.condition && typeof rule.condition.urlFilter === 'string') ? rule.condition.urlFilter : null;
      if (filter) ownedFilters.set(rule.id as number, filter);
    }
    const { entries } = pruneTempPauses(tempPauses, now);
    const desired = anyLayer ? desiredTempPauseRules(entries, now) : [];
    const desiredById = new Map(desired.map((rule) => [rule.id, rule.condition.urlFilter]));
    const removeRuleIds = [...ownedFilters.keys()].filter(
      (id) => desiredById.get(id) !== ownedFilters.get(id)
    );
    const liveIds = new Set(ownedFilters.keys());
    const addRules = desired.filter((rule) => !liveIds.has(rule.id) || removeRuleIds.includes(rule.id));
    if (removeRuleIds.length || addRules.length) {
      await api.updateSessionRules({ removeRuleIds, addRules });
    }
    return { ok: true, activeHosts: anyLayer ? Object.keys(entries).sort() : [] };
  } catch (error) {
    return { ok: false, activeHosts: [], error: error instanceof Error ? error.message : String(error) };
  }
}

function stableRuleKey(rule: unknown): string {
  return JSON.stringify(rule);
}

export async function syncCustomBlocklist(
  settings: AdblockSettingsView | null | undefined,
  apiOverride?: Partial<DynamicRulesApi> | null
): Promise<{ ok: boolean; activeHosts: string[]; error?: string }> {
  const filtering = readFilteringControls(settings);
  const api = resolveDynamicApi(apiOverride);
  if (!api) {
    if (apiOverride !== undefined && Object.keys(filtering.blockedDomains).length === 0) {
      return { ok: true, activeHosts: [] };
    }
    return { ok: false, activeHosts: [], error: 'Dynamic Declarative Net Request rules are unavailable.' };
  }
  try {
    const live = await api.getDynamicRules();
    const owned = (Array.isArray(live) ? live : []).filter((rule) => isCustomBlockId(rule?.id));
    const ownedById = new Map<number, string>();
    for (const rule of owned) {
      ownedById.set(rule.id as number, stableRuleKey({
        id: rule.id,
        priority: rule.priority,
        action: rule.action,
        condition: rule.condition,
      }));
    }
    const desired = desiredCustomBlockRules(filtering.blockedDomains);
    const desiredById = new Map(desired.map((rule) => [rule.id, stableRuleKey(rule)]));
    const removeRuleIds = [...ownedById.keys()].filter((id) => desiredById.get(id) !== ownedById.get(id));
    const liveIds = new Set(ownedById.keys());
    const addRules = desired.filter((rule) => !liveIds.has(rule.id) || removeRuleIds.includes(rule.id));
    if (removeRuleIds.length || addRules.length) {
      await api.updateDynamicRules({ removeRuleIds, addRules });
    }
    return { ok: true, activeHosts: Object.keys(filtering.blockedDomains).sort() };
  } catch (error) {
    return { ok: false, activeHosts: [], error: error instanceof Error ? error.message : String(error) };
  }
}

export async function syncHttpsOnlyUpgrade(
  settings: AdblockSettingsView | null | undefined,
  apiOverride?: Partial<DynamicRulesApi> | null
): Promise<{ ok: boolean; active: boolean; error?: string }> {
  const filtering = readFilteringControls(settings);
  const api = resolveDynamicApi(apiOverride);
  if (!api) {
    if (apiOverride !== undefined && !filtering.httpsOnly) {
      return { ok: true, active: false };
    }
    return { ok: false, active: false, error: 'Dynamic Declarative Net Request rules are unavailable.' };
  }
  try {
    const live = await api.getDynamicRules();
    const owned = (Array.isArray(live) ? live : []).filter((rule) => isHttpsOnlyId(rule?.id));
    const ownedById = new Map<number, string>();
    for (const rule of owned) {
      ownedById.set(rule.id as number, stableRuleKey({
        id: rule.id,
        priority: rule.priority,
        action: rule.action,
        condition: rule.condition,
      }));
    }
    const desired = desiredHttpsOnlyRules(filtering.httpsOnly);
    const desiredById = new Map(desired.map((rule) => [rule.id, stableRuleKey(rule)]));
    const removeRuleIds = [...ownedById.keys()].filter((id) => desiredById.get(id) !== ownedById.get(id));
    const liveIds = new Set(ownedById.keys());
    const addRules = desired.filter((rule) => !liveIds.has(rule.id) || removeRuleIds.includes(rule.id));
    if (removeRuleIds.length || addRules.length) {
      await api.updateDynamicRules({ removeRuleIds, addRules });
    }
    return { ok: true, active: filtering.httpsOnly };
  } catch (error) {
    return { ok: false, active: false, error: error instanceof Error ? error.message : String(error) };
  }
}

function resolveSessionApi(override?: Partial<SessionRulesApi> | null): SessionRulesApi | null {
  if (override !== undefined) {
    if (override && typeof override.getSessionRules === 'function' && typeof override.updateSessionRules === 'function') {
      return override as SessionRulesApi;
    }
    return null;
  }
  try {
    const api = (globalThis as { chrome?: typeof chrome }).chrome?.declarativeNetRequest;
    if (api && typeof api.getSessionRules === 'function' && typeof api.updateSessionRules === 'function') {
      return api as unknown as SessionRulesApi;
    }
  } catch (_) {
    // No DNR surface: caller reports unavailable.
  }
  return null;
}

function resolveDynamicApi(override?: Partial<DynamicRulesApi> | null): DynamicRulesApi | null {
  if (override !== undefined) {
    if (override && typeof override.getDynamicRules === 'function' && typeof override.updateDynamicRules === 'function') {
      return override as DynamicRulesApi;
    }
    return null;
  }
  try {
    const api = (globalThis as { chrome?: typeof chrome }).chrome?.declarativeNetRequest;
    if (api && typeof api.getDynamicRules === 'function' && typeof api.updateDynamicRules === 'function') {
      return api as unknown as DynamicRulesApi;
    }
  } catch (_) {
    // No dynamic DNR surface: caller reports unavailable.
  }
  return null;
}

export async function getStaticRuleHeadroom(
  apiOverride?: Partial<DeclarativeNetRequestApi> | null
): Promise<{ availableStaticRuleCount: number | null; lowHeadroom: boolean }> {
  const api = resolveApi(apiOverride);
  if (!api || typeof api.getAvailableStaticRuleCount !== 'function') {
    return { availableStaticRuleCount: null, lowHeadroom: false };
  }
  try {
    const count = await api.getAvailableStaticRuleCount();
    if (typeof count !== 'number' || !Number.isFinite(count) || count < 0) {
      return { availableStaticRuleCount: null, lowHeadroom: false };
    }
    return { availableStaticRuleCount: count, lowHeadroom: count < LOW_STATIC_RULE_HEADROOM };
  } catch (_) {
    return { availableStaticRuleCount: null, lowHeadroom: false };
  }
}

export interface AdblockReconcileReport {
  ok: boolean;
  staticOk: boolean;
  exceptionsOk: boolean;
  timedPausesOk: boolean;
  customBlockOk: boolean;
  httpsOnlyOk: boolean;
  quotaError: boolean;
  enabledRulesets: string[];
  exceptionHosts: string[];
  timedPauseHosts: string[];
  blockedDomains: string[];
  httpsOnlyActive: boolean;
  error?: string;
}

// Single background-owned reconciliation path: static rulesets, session
// exceptions & timed pauses, dynamic personal blocklist & HTTPS-Only upgrade.
// Partial failures are explicit: ok requires every layer to succeed.
export async function reconcileAdblock(
  settings: AdblockSettingsView | null | undefined,
  apiOverride?: AdblockApiOverride,
  tempPauses?: TempPauseMap | null,
  now = Date.now()
): Promise<AdblockReconcileReport> {
  let staticResult: AdblockSyncResult;
  let exceptionResult: SiteExceptionSyncResult;
  let tempPauseResult: SiteExceptionSyncResult;
  let customBlockResult: { ok: boolean; activeHosts: string[]; error?: string };
  let httpsOnlyResult: { ok: boolean; active: boolean; error?: string };
  try {
    staticResult = await syncAdblockRulesets(settings, apiOverride);
  } catch (error) {
    staticResult = { ok: false, enabledRulesets: [], quotaError: isQuotaError(error), error: error instanceof Error ? error.message : String(error) };
  }
  try {
    exceptionResult = await syncSiteExceptions(settings, apiOverride);
  } catch (error) {
    exceptionResult = { ok: false, activeHosts: [], error: error instanceof Error ? error.message : String(error) };
  }
  try {
    tempPauseResult = await syncTempPauses(settings, tempPauses, apiOverride, now);
  } catch (error) {
    tempPauseResult = { ok: false, activeHosts: [], error: error instanceof Error ? error.message : String(error) };
  }
  try {
    customBlockResult = await syncCustomBlocklist(settings, apiOverride);
  } catch (error) {
    customBlockResult = { ok: false, activeHosts: [], error: error instanceof Error ? error.message : String(error) };
  }
  try {
    httpsOnlyResult = await syncHttpsOnlyUpgrade(settings, apiOverride);
  } catch (error) {
    httpsOnlyResult = { ok: false, active: false, error: error instanceof Error ? error.message : String(error) };
  }
  const errors = [
    staticResult.error,
    exceptionResult.error,
    tempPauseResult.error,
    customBlockResult.error,
    httpsOnlyResult.error,
  ].filter(Boolean);
  const report: AdblockReconcileReport = {
    ok: staticResult.ok && exceptionResult.ok && tempPauseResult.ok && customBlockResult.ok && httpsOnlyResult.ok,
    staticOk: staticResult.ok,
    exceptionsOk: exceptionResult.ok,
    timedPausesOk: tempPauseResult.ok,
    customBlockOk: customBlockResult.ok,
    httpsOnlyOk: httpsOnlyResult.ok,
    quotaError: staticResult.quotaError === true,
    enabledRulesets: staticResult.enabledRulesets,
    exceptionHosts: exceptionResult.activeHosts,
    timedPauseHosts: tempPauseResult.activeHosts,
    blockedDomains: customBlockResult.activeHosts,
    httpsOnlyActive: httpsOnlyResult.active,
  };
  if (!report.ok) report.error = errors.join('; ') || 'Adblock synchronization failed.';
  return report;
}

export interface AdblockSiteState {
  eligible: boolean;
  hostname: string | null;
  disabledByUser: boolean;
  exceptionActive: boolean;
  protectionActive: boolean;
  applyWarning: boolean;
  timedPause: { expiresAt: number | null } | null;
  customBlocked: boolean;
  customBlockedOverriddenByException: boolean;
  canQuickBlock: boolean;
  httpsOnly: boolean;
  adblockEnabled?: boolean;
  adblockDesiredActive?: boolean;
}

// Narrow per-site state for the popup toggle. The hostname comes from the
// sender tab URL (revalidated here); renderer input never selects hosts.
export async function getAdblockSiteState(
  tabUrl: unknown,
  settings: AdblockSettingsView | null | undefined,
  incognito: boolean,
  apiOverride?: AdblockApiOverride,
  tempPauses?: TempPauseMap | null,
  now = Date.now(),
  dynamicFailed = false
): Promise<AdblockSiteState> {
  const hostname = exceptionHostnameFromUrl(tabUrl);
  const snapshot = await getAdblockState(settings, apiOverride);
  const flagsOn = snapshot.enabled && (snapshot.blockAds || snapshot.blockTrackers);
  const anyLayerOn = flagsOn || snapshot.httpsOnly || snapshot.customBlockedCount > 0;
  const { entries: activePauses } = pruneTempPauses(tempPauses, now);
  const pauseEntry = hostname ? (activePauses[hostname] || null) : null;
  const blockedDomains = readFilteringControls(settings).blockedDomains;
  const customBlocked = Boolean(hostname && Object.prototype.hasOwnProperty.call(blockedDomains, hostname));
  const canQuickBlock = Boolean(hostname && snapshot.available && incognito !== true && !isLoopbackHost(hostname));
  const base = {
    hostname,
    disabledByUser: false,
    exceptionActive: false,
    protectionActive: false,
    applyWarning: false,
    timedPause: null,
    customBlocked,
    customBlockedOverriddenByException: false,
    canQuickBlock,
    httpsOnly: snapshot.httpsOnly,
    adblockEnabled: snapshot.enabled,
    adblockDesiredActive: flagsOn,
  };
  if (!hostname || !snapshot.available || !anyLayerOn || incognito === true) {
    return { eligible: false, ...base };
  }
  const disabledByUser = Object.prototype.hasOwnProperty.call(
    settings?.adTrackerProtection?.disabledSites || {}, hostname
  );
  let liveExceptionFilters: string[] = [];
  let livePauseFilters: string[] = [];
  let verified = false;
  try {
    const api = resolveSessionApi(apiOverride);
    if (api) {
      const rules = await api.getSessionRules();
      const list = Array.isArray(rules) ? rules : [];
      liveExceptionFilters = list
        .filter((rule) => isSiteExceptionId(rule?.id))
        .map((rule) => (rule.condition && typeof rule.condition.urlFilter === 'string' ? rule.condition.urlFilter : null))
        .filter((filter): filter is string => typeof filter === 'string');
      livePauseFilters = list
        .filter((rule) => isTempPauseId(rule?.id))
        .map((rule) => (rule.condition && typeof rule.condition.urlFilter === 'string' ? rule.condition.urlFilter : null))
        .filter((filter): filter is string => typeof filter === 'string');
      verified = true;
    }
  } catch (_) {
    verified = false;
  }
  let dynamicMismatch = dynamicFailed;
  if (customBlocked || snapshot.httpsOnly) {
    const dynamicApi = resolveDynamicApi(apiOverride);
    if (dynamicApi) {
      try {
        const dynamicRules = await dynamicApi.getDynamicRules();
        const list = Array.isArray(dynamicRules) ? dynamicRules : [];
        if (customBlocked) {
          const hasBlockRule = list.some((rule) => (
            isCustomBlockId(rule?.id)
            && Array.isArray(rule?.condition?.requestDomains)
            && rule.condition.requestDomains.includes(hostname)
            && Array.isArray(rule?.condition?.resourceTypes)
            && rule.condition.resourceTypes.includes('main_frame')
          ));
          if (!hasBlockRule) dynamicMismatch = true;
        }
        if (snapshot.httpsOnly) {
          const hasHttpsRule = list.some((rule) => rule?.id === HTTPS_ONLY_RULE_ID);
          if (!hasHttpsRule) dynamicMismatch = true;
        }
      } catch (_) {
        dynamicMismatch = true;
      }
    } else if (apiOverride === undefined) {
      dynamicMismatch = true;
    }
  }
  if (!verified) {
    return {
      eligible: true,
      hostname,
      disabledByUser,
      exceptionActive: false,
      protectionActive: false,
      applyWarning: true,
      timedPause: pauseEntry ? { expiresAt: pauseEntry.expiresAt } : null,
      customBlocked,
      customBlockedOverriddenByException: customBlocked && disabledByUser,
      canQuickBlock,
      httpsOnly: snapshot.httpsOnly,
      adblockEnabled: snapshot.enabled,
      adblockDesiredActive: flagsOn,
    };
  }
  const [httpFilter, httpsFilter] = siteExceptionRuleFilters(hostname);
  const exceptionActive = liveExceptionFilters.includes(httpFilter) && liveExceptionFilters.includes(httpsFilter);
  const timedPauseActive = livePauseFilters.includes(httpFilter) && livePauseFilters.includes(httpsFilter);
  const runtime = adblockRuntimeStatus({ ...snapshot, enabledRulesets: snapshot.enabledRulesets });
  const protectionActive = runtime === 'active' && !exceptionActive && !timedPauseActive;
  const pauseMismatch = Boolean(pauseEntry) !== timedPauseActive;
  return {
    eligible: true,
    hostname,
    disabledByUser,
    exceptionActive,
    protectionActive,
    applyWarning: disabledByUser !== exceptionActive || pauseMismatch || dynamicMismatch,
    timedPause: pauseEntry ? { expiresAt: pauseEntry.expiresAt } : null,
    customBlocked,
    customBlockedOverriddenByException: customBlocked && (disabledByUser || exceptionActive),
    canQuickBlock,
    httpsOnly: snapshot.httpsOnly,
    adblockEnabled: snapshot.enabled,
    adblockDesiredActive: flagsOn,
  };
}

function resolveApi(override?: Partial<DeclarativeNetRequestApi> | null): DeclarativeNetRequestApi | null {
  if (override !== undefined) {
    if (override && typeof override.getEnabledRulesets === 'function' && typeof override.updateEnabledRulesets === 'function') {
      return override as DeclarativeNetRequestApi;
    }
    return null;
  }
  try {
    const api = (globalThis as { chrome?: typeof chrome }).chrome?.declarativeNetRequest;
    if (api && typeof api.getEnabledRulesets === 'function' && typeof api.updateEnabledRulesets === 'function') {
      return api;
    }
  } catch (_) {
    // No DNR surface (older browser, restricted context): caller reports unavailable.
  }
  return null;
}

// Reconcile enabled static rulesets with settings. Writes only when the
// current set differs. Never throws: failures resolve to { ok: false } so
// service-worker startup cannot crash.
export async function syncAdblockRulesets(
  settings: AdblockSettingsView | null | undefined,
  apiOverride?: Partial<DeclarativeNetRequestApi> | null
): Promise<AdblockSyncResult> {
  const api = resolveApi(apiOverride);
  if (!api) return { ok: false, enabledRulesets: [], error: 'Declarative Net Request is unavailable.' };
  const wanted = desiredRulesets(settings);
  try {
    const current = await api.getEnabledRulesets();
    const wantedSet = new Set(wanted);
    const currentSet = new Set(Array.isArray(current) ? current : []);
    const enableRulesetIds = wanted.filter((id) => !currentSet.has(id));
    // Disable only Soterios ad/tracker rulesets; never touch other rulesets.
    const disableRulesetIds = [AD_RULESET_ID, TRACKER_RULESET_ID].filter((id) => !wantedSet.has(id) && currentSet.has(id));
    if (enableRulesetIds.length || disableRulesetIds.length) {
      await api.updateEnabledRulesets({ enableRulesetIds, disableRulesetIds });
    }
    return { ok: true, enabledRulesets: wanted };
  } catch (error) {
    return {
      ok: false,
      enabledRulesets: [],
      quotaError: isQuotaError(error),
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

// Normalize a persisted disabledSites map: keys re-normalized to exact
// hostnames (sorted for determinism), malformed keys dropped, entries
// without a usable timestamp given a stable epoch fallback.
export function normalizeDisabledSites(value: unknown): Record<string, { createdAt: string }> {
  const sites: Record<string, { createdAt: string }> = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return sites;
  // Normalize first, then insert in hostname order: equivalent stored maps
  // (differing only in case, trailing dots, or key order) canonicalize to
  // identical key sequences regardless of input ordering.
  const normalized: Array<[string, unknown]> = [];
  for (const key of Object.keys(value)) {
    const hostname = normalizeExceptionHostname(key);
    if (hostname) normalized.push([hostname, (value as Record<string, unknown>)[key]]);
  }
  normalized.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  for (const [hostname, entry] of normalized) {
    if (hostname in sites) continue;
    const createdAt = entry && typeof entry === 'object'
      ? (entry as Record<string, unknown>).createdAt
      : null;
    sites[hostname] = { createdAt: typeof createdAt === 'string' && createdAt ? createdAt : new Date(0).toISOString() };
  }
  return sites;
}

// Narrow patch application for UPDATE_SETTINGS. Only the three supported
// booleans are accepted; unknown fields, wrong types, and arbitrary ruleset
// IDs or DNR operations are ignored. Missing keys keep current values,
// including the existing disabledSites map (site exceptions change only
// through SET_ADBLOCK_SITE_EXCEPTION).
export function applyAdTrackerPatch(
  current: AdTrackerProtection,
  patch: unknown
): AdTrackerProtection {
  const next: AdTrackerProtection = {
    enabled: current.enabled,
    blockAds: current.blockAds,
    blockTrackers: current.blockTrackers,
    disabledSites: current.disabledSites,
  };
  if (!patch || typeof patch !== 'object') return next;
  const candidate = patch as Record<string, unknown>;
  for (const key of ['enabled', 'blockAds', 'blockTrackers'] as const) {
    if (typeof candidate[key] === 'boolean') next[key] = candidate[key];
  }
  return next;
}

export function applyFilteringControlsPatch(
  current: FilteringControls,
  patch: unknown
): FilteringControls {
  const next: FilteringControls = {
    httpsOnly: current.httpsOnly,
    blockedDomains: current.blockedDomains,
  };
  if (!patch || typeof patch !== 'object') return next;
  const candidate = patch as Record<string, unknown>;
  if (typeof candidate.httpsOnly === 'boolean') next.httpsOnly = candidate.httpsOnly;
  return next;
}

// Runtime protection status, derived from desired settings AND live DNR
// state — never from preference alone. 'active'/'on' wording is reserved
// for states where actual protection is confirmed running.
export type AdblockRuntimeStatus = 'active' | 'off' | 'inactive' | 'attention' | 'unavailable';

export function adblockRuntimeStatus(state: AdblockState | null | undefined): AdblockRuntimeStatus {
  if (!state || !state.available) return 'unavailable';
  const desired = new Set(desiredRulesets({
    adTrackerProtection: { enabled: state.enabled, blockAds: state.blockAds, blockTrackers: state.blockTrackers },
  }));
  const live: Set<string> = new Set(
    (Array.isArray(state.enabledRulesets) ? state.enabledRulesets : [])
      .filter((id) => id === AD_RULESET_ID || id === TRACKER_RULESET_ID)
  );
  if (desired.size !== live.size || [...desired].some((id) => !live.has(id))) return 'attention';
  if (desired.size > 0) return 'active';
  if (state.enabled === true) return 'inactive';
  return 'off';
}

// Pure view-model shared by popup and options so both render identical
// states. Preferences are preserved as-is; only the status pill and control
// enablement reflect the desired-vs-actual comparison.
export interface AdblockViewState {
  status: AdblockRuntimeStatus;
  controlsDisabled: boolean;
  globalChecked: boolean;
  adsChecked: boolean;
  trackersChecked: boolean;
  showApplyWarning: boolean;
}

export function adblockViewState(state: AdblockState | null | undefined): AdblockViewState {
  const status = adblockRuntimeStatus(state);
  const globalChecked = state?.enabled === true;
  const blockAds = state?.blockAds === true;
  const blockTrackers = state?.blockTrackers === true;
  if (status === 'unavailable') {
    // DNR itself is unreachable, so interaction stays disabled — but the
    // stored preferences are still displayed instead of blanked controls.
    return { status, controlsDisabled: true, globalChecked, adsChecked: blockAds, trackersChecked: blockTrackers, showApplyWarning: false };
  }
  if (status === 'off') {
    return { status, controlsDisabled: true, globalChecked, adsChecked: blockAds, trackersChecked: blockTrackers, showApplyWarning: false };
  }
  return {
    status,
    controlsDisabled: false,
    globalChecked,
    adsChecked: blockAds,
    trackersChecked: blockTrackers,
    showApplyWarning: status === 'attention',
  };
}

export function adblockStatusPresentation(status: AdblockRuntimeStatus): { label: string; className: string } {
  if (status === 'active') return { label: 'On', className: 'healthy' };
  if (status === 'off') return { label: 'Off', className: 'unknown' };
  if (status === 'inactive') return { label: 'Inactive', className: 'unknown' };
  if (status === 'attention') return { label: 'Needs attention', className: 'warn' };
  return { label: 'Unavailable', className: 'degraded' };
}

// Narrow state snapshot for popup/options. adsActive/trackersActive report
// the live ruleset state so the UI can distinguish intent from reality.
export async function getAdblockState(
  settings: AdblockSettingsView | null | undefined,
  apiOverride?: Partial<DeclarativeNetRequestApi> | null
): Promise<AdblockState> {
  const flags = readFlags(settings);
  const filtering = readFilteringControls(settings);
  const customBlockedCount = Object.keys(filtering.blockedDomains).length;
  const api = resolveApi(apiOverride);
  if (!api) {
    return {
      available: false,
      enabled: flags.enabled,
      blockAds: flags.blockAds,
      blockTrackers: flags.blockTrackers,
      adsActive: false,
      trackersActive: false,
      enabledRulesets: [],
      httpsOnly: filtering.httpsOnly,
      customBlockedCount,
      availableStaticRuleCount: null,
      lowHeadroom: false,
    };
  }
  try {
    const [enabled, headroom] = await Promise.all([
      api.getEnabledRulesets(),
      getStaticRuleHeadroom(apiOverride),
    ]);
    const live = new Set(Array.isArray(enabled) ? enabled : []);
    return {
      available: true,
      enabled: flags.enabled,
      blockAds: flags.blockAds,
      blockTrackers: flags.blockTrackers,
      adsActive: live.has(AD_RULESET_ID),
      trackersActive: live.has(TRACKER_RULESET_ID),
      enabledRulesets: [...live],
      httpsOnly: filtering.httpsOnly,
      customBlockedCount,
      availableStaticRuleCount: headroom.availableStaticRuleCount,
      lowHeadroom: headroom.lowHeadroom,
    };
  } catch (_) {
    return {
      available: false,
      enabled: flags.enabled,
      blockAds: flags.blockAds,
      blockTrackers: flags.blockTrackers,
      adsActive: false,
      trackersActive: false,
      enabledRulesets: [],
      httpsOnly: filtering.httpsOnly,
      customBlockedCount,
      availableStaticRuleCount: null,
      lowHeadroom: false,
    };
  }
}
