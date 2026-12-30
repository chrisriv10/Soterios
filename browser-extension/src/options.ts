import { ProviderDescriptor, ProviderId, SettingsV2, THEME_KEYS, ThemeKey } from './contracts';
import { AdblockState, adblockStatusPresentation, adblockViewState } from './adblock';
import { PROVIDERS } from './providers';
import { applyTheme, downloadJson, formatContact, send, setText } from './ui';

let settings: SettingsV2;
let currentTheme: ThemeKey = 'system';

const themeColors: Record<ThemeKey, [string, string]> = {
  system: ['#f5f7fb', '#1d4ed8'], dark: ['#0b0e14', '#58a6ff'], light: ['#f5f7fb', '#2563eb'],
  sunset: ['#1c1214', '#f97316'], violet: ['#140f1f', '#8b5cf6'], crimson: ['#020202', '#dc2626'],
  terminal: ['#010201', '#16a34a'],
  ocean: ['#07131f', '#2dd4bf'], emerald: ['#0a1f17', '#32e06f'], midnight: ['#0a0e1a', '#38bdf8'],
  bumblebee: ['#0c0b08', '#facc15'], monochrome: ['#0a0a0a', '#e5e5e5'], rose: ['#1a1216', '#f472b6'], aurora: ['#0b1220', '#7dd3fc'],
  sand: ['#f6ecd8', '#c2571b'], cyber: ['#05030a', '#ff00ff'], mint: ['#08120a', '#86efac']
};

function showProviderMessage(message: string, warning = false): void {
  const element = document.getElementById('provider-message')!; element.hidden = false; element.textContent = message; element.className = `notice${warning ? ' warning' : ''}`;
}

function renderProviders(providers: ProviderDescriptor[]): void {
  for (const provider of providers) {
    const health = document.getElementById(`health-${provider.id}`)!; health.textContent = provider.health.replace('_', ' '); health.className = `status ${provider.health}`;
    setText(`contact-${provider.id}`, formatContact(provider.lastContact));
    (document.getElementById(`provider-${provider.id}`) as HTMLInputElement).checked = provider.enabled;
  }
}

function renderSites(): void {
  const container = document.getElementById('sites-list')!; container.replaceChildren();
  const entries = Object.entries(settings.sites).filter(([, rule]) => rule.pausedUntil === null || Date.parse(rule.pausedUntil) > Date.now());
  if (!entries.length) { const empty = document.createElement('div'); empty.className = 'empty'; empty.textContent = 'No paused sites.'; container.appendChild(empty); return; }
  for (const [domain, rule] of entries) {
    const row = document.createElement('div'); row.className = 'row history-item';
    const copy = document.createElement('div'); const title = document.createElement('h3'); title.textContent = domain; const note = document.createElement('div'); note.className = 'history-meta'; note.textContent = rule.pausedUntil ? `Paused until ${new Date(rule.pausedUntil).toLocaleString()}` : 'Paused indefinitely'; copy.append(title, note);
    const resume = document.createElement('button'); resume.className = 'button small'; resume.textContent = 'Resume'; resume.addEventListener('click', async () => { await send('RESUME_SITE', { domain }); delete settings.sites[domain]; renderSites(); });
    row.append(copy, resume); container.appendChild(row);
  }
}

function renderThemes(): void {
  const grid = document.getElementById('theme-grid')!; grid.replaceChildren();
  for (const theme of THEME_KEYS) {
    const label = document.createElement('label'); label.className = 'theme-choice';
    const input = document.createElement('input'); input.type = 'radio'; input.name = 'theme'; input.value = theme; input.checked = theme === currentTheme;
    const tile = document.createElement('span'); tile.className = 'theme-tile'; const swatch = document.createElement('span'); swatch.className = 'theme-swatch'; swatch.style.setProperty('--tile-bg', themeColors[theme][0]); swatch.style.setProperty('--tile-accent', themeColors[theme][1]); const name = document.createElement('span'); name.textContent = theme === 'system' ? 'System (recommended)' : theme.replaceAll('-', ' '); tile.append(swatch, name); label.append(input, tile);
    input.addEventListener('change', async () => { currentTheme = theme; applyTheme(theme); await chrome.storage.sync.set({ displaySettingsV2: { theme, compactPopup: false } }); });
    grid.appendChild(label);
  }
}

async function update(patch: unknown): Promise<void> {
  const result = await send<{ settings: SettingsV2; providers: ProviderDescriptor[] }>('UPDATE_SETTINGS', patch); settings = result.settings; renderProviders(result.providers);
}

let adblockBusy = false;

async function renderAdblockOptions(): Promise<void> {
  let state: AdblockState | null = null;
  try {
    state = await send<AdblockState>('GET_ADBLOCK_STATE');
  } catch (_) {
    state = null;
  }
  const view = adblockViewState(state);
  const presentation = adblockStatusPresentation(view.status);
  const pill = document.getElementById('adblock-options-status')!;
  pill.textContent = presentation.label;
  pill.className = `status ${presentation.className}`;
  const enabledInput = document.getElementById('adblock-opt-enabled') as HTMLInputElement;
  const adsInput = document.getElementById('adblock-opt-ads') as HTMLInputElement;
  const trackersInput = document.getElementById('adblock-opt-trackers') as HTMLInputElement;
  enabledInput.checked = view.globalChecked;
  adsInput.checked = view.adsChecked;
  trackersInput.checked = view.trackersChecked;
  enabledInput.disabled = view.status === 'unavailable';
  adsInput.disabled = view.controlsDisabled;
  trackersInput.disabled = view.controlsDisabled;
  const warning = document.getElementById('adblock-options-warning')!;
  warning.hidden = !view.showApplyWarning;
  if (view.showApplyWarning) warning.textContent = 'The settings could not be fully applied. Some ad or tracker requests may not be blocked.';
}

async function updateAdblock(patch: { enabled?: boolean; blockAds?: boolean; blockTrackers?: boolean }): Promise<void> {
  if (adblockBusy) return;
  adblockBusy = true;
  try {
    await send('UPDATE_SETTINGS', { adTrackerProtection: patch });
  } catch (_) {
    // Fall through to the authoritative refresh below.
  } finally {
    await renderAdblockOptions();
    adblockBusy = false;
  }
}

async function renderAdblockSiteExceptions(): Promise<void> {
  const container = document.getElementById('adblock-sites-list')!;
  let hosts: Array<{ hostname: string }> = [];
  try {
    const result = await send<{ hosts: Array<{ hostname: string }> }>('GET_ADBLOCK_SITE_EXCEPTIONS');
    hosts = Array.isArray(result.hosts) ? result.hosts : [];
  } catch (_) {
    hosts = [];
  }
  container.replaceChildren();
  if (!hosts.length) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = 'None.';
    container.appendChild(empty);
    return;
  }
  for (const entry of hosts) {
    const row = document.createElement('div');
    row.className = 'row history-item';
    const copy = document.createElement('div');
    const title = document.createElement('h3');
    title.textContent = entry.hostname;
    copy.append(title);
    const remove = document.createElement('button');
    remove.className = 'button small';
    remove.textContent = 'Remove';
    remove.setAttribute('aria-label', `Restore ad and tracker protection for ${entry.hostname}`);
    remove.addEventListener('click', async () => {
      try {
        await send('SET_ADBLOCK_SITE_EXCEPTION', { hostname: entry.hostname, disabled: false });
      } catch (_) {
        // Fall through to refresh for authoritative state.
      }
      await renderAdblockSiteExceptions();
      await renderAdblockOptions();
    });
    row.append(copy, remove);
    container.appendChild(row);
  }
}

async function refresh(): Promise<void> {
  const state = await send<{ settings: SettingsV2; display: { theme: ThemeKey } }>('GET_SETTINGS'); settings = state.settings; currentTheme = state.display.theme; applyTheme(currentTheme);
  (document.getElementById('credential-protection') as HTMLInputElement).checked = settings.credentialProtection;
  (document.getElementById('online-global') as HTMLInputElement).checked = settings.onlineServices.enabled;
  (document.getElementById('history-enabled') as HTMLInputElement).checked = settings.history.enabled;
  (document.getElementById('desktop-sharing') as HTMLInputElement).checked = settings.desktop.sharingEnabled;
  const hasContinuous = await chrome.permissions.contains({ origins: ['http://*/*', 'https://*/*'] });
  setText('continuous-note', hasContinuous ? 'Enabled for HTTP and HTTPS sites.' : 'On-demand mode; no persistent site access.');
  (document.getElementById('grant-continuous') as HTMLButtonElement).hidden = hasContinuous; (document.getElementById('revoke-continuous') as HTMLButtonElement).hidden = !hasContinuous;
  renderProviders(await send<ProviderDescriptor[]>('GET_PROVIDER_DESCRIPTORS')); renderSites(); renderThemes();
  await renderAdblockOptions();
  await renderAdblockSiteExceptions();
  if (!settings.onboarding.confirmedAt) showProviderMessage('Online requests remain suspended until you confirm the first-run disclosure.', true);
}

document.getElementById('credential-protection')!.addEventListener('change', (event) => void update({ credentialProtection: (event.target as HTMLInputElement).checked }));
document.getElementById('adblock-opt-enabled')!.addEventListener('change', (event) => void updateAdblock({ enabled: (event.target as HTMLInputElement).checked }));
document.getElementById('adblock-opt-ads')!.addEventListener('change', (event) => void updateAdblock({ blockAds: (event.target as HTMLInputElement).checked }));
document.getElementById('adblock-opt-trackers')!.addEventListener('change', (event) => void updateAdblock({ blockTrackers: (event.target as HTMLInputElement).checked }));
document.getElementById('online-global')!.addEventListener('change', (event) => {
  const input = event.target as HTMLInputElement;
  const enabled = input.checked;
  const origins = enabled
    ? (Object.keys(PROVIDERS) as ProviderId[]).filter((id) => settings.onlineServices[id]).flatMap((id) => [...PROVIDERS[id].origins])
    : [];
  try {
    const permissionRequest = origins.length
      ? chrome.permissions.request({ origins })
      : Promise.resolve(true);
    void permissionRequest.then(async () => {
      await update({ onlineServices: { enabled } });
      showProviderMessage(enabled ? 'Online services follow the individual provider switches.' : 'All online protection services are off. In-flight requests were cancelled and provider permissions removed.');
    }).catch((error) => {
      input.checked = false;
      showProviderMessage(error instanceof Error ? error.message : String(error), true);
    });
  } catch (error) {
    input.checked = false;
    showProviderMessage(error instanceof Error ? error.message : String(error), true);
  }
});
for (const id of Object.keys(PROVIDERS) as ProviderId[]) {
  document.getElementById(`provider-${id}`)!.addEventListener('change', (event) => {
    const input = event.target as HTMLInputElement;
    const enabled = input.checked;
    try {
      const permissionRequest = enabled
        ? chrome.permissions.request({ origins: [...PROVIDERS[id].origins] })
        : Promise.resolve(true);
      void permissionRequest.then(async () => {
        await update({ onlineServices: { [id]: enabled } });
      }).catch((error) => {
        input.checked = false;
        showProviderMessage(error instanceof Error ? error.message : String(error), true);
      });
    } catch (error) {
      input.checked = false;
      showProviderMessage(error instanceof Error ? error.message : String(error), true);
    }
  });
}
document.getElementById('grant-continuous')!.addEventListener('click', () => {
  try {
    // Keep the permission request in this click handler so Chromium preserves
    // the user's gesture and shows the one-time all-sites permission prompt.
    const permissionRequest = chrome.permissions.request({ origins: ['http://*/*', 'https://*/*'] });
    void permissionRequest.then(async (granted) => {
      await send('REQUEST_CONTINUOUS_ACCESS', { granted });
      await refresh();
    }).catch((error) => {
      showProviderMessage(error instanceof Error ? error.message : String(error), true);
    });
  } catch (error) {
    showProviderMessage(error instanceof Error ? error.message : String(error), true);
  }
});
document.getElementById('revoke-continuous')!.addEventListener('click', async () => { await send('REVOKE_CONTINUOUS_ACCESS'); await refresh(); });
document.getElementById('history-enabled')!.addEventListener('change', (event) => void update({ history: { enabled: (event.target as HTMLInputElement).checked } }));
document.getElementById('save-google-key')!.addEventListener('click', async () => { const input = document.getElementById('google-key') as HTMLInputElement; try { await send('SET_GOOGLE_KEY', { key: input.value }); input.value = ''; showProviderMessage('Google Safe Browsing key saved in trusted local extension storage.'); } catch (error) { showProviderMessage(error instanceof Error ? error.message : String(error), true); } });
document.getElementById('desktop-sharing')!.addEventListener('change', (event) => {
  const input = event.target as HTMLInputElement;
  const checking = input.checked;
  const permissionRequest = checking
    ? chrome.permissions.request({ permissions: ['nativeMessaging'] })
    : chrome.permissions.remove({ permissions: ['nativeMessaging'] });
  void (async () => {
    let ok: boolean;
    try {
      ok = await permissionRequest;
    } catch (error) {
      input.checked = !checking;
      showProviderMessage(error instanceof Error ? error.message : String(error), true);
      return;
    }
    if (checking && !ok) { input.checked = false; return; }
    if (!checking && !ok) {
      input.checked = true;
      showProviderMessage('Could not remove the nativeMessaging permission.', true);
      return;
    }
    try {
      await update({ desktop: { sharingEnabled: checking } });
      setText('desktop-message', checking ? 'Minimal findings can be forwarded over the local named-pipe bridge.' : 'Desktop integration is optional and currently disabled.');
    } catch (error) {
      showProviderMessage(error instanceof Error ? error.message : String(error), true);
    }
  })();
});
document.getElementById('sync-desktop-theme')?.addEventListener('click', async (event) => {
  const button = event.currentTarget as HTMLButtonElement;
  button.disabled = true;
  try {
    const res = await send<{ ok: boolean; theme?: ThemeKey; reason?: string }>('SYNC_DESKTOP_THEME');
    if (res.ok && res.theme) {
      currentTheme = res.theme;
      applyTheme(currentTheme);
      renderThemes();
      setText('desktop-message', `Matched desktop theme (${res.theme}).`);
    } else if (res.reason === 'disabled') {
      setText('desktop-message', 'Enable desktop sharing above to match the Soterios desktop theme.');
    } else if (res.reason === 'permission_required') {
      setText('desktop-message', 'Native messaging permission is required to read the desktop theme.');
    } else if (res.reason === 'invalid_theme') {
      setText('desktop-message', 'The desktop app reported an unrecognized theme.');
    } else {
      setText('desktop-message', 'Soterios desktop is closed — keeping your current extension theme.');
    }
  } catch (error) {
    showProviderMessage(error instanceof Error ? error.message : String(error), true);
  } finally {
    button.disabled = false;
  }
});
document.getElementById('export-history')!.addEventListener('click', async () => downloadJson('soterios-findings.json', await send('EXPORT_HISTORY')));
document.getElementById('clear-history')!.addEventListener('click', async () => { if (confirm('Delete all local Soterios finding history?')) { await send('CLEAR_HISTORY'); showProviderMessage('Local finding history deleted.'); } });
void refresh();
