window.Pages = window.Pages || {};

// Module-level cache so the expensive dashboard reads (security-overview
// tool call + health score) survive navigating away and back. Entries are
// invalidated on any mutation (ignore/restore/action, scan completion,
// RTP toggle) or expire after the TTL.
const dashboardCache = {
  overview: { ts: 0, data: null },
  health: { ts: 0, data: null }
};
const dashboardCacheTtl = 60_000; // 60 seconds

const DASHBOARD_CARD_SETTING = 'dashboard.cards';
const DASHBOARD_DEFAULT_CARD_IDS = Object.freeze([
  'last-scan', 'realtime-protection', 'threats-blocked', 'health-score', 'disk-health', 'network-firewall'
]);
const DASHBOARD_CARD_REGISTRY = Object.freeze([
  { id: 'last-scan', titleKey: 'dashboard.lastScan' },
  { id: 'realtime-protection', titleKey: 'dashboard.rtpTitle' },
  { id: 'threats-blocked', titleKey: 'dashboard.threatsBlocked' },
  { id: 'health-score', titleKey: 'dashboard.healthScore' },
  { id: 'system-temperatures', titleKey: 'thermal.title' },
  { id: 'disk-health', titleKey: 'diskHealth.title' },
  { id: 'device-cleanup', titleKey: 'dashboard.deviceCleanup' },
  { id: 'network-firewall', titleKey: 'dashboard.networkFirewallTitle' }
]);
const DASHBOARD_CARD_ID_SET = new Set(DASHBOARD_CARD_REGISTRY.map((card) => card.id));

function normalizeDashboardCardIds(value) {
  let parsed = value;
  if (typeof parsed === 'string') {
    try { parsed = JSON.parse(parsed); } catch (_) { return [...DASHBOARD_DEFAULT_CARD_IDS]; }
  }
  const candidates = Array.isArray(parsed) ? parsed : parsed?.cards;
  if (!Array.isArray(candidates)) return [...DASHBOARD_DEFAULT_CARD_IDS];
  const ids = [...new Set(candidates.filter((id) => typeof id === 'string' && DASHBOARD_CARD_ID_SET.has(id)))];
  return ids.length === 6 ? ids : [...DASHBOARD_DEFAULT_CARD_IDS];
}

function validateDashboardCardIds(ids) {
  if (!Array.isArray(ids)) return false;
  const unique = [...new Set(ids)];
  return unique.length === 6 && unique.every((id) => typeof id === 'string' && DASHBOARD_CARD_ID_SET.has(id));
}

function placeDashboardCard(ids, cardId, targetIndex) {
  if (!Array.isArray(ids) || !DASHBOARD_CARD_ID_SET.has(cardId) || !Number.isInteger(targetIndex) || targetIndex < 0 || targetIndex > 5) {
    return Array.isArray(ids) ? [...ids] : [...DASHBOARD_DEFAULT_CARD_IDS];
  }
  const draft = [...ids];
  const sourceIndex = draft.indexOf(cardId);
  if (sourceIndex === targetIndex) return draft;

  if (sourceIndex !== -1 && targetIndex < draft.length) {
    [draft[sourceIndex], draft[targetIndex]] = [draft[targetIndex], draft[sourceIndex]];
    return draft;
  }

  if (sourceIndex !== -1) {
    draft.splice(sourceIndex, 1);
    draft.splice(Math.min(targetIndex, draft.length), 0, cardId);
    return draft;
  }

  if (draft.length >= 6) draft[targetIndex] = cardId;
  else draft.splice(Math.min(targetIndex, draft.length), 0, cardId);
  return draft;
}

window.DashboardCards = Object.freeze({
  registry: DASHBOARD_CARD_REGISTRY,
  defaults: [...DASHBOARD_DEFAULT_CARD_IDS],
  normalize: normalizeDashboardCardIds,
  validate: validateDashboardCardIds,
  place: placeDashboardCard
});

function invalidateDashboardCache() {
  dashboardCache.overview = { ts: 0, data: null };
  dashboardCache.health = { ts: 0, data: null };
}

// Shared invalidation hook for other pages whose mutations feed the
// dashboard's cached reads (e.g. the firewall profile toggle changes the
// firewall status the health score is computed from).
window.DashboardCache = { invalidate: invalidateDashboardCache };

window.Pages['dashboard'] = {
  cleanups: [],
  destroy() {
    this.cleanups.forEach(fn => fn());
    this.cleanups = [];
  },
  async render(container) {
    const t = (key, vars) => window.I18n?.t(key, vars) ?? key;
    let alive = true;
    this.cleanups.push(() => { alive = false; });

    let selectedCardIds = [...DASHBOARD_DEFAULT_CARD_IDS];
    try {
      selectedCardIds = normalizeDashboardCardIds(await window.api.invoke('db:getSetting', DASHBOARD_CARD_SETTING, null));
    } catch (_) {
      // First launch and unreadable old settings use the stable default layout.
    }
    if (!alive) return;

    function hasView() {
      return alive && document.body.contains(container);
    }

    // Warning metadata for security-overview tool. Single source of truth:
    // each entry is keyed by the raw warning title and carries both the i18n
    // keys used to translate it and the action button used to resolve it.
    const warningActions = {
      'Real-time protection is disabled': {
        title: 'dashboard.warn.rtpDisabled.title',
        detail: 'dashboard.warn.rtpDisabled.detail',
        label: 'dashboard.action.enableRtp',
        handler: async () => {
          await window.api.invoke('rtp:toggle', true);
          await window.api.invoke('db:setSetting', 'feature.realtimeProtection', true);
        }
      },
      'Folder watch is disabled': {
        title: 'dashboard.warn.folderWatchDisabled.title',
        detail: 'dashboard.warn.folderWatchDisabled.detail',
        label: 'dashboard.action.enableFolderWatch',
        handler: async () => {
          await window.api.invoke('db:setSetting', 'feature.folderWatch', true);
        }
      },
      'Suspicious network alerts are disabled': {
        title: 'dashboard.warn.networkAlertsDisabled.title',
        detail: 'dashboard.warn.networkAlertsDisabled.detail',
        label: 'dashboard.action.enableNetworkAlerts',
        handler: async () => {
          await window.api.invoke('db:setSetting', 'feature.networkAlerts', true);
        }
      },
      'Network traffic history is disabled': {
        title: 'dashboard.warn.networkTrafficHistoryDisabled.title',
        detail: 'dashboard.warn.networkTrafficHistoryDisabled.detail',
        label: 'dashboard.action.enableHistory',
        handler: async () => {
          await window.api.invoke('db:setSetting', 'feature.networkTrafficHistory', true);
        }
      },
      'Auto-generate reports is disabled': {
        title: 'dashboard.warn.autoReportsDisabled.title',
        detail: 'dashboard.warn.autoReportsDisabled.detail',
        label: 'dashboard.action.enableReports',
        handler: async () => {
          await window.api.invoke('db:setSetting', 'feature.autoReports', true);
        }
      },
      'Scan history is disabled': {
        title: 'dashboard.warn.scanHistoryDisabled.title',
        detail: 'dashboard.warn.scanHistoryDisabled.detail',
        label: 'dashboard.action.enableHistory',
        handler: async () => {
          await window.api.invoke('db:setSetting', 'feature.scanHistory', true);
        }
      },
      'External lookups are disabled': {
        title: 'dashboard.warn.externalLookupsDisabled.title',
        detail: 'dashboard.warn.externalLookupsDisabled.detail',
        label: 'dashboard.action.enableLookups',
        handler: async () => {
          await window.api.invoke('db:setSetting', 'feature.externalLookups', true);
        }
      },
      'Geolocation heat map is disabled': {
        title: 'dashboard.warn.geoLookupDisabled.title',
        detail: 'dashboard.warn.geoLookupDisabled.detail',
        label: 'dashboard.action.enableGeo',
        handler: async () => {
          await window.api.invoke('db:setSetting', 'feature.geoLookup', true);
        }
      },
      'Network perimeter map is disabled': {
        title: 'dashboard.warn.perimeterMapDisabled.title',
        detail: 'dashboard.warn.perimeterMapDisabled.detail',
        label: 'dashboard.action.enableMap',
        handler: async () => {
          await window.api.invoke('db:setSetting', 'feature.networkPerimeterMap', true);
        }
      },
      'ClamAV definitions are outdated': {
        title: 'dashboard.warn.definitionsOutdated.title',
        detail: 'dashboard.warn.definitionsOutdated.detail',
        label: 'dashboard.action.updateDefinitions',
        handler: async () => {
          const res = await window.api.invoke('scan:updateDefinitions');
          if (res && !res.success) throw new Error(res.error || t('scanner.defsUpdateFailed'));
        }
      },
      'Windows Firewall is disabled': {
        title: 'dashboard.warn.firewallDisabled.title',
        detail: 'dashboard.warn.firewallDisabled.detail',
        label: 'dashboard.action.enableFirewall',
        handler: async () => {
          const res = await window.api.invoke('firewall:enableAll');
          if (res && !res.success) {
            throw new Error((res.errors || []).map((e) => e.profile).join(', ') || t('common.failed'));
          }
        }
      },
      'High memory usage detected': {
        title: 'dashboard.warn.highMemory.title',
        detail: 'dashboard.warn.highMemory.detail',
        label: 'dashboard.action.runCleanup',
        handler: async () => {
          await Api.runTool('run-script', { scriptId: 'clear-temp-files' });
        }
      },
      'High CPU usage detected': {
        title: 'dashboard.warn.highCpu.title',
        detail: 'dashboard.warn.highCpu.detail',
        label: 'dashboard.action.runCleanup',
        handler: async () => {
          await Api.runTool('run-script', { scriptId: 'clear-temp-files' });
        }
      },
      'Low disk space': {
        title: 'dashboard.warn.lowDisk.title',
        detail: 'dashboard.warn.lowDisk.detail',
        label: 'dashboard.action.diskCleanup',
        handler: async () => {
          await Api.runTool('run-script', { scriptId: 'large-files-report' });
        }
      }
    };

    function translateWarning(w) {
      const meta = warningActions[w.title];
      if (meta) return { ...w, title: t(meta.title), detail: t(meta.detail) };
      return w;
    }

    container.innerHTML = `
      <header class="page-header">
        <div style="display:flex; align-items:center; justify-content:space-between; gap:12px; flex-wrap:wrap;">
          <div>
            <h1 class="page-title">${escapeHtml(t('dashboard.title'))}</h1>
            <p class="page-subtitle">${escapeHtml(t('dashboard.subtitle'))}</p>
          </div>
          <div class="dashboard-header-actions">
          <button id="btnCustomizeDashboard" class="btn" type="button">${escapeHtml(t('dashboard.cards.customize'))}</button>
          <button id="btnRefreshDashboard" class="btn btn-secondary" style="font-size:0.85rem; padding:6px 12px;" title="${escapeHtml(t('dashboard.refreshTooltip'))}">
            ${escapeHtml(t('dashboard.refresh'))}
          </button>
          </div>
        </div>
      </header>
      <div id="dashboardContent" style="overflow-y:auto; margin-right:8px; padding-right:8px;">
<div class="dashboard-grid">
          <!-- Last Scan -->
          <div class="card" data-dashboard-card="last-scan">
            <div class="status-card">
              <div class="status-icon info">
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
              </div>
              <div class="status-info">
                <h3>${escapeHtml(t('dashboard.lastScan'))}</h3>
                <div class="value" id="lastScanTime">${escapeHtml(t('dashboard.lastScanLoading'))}</div>
              </div>
            </div>
            <div style="margin-top: 16px; display: flex; gap: 12px;">
              <button class="btn btn-primary" id="btnQuickScan">${escapeHtml(t('dashboard.quickScan'))}</button>
              <button class="btn" id="btnFullScan">${escapeHtml(t('dashboard.fullScan'))}</button>
            </div>
            <div id="clamavUnavailableNote" class="dashboard-inline-note" role="status" hidden></div>
          </div>

          <!-- Protection Status -->
          <div class="card" data-dashboard-card="realtime-protection">
            <div class="status-card">
              <div class="status-icon safe" id="rtpIcon">
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><polyline points="9 12 11 14 15 10"/></svg>
              </div>
              <div class="status-info">
                <h3>${escapeHtml(t('dashboard.rtpTitle'))}</h3>
                <div class="value" id="rtpStatusText">${escapeHtml(t('dashboard.rtpActive'))}</div>
              </div>
            </div>
            <div style="margin-top: 16px;">
              <button class="btn" id="btnToggleRtp">${escapeHtml(t('dashboard.rtpDisable'))}</button>
            </div>
          </div>

<!-- Threats Blocked -->
          <div class="card" data-dashboard-card="threats-blocked">
            <div class="status-card">
              <div class="status-icon danger">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none"
 stroke="currentColor" stroke-width="2"
 stroke-linecap="round" stroke-linejoin="round">

  <!-- virus body -->
  <circle cx="12" cy="12" r="5"/>

  <!-- spikes -->
  <path d="M12 2v3"/>
  <path d="M12 19v3"/>
  <path d="M2 12h3"/>
  <path d="M19 12h3"/>

  <path d="M5.6 5.6l2.1 2.1"/>
  <path d="M18.3 18.3l-2.1-2.1"/>
  <path d="M18.3 5.6l-2.1 2.1"/>
  <path d="M5.6 18.3l2.1-2.1"/>

  <!-- inner details -->
  <circle cx="10" cy="10" r=".5"/>
  <circle cx="14.5" cy="10.5" r=".5"/>
  <circle cx="13" cy="14.5" r=".5"/>
  <circle cx="9.5" cy="14" r=".5"/>

</svg>
              </div>
              <div class="status-info">
                <h3>${escapeHtml(t('dashboard.threatsBlocked'))}</h3>
                <div class="value" id="threatsCount">0</div>
              </div>
            </div>
            <div style="margin-top: 16px;">
              <button class="btn" id="btnViewQuarantine">${escapeHtml(t('dashboard.viewQuarantine'))}</button>
            </div>
          </div>

          <div class="card" id="healthCard" data-dashboard-card="health-score" style="cursor:pointer;" title="${escapeHtml(t('dashboard.healthClickDetails'))}">
            <div class="status-card">
              <div class="status-icon info" id="healthIcon">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none"
 stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">

  <rect x="3" y="4" width="18" height="13" rx="2"/>
  <path d="M8 21h8"/>
  <path d="M12 17v4"/>
  <path d="m8 11 2 2 5-5"/>
</svg>
              </div>
              <div class="status-info">
                <h3>${escapeHtml(t('dashboard.healthScore'))}</h3>
                <div class="value" id="healthScore">${escapeHtml(t('common.loading'))}</div>
              </div>
            </div>
            <div id="healthDetail" class="page-subtitle" style="margin-top:12px; font-size:0.85rem;">${escapeHtml(t('dashboard.healthCalculating'))}</div>
            <div class="page-subtitle" style="margin-top:8px; font-size:0.75rem; color:var(--accent-primary);">${escapeHtml(t('dashboard.healthClickDetails'))}</div>
          </div>

          <div class="card" id="thermalCard" data-dashboard-card="system-temperatures">
            <div class="status-card">
              <div class="status-icon info">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none"
stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M12 2v20"/>
  <path d="M8 6l-3 3"/>
  <path d="M16 6l3 3"/>
  <path d="M5 13a7 7 0 0 0 14 0"/>
  <path d="M12 13v5"/>
</svg>
              </div>
              <div class="status-info">
                <h3>${escapeHtml(t('thermal.title'))}</h3>
                <div class="value" id="thermalCpu">${escapeHtml(t('common.loading'))}</div>
              </div>
            </div>
            <div id="thermalGpus" class="page-subtitle" style="margin-top:12px; font-size:0.85rem;"></div>
            <div style="margin-top:10px;">
              <button type="button" class="btn btn-xs" id="btnViewSpikes">${escapeHtml(t('thermal.viewSpikes'))}</button>
            </div>
          </div>

          <div class="card" id="diskHealthCard" data-dashboard-card="disk-health">
            <div class="status-card">
              <div class="status-icon info" id="diskHealthIcon">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none"
stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <rect x="3" y="5" width="18" height="12" rx="2"/>
  <path d="M7 21h10"/>
  <circle cx="12" cy="11" r="3"/>
</svg>
              </div>
              <div class="status-info">
                <h3>${escapeHtml(t('diskHealth.title'))}</h3>
                <div class="value" id="diskHealthSummary">${escapeHtml(t('common.loading'))}</div>
              </div>
            </div>
            <div id="diskHealthRows" class="page-subtitle" style="margin-top:12px; font-size:0.85rem;"></div>
          </div>

<!-- Device Cleanup -->
          <div class="card dashboard-device-cleanup" data-dashboard-card="device-cleanup">
            <div class="status-card">
              <div class="status-icon info">
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none"
 stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M9 2V1M15 2v1"/>
    <path d="M10 12v8M14 12v8M10 16h4"/>
  </svg>
              </div>
              <div class="status-info">
                <h3>${escapeHtml(t('dashboard.deviceCleanup'))}</h3>
                <div class="value" id="lastCleanup">${escapeHtml(t('common.loading'))}</div>
                <div class="device-cleanup-summary" id="cleanupSummary"></div>
              </div>
            </div>
            <div style="margin-top: 16px; display: flex; gap: 12px; flex-wrap: wrap;">
              <button class="btn btn-primary" id="btnRunCleanup">${escapeHtml(t('dashboard.runCleanup'))}</button>
              <button class="btn" id="btnViewCleanupHistory">${escapeHtml(t('dashboard.viewHistory'))}</button>
            </div>
          </div>

          <!-- Network & Firewall -->
          <div class="card" data-dashboard-card="network-firewall">
            <div class="status-card">
              <div class="status-icon info" id="fwIcon">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none"
 stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <path d="M12 2 20 5v6c0 5.5-3.5 9-8 11-4.5-2-8-5.5-8-11V5z"/>
  <circle cx="8" cy="10.5" r="1.2"/>
  <circle cx="16" cy="10.5" r="1.2"/>
  <circle cx="12" cy="15.5" r="1.2"/>
  <line x1="9.2" y1="10.9" x2="10.8" y2="14.6"/>
  <line x1="14.8" y1="10.9" x2="13.2" y2="14.6"/>
  <line x1="9.2" y1="10.5" x2="14.8" y2="10.5"/>
</svg>
              </div>
              <div class="status-info">
                <h3>${escapeHtml(t('dashboard.networkFirewallTitle'))}</h3>
                <div class="value" id="fwStatusText">${escapeHtml(t('common.loading'))}</div>
              </div>
            </div>
            <div class="dashboard-network-actions" style="margin-top: 16px;">
              <button class="btn" id="btnManageFirewall">${escapeHtml(t('dashboard.firewallManage'))}</button>
              <button class="btn" id="btnOpenNetwork">${escapeHtml(t('nav.network'))}</button>
            </div>
          </div>
        </div>
        <div class="card" style="margin-top:24px;">
          <div class="flex-between">
            <div>
              <div class="panel-title">${escapeHtml(t('dashboard.warnings'))}</div>
              <div class="page-subtitle" style="font-size:0.85rem;">${escapeHtml(t('dashboard.warningsDesc'))}</div>
            </div>
            <button class="btn btn-sm" id="btnRefreshWarnings">${escapeHtml(t('dashboard.refreshWarnings'))}</button>
          </div>
          <div id="warningList" class="history-list" style="margin-top:12px;"><div class="empty-state">${escapeHtml(t('common.loading'))}</div></div>
          <div style="display:flex; justify-content:flex-end; margin-top:16px;">
            <button class="btn btn-sm btn-ghost" id="ignoredWarningsToggle" aria-expanded="false" aria-controls="ignoredWarningList">${escapeHtml(t('dashboard.ignoredWarningsExpand'))}</button>
          </div>
          <div id="ignoredWarningList" class="history-list" style="max-height:300px; overflow-y:auto;" hidden></div>
        </div>
      </div>
    `;

    const dashboardCardElements = new Map();
    const dashboardGrid = container.querySelector('.dashboard-grid');
    if (dashboardGrid) {
      const renderedCards = new Map([...dashboardGrid.querySelectorAll('[data-dashboard-card]')]
        .map((card) => [card.dataset.dashboardCard, card]));
      for (const [id, element] of renderedCards) dashboardCardElements.set(id, element);
      for (const [id, element] of renderedCards) if (!selectedCardIds.includes(id)) element.remove();
      for (const id of selectedCardIds) {
        const element = renderedCards.get(id);
        if (element) dashboardGrid.appendChild(element);
      }
    }

    function showDashboardCardPicker(trigger) {
      const dialog = document.createElement('div');
      dialog.className = 'pi-modal-backdrop';
      dialog.innerHTML = `<form class="pi-modal dashboard-card-picker" aria-labelledby="dashboardCardPickerTitle" aria-describedby="dashboardCardPickerHelp" role="dialog" aria-modal="true">
        <h2 id="dashboardCardPickerTitle">${escapeHtml(t('dashboard.cards.title'))}</h2>
        <p id="dashboardCardPickerHelp">${escapeHtml(t('dashboard.cards.help'))}</p>
        <p class="dashboard-card-count" aria-live="polite"></p>
        <div class="dashboard-card-editor">
          <section class="dashboard-card-palette" aria-labelledby="dashboardCardChoicesTitle">
            <h3 id="dashboardCardChoicesTitle" class="dashboard-card-section-title">${escapeHtml(t('dashboard.cards.availableTitle'))}</h3>
            <div class="dashboard-card-options" role="list"></div>
          </section>
          <section class="dashboard-card-preview-panel" aria-labelledby="dashboardCardPreviewTitle">
            <h3 id="dashboardCardPreviewTitle" class="dashboard-card-section-title">${escapeHtml(t('dashboard.cards.previewTitle'))}</h3>
            <p class="dashboard-card-drag-help">${escapeHtml(t('dashboard.cards.dragHelp'))}</p>
            <div class="dashboard-card-preview-grid" role="list" aria-label="${escapeHtml(t('dashboard.cards.previewTitle'))}"></div>
          </section>
        </div>
        <p class="cleanup-picker-error" role="alert" hidden></p>
        <div class="pi-modal-actions"><button type="button" class="btn btn-sm btn-ghost" data-restore>${escapeHtml(t('dashboard.cards.restoreDefaults'))}</button><span class="pi-modal-actions-spacer"></span><button type="button" class="btn btn-sm" data-cancel>${escapeHtml(t('common.cancel'))}</button><button type="submit" class="btn btn-sm primary" data-save>${escapeHtml(t('common.save'))}</button></div>
      </form>`;
      document.body.appendChild(dialog);
      const options = dialog.querySelector('.dashboard-card-options');
      const preview = dialog.querySelector('.dashboard-card-preview-grid');
      const count = dialog.querySelector('.dashboard-card-count');
      const error = dialog.querySelector('.cleanup-picker-error');
      let draft = [...selectedCardIds];
      let draggedCardId = null;

      const renderOptions = (focusSelector) => {
        count.textContent = t('dashboard.cards.selectedCount', { count: draft.length, total: '6' });
        dialog.querySelector('[data-save]').disabled = !validateDashboardCardIds(draft);
        options.innerHTML = DASHBOARD_CARD_REGISTRY.map((card) => {
          const checked = draft.includes(card.id);
          const locked = !checked && draft.length >= 6;
          return '<label class="dashboard-card-option' + (checked ? ' is-selected' : '') + '" role="listitem" data-card-option="' + card.id + '" draggable="true">' +
            '<input type="checkbox" data-card-check="' + card.id + '"' + (checked ? ' checked' : '') + (locked ? ' disabled' : '') + '>' +
            '<span class="dashboard-card-option-title">' + escapeHtml(t(card.titleKey)) + '</span>' +
            '<span class="dashboard-card-option-grip" aria-hidden="true">⠿</span></label>';
        }).join('');

        preview.replaceChildren();
        for (let index = 0; index < 6; index++) {
          const id = draft[index];
          const item = document.createElement('div');
          item.dataset.previewIndex = String(index);
          item.setAttribute('role', 'listitem');
          if (!id) {
            item.className = 'dashboard-preview-empty-slot';
            item.setAttribute('aria-label', t('dashboard.cards.dropHere'));
            const slotNumber = document.createElement('span');
            slotNumber.className = 'dashboard-preview-empty-number';
            slotNumber.textContent = String(index + 1);
            const dropLabel = document.createElement('span');
            dropLabel.textContent = t('dashboard.cards.dropHere');
            item.append(slotNumber, dropLabel);
            preview.appendChild(item);
            continue;
          }

          const card = DASHBOARD_CARD_REGISTRY.find((entry) => entry.id === id);
          const title = card ? t(card.titleKey) : id;
          item.className = 'dashboard-preview-item';
          item.dataset.previewCard = id;
          item.draggable = true;
          item.setAttribute('aria-label', title + ', ' + (index + 1));

          const toolbar = document.createElement('div');
          toolbar.className = 'dashboard-preview-toolbar';
          const grip = document.createElement('span');
          grip.className = 'dashboard-preview-grip';
          grip.setAttribute('aria-hidden', 'true');
          grip.textContent = '⠿';
          const order = document.createElement('span');
          order.className = 'dashboard-preview-order';
          order.textContent = String(index + 1);
          const controls = document.createElement('span');
          controls.className = 'dashboard-preview-actions';
          for (const direction of ['up', 'down']) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'btn btn-xs btn-ghost';
            button.dataset.move = direction;
            button.dataset.cardId = id;
            button.setAttribute('aria-label', t(direction === 'up' ? 'dashboard.cards.moveUp' : 'dashboard.cards.moveDown', { title }));
            button.textContent = direction === 'up' ? '↑' : '↓';
            button.disabled = direction === 'up' ? index === 0 : index === draft.length - 1;
            controls.appendChild(button);
          }
          toolbar.append(grip, order, controls);

          const content = document.createElement('div');
          content.className = 'dashboard-preview-content';
          const sourceCard = dashboardCardElements.get(id);
          if (sourceCard) {
            const clone = sourceCard.cloneNode(true);
            clone.removeAttribute('data-dashboard-card');
            clone.removeAttribute('id');
            clone.removeAttribute('role');
            clone.removeAttribute('tabindex');
            clone.setAttribute('aria-hidden', 'true');
            clone.classList.add('dashboard-preview-card-content');
            clone.querySelectorAll('[id]').forEach((node) => node.removeAttribute('id'));
            clone.querySelectorAll('button, a, input, select, textarea').forEach((node) => node.remove());
            clone.querySelectorAll('[role], [tabindex], [aria-controls], [aria-labelledby]').forEach((node) => {
              node.removeAttribute('role');
              node.removeAttribute('tabindex');
              node.removeAttribute('aria-controls');
              node.removeAttribute('aria-labelledby');
            });
            clone.querySelectorAll('div[style]').forEach((node) => {
              if (!node.textContent.trim() && !node.querySelector('svg, img')) node.remove();
            });
            content.appendChild(clone);
          } else {
            content.textContent = title;
          }
          item.append(toolbar, content);
          preview.appendChild(item);
        }

        if (focusSelector) dialog.querySelector(focusSelector)?.focus();
      };
      const close = () => {
        dialog.remove();
        document.removeEventListener('keydown', onKey);
        if (trigger?.isConnected) trigger.focus();
      };
      const onKey = (event) => { if (event.key === 'Escape') close(); };
      renderOptions();
      document.addEventListener('keydown', onKey);
      dialog.addEventListener('click', (event) => {
        if (event.target === dialog) close();
        const restore = event.target.closest('[data-restore]');
        if (restore) { draft = [...DASHBOARD_DEFAULT_CARD_IDS]; error.hidden = true; renderOptions(); return; }
        if (event.target.closest('[data-cancel]')) close();
        const move = event.target.closest('[data-move]');
        if (move && !move.disabled) {
          const index = draft.indexOf(move.dataset.cardId);
          const next = index + (move.dataset.move === 'up' ? -1 : 1);
          if (index >= 0 && next >= 0 && next < draft.length) {
            [draft[index], draft[next]] = [draft[next], draft[index]];
            renderOptions('[data-move="' + move.dataset.move + '"][data-card-id="' + move.dataset.cardId + '"]');
          }
        }
      });
      options.addEventListener('change', (event) => {
        const checkbox = event.target.closest('[data-card-check]');
        if (!checkbox) return;
        if (checkbox.checked && draft.length < 6) draft.push(checkbox.dataset.cardCheck);
        else if (!checkbox.checked) draft = draft.filter((id) => id !== checkbox.dataset.cardCheck);
        error.hidden = true;
        renderOptions('[data-card-check="' + checkbox.dataset.cardCheck + '"]');
      });
      const startCardDrag = (event, cardId) => {
        draggedCardId = cardId;
        if (event.dataTransfer) {
          event.dataTransfer.effectAllowed = draft.includes(cardId) ? 'move' : 'copy';
          event.dataTransfer.setData('text/plain', cardId);
        }
      };
      options.addEventListener('dragstart', (event) => {
        const option = event.target.closest('[data-card-option]');
        if (option) startCardDrag(event, option.dataset.cardOption);
      });
      options.addEventListener('dragend', () => { draggedCardId = null; });
      preview.addEventListener('dragstart', (event) => {
        if (event.target.closest('button')) { event.preventDefault(); return; }
        const item = event.target.closest('[data-preview-card]');
        if (!item) return;
        startCardDrag(event, item.dataset.previewCard);
        item.classList.add('is-dragging');
      });
      preview.addEventListener('dragover', (event) => {
        const slot = event.target.closest('[data-preview-index]');
        if (!slot) return;
        event.preventDefault();
        preview.querySelectorAll('.is-drop-target').forEach((target) => target.classList.remove('is-drop-target'));
        slot.classList.add('is-drop-target');
      });
      preview.addEventListener('dragleave', (event) => {
        const slot = event.target.closest('[data-preview-index]');
        if (slot && !slot.contains(event.relatedTarget)) slot.classList.remove('is-drop-target');
      });
      preview.addEventListener('drop', (event) => {
        const slot = event.target.closest('[data-preview-index]');
        if (!slot) return;
        event.preventDefault();
        const cardId = event.dataTransfer?.getData('text/plain') || draggedCardId;
        preview.querySelectorAll('.is-drop-target, .is-dragging').forEach((target) => target.classList.remove('is-drop-target', 'is-dragging'));
        draggedCardId = null;
        if (!cardId) return;
        const next = placeDashboardCard(draft, cardId, Number(slot.dataset.previewIndex));
        if (next.some((id, index) => id !== draft[index]) || next.length !== draft.length) {
          draft = next;
          error.hidden = true;
          renderOptions();
        }
      });
      dialog.querySelector('form').addEventListener('submit', async (event) => {
        event.preventDefault();
        if (!validateDashboardCardIds(draft)) { error.textContent = t('dashboard.cards.exactlySix'); error.hidden = false; return; }
        const save = dialog.querySelector('[data-save]');
        save.disabled = true;
        try {
          await window.api.invoke('db:setSetting', DASHBOARD_CARD_SETTING, JSON.stringify({ cards: draft }));
          selectedCardIds = [...draft];
          close();
          this.destroy();
          await this.render(container);
        } catch (_) {
          error.textContent = t('dashboard.cards.saveFailed');
          error.hidden = false;
          save.disabled = false;
        }
      });
    }

    const btnCustomizeDashboard = container.querySelector('#btnCustomizeDashboard');
    if (btnCustomizeDashboard) btnCustomizeDashboard.addEventListener('click', () => showDashboardCardPicker(btnCustomizeDashboard));

    window.api.invoke('splash:progress', { pct: 20, label: t('splash.loadingDashboard') });

    const btnToggleRtp = document.getElementById('btnToggleRtp');
    const rtpStatusText = document.getElementById('rtpStatusText');
    const rtpIcon = document.getElementById('rtpIcon');
    const healthScore = document.getElementById('healthScore');
    const healthDetail = document.getElementById('healthDetail');
    const healthIcon = document.getElementById('healthIcon');
    const healthCard = document.getElementById('healthCard');
    let isRtpActive = true;
    let lastHealthResult = null;

    function summarizeHealth(health) {
      const translatedBreakdown = translateHealthReason(health.breakdown || {});
      const entries = Object.values(translatedBreakdown);
      const weak = entries.filter((e) => e.max > 0 && e.points < e.max);
      if (!weak.length) return t('dashboard.healthAllPassing');
      if (weak.length === 1) return weak[0].reason;
      return t('dashboard.healthWeakAreas', { count: weak.length });
    }

    function translateHealthReason(breakdown) {
      const translated = { ...breakdown };
      for (const [key, item] of Object.entries(translated)) {
        // Translate labels
        const labelMap = {
          'Malware Scan Results': 'health.label.malware',
          'Scan Recency': 'health.label.scanRecency',
          'Disk Space': 'health.label.disk',
          'Memory Usage': 'health.label.memory',
          'CPU Load': 'health.label.load',
          'System Uptime': 'health.label.uptime',
          'Real-Time Protection': 'health.label.rtp',
          'Firewall': 'health.label.firewall'
        };
        if (labelMap[item.label]) {
          item.label = t(labelMap[item.label]);
        }

        if (item.reason) {
          // Map known reasons to translation keys
          if (item.reason === 'No scan has been run yet.') {
            item.reason = t('health.reason.noScan');
          } else if (item.reason === 'No threats found in the most recent scan.') {
            item.reason = t('health.reason.noThreats');
          } else if (item.reason.includes('threat match') && item.reason.includes('found in the most recent scan')) {
            // Handle "X threat match(es) found..." and "X threat matches found..."
            const match = item.reason.match(/^(\d+)\s+threat\s+match(?:es)?\s+found/);
            if (match) item.reason = t('health.reason.threatsFound', { count: match[1] });
          } else if (item.reason.startsWith('Last scan ran within the last day.')) {
            item.reason = t('health.reason.scanToday');
          } else if (item.reason.startsWith('Last scan ran ')) {
            const days = item.reason.match(/Last scan ran (\d+) day\(s\) ago/);
            if (days) item.reason = t('health.reason.scanDaysAgo', { days: days[1] });
          } else if (item.reason.startsWith('Low space on:')) {
            // Extract volumes and percentage
            const match = item.reason.match(/Low space on: (.+) \((\d+)% used\)/);
            if (match) item.reason = t('health.reason.diskLowSpace', { volumes: match[1], pct: match[2] });
          } else if (item.reason === 'No user-facing volumes found for disk scoring.') {
            item.reason = t('health.reason.diskNoVolumes');
          } else if (item.reason.startsWith('All volumes healthy')) {
            // Extract percentage
            const pct = item.reason.match(/highest usage (\d+)%/);
            if (pct) item.reason = t('health.reason.diskHealthy', { pct: pct[1] });
          } else if (item.reason.endsWith('% of memory in use.')) {
            // Extract percentage and use translation key
            const pct = item.reason.match(/^(\d+)% of memory in use/);
            if (pct) item.reason = t('health.reason.memoryUsage', { pct: pct[1] });
          } else if (item.reason.startsWith('CPU load at ')) {
            // Extract percentage and use translation key
            const pct = item.reason.match(/CPU load at (\d+)%/);
            if (pct) item.reason = t('health.reason.cpuLoad', { pct: pct[1] });
          } else if (item.reason === 'Rebooted within the last day.') {
            item.reason = t('health.reason.uptimeToday');
          } else if (item.reason.startsWith('Restarted ') && item.reason.includes(' day(s) ago, within normal range.')) {
            const days = item.reason.match(/Restarted (\d+) day\(s\) ago/);
            if (days) item.reason = t('health.reason.uptimeDays', { days: days[1] });
          } else if (item.reason.startsWith('Running ') && item.reason.includes(' days without a restart. Consider rebooting soon')) {
            const days = item.reason.match(/Running (\d+) days without a restart/);
            if (days) item.reason = t('health.reason.uptimeWeeks', { days: days[1] });
          } else if (item.reason.startsWith('Running ') && item.reason.includes(' days without a restart. A reboot is recommended')) {
            const days = item.reason.match(/Running (\d+) days without a restart/);
            if (days) item.reason = t('health.reason.uptimeLong', { days: days[1] });
          } else if (item.reason === 'Real-time protection is active.') {
            item.reason = t('health.reason.rtpActive');
          } else if (item.reason === 'Real-time protection is disabled.') {
            item.reason = t('health.reason.rtpDisabled');
          } else if (item.reason === 'Windows Firewall is active.') {
            item.reason = t('health.reason.firewallActive');
          } else if (item.reason === 'Windows Firewall is disabled.') {
            item.reason = t('health.reason.firewallDisabled');
          } else if (item.reason.startsWith('Last scan ran ') && item.reason.includes(' day(s) ago.')) {
            const days = item.reason.match(/Last scan ran (\d+) day\(s\) ago/);
            if (days) item.reason = t('health.reason.scanDaysAgo', { days: days[1] });
          } else if (item.reason.startsWith('Low space on:') && item.reason.includes('used)')) {
            item.reason = item.reason; // Keep dynamic
          } else if (item.reason.startsWith('All volumes healthy')) {
            item.reason = item.reason; // Keep dynamic
          } else if (item.reason.startsWith('CPU load at')) {
            item.reason = item.reason; // Keep dynamic
          } else if (item.reason.startsWith('Restarted ')) {
            const days = item.reason.match(/Restarted (\d+) day\(s\) ago/);
            if (days) item.reason = t('health.reason.uptimeDays', { days: days[1] });
          }
        }
      }
      return translated;
    }

    function showHealthDetailModal(health) {
      if (!health) return;
      const translatedBreakdown = translateHealthReason(health.breakdown || {});
      const entries = Object.values(translatedBreakdown);
      const overlay = document.createElement('div');
      overlay.style.cssText = 'position:fixed; inset:0; background:rgba(0,0,0,0.85); display:flex; align-items:center; justify-content:center; z-index:1000; padding:24px;';
      overlay.innerHTML = `
        <div class="panel" style="max-width:520px; width:100%; max-height:80vh; overflow:auto;">
          <div class="flex-between">
            <div>
              <div class="panel-title">${escapeHtml(t('dashboard.healthScore'))}</div>
              <div class="page-subtitle" style="font-size:0.85rem;">${escapeHtml(t('dashboard.healthScoreDetail', { score: String(health.score) }))}</div>
            </div>
            <button class="btn btn-sm" id="closeHealthModal">${escapeHtml(t('common.close'))}</button>
          </div>
          <div style="display:flex; flex-direction:column; gap:14px; margin-top:16px;">
            ${entries.map((item) => `
              <div>
                <div style="display:flex; justify-content:space-between; font-size:0.9rem; margin-bottom:4px;">
                  <span style="font-weight:600;">${escapeHtml(item.label || '')}</span>
                  <span class="page-subtitle" style="font-size:0.85rem;">${escapeHtml(String(item.points))}/${escapeHtml(String(item.max))}</span>
                </div>
                <div class="stat-bar-track" style="height:6px;">
                  <div class="stat-bar-fill" style="width:${item.max ? (item.points / item.max) * 100 : 0}%; background:${item.points >= item.max ? 'var(--ok)' : item.points === 0 ? 'var(--danger)' : 'var(--warn)'};"></div>
                </div>
                <div class="page-subtitle" style="font-size:0.8rem; margin-top:4px;">${escapeHtml(item.reason || '')}</div>
              </div>`).join('')}
          </div>
        </div>`;
      document.body.appendChild(overlay);
      const close = () => {
        overlay.remove();
        document.removeEventListener('keydown', onKey);
      };
      const onKey = (e) => { if (e.key === 'Escape') close(); };
      overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
      overlay.querySelector('#closeHealthModal').addEventListener('click', close);
      document.addEventListener('keydown', onKey);
    }

    function parseSqliteTimestamp(value) {
      if (!value) return new Date(NaN);
      if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) {
        return new Date(value.replace(' ', 'T') + 'Z');
      }
      return new Date(value);
    }

    function formatBytes(value) {
      const bytes = Number(value) || 0;
      if (bytes < 1024) return `${Math.round(bytes)} B`;
      if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
      if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
      return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
    }

    async function loadLastScan() {
      const el = container.querySelector('#lastScanTime');
      if (!el) return;
      const latest = await window.api.invoke('scanReports:latest');
      el.textContent = latest
        ? `${parseSqliteTimestamp(latest.timestamp).toLocaleString()} (${latest.status})`
        : t('dashboard.lastScanNever');
    }

    async function loadCleanupHistory() {
      const last = container.querySelector('#lastCleanup');
      const summary = container.querySelector('#cleanupSummary');
      if (!last || !summary) return;
      try {
        const response = await window.api.invoke('maintenance:get');
        const config = response?.ok ? response.data : null;
        const result = config?.lastResult;
        if (!result?.startedAt) {
          last.textContent = t('dashboard.noCleanupYet');
          summary.textContent = '';
          return;
        }
        last.textContent = t('dashboard.cleanupSummary', {
          freed: formatBytes(Number(result.reclaimedBytes) || 0),
          count: result.results?.reduce((n, item) => n + Number(item.summary?.deletedCount || 0), 0) || 0
        });
        summary.textContent = t('dashboard.lastCleanup', { time: new Date(result.startedAt).toLocaleString() });
      } catch (_) {
        last.textContent = t('common.notAvailable');
      }
    }

function configControlsFor(item, browserOptions) {
      if (item.id === 'clear-temp-files') {
        return `<span class="cleanup-picker-config"><label class="cleanup-age-field">${escapeHtml(t('dashboard.cleanupMinAge'))} <span><input id="cleanupTempAge" type="number" min="1" max="365" value="7" aria-label="${escapeHtml(t('dashboard.cleanupMinAge'))}"> ${escapeHtml(t('dashboard.cleanupDays'))}</span></label></span>`;
      }
      if (item.id === 'browser-cache-report') {
        const installed = (browserOptions || []).filter((browser) => browser.exists);
        return `<span class="cleanup-picker-config"><span class="cleanup-browser-group"><span class="cleanup-browser-label">${escapeHtml(t('dashboard.cleanupBrowsers'))}</span>${installed.map((browser) => `<label><input type="checkbox" class="cleanup-browser-check" value="${escapeHtml(browser.id)}" checked> ${escapeHtml(browser.name)}</label>`).join('')}</span></span>`;
      }
      return '';
    }

    function showCleanupPicker(scripts, selected, browserOptions) {
      return new Promise((resolve) => {
        const dialog = document.createElement('div');
        dialog.className = 'pi-modal-backdrop';
        const options = scripts.map((item) => `<label class="cleanup-picker-option"><input type="checkbox" class="cleanup-tool-check" value="${escapeHtml(item.id)}" ${selected.includes(item.id) ? 'checked' : ''}><span><strong>${escapeHtml(item.name || item.id)}</strong><small>${escapeHtml(item.description || '')}</small>${configControlsFor(item, browserOptions)}</span></label>`).join('');
        dialog.innerHTML = `<form class="pi-modal" aria-labelledby="cleanupPickerTitle"><h2 id="cleanupPickerTitle">${escapeHtml(t('dashboard.runCleanup'))}</h2><p>${escapeHtml(t('dashboard.cleanupPickerIntro'))}</p><div class="cleanup-picker-options">${options}</div><p class="cleanup-picker-error" hidden></p><div class="pi-modal-actions"><button type="button" class="btn btn-sm btn-ghost" data-open-maintenance>${escapeHtml(t('nav.tools'))}</button><span class="pi-modal-actions-spacer"></span><button type="button" class="btn btn-sm" data-cancel>${escapeHtml(t('common.cancel'))}</button><button type="submit" class="btn btn-sm primary">${escapeHtml(t('dashboard.runCleanup'))}</button></div></form>`;
        document.body.appendChild(dialog);
        const errorEl = dialog.querySelector('.cleanup-picker-error');
        const showError = (message) => { errorEl.textContent = message; errorEl.hidden = false; };
        const finish = (value) => { dialog.remove(); resolve(value); };
        dialog.querySelector('[data-cancel]').addEventListener('click', () => finish(null));
        dialog.querySelector('[data-open-maintenance]').addEventListener('click', () => {
          finish(null);
          if (window.AppRouter) window.AppRouter.navigate('tools');
        });
        dialog.addEventListener('click', (event) => { if (event.target === dialog) finish(null); });
        dialog.querySelector('form').addEventListener('submit', (event) => {
          event.preventDefault();
          const selection = [];
          for (const tool of scripts) {
            const check = dialog.querySelector(`.cleanup-tool-check[value="${tool.id}"]`);
            if (!check || !check.checked) continue;
            const args = {};
            if (tool.id === 'clear-temp-files') {
              const age = parseInt(dialog.querySelector('#cleanupTempAge')?.value, 10);
              if (!Number.isFinite(age) || age < 1 || age > 365) { showError(t('dashboard.cleanupAgeInvalid')); return; }
              args.minimumAgeDays = age;
            }
            if (tool.id === 'browser-cache-report') {
              const chosen = [...dialog.querySelectorAll('.cleanup-browser-check:checked')].map((input) => input.value);
              if (!chosen.length) { showError(t('dashboard.cleanupSelectBrowser')); return; }
              args.browsers = chosen;
            }
            selection.push({ id: tool.id, mode: 'auto-clean', args });
          }
          if (!selection.length) { showError(t('dashboard.cleanupSelectTool')); return; }
          finish(selection);
        });
      });
    }

async function renderIgnoredList() {
      const ignoredList = document.getElementById('ignoredWarningList');
      if (!ignoredList || ignoredList.hidden) return;
      const ignored = await window.api.invoke('warnings:listIgnored');
      const auditTranslations = window.Pages?.audit?.auditTranslations || {};
      // Also translate ignored warnings if they match our known warnings
      const translatedIgnored = ignored.map(w => {
        const meta = warningActions[w.title];
        if (meta) return { ...w, title: t(meta.title), detail: t(meta.detail) };
        if (auditTranslations[w.title]) return { ...w, title: t(auditTranslations[w.title]), detail: w.detail && auditTranslations[w.detail] ? t(auditTranslations[w.detail]) : w.detail };
        return w;
      });
      ignoredList.innerHTML = translatedIgnored.length ? translatedIgnored.map((w) => `
          <div class="history-item">
            <div>
              <div class="history-title">${escapeHtml(w.title)}</div>
              <div class="history-meta">${escapeHtml(w.detail || '')}</div>
            </div>
            <button class="btn btn-sm" data-unignore-warning="${escapeHtml(w.id)}">${escapeHtml(t('dashboard.warningRestore'))}</button>
          </div>`).join('') : `<div class="empty-state">${escapeHtml(t('dashboard.noIgnoredWarnings'))}</div>`;
      ignoredList.querySelectorAll('[data-unignore-warning]').forEach((btn) => btn.addEventListener('click', async () => {
        const item = btn.closest('.history-item');
        btn.disabled = true;
        try {
          await window.api.invoke('warnings:unignore', btn.dataset.unignoreWarning);
          if (item) item.remove();
          invalidateDashboardCache();
          await loadWarnings();
        } catch (err) {
          btn.disabled = false;
          alert(err.message || t('common.failed'));
        }
      }));
    }

async function loadWarnings() {
      const warningList = document.getElementById('warningList');
      const ignoredList = document.getElementById('ignoredWarningList');
      if (!warningList || !ignoredList) return;
      try {
        // Only the slow security-overview tool call is cached; the ignored
        // list always comes fresh from the DB so Restore/Ignore take effect
        // immediately instead of rendering from stale cached recommendations.
        const now = Date.now();
        let data = dashboardCache.overview.data;
        if (data === null || now - dashboardCache.overview.ts >= dashboardCacheTtl) {
          data = await Api.runTool('security-overview', {});
          dashboardCache.overview.data = data;
          dashboardCache.overview.ts = now;
        }

        const [ignoredRows, auditRows] = await Promise.all([
          window.api.invoke('warnings:listIgnored'),
          window.api.invoke('warnings:listAudit')
        ]);
        const ignoredIds = new Set((ignoredRows || []).map((w) => w.id));
        const auditTranslations = window.Pages?.audit?.auditTranslations || {};
        const auditItems = (auditRows || [])
          .filter((w) => !ignoredIds.has(w.id))
          .map((w) => {
            const translated = { ...w, actionPage: 'audit' };
            if (auditTranslations[w.title]) translated.title = t(auditTranslations[w.title]);
            if (w.detail && auditTranslations[w.detail]) translated.detail = t(auditTranslations[w.detail]);
            return translated;
          });
        const translatedWarnings = [
          ...auditItems,
          ...(data.recommendations || [])
            .filter((i) => i.level === 'warn' || i.level === 'danger')
            .map(translateWarning)
        ];
        warningList.innerHTML = translatedWarnings.length ? translatedWarnings.map((w) => {
          const action = warningActions[w.title];
          const severityLabel = w.level === 'danger' ? t('common.critical') : t('common.warning');
          const actionButton = action ? `<button class="btn btn-sm btn-primary" data-action-warning="${escapeHtml(w.title)}">${escapeHtml(t(action.label))}</button>` : '';
          return `
          <div class="history-item">
            <div>
              <div class="history-title">${escapeHtml(w.title)} <span class="log-tag ${w.level === 'danger' ? 'match' : 'warn'}">${escapeHtml(severityLabel)}</span></div>
              <div class="history-meta">${escapeHtml(w.detail)}</div>
            </div>
            <div style="display:flex; gap:6px;">
              ${actionButton}
              <button class="btn btn-sm" data-open-warning="${escapeHtml(w.actionPage || 'dashboard')}">${escapeHtml(t('dashboard.warningOpen'))}</button>
              <button class="btn btn-sm" data-ignore-warning="${escapeHtml(w.id || w.title)}" data-title="${escapeHtml(w.title)}" data-detail="${escapeHtml(w.detail)}">${escapeHtml(t('dashboard.warningIgnore'))}</button>
            </div>
          </div>`;
        }).join('') : `<div class="empty-state">${escapeHtml(t('dashboard.noWarnings'))}</div>`;

        // Re-attach event listeners (they were lost when innerHTML was set)
        warningList.querySelectorAll('[data-open-warning]').forEach((btn) => btn.addEventListener('click', () => window.AppRouter.navigate(btn.dataset.openWarning)));
        warningList.querySelectorAll('[data-action-warning]').forEach((btn) => btn.addEventListener('click', async () => {
          const warningTitle = btn.dataset.actionWarning;
          const action = warningActions[warningTitle];
          if (!action) return;

          const item = btn.closest('.history-item');
          const originalText = btn.textContent;
          btn.disabled = true;
          btn.textContent = t('common.loading');

          try {
            await action.handler();
            invalidateDashboardCache();
            await loadWarnings();
          } catch (err) {
            btn.disabled = false;
            btn.textContent = originalText;
            alert(err.message || t('common.failed'));
          }
        }));
        warningList.querySelectorAll('[data-ignore-warning]').forEach((btn) => btn.addEventListener('click', async () => {
          const item = btn.closest('.history-item');
          btn.disabled = true;
          try {
            await window.api.invoke('warnings:ignore', { id: btn.dataset.ignoreWarning, title: btn.dataset.title, detail: btn.dataset.detail });
            if (item) item.remove();
            await renderIgnoredList();
            invalidateDashboardCache();
            await loadWarnings();
          } catch (err) {
            btn.disabled = false;
            alert(err.message || t('common.failed'));
          }
        }));
      } catch (err) {
        if (warningList) warningList.innerHTML = `<div class="empty-state">${escapeHtml(t('common.error') + ': ' + err.message)}</div>`;
      }
    }

    function errorMessage(err) {
      try {
        if (!err) return '';
        const message = typeof err === 'string' ? err : err.message || String(err);
        const match = message.match(/Error invoking remote method ['"].*?['"]:\s*(.*)/);
        if (match && match[1]) return match[1];
        return message;
      } catch (_) {
        return t('common.errorUnknown');
      }
    }

    function setRtpState(active) {
      isRtpActive = !!active;
      if (btnToggleRtp) btnToggleRtp.textContent = isRtpActive ? t('dashboard.rtpDisable') : t('dashboard.rtpEnable');
      if (rtpStatusText) rtpStatusText.textContent = isRtpActive ? t('dashboard.rtpActive') : t('dashboard.rtpDisabled');
      if (rtpIcon) rtpIcon.className = 'status-icon ' + (isRtpActive ? 'safe' : 'danger');
    }

    async function loadDashboardData() {
      window.api.invoke('splash:progress', { pct: 35, label: t('splash.checkingProtection') });

      // Fetch the independent dashboard reads concurrently instead of one at a
      // time so the splash doesn't linger on the slowest sequential call.
      const [rtpResult, fwResult, scanResult, quarantineResult] = await Promise.allSettled([
        window.api.invoke('rtp:status'),
        window.api.invoke('firewall:status'),
        window.api.invoke('scanReports:latest'),
        window.api.invoke('quarantine:list', 'quarantined')
      ]);

      isRtpActive = rtpResult.status === 'fulfilled' ? !!rtpResult.value : false;
      setRtpState(isRtpActive);
      window.api.invoke('splash:progress', { pct: 40, label: t('splash.checkingProtection') });

      let fwEnabled = null;
      if (fwResult.status === 'fulfilled') {
        // Windows can serialize a single profile as an object. Protection
        // requires affirmative evidence for every returned profile.
        const profiles = Array.isArray(fwResult.value) ? fwResult.value : [fwResult.value];
        if (profiles.length && profiles.every(p => p && [true, false, 1, 0].includes(p.Enabled))) {
          fwEnabled = profiles.every(p => p.Enabled === true || p.Enabled === 1);
        }
      }
      const fwIcon = document.getElementById('fwIcon');
      const fwStatusText = document.getElementById('fwStatusText');
      if (fwEnabled === null) {
        if (fwStatusText) fwStatusText.textContent = t(fwResult.status === 'rejected' ? 'common.notAvailable' : 'common.unknown');
        if (fwIcon) fwIcon.className = 'status-icon warning';
      } else {
        if (fwStatusText) fwStatusText.textContent = fwEnabled ? t('dashboard.firewallActive') : t('dashboard.firewallDisabled');
        if (fwIcon) fwIcon.className = 'status-icon ' + (fwEnabled ? 'safe' : 'danger');
      }
      window.api.invoke('splash:progress', { pct: 50, label: t('splash.verifyingFirewall') });

      const latestScanForHealth = scanResult.status === 'fulfilled' ? scanResult.value : null;
      const lastScanEl = container.querySelector('#lastScanTime');
      if (lastScanEl) {
        lastScanEl.textContent = latestScanForHealth
          ? `${parseSqliteTimestamp(latestScanForHealth.timestamp).toLocaleString()} (${latestScanForHealth.status})`
          : t('dashboard.lastScanNever');
      }

      if (quarantineResult.status === 'fulfilled' && quarantineResult.value) {
        const threatsCountEl = container.querySelector('#threatsCount');
        if (threatsCountEl) {
          threatsCountEl.textContent = quarantineResult.value.length;
        }
      }
      window.api.invoke('splash:progress', { pct: 55, label: t('splash.checkingQuarantine') });

      // health:score depends on the reads above; warnings (security-overview,
      // the slowest call) is independent, so run both concurrently. Both are
      // cached at module scope so re-entering the dashboard is instant.
      const [healthResult, warningsResult] = await Promise.allSettled([
        (async () => {
          const hNow = Date.now();
          if (dashboardCache.health.data !== null && hNow - dashboardCache.health.ts < dashboardCacheTtl) {
            return dashboardCache.health.data;
          }
          const result = await window.api.invoke('health:score', {
            lastScanMatches: latestScanForHealth ? (latestScanForHealth.threats_found ?? null) : null,
            lastScanDate: latestScanForHealth ? latestScanForHealth.timestamp : null,
            rtpActive: isRtpActive,
            firewallActive: fwEnabled === null ? undefined : fwEnabled
          });
          dashboardCache.health.data = result;
          dashboardCache.health.ts = Date.now();
          return result;
        })(),
        loadWarnings()
      ]);

      if (healthResult.status === 'fulfilled') {
        lastHealthResult = healthResult.value;
        if (healthScore) healthScore.textContent = String(healthResult.value.score);
        const level = healthResult.value.score >= 80 ? 'safe' : healthResult.value.score >= 60 ? 'warning' : 'danger';
        if (healthIcon) healthIcon.className = 'status-icon ' + level;
        if (healthDetail) healthDetail.textContent = summarizeHealth(healthResult.value);
      } else {
        if (healthScore) healthScore.textContent = t('common.notAvailable');
        if (healthDetail) healthDetail.textContent = (healthResult.reason && healthResult.reason.message) || t('common.failed');
        if (healthIcon) healthIcon.className = 'status-icon warning';
      }
      window.api.invoke('splash:progress', { pct: 65, label: t('splash.calculatingHealth') });
      if (warningsResult.status === 'rejected') {
        console.warn('Failed to load dashboard warnings:', warningsResult.reason);
      }
      window.api.invoke('splash:progress', { pct: 75, label: t('splash.checkingWarnings') });
    }

    await Promise.all([loadDashboardData(), loadCleanupHistory()]);

    const btnManageFirewall = document.getElementById('btnManageFirewall');
    if (btnManageFirewall) {
      btnManageFirewall.addEventListener('click', () => {
        if (window.AppRouter) window.AppRouter.navigate('firewall');
      });
    }
    const btnOpenNetwork = document.getElementById('btnOpenNetwork');
    if (btnOpenNetwork) {
      btnOpenNetwork.addEventListener('click', () => {
        if (window.AppRouter) window.AppRouter.navigate('network');
      });
    }
    const btnViewSpikes = document.getElementById('btnViewSpikes');
    if (btnViewSpikes) {
      btnViewSpikes.addEventListener('click', () => {
        if (window.Pages?.processes) window.Pages.processes._pendingOpenView = 'spikes';
        if (window.AppRouter) window.AppRouter.navigate('processes');
      });
    }

    // Add click handler for health card to show detail modal
    if (healthCard) {
      healthCard.addEventListener('click', () => {
        showHealthDetailModal(lastHealthResult);
      });
    }

    const btnRefreshWarnings = container.querySelector('#btnRefreshWarnings');
    const btnQuickScan = document.getElementById('btnQuickScan');
    const btnFullScan = document.getElementById('btnFullScan');
    const btnUpdateDb = document.getElementById('btnUpdateDb');
    const btnViewQuarantine = document.getElementById('btnViewQuarantine');
    const originalQuickLabel = btnQuickScan ? btnQuickScan.textContent : t('dashboard.quickScan');
    const originalFullLabel = btnFullScan ? btnFullScan.textContent : t('dashboard.fullScan');

    function setScanButtonsState(scanning) {
      if (!hasView()) return;
      if (btnQuickScan) {
        btnQuickScan.disabled = scanning;
        btnQuickScan.textContent = scanning ? t('scanner.statusScanning') : originalQuickLabel;
      }
      if (btnFullScan) {
        btnFullScan.disabled = scanning;
        btnFullScan.textContent = scanning ? t('scanner.statusScanning') : originalFullLabel;
      }
      const lastScanEl = container.querySelector('#lastScanTime');
      if (lastScanEl && scanning) {
        lastScanEl.textContent = t('scanner.statusScanning');
      }
      if (btnUpdateDb) {
        btnUpdateDb.disabled = scanning;
      }
    }

    function setClamavUnavailableNotice(show) {
      const noteEl = container.querySelector('#clamavUnavailableNote');
      if (!noteEl) return;
      if (show) {
        noteEl.textContent = t('scanner.engineNotReady');
        noteEl.hidden = false;
      } else {
        noteEl.textContent = '';
        noteEl.hidden = true;
      }
    }

    async function restoreScanRunningState() {
      if (!hasView()) return;
      try {
        const status = await window.api.invoke('scan:status');
        if (!hasView()) return;
        setClamavUnavailableNotice(Boolean(status && status.engine && status.engine.ready === false));
        if (status.scan && status.scan.isScanning) {
          setScanButtonsState(true);
        }
      } catch (_) {
        // Status query must never break dashboard rendering.
      }
    }

    // Thermal sensors (issue #120): display-only readings refreshed on a
    // slow page-owned interval. Recursive setTimeout (not setInterval)
    // guarantees no overlapping backend calls even if a sample is slow; the
    // timer handle is registered for cleanup so navigation never leaks it.
    const THERMAL_REFRESH_MS = 15000;
    let thermalTimer = null;
    let diskTimer = null;
    let thermalInFlight = false;
    let diskInFlight = false;
    let pageHidden = Boolean(typeof document !== 'undefined' && document.hidden);
    const formatTempC = (value) => `${value.toFixed(1)}°C`;
    async function refreshThermal() {
      if (!hasView() || !container.querySelector('#thermalCpu')) return;
      if (thermalInFlight) return;
      thermalInFlight = true;
      try {
        const snapshot = await window.api.invoke('system:thermalSnapshot');
        if (!hasView()) return;
        const cpuEl = container.querySelector('#thermalCpu');
        const gpusEl = container.querySelector('#thermalGpus');
        const cpu = snapshot?.cpu;
        const cpuText = cpu?.available && typeof cpu.mainC === 'number'
          ? `${t('thermal.cpu')}: ${formatTempC(cpu.mainC)}`
          : `${t('thermal.cpu')}: ${t('thermal.unavailable')}`;
        if (cpuEl) cpuEl.textContent = cpuText;
        if (gpusEl) {
          gpusEl.textContent = '';
          const gpus = Array.isArray(snapshot?.gpus) ? snapshot.gpus : [];
          if (!gpus.length) {
            gpusEl.textContent = `${t('thermal.gpu')}: ${t('thermal.unavailable')}`;
          } else {
            for (const gpu of gpus) {
              const row = document.createElement('div');
              const label = document.createElement('strong');
              label.textContent = typeof gpu?.name === 'string' && gpu.name ? gpu.name : t('thermal.unknownGpu');
              const reading = document.createElement('span');
              reading.textContent = ` — ${gpu?.available && typeof gpu.temperatureC === 'number' ? formatTempC(gpu.temperatureC) : t('thermal.unavailable')}`;
              row.appendChild(label);
              row.appendChild(reading);
              gpusEl.appendChild(row);
            }
          }
        }
      } catch (_) {
        // Thermal telemetry is optional: failures render as unavailable.
        // Both CPU and GPU targets are cleared so a failed refresh never
        // leaves stale readings visible.
        if (!hasView()) return;
        const cpuEl = container.querySelector('#thermalCpu');
        const gpusEl = container.querySelector('#thermalGpus');
        if (cpuEl) cpuEl.textContent = `${t('thermal.cpu')}: ${t('thermal.unavailable')}`;
        if (gpusEl) gpusEl.textContent = `${t('thermal.gpu')}: ${t('thermal.unavailable')}`;
      } finally {
        thermalInFlight = false;
        if (hasView() && !pageHidden && container.querySelector('#thermalCpu')) {
          thermalTimer = setTimeout(refreshThermal, THERMAL_REFRESH_MS);
        }
      }
    }
    const clearTelemetryTimers = () => {
      if (thermalTimer) { clearTimeout(thermalTimer); thermalTimer = null; }
      if (diskTimer) { clearTimeout(diskTimer); diskTimer = null; }
    };
    this.cleanups.push(clearTelemetryTimers);
    if (!pageHidden) refreshThermal();

    // Disk SMART health (issue #121): display-only snapshot refreshed on a
    // slow page-owned cadence. Same lifecycle pattern as thermal telemetry:
    // recursive setTimeout, cleanup on navigation, late results ignored.
    const DISK_HEALTH_REFRESH_MS = 10 * 60 * 1000;
    const DISK_HEALTH_RAW_LIMIT = 65536;
    const formatSizeGB = (bytes) => {
      const numeric = Number(bytes);
      if (!Number.isFinite(numeric) || numeric <= 0) return null;
      return `${(numeric / 1e9).toFixed(1)} GB`;
    };
    function renderDiskHealth(snapshot) {
      const summaryEl = container.querySelector('#diskHealthSummary');
      const rowsEl = container.querySelector('#diskHealthRows');
      if (!summaryEl || !rowsEl) return;
      const disks = Array.isArray(snapshot?.disks) ? snapshot.disks : [];
      const icon = container.querySelector('#diskHealthIcon');
      const available = snapshot && snapshot.available !== false;
      const severity = available && disks.some(disk => disk?.health === 'warning') ? 'warning'
        : available && disks.length && disks.every(disk => disk?.health === 'healthy') ? 'safe' : 'info';
      if (icon) icon.className = `status-icon ${severity}`;
      if (!snapshot || snapshot.available === false) {
        summaryEl.textContent = t('diskHealth.queryUnavailable');
        rowsEl.textContent = '';
        return;
      }
      summaryEl.textContent = t('diskHealth.diskCount', { count: disks.length });
      rowsEl.textContent = '';
      if (!disks.length) {
        rowsEl.textContent = t('diskHealth.noDisks');
        return;
      }
      for (const disk of disks) {
        const row = document.createElement('div');
        row.style.marginBottom = '10px';
        const title = document.createElement('strong');
        const size = formatSizeGB(disk?.sizeBytes);
        const type = typeof disk?.type === 'string' && disk.type ? ` ${disk.type}` : '';
        title.textContent = `${typeof disk?.name === 'string' && disk.name ? disk.name : t('diskHealth.unknownDisk')}${type}${size ? ` — ${size}` : ''}`;
        row.appendChild(title);
        const status = document.createElement('div');
        const health = disk?.health;
        status.className = health === 'warning' ? 'disk-health-warning' : '';
        const healthLabel = health === 'healthy' ? t('diskHealth.healthy')
          : health === 'warning' ? `${t('diskHealth.warning')} — ${t('diskHealth.warningDetail')}`
          : t('diskHealth.unknown');
        const temp = disk?.temperatureC;
        const tempLabel = typeof temp === 'number' && Number.isFinite(temp)
          ? formatTempC(temp)
          : t('diskHealth.unavailable');
        status.textContent = `${t('diskHealth.smart')}: ${healthLabel} · ${t('diskHealth.temperature')}: ${tempLabel}`;
        row.appendChild(status);
        if (disk && typeof disk.smartData === 'object' && disk.smartData !== null) {
          const toggle = document.createElement('button');
          toggle.type = 'button';
          toggle.className = 'btn btn-sm btn-ghost';
          toggle.textContent = t('diskHealth.rawData');
          const pre = document.createElement('pre');
          pre.hidden = true;
          pre.style.whiteSpace = 'pre-wrap';
          pre.style.wordBreak = 'break-word';
          pre.style.maxHeight = '220px';
          pre.style.overflow = 'auto';
          let rendered = false;
          toggle.addEventListener('click', () => {
            if (pre.hidden && !rendered) {
              rendered = true;
              try {
                const json = JSON.stringify(disk.smartData, null, 2) || '{}';
                if (json.length > DISK_HEALTH_RAW_LIMIT) {
                  pre.textContent = `${json.slice(0, DISK_HEALTH_RAW_LIMIT)}\n\n${t('diskHealth.rawTruncated')}`;
                } else {
                  pre.textContent = json;
                }
              } catch (_) {
                pre.textContent = t('diskHealth.rawUnavailable');
              }
            }
            pre.hidden = !pre.hidden;
          });
          row.appendChild(toggle);
          row.appendChild(pre);
        }
        rowsEl.appendChild(row);
      }
    }
    async function refreshDiskHealth() {
      if (!hasView() || !container.querySelector('#diskHealthSummary')) return;
      if (diskInFlight) return;
      diskInFlight = true;
      try {
        const snapshot = await window.api.invoke('system:diskHealthSnapshot');
        if (!hasView()) return;
        renderDiskHealth(snapshot);
      } catch (_) {
        if (!hasView()) return;
        renderDiskHealth({ disks: [], available: false, sampledAt: null });
      } finally {
        diskInFlight = false;
        if (hasView() && !pageHidden && container.querySelector('#diskHealthSummary')) {
          diskTimer = setTimeout(refreshDiskHealth, DISK_HEALTH_REFRESH_MS);
        }
      }
    }
    if (!pageHidden) refreshDiskHealth();

    const handleDashboardVisibility = (hidden) => {
      pageHidden = Boolean(hidden);
      clearTelemetryTimers();
      if (!pageHidden && hasView()) {
        refreshThermal();
        refreshDiskHealth();
      }
    };
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      const onVisChange = () => handleDashboardVisibility(document.hidden);
      document.addEventListener('visibilitychange', onVisChange);
      this.cleanups.push(() => document.removeEventListener('visibilitychange', onVisChange));
    }
    if (window.Api && typeof window.Api.onWindowVisibilityChanged === 'function') {
      this.cleanups.push(window.Api.onWindowVisibilityChanged((payload) => handleDashboardVisibility(Boolean(payload?.hidden))));
    }

    if (btnRefreshWarnings) btnRefreshWarnings.addEventListener('click', async () => {
      const originalLabel = btnRefreshWarnings.textContent;
      btnRefreshWarnings.disabled = true;
      btnRefreshWarnings.textContent = t('common.loading');
      try {
        invalidateDashboardCache();
        await loadWarnings();
      } finally {
        btnRefreshWarnings.disabled = false;
        btnRefreshWarnings.textContent = originalLabel;
      }
    });
    const btnIgnoredWarningsToggle = container.querySelector('#ignoredWarningsToggle');
    const ignoredWarningList = container.querySelector('#ignoredWarningList');
    if (btnIgnoredWarningsToggle && ignoredWarningList) {
      btnIgnoredWarningsToggle.addEventListener('click', async () => {
        const expanded = btnIgnoredWarningsToggle.getAttribute('aria-expanded') === 'true';
        btnIgnoredWarningsToggle.setAttribute('aria-expanded', String(!expanded));
        btnIgnoredWarningsToggle.textContent = expanded ? t('dashboard.ignoredWarningsExpand') : t('dashboard.ignoredWarningsCollapse');
        if (expanded) {
          ignoredWarningList.hidden = true;
        } else {
          ignoredWarningList.hidden = false;
          ignoredWarningList.innerHTML = `<div class="empty-state">${escapeHtml(t('common.loading'))}</div>`;
          await renderIgnoredList();
        }
      });
    }
    const btnRefreshDashboard = container.querySelector('#btnRefreshDashboard');
    if (btnRefreshDashboard) {
      btnRefreshDashboard.addEventListener('click', async () => {
        btnRefreshDashboard.disabled = true;
        btnRefreshDashboard.textContent = t('common.loading');
        try {
          invalidateDashboardCache();
          await loadDashboardData();
          await restoreScanRunningState();
        } finally {
          btnRefreshDashboard.disabled = false;
          btnRefreshDashboard.textContent = t('dashboard.refresh');
        }
      });
    }
    if (btnUpdateDb) {
      btnUpdateDb.addEventListener('click', async () => {
        btnUpdateDb.disabled = true;
        const originalText = btnUpdateDb.textContent;
        btnUpdateDb.textContent = t('scanner.updatingDefs');
        try {
          const res = await window.api.invoke('scan:updateDefinitions');
          if (res && !res.success) {
            alert(res.error || t('scanner.defsUpdateFailed'));
          }
        } catch (err) {
          alert(err.message || t('scanner.defsUpdateFailed'));
        } finally {
          btnUpdateDb.disabled = false;
          btnUpdateDb.textContent = originalText;
        }
      });
    }
    if (btnViewQuarantine) {
      btnViewQuarantine.addEventListener('click', () => {
        if (window.AppRouter) window.AppRouter.navigate('quarantine');
      });
    }
    const btnRunCleanup = container.querySelector('#btnRunCleanup');
    if (btnRunCleanup) {
      btnRunCleanup.addEventListener('click', async () => {
        btnRunCleanup.disabled = true;
        const originalText = btnRunCleanup.textContent;
        btnRunCleanup.textContent = t('common.loading');
try {
          const scriptsResponse = await window.api.invoke('maintenance:getScripts');
          const configResponse = await window.api.invoke('maintenance:get');
          const browsersResponse = await window.api.invoke('maintenance:getBrowserOptions');
          const runnableIds = new Set(['clear-temp-files', 'browser-cache-report']);
          const scripts = (scriptsResponse?.data || []).filter((item) => runnableIds.has(item.id));
          const browserOptions = browsersResponse?.ok ? browsersResponse.data || [] : [];
          const effectiveScripts = scripts.filter((item) => item.id !== 'browser-cache-report' || browserOptions.some((browser) => browser.exists));
          if (!effectiveScripts.length) throw new Error(t('common.notAvailable'));
          const configuredIds = configResponse?.data?.scriptIds || Object.keys(configResponse?.data?.policies || {});
          const selection = await showCleanupPicker(effectiveScripts, configuredIds.filter((id) => runnableIds.has(id)), browserOptions);
          if (!selection) return;
          const res = await window.api.invoke('maintenance:runManual', {
            policies: Object.fromEntries(selection.map((item) => [item.id, { mode: item.mode, args: item.args }]))
          });
          if (res?.ok) {
            invalidateDashboardCache();
            await loadCleanupHistory();
            await loadDashboardData();
          } else {
            alert(res?.error || t('common.failed'));
          }
        } catch (e) {
          alert(t('common.failed', { error: e }));
        } finally {
          btnRunCleanup.disabled = false;
          btnRunCleanup.textContent = originalText;
        }
      });
    }
    const btnViewCleanupHistory = container.querySelector('#btnViewCleanupHistory');
    if (btnViewCleanupHistory) {
      btnViewCleanupHistory.addEventListener('click', () => {
        if (window.AppRouter) window.AppRouter.navigate('reports');
      });
    }

    if (btnToggleRtp) btnToggleRtp.addEventListener('click', async () => {
      const previous = isRtpActive;
      const next = !isRtpActive;
      btnToggleRtp.disabled = true;
      btnToggleRtp.textContent = next ? t('dashboard.rtpEnabling') : t('dashboard.rtpDisabling');
      try {
        const status = await window.api.invoke('rtp:toggle', next);
        await window.api.invoke('db:setSetting', 'feature.realtimeProtection', !!status);
        setRtpState(status);
        invalidateDashboardCache();
      } catch (err) {
        setRtpState(previous);
        alert(errorMessage(err) || t('common.failed'));
      } finally {
        btnToggleRtp.disabled = false;
      }
    });

    if (btnQuickScan) {
      btnQuickScan.addEventListener('click', async () => {
        setScanButtonsState(true);
        try {
          const res = await window.api.invoke('scan:quick');
          if (res && res.unavailable) {
            setClamavUnavailableNotice(true);
          } else if (res && res.error) {
            alert(res.error);
          } else if (container.querySelector('#lastScanTime')) {
            setClamavUnavailableNotice(false);
            await loadLastScan();
          }
        } catch (e) {
          alert(t('scanner.scanFailed', { error: e }));
        } finally {
          setScanButtonsState(false);
        }
      });
    }

    if (btnFullScan) {
      btnFullScan.addEventListener('click', async () => {
        setScanButtonsState(true);
        try {
          const res = await window.api.invoke('scan:full');
          if (res && res.unavailable) {
            setClamavUnavailableNotice(true);
          } else if (res && res.error) {
            alert(res.error);
          } else if (container.querySelector('#lastScanTime')) {
            setClamavUnavailableNotice(false);
            await loadLastScan();
          }
        } catch (e) {
          alert(t('scanner.scanFailed', { error: e }));
        } finally {
          setScanButtonsState(false);
        }
      });
    }

    // Listen for scan progress events from other sources (scanner page, tray, etc.)
    if (container.querySelector('#lastScanTime') || container.querySelector('#healthScore')) this.cleanups.push(window.api.on('scan:progress', (data) => {
      if (!hasView()) return;
      if (data?.scanType === 'folderwatch') return;
      if (data && data.pct !== undefined) {
        setScanButtonsState(true);
      }
    }));

    // Listen for scan complete events to reset button state
    if (container.querySelector('#lastScanTime') || container.querySelector('#healthScore')) this.cleanups.push(window.api.on('scan:complete', async (data) => {
      if (!hasView()) return;
      if (data?.scanType === 'folderwatch') return;
      setScanButtonsState(false);
      invalidateDashboardCache();
      if (container.querySelector('#lastScanTime')) {
        await loadLastScan();
      }
    }));

    // Restore "Scanning..." state if a scan is already in progress
    // (e.g. page reloaded while a scan is still running).
    restoreScanRunningState();

    window.api.invoke('splash:progress', { pct: 85, label: t('splash.loadingDashboard') });
    window.api.invoke('splash:progress', { pct: 90, label: t('splash.finalizing') });

try {
      window.api.invoke('splash:progress', { pct: 100, label: t('splash.ready') });
      // Small delay to allow progress bar to finish animating to 100%
      await new Promise(resolve => setTimeout(resolve, 300));
      await window.api.invoke('app:ready');
    } catch (_) {
      // app:ready failed or was never reached - ensure splash dismisses
      await window.api.invoke('app:ready').catch(() => {});
}
  }
};
