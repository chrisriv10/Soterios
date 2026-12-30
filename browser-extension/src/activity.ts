import { ProtectionEvent } from './contracts';
import { applyTheme, downloadJson, reasonLabel, send } from './ui';
function render(events: ProtectionEvent[]): void { const list = document.getElementById('history-list')!; list.replaceChildren(); if (!events.length) { const empty = document.createElement('div'); empty.className = 'empty'; empty.textContent = 'No findings recorded.'; list.appendChild(empty); return; } for (const event of events) { const item = document.createElement('article'); item.className = 'history-item'; const title = document.createElement('h3'); title.textContent = reasonLabel(event.reasonCodes[0] || event.category); const details = document.createElement('div'); details.className = 'subtle'; details.textContent = event.reasonCodes.map(reasonLabel).join(' · '); const meta = document.createElement('div'); meta.className = 'history-meta'; const severity = event.severity === 'danger' ? 'Critical' : event.severity === 'warning' ? 'Warning' : 'Info'; meta.textContent = `${event.domain || 'Unknown site'} · ${severity} · ${event.resolution} · ${new Date(event.timestamp).toLocaleString()}`; item.append(title, details, meta); list.appendChild(item); } }
async function load(): Promise<void> { const settings = await send<{ display: { theme: any } }>('GET_SETTINGS'); applyTheme(settings.display.theme); render((await send<{ events: ProtectionEvent[] }>('GET_HISTORY')).events); }
document.getElementById('open-desktop-app')?.addEventListener('click', async (event) => {
  const button = event.currentTarget as HTMLButtonElement;
  const notice = document.getElementById('activity-status');
  button.disabled = true;
  try {
    const res = await send<{ ok: boolean; reason?: string }>('OPEN_DESKTOP_APP');
    if (notice) {
      if (res.ok) {
        notice.hidden = true;
        notice.textContent = '';
      } else {
        notice.hidden = false;
        notice.textContent = res.reason === 'disabled'
          ? 'Desktop integration is disabled. Enable it in Settings to open Soterios from here.'
          : res.reason === 'permission_required'
            ? 'Native messaging permission is required. Enable desktop sharing in Settings.'
            : res.reason === 'not_installed'
              ? 'Soterios desktop executable was not found.'
              : 'Could not open the Soterios desktop app.';
      }
    }
  } catch (error) {
    if (notice) { notice.hidden = false; notice.textContent = error instanceof Error ? error.message : String(error); }
  } finally {
    button.disabled = false;
  }
});
document.getElementById('export-history')!.addEventListener('click', async () => downloadJson('soterios-findings.json', await send('EXPORT_HISTORY'))); document.getElementById('clear-history')!.addEventListener('click', async () => { if (confirm('Delete all local Soterios finding history?')) { await send('CLEAR_HISTORY'); render([]); } }); void load();
