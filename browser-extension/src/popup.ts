import { ProtectionEvent, ProtectionVerdict, ProviderDescriptor, SettingsV2 } from './contracts';
import { AdblockSiteState, AdblockState, adblockStatusPresentation, adblockViewState } from './adblock';
import { applyTheme, formatContact, reasonLabel, send, setText } from './ui';

type PopupState = { settings: SettingsV2; display: { theme: any }; domain: string; verdict: ProtectionVerdict | null; providers: ProviderDescriptor[]; feed: { version: number; generatedAt: string; expiresAt: string; stale: boolean }; desktop: string };

function statusPresentation(verdict: ProtectionVerdict | null, confirmed: boolean) {
  if (!confirmed) return { label: 'Setup required', mark: '·', className: 'unknown' };
  if (!verdict || verdict.verdict === 'unknown') return { label: verdict?.reasons.includes('SITE_PAUSED') ? 'Paused' : 'Attention', mark: '?', className: 'warning' };
  if (verdict.verdict === 'danger') return { label: 'Threat indicator found', mark: '!', className: 'danger' };
  if (verdict.verdict === 'warning') return { label: 'Review advised', mark: '!', className: 'warning' };
  return { label: 'No known indicators found', mark: '✓', className: 'clear' };
}
type DesktopStatus = { state: 'connected' | 'standalone' | 'disabled' | 'permission_required'; privacyMode: boolean; capabilities: string[] };

function renderDesktopStatus(status: DesktopStatus): void {
  const pill = document.getElementById('desktop-status')!;
  const note = document.getElementById('desktop-note');
  const openBtn = document.getElementById('open-desktop-app') as HTMLButtonElement | null;
  const settingsLink = document.getElementById('desktop-settings-link') as HTMLAnchorElement | null;
  if (status.state === 'connected') {
    pill.textContent = 'Connected to Soterios';
    pill.className = 'status healthy';
    if (note) {
      note.hidden = !status.privacyMode;
      note.textContent = status.privacyMode ? 'Desktop Privacy Mode is active — optional online lookups are paused.' : '';
    }
    if (openBtn) { openBtn.hidden = false; openBtn.disabled = false; }
    if (settingsLink) settingsLink.hidden = true;
  } else if (status.state === 'standalone') {
    pill.textContent = 'Standalone';
    pill.className = 'status unknown';
    if (note) {
      note.hidden = false;
      note.textContent = 'Desktop closed — local checks and static blocking stay active.';
    }
    if (openBtn) { openBtn.hidden = false; openBtn.disabled = false; }
    if (settingsLink) settingsLink.hidden = true;
  } else if (status.state === 'permission_required') {
    pill.textContent = 'Permission needed';
    pill.className = 'status warning';
    if (note) { note.hidden = true; note.textContent = ''; }
    if (openBtn) openBtn.hidden = true;
    if (settingsLink) settingsLink.hidden = false;
  } else {
    pill.textContent = 'Desktop link disabled';
    pill.className = 'status unknown';
    if (note) { note.hidden = true; note.textContent = ''; }
    if (openBtn) openBtn.hidden = true;
    if (settingsLink) settingsLink.hidden = false;
  }
}

async function loadDesktopStatus(): Promise<void> {
  try {
    renderDesktopStatus(await send<DesktopStatus>('GET_DESKTOP_STATUS'));
  } catch (_) {
    renderDesktopStatus({ state: 'standalone', privacyMode: false, capabilities: [] });
  }
}

function renderState(state: PopupState): void {
  applyTheme(state.display.theme); setText('current-domain', state.domain || 'This browser page');
  const presentation = statusPresentation(state.verdict, Boolean(state.settings.onboarding.confirmedAt));
  setText('site-status', presentation.label); setText('state-mark', presentation.mark); setText('header-status', presentation.label);
  const header = document.getElementById('header-status')!; header.className = `status ${presentation.className}`;
  const reasons = state.verdict?.reasons || [];
  setText('site-reasons', reasons.length ? reasons.map(reasonLabel).join(' · ') : 'No known risks were found by the currently available protection signals. This is not a guarantee that a site is safe.');
  const feed = document.getElementById('feed-status')!; feed.textContent = state.feed.stale ? 'Stale' : `v${state.feed.version} · ${formatContact(state.feed.generatedAt)}`; feed.className = `status ${state.feed.stale ? 'degraded' : 'healthy'}`;
  if (state.desktop === 'not_enabled') renderDesktopStatus({ state: 'disabled', privacyMode: false, capabilities: [] });
  else if (state.desktop === 'permission_required') renderDesktopStatus({ state: 'permission_required', privacyMode: false, capabilities: [] });
  const paused = reasons.includes('SITE_PAUSED'); (document.getElementById('resume-site') as HTMLButtonElement).hidden = !paused; (document.getElementById('pause-hour') as HTMLButtonElement).hidden = paused; (document.getElementById('pause-site') as HTMLButtonElement).hidden = paused;
}
async function loadState(): Promise<void> { try { renderState(await send<PopupState>('GET_STATE')); } catch (error) { setText('site-status', 'Unavailable'); setText('site-reasons', error instanceof Error ? error.message : String(error)); } }

let adblockBusy = false;

function renderAdblock(state: AdblockState | null): void {
  const view = adblockViewState(state);
  const presentation = adblockStatusPresentation(view.status);
  const pill = document.getElementById('adblock-status')!;
  pill.textContent = presentation.label;
  pill.className = `status ${presentation.className}`;
  const enabledInput = document.getElementById('adblock-enabled') as HTMLInputElement;
  const adsInput = document.getElementById('adblock-ads') as HTMLInputElement;
  const trackersInput = document.getElementById('adblock-trackers') as HTMLInputElement;
  enabledInput.checked = view.globalChecked;
  adsInput.checked = view.adsChecked;
  trackersInput.checked = view.trackersChecked;
  // The global toggle always stays operable except when DNR itself is
  // unavailable; child toggles follow the view model.
  enabledInput.disabled = view.status === 'unavailable';
  adsInput.disabled = view.controlsDisabled;
  trackersInput.disabled = view.controlsDisabled;
  const warning = document.getElementById('adblock-warning')!;
  const showWarning = view.showApplyWarning || Boolean(state?.dynamicError);
  warning.hidden = !showWarning;
  if (showWarning) warning.textContent = 'The settings could not be fully applied. Some filtering rules may not be active.';
  const headroom = document.getElementById('adblock-headroom-warning');
  if (headroom) {
    const showHeadroom = Boolean(state && (state.quotaError || state.lowHeadroom));
    headroom.hidden = !showHeadroom;
    if (showHeadroom && state) {
      headroom.textContent = state.quotaError
        ? "Chrome's shared static-ruleset quota across extensions was reached. Some filter rules may not be active."
        : `Chrome's shared static-ruleset headroom across extensions is low (${(state.availableStaticRuleCount ?? 0).toLocaleString()} rules remaining).`;
    }
  }
}

async function loadAdblock(): Promise<void> {
  try {
    renderAdblock(await send<AdblockState>('GET_ADBLOCK_STATE'));
  } catch (_) {
    renderAdblock(null);
  }
}

async function updateAdblock(patch: { enabled?: boolean; blockAds?: boolean; blockTrackers?: boolean }): Promise<void> {
  if (adblockBusy) return;
  adblockBusy = true;
  try {
    await send('UPDATE_SETTINGS', { adTrackerProtection: patch });
  } catch (_) {
    // Fall through to the authoritative refresh below so the UI reflects
    // actual state instead of the attempted change.
  } finally {
    // Refresh both authoritative states: a global/category change can alter
    // per-site eligibility, so the site row must reload too instead of going
    // stale until the popup reopens. Both loaders degrade internally.
    await Promise.all([loadAdblock(), loadAdblockSite()]);
    adblockBusy = false;
  }
}

let adblockSiteHostname: string | null = null;
let adblockQuickBlockHost: string | null = null;
let adblockQuickBlocked = false;

function formatPauseLabel(timedPause: { expiresAt: number | null }): string {
  if (timedPause.expiresAt === null) return 'Paused for this session';
  const time = new Date(timedPause.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return `Paused until ${time}`;
}

function renderAdblockSite(state: AdblockSiteState | null): void {
  const pill = document.getElementById('adblock-site-status')!;
  const toggle = document.getElementById('adblock-site-toggle') as HTMLInputElement;
  const host = document.getElementById('adblock-site-host')!;
  const note = document.getElementById('adblock-site-note')!;
  const pauseBanner = document.getElementById('adblock-temp-pause-banner');
  const pauseText = document.getElementById('adblock-temp-pause-text');
  const pauseActions = document.getElementById('adblock-pause-actions');
  const quickBlockBtn = document.getElementById('adblock-quick-block') as HTMLButtonElement | null;

  if (quickBlockBtn) {
    if (state?.canQuickBlock && state.hostname) {
      adblockQuickBlockHost = state.hostname;
      adblockQuickBlocked = Boolean(state.customBlocked);
      quickBlockBtn.hidden = false;
      quickBlockBtn.disabled = false;
      quickBlockBtn.textContent = adblockQuickBlocked ? `Unblock ${state.hostname}` : `Block ${state.hostname}`;
    } else {
      adblockQuickBlockHost = null;
      adblockQuickBlocked = false;
      quickBlockBtn.hidden = true;
    }
  }

  if (!state || !state.eligible || !state.hostname) {
    pill.textContent = 'Unavailable';
    pill.className = 'status degraded';
    toggle.checked = false;
    toggle.disabled = true;
    host.textContent = '';
    note.hidden = false;
    note.textContent = 'Site controls require an HTTP or HTTPS page with filtering enabled.';
    if (pauseBanner) pauseBanner.hidden = true;
    if (pauseActions) pauseActions.hidden = true;
    adblockSiteHostname = null;
    return;
  }
  adblockSiteHostname = state.hostname;
  host.textContent = state.hostname;
  // Checked means protection applies (no exception); unchecking creates an
  // exact-host exception for the displayed hostname only.
  toggle.checked = !state.disabledByUser;
  toggle.disabled = false;
  const notes: string[] = [];
  if (state.timedPause) {
    pill.textContent = 'Paused';
    pill.className = 'status warning';
    if (pauseBanner && pauseText) {
      pauseText.textContent = formatPauseLabel(state.timedPause);
      pauseBanner.hidden = false;
    }
    if (pauseActions) pauseActions.hidden = true;
  } else {
    if (pauseBanner) pauseBanner.hidden = true;
    if (pauseActions) pauseActions.hidden = state.disabledByUser;
    if (state.exceptionActive) {
      pill.textContent = 'Off';
      pill.className = 'status unknown';
    } else if (state.protectionActive) {
      pill.textContent = 'On';
      pill.className = 'status healthy';
    } else if (!state.applyWarning && !state.adblockDesiredActive && (state.httpsOnly || state.customBlocked)) {
      pill.textContent = 'On (custom)';
      pill.className = 'status healthy';
    } else {
      pill.textContent = 'Needs attention';
      pill.className = 'status warn';
    }
  }
  if (state.customBlockedOverriddenByException) {
    notes.push('This domain is on your personal blocklist, but your site exception overrides the block.');
  }
  if (state.applyWarning) {
    notes.push('The site setting could not be confirmed. Check its status and try again.');
  }
  note.hidden = notes.length === 0;
  note.textContent = notes.join(' ');
}

async function loadAdblockSite(): Promise<void> {
  try {
    renderAdblockSite(await send<AdblockSiteState>('GET_ADBLOCK_SITE_STATE'));
  } catch (_) {
    renderAdblockSite(null);
  }
}

async function updateAdblockSite(disabled: boolean): Promise<void> {
  if (adblockBusy || !adblockSiteHostname) return;
  adblockBusy = true;
  try {
    // The background returns the fresh authoritative site state.
    renderAdblockSite(await send<AdblockSiteState>('SET_ADBLOCK_SITE_EXCEPTION', {
      hostname: adblockSiteHostname,
      disabled,
    }));
  } catch (_) {
    await loadAdblockSite();
  } finally {
    adblockBusy = false;
  }
}

async function setTimedSitePause(duration: '15m' | '1h' | 'session' | 'resume'): Promise<void> {
  if (adblockBusy || !adblockSiteHostname) return;
  adblockBusy = true;
  let actionError: string | null = null;
  try {
    renderAdblockSite(await send<AdblockSiteState>('SET_TIMED_SITE_PAUSE', {
      hostname: adblockSiteHostname,
      duration,
    }));
  } catch (error) {
    actionError = error instanceof Error ? error.message : String(error);
  } finally {
    await loadAdblock();
    if (actionError) {
      const note = document.getElementById('adblock-site-note');
      if (note) { note.hidden = false; note.textContent = actionError; }
    }
    adblockBusy = false;
  }
}

async function toggleQuickBlock(): Promise<void> {
  if (adblockBusy || !adblockQuickBlockHost) return;
  adblockBusy = true;
  let actionError: string | null = null;
  try {
    const result = await send<{ ok?: boolean; error?: string }>('SET_CUSTOM_BLOCKED_DOMAIN', {
      hostname: adblockQuickBlockHost,
      blocked: !adblockQuickBlocked,
    });
    if (result?.ok === false) {
      actionError = result.error || 'Could not apply the domain block rule.';
    }
  } catch (error) {
    actionError = error instanceof Error ? error.message : String(error);
  } finally {
    await Promise.all([loadAdblock(), loadAdblockSite()]);
    if (actionError) {
      const note = document.getElementById('adblock-site-note');
      if (note) { note.hidden = false; note.textContent = actionError; }
    }
    adblockBusy = false;
  }
}
async function loadActivity(): Promise<void> {
  const { events } = await send<{ events: ProtectionEvent[] }>('GET_HISTORY'); const container = document.getElementById('recent-activity')!; container.replaceChildren();
  if (!events.length) { const empty = document.createElement('div'); empty.className = 'empty'; empty.textContent = 'No findings recorded.'; container.appendChild(empty); return; }
  for (const event of events.slice(0, 5)) { const item = document.createElement('article'); item.className = 'history-item'; const title = document.createElement('h3'); title.textContent = reasonLabel(event.reasonCodes[0] || event.category); const meta = document.createElement('div'); meta.className = 'history-meta'; meta.textContent = `${event.domain || 'Unknown site'} · ${new Date(event.timestamp).toLocaleString()}`; item.append(title, meta); container.appendChild(item); }
}
document.querySelectorAll<HTMLButtonElement>('.tab').forEach((tab) => tab.addEventListener('click', () => { document.querySelectorAll<HTMLButtonElement>('.tab').forEach((candidate) => candidate.setAttribute('aria-selected', String(candidate === tab))); document.querySelectorAll<HTMLElement>('.view').forEach((view) => { view.hidden = view.id !== tab.dataset.view; }); if (tab.dataset.view === 'activity-view') void loadActivity(); }));
const passwordInput = document.getElementById('password-input') as HTMLInputElement;
passwordInput.addEventListener('input', async () => { const result = await send<{ score: number; label: string; suggestions: string[] }>('ANALYZE_PASSWORD', { password: passwordInput.value }); (document.getElementById('strength-meter') as HTMLElement).style.width = `${result.score * 25}%`; setText('strength-result', `${result.label}. ${result.suggestions.join(' ')}`); });
document.getElementById('check-password')!.addEventListener('click', async () => { const output = document.getElementById('hibp-result')!; output.hidden = false; output.textContent = 'Checking password…'; try { const result = await send<{ hibp: { found: boolean; count: number } | null; serviceState: string }>('CHECK_PASSWORD', { password: passwordInput.value }); output.className = `notice ${result.hibp?.found ? 'danger' : ''}`; output.textContent = result.hibp?.found ? `Seen ${result.hibp.count.toLocaleString()} times in the breach corpus. Change it anywhere you use it.` : result.hibp ? 'No match found in the breach corpus. A clean result does not prove that the password is safe.' : result.serviceState === 'desktop_privacy_mode' ? 'HIBP is paused while desktop Privacy Mode is active.' : `HIBP is ${result.serviceState.replaceAll('_', ' ')}.`; } catch (error) { output.className = 'notice warning'; output.textContent = error instanceof Error ? error.message : String(error); } });
document.getElementById('generate')!.addEventListener('click', async () => { const mode = (document.getElementById('generator-mode') as HTMLSelectElement).value; const result = await send<{ value: string }>('GENERATE_PASSWORD', { mode, length: 20, words: 5 }); (document.getElementById('generated-value') as HTMLInputElement).value = result.value; });
document.getElementById('copy-generated')!.addEventListener('click', async () => { const field = document.getElementById('generated-value') as HTMLInputElement; if (field.value) await navigator.clipboard.writeText(field.value); setText('copy-generated', field.value ? 'Copied' : 'Generate first'); });
document.getElementById('on-demand')!.addEventListener('click', async () => { await send('RUN_ON_DEMAND'); window.close(); });
document.getElementById('pause-hour')!.addEventListener('click', async () => { await send('PAUSE_SITE', { duration: 'hour' }); await loadState(); }); document.getElementById('pause-site')!.addEventListener('click', async () => { await send('PAUSE_SITE', { duration: 'indefinite' }); await loadState(); }); document.getElementById('resume-site')!.addEventListener('click', async () => { await send('RESUME_SITE'); await loadState(); });
document.getElementById('open-history')!.addEventListener('click', () => chrome.tabs.create({ url: chrome.runtime.getURL('activity.html') })); void loadState();
(document.getElementById('adblock-enabled') as HTMLInputElement).addEventListener('change', (event) => void updateAdblock({ enabled: (event.target as HTMLInputElement).checked }));
(document.getElementById('adblock-ads') as HTMLInputElement).addEventListener('change', (event) => void updateAdblock({ blockAds: (event.target as HTMLInputElement).checked }));
(document.getElementById('adblock-trackers') as HTMLInputElement).addEventListener('change', (event) => void updateAdblock({ blockTrackers: (event.target as HTMLInputElement).checked }));
(document.getElementById('adblock-site-toggle') as HTMLInputElement).addEventListener('change', (event) => void updateAdblockSite(!(event.target as HTMLInputElement).checked));
document.getElementById('adblock-pause-15m')?.addEventListener('click', () => void setTimedSitePause('15m'));
document.getElementById('adblock-pause-1h')?.addEventListener('click', () => void setTimedSitePause('1h'));
document.getElementById('adblock-pause-session')?.addEventListener('click', () => void setTimedSitePause('session'));
document.getElementById('adblock-temp-pause-resume')?.addEventListener('click', () => void setTimedSitePause('resume'));
document.getElementById('adblock-quick-block')?.addEventListener('click', () => void toggleQuickBlock());
document.getElementById('open-desktop-app')?.addEventListener('click', async (event) => {
  const button = event.currentTarget as HTMLButtonElement;
  button.disabled = true;
  try {
    const res = await send<{ ok: boolean; reason?: string }>('OPEN_DESKTOP_APP');
    if (!res.ok) {
      const note = document.getElementById('desktop-note');
      if (note) {
        note.hidden = false;
        note.textContent = res.reason === 'not_installed'
          ? 'Soterios desktop executable was not found.'
          : res.reason === 'permission_required'
            ? 'Grant native messaging permission in Desktop settings first.'
            : 'Could not open the Soterios desktop app.';
      }
    }
  } finally {
    button.disabled = false;
  }
});
void loadDesktopStatus();
void loadAdblock();
void loadAdblockSite();
const generatorHeading = document.querySelector('#tools-view .card:nth-child(2) h2');
if (generatorHeading) generatorHeading.textContent = 'Password/passphrase generator';
