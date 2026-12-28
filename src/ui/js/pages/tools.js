(function () {
  'use strict';

  const CATEGORY_META = {
    'cleanup-storage': { labelKey: 'tools.hub.category.cleanupStorage', label: 'Cleanup & Storage', description: 'Understand usage first, then make deliberate and reversible cleanup choices.', icon: 'archive' },
    'system-integrity': { labelKey: 'tools.hub.category.systemIntegrity', label: 'System Integrity', description: 'Read-only checks for persistence, services, tasks, and critical system files.', icon: 'shield-check' },
    'app-management': { labelKey: 'tools.hub.category.appManagement', label: 'App Management', description: 'Review installed software and the applications that launch with Windows.', icon: 'package' },
    'privacy-recovery': { labelKey: 'tools.hub.category.privacyRecovery', label: 'Privacy & Recovery', description: 'Recover staged cleanup or perform explicitly irreversible deletion.', icon: 'refresh-cw' }
  };

  const TOOL_I18N = {
    'clear-temp-files': ['tools.script.clearTempFiles.name', 'tools.script.clearTempFiles.desc'],
    'large-files-report': ['tools.script.largeFilesReport.name', 'tools.script.largeFilesReport.desc'],
    'list-startup-items': ['tools.script.listStartupItems.name', 'tools.script.listStartupItems.desc'],
    'browser-cache-report': ['tools.script.browserCacheReport.name', 'tools.script.browserCacheReport.desc'],
    'disk-space-report': ['tools.script.diskSpaceReport.name', 'tools.script.diskSpaceReport.desc'],
    'windows-services-report': ['tools.script.windowsServicesReport.name', 'tools.script.windowsServicesReport.desc'],
    'scheduled-tasks-report': ['tools.script.scheduledTasksReport.name', 'tools.script.scheduledTasksReport.desc'],
    'hosts-file-check': ['tools.script.hostsFileCheck.name', 'tools.script.hostsFileCheck.desc'],
    'uninstaller-report': ['tools.script.uninstallerReport.name', 'tools.script.uninstallerReport.desc'],
    'windows-debloat': ['tools.script.windowsDebloat.name', 'tools.script.windowsDebloat.desc'],
    'duplicate-finder': ['tools.script.duplicateFinder.name', 'tools.script.duplicateFinder.desc'],
    'file-shredder': ['tools.script.fileShredder.name', 'tools.script.fileShredder.desc'],
    'maintenance-safety-vault': ['tools.hub.vault.name', 'tools.hub.vault.desc'],
    'persistence-change-monitor': ['tools.hub.persistence.name', 'tools.hub.persistence.desc']
  };

  const ToolsPage = {
    _container: null,
    _registry: [],
    _selectedToolId: null,
    _results: {},
    _progress: {},
    _runs: {},
    _history: [],
    _subscriptionsReady: false,
    _largePath: null,
    _largeThreshold: 100,
    _duplicatePath: null,
    _duplicateMinMB: 1,
    _duplicateExtensions: '',
    _shredPaths: [],
    _selectedLarge: new Set(),
    _selectedTemp: new Set(),
    _selectedDuplicates: new Set(),
    _duplicateKeep: new Map(),
    _duplicateExpanded: new Set(),
    _selectedLeftovers: new Set(),
    _taskShowMicrosoft: false,
    _serviceHideMicrosoft: true,
    _serviceRiskFilter: 'all',
    _aiExplain: null,
    _aiExplainUnsub: null,
    _expandedItemKey: null,
    _softwareSearch: '',
    _leftoverAppName: '',
    _notice: null,
    _maintenanceConfig: null,
    _maintenanceScripts: [],
    _maintenanceBrowserOptions: [],
    _systemRestore: { state: 'idle', status: null, points: [], count: 0, message: null, error: null, creating: false, draft: null, lastCreated: null, createError: null },
    _debloatSelected: new Set(),
    _debloatRestoreChecked: true,
    _debloatRestore: null,
    _driftStatus: null,
    _driftLoading: false,
    _driftRestoreChecked: true,
    _driftSelectedAppx: new Set(),
    _driftSelectedStartup: new Set(),

    e(value) {
      return String(value ?? '')
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#039;');
    },

    t(key, fallback, vars) {
      const value = window.I18n?.t(key, vars) ?? key;
      return value === key ? fallback : value;
    },

    toolText(tool) {
      const keys = TOOL_I18N[tool.id] || [];
      return {
        name: keys[0] ? this.t(keys[0], tool.name) : tool.name,
        description: keys[1] ? this.t(keys[1], tool.description) : tool.description
      };
    },

    _impactPill(level) {
      const value = level || 'low';
      const label = this.t(`tools.impact.${value}`, value);
      return `<span class="tag-pill tag-${this.e(value)}">${this.e(this.t('tools.impact.label', `${value} impact`, { level: label }))}</span>`;
    },

    icon(name) {
      try { return iconFor(name || 'wrench'); } catch (_) { return ''; }
    },

    bytes(value) {
      const bytes = Math.max(0, Number(value) || 0);
      if (bytes < 1024) return `${bytes} B`;
      if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
      if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
      return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
    },

    duration(value) {
      const ms = Math.max(0, Number(value) || 0);
      if (ms < 1000) return `${ms} ms`;
      if (ms < 60000) return `${(ms / 1000).toFixed(1)} s`;
      return `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`;
    },

    render(container) {
      this._container = container;
      container.innerHTML = `
        <div class="page-header tools-page-header">
          <h1 class="page-title">${this.e(this.t('tools.title', 'Tools & Maintenance'))}</h1>
          <div class="page-subtitle">${this.e(this.t('tools.hub.subtitle', 'Inspect, maintain, and recover your PC with clear previews and accountable results.'))}</div>
        </div>
        <div id="toolsWorkspace" class="maintenance-hub" aria-live="polite">
          <div class="maintenance-loading"><span class="spinner"></span> Loading maintenance tools…</div>
        </div>`;
      this._ensureSubscriptions();
      this._initialize().catch((error) => this._showFatal(error));
    },

    async _initialize() {
      const response = await Api.listTools();
      this._registry = (response?.ok ? response.data : response) || [];
      this._registry = this._registry.filter((tool) => tool.visible !== false);
      const [active, history, maintenance] = await Promise.all([
        Api.getActiveTools().catch(() => []),
        Api.getToolHistory(100).catch(() => []),
        (async () => {
          const [cfgRes, scriptsRes, browsersRes] = await Promise.all([
            window.api.invoke('maintenance:get').catch(() => null),
            window.api.invoke('maintenance:getScripts').catch(() => null),
            window.api.invoke('maintenance:getBrowserOptions').catch(() => null)
          ]);
          return {
            config: cfgRes && cfgRes.ok ? cfgRes.data : null,
            scripts: scriptsRes && scriptsRes.ok ? scriptsRes.data : [],
            browsers: browsersRes && browsersRes.ok ? browsersRes.data : []
          };
        })()
      ]);
      this._history = history;
      this._maintenanceConfig = maintenance.config;
      this._maintenanceScripts = maintenance.scripts || [];
      this._maintenanceBrowserOptions = maintenance.browsers || [];
      for (const run of active) {
        this._runs[run.toolId] = run;
        this._progress[run.toolId] = run;
      }
      if (this._selectedToolId && !this._registry.some((tool) => tool.id === this._selectedToolId)) this._selectedToolId = null;
      await this._loadServiceState(this._selectedToolId);
      this._renderView();
    },

    async openPersistenceReview() {
      const toolId = 'persistence-change-monitor';
      this._selectedToolId = toolId;
      this._notice = null;
      // On a cold launch the registry is still loading. _initialize will load
      // this selected tool's persisted review state after its registry fetch.
      if (!this._registry.some((tool) => tool.id === toolId)) return false;
      try {
        await this._loadServiceState(toolId);
      } catch (error) {
        this._results[toolId] = { __error: error?.message || String(error) };
      }
      this._renderView();
      this._workspace()?.focus?.();
      return true;
    },

    async openTool(toolId) {
      const allowed = new Set(['list-startup-items', 'windows-services-report', 'scheduled-tasks-report', 'persistence-change-monitor']);
      if (!allowed.has(toolId)) return false;
      this._selectedToolId = toolId;
      this._notice = null;
      if (!this._registry.some((tool) => tool.id === toolId)) return false;
      try {
        await this._loadServiceState(toolId);
      } catch (error) {
        this._results[toolId] = { __error: error?.message || String(error) };
      }
      this._renderView();
      this._workspace()?.focus?.();
      return true;
    },

    _ensureSubscriptions() {
      if (this._subscriptionsReady) return;
      this._subscriptionsReady = true;
      Api.onToolRunProgress((payload) => {
        this._runs[payload.toolId] = payload;
        this._progress[payload.toolId] = payload;
        if (this._selectedToolId === payload.toolId) this._renderView();
      });
      Api.onToolRunComplete((payload) => {
        delete this._runs[payload.toolId];
        this._progress[payload.toolId] = payload;
        this._results[payload.toolId] = payload.status === 'completed'
          ? payload.result
          : { __error: payload.error || `Run ${payload.status}.`, __status: payload.status };
        this._history.unshift({
          runId: payload.runId, toolId: payload.toolId, source: payload.source,
          status: payload.status, startedAt: payload.startedAt, completedAt: payload.completedAt,
          durationMs: payload.durationMs, summary: {}
        });
        this._afterResult(payload.toolId).catch(() => {}).finally(() => {
          if (this._selectedToolId === payload.toolId) this._renderView();
        });
      });
      window.soterios.persistence?.onProgress?.((payload) => {
        this._progress['persistence-change-monitor'] = { ...payload, status: 'running', cancelable: false };
        if (this._selectedToolId === 'persistence-change-monitor') this._renderView();
      });
    },

    async _afterResult(toolId) {
      if (toolId === 'windows-debloat' && this._results[toolId]?.mode === 'analyze') {
        this._debloatSelected = new Set(
          (this._results[toolId].packages || [])
            .filter((pkg) => pkg.canRemove && pkg.recommendation === 'recommended')
            .map((pkg) => pkg.catalogId)
        );
      }
      if (toolId === 'list-startup-items' && this._results[toolId]?.items) {
        const disabled = await window.soterios?.startup?.listDisabled?.().catch(() => []) || [];
        this._results[toolId].items = [...this._results[toolId].items, ...disabled];
        this._results[toolId].itemCount = this._results[toolId].items.length;
      }
      if (toolId === 'windows-services-report' && this._results[toolId]?.services) {
        const disabled = await window.soterios?.services?.listDisabled?.().catch(() => []) || [];
        if (disabled.length) {
          const existing = new Set(this._results[toolId].services.map((service) => String(service.name || '').toLowerCase()));
          const merged = [...this._results[toolId].services];
          for (const entry of disabled) {
            if (!existing.has(String(entry.name || '').toLowerCase())) merged.push(entry);
          }
          this._results[toolId].services = merged;
          this._results[toolId].serviceCount = merged.length;
        }
      }
      if (toolId === 'scheduled-tasks-report' && this._results[toolId]?.tasks) {
        const disabled = await window.soterios?.tasks?.listDisabled?.().catch(() => []) || [];
        if (disabled.length) {
          const byId = new Map(disabled.map((entry) => [entry.id, entry]));
          this._results[toolId].tasks = this._results[toolId].tasks.map((task) => {
            const match = byId.get(task.id);
            return match ? { ...task, managedDisabled: true, vaultId: match.vaultId, enabled: false } : task;
          });
        }
      }
      if (toolId === 'duplicate-finder') {
        const groups = this._results[toolId]?.duplicateGroups || [];
        for (const group of groups) {
          if (!this._duplicateKeep.has(group.id)) this._duplicateKeep.set(group.id, group.files[0]?.path);
        }
      }
    },

    destroy() {
      this._expandedItemKey = null;
      this._closeAiExplain({ rerender: false });
      this._container = null;
    },

    async _loadServiceState(toolId) {
      if (toolId === 'maintenance-safety-vault') {
        const response = await window.soterios.vault.list();
        this._results[toolId] = response.ok ? { items: response.data } : { __error: response.error };
      } else if (toolId === 'persistence-change-monitor') {
        const response = await window.soterios.persistence.getStatus();
        this._results[toolId] = response.ok ? response.data : { __error: response.error };
        if (window.soterios.drift?.getStatus) {
          const driftRes = await window.soterios.drift.getStatus().catch(() => null);
          this._driftStatus = driftRes?.ok ? driftRes.data : null;
          this._syncDriftSelections();
        }
      }
    },

    _workspace() {
      return this._container?.querySelector('#toolsWorkspace');
    },

    _renderView() {
      const root = this._workspace();
      if (!root) return;
      root.innerHTML = this._selectedToolId ? this._renderDetail(this._selectedToolId) : this._renderHub();
      this._wire(root);
      if (!this._selectedToolId && this._systemRestore.state === 'idle') this._refreshSystemRestore();
    },

    _renderHub() {
      return `<div class="maintenance-categories">
        ${Object.entries(CATEGORY_META).map(([categoryId, meta]) => {
          const tools = this._registry.filter((tool) => tool.category === categoryId);
          if (!tools.length) return '';
          return `<section class="maintenance-category" aria-labelledby="maintenance-cat-${categoryId}">
            <header class="maintenance-category-header">
              <span class="maintenance-category-icon">${this.icon(meta.icon)}</span>
              <div><h2 id="maintenance-cat-${categoryId}">${this.e(this.t(meta.labelKey, meta.label))}</h2><p>${this.e(meta.description)}</p></div>
            </header>
            <div class="maintenance-tool-grid">
              ${tools.map((tool) => this._renderHubCard(tool)).join('')}
            </div>
          </section>`;
        }).join('')}
      </div>
      ${this._renderMaintenanceSection()}
      ${this._renderSystemRestoreSection()}`;
    },

    _renderMaintenanceSection() {
      const config = this._maintenanceConfig;
      const scripts = this._maintenanceScripts;
      const selectedPolicies = (config && config.policies) || {
        'clear-temp-files': 'analyze',
        'disk-space-report': 'analyze'
      };
      const preset = (config && config.schedulePreset) || 'weekly';
      const intervalHours = (config && config.intervalHours) || 168;
      let statusText = '';
      if (config && config.lastRun) {
        const next = config.nextEligibleRun ? ` · Next eligible ${new Date(config.nextEligibleRun).toLocaleString()}` : '';
        const reclaimed = config.lastResult?.reclaimedBytes ? ` · Reclaimed ${(config.lastResult.reclaimedBytes / 1024 / 1024).toFixed(1)} MB` : '';
        statusText = `${this.e(this.t('settings.lastRun', 'Last run', { when: new Date(config.lastRun).toLocaleString() }))}${next}${reclaimed}`;
      }
      const scriptRows = scripts.length ? scripts.map((script) => {
        const trans = TOOL_I18N[script.id];
        const name = trans ? this.t(trans[0], script.name) : script.name;
        const desc = trans ? this.t(trans[1], script.description) : script.description;
        const on = !!selectedPolicies[script.id] && selectedPolicies[script.id] !== 'off';
        const onValue = script.autoCleanAllowed ? 'auto-clean' : 'analyze';
        const savedArgs = ((config && config.scriptArgs) || {})[script.id] || {};
        return `
        <div style="display:grid; grid-template-columns:minmax(0,1fr) 150px; align-items:start; gap:12px; margin-bottom:4px;">
          <span><strong>${this.e(name)}</strong><br /><span style="color:var(--text-muted);">${this.e(desc)}</span></span>
          <select class="maintenance-policy-select field-input" data-script-id="${this.e(script.id)}" aria-label="${this.e(name)} policy">
            <option value="off" ${on ? '' : 'selected'}>Off</option>
            <option value="${onValue}" ${on ? 'selected' : ''}>On</option>
          </select>
        </div>
        ${on ? this._maintenanceArgRow(script.id, savedArgs) : ''}`;
      }).join('') : `<span style="color:var(--text-muted);">${this.e(this.t('settings.maintenanceUnavailable', 'Maintenance scripts are unavailable.'))}</span>`;
      return `<section class="card scheduled-maintenance-section" style="margin-top:24px;" aria-labelledby="scheduledMaintenanceTitle">
        <div class="panel-title" style="margin-bottom:16px;" id="scheduledMaintenanceTitle">${this.e(this.t('settings.scheduledMaintenance', 'Scheduled Maintenance'))}</div>
        <div class="toggle-row">
          <div>
            <div class="toggle-label">${this.e(this.t('settings.enableMaintenance.label', 'Enable scheduled maintenance'))}</div>
            <div class="toggle-desc">${this.e(this.t('settings.enableMaintenance.desc', 'Run maintenance scripts automatically on a schedule.'))}</div>
          </div>
          <label class="toggle"><input type="checkbox" id="maintenanceEnabledToggle" ${config && config.enabled ? 'checked' : ''} /><span class="toggle-slider"></span></label>
        </div>
        <div id="maintenanceScheduleDetails" ${config && config.enabled ? '' : 'hidden'}>
        <div class="field" style="margin-top:12px;">
          <label class="field-label">${this.e(this.t('settings.schedule', 'Schedule'))}</label>
          <select id="maintenancePreset" class="field-input">
            <option value="daily" ${preset === 'daily' ? 'selected' : ''}>${this.e(this.t('settings.daily', 'Daily'))}</option>
            <option value="weekly" ${preset === 'weekly' ? 'selected' : ''}>${this.e(this.t('settings.weekly', 'Weekly'))}</option>
            <option value="idle" ${preset === 'idle' ? 'selected' : ''}>${this.e(this.t('settings.idle', 'When idle'))}</option>
            <option value="custom" ${preset === 'custom' ? 'selected' : ''}>${this.e(this.t('settings.custom', 'Custom'))}</option>
          </select>
        </div>
        <div class="field" id="maintenanceCustomIntervalWrap" style="margin-top:12px; ${preset === 'custom' ? '' : 'display:none;'}">
          <label class="field-label">${this.e(this.t('settings.intervalHours', 'Interval (hours)'))}</label>
          <input type="number" id="maintenanceInterval" min="24" max="720" value="${intervalHours}" />
        </div>
        <div class="field" style="margin-top:12px;">
          <label class="field-label">${this.e(this.t('settings.scriptsToRun', 'Scripts to run'))}</label>
          <div id="maintenanceScriptList" class="page-subtitle" style="font-size:0.85rem;">${scriptRows}</div>
        </div>
        <div class="toggle-row" style="margin-top:8px;">
          <div>
            <div class="toggle-label">${this.e(this.t('settings.notifyOnComplete.label', 'Notify on completion'))}</div>
            <div class="toggle-desc">${this.e(this.t('settings.notifyOnComplete.desc', 'Show a notification when scheduled maintenance finishes.'))}</div>
          </div>
          <label class="toggle"><input type="checkbox" id="maintenanceNotifyToggle" ${!config || config.notifyOnComplete !== false ? 'checked' : ''} /><span class="toggle-slider"></span></label>
        </div>
        <div style="margin-top:12px;">
          <button class="btn btn-primary" id="saveMaintenance" data-action="save-maintenance">${this.e(this.t('settings.saveMaintenance', 'Save Maintenance'))}</button>
          <button class="btn btn-secondary" id="runMaintenanceNow" data-action="run-maintenance" style="margin-left:8px;">${this.e(this.t('settings.runNow', 'Run Now'))}</button>
          <button class="btn btn-ghost" id="cancelMaintenance" data-action="cancel-maintenance" style="margin-left:8px; display:none;">${this.e(this.t('common.cancel', 'Cancel'))}</button>
        </div>
        <div id="maintenanceOutput" style="margin-top:12px; display:none;">
          <div class="output-panel" style="height:300px; border-radius:8px;">
            <div class="output-header">
              <span>${this.e(this.t('tools.output', 'Output'))}</span>
              <div style="display:flex; gap:8px;">
                <button class="btn btn-sm btn-ghost" id="maximizeMaintenanceBtn" data-action="maximize-maintenance">${this.e(this.t('common.maximize', 'Maximize'))}</button>
                <button class="btn btn-sm btn-ghost" id="clearMaintenanceBtn" data-action="clear-maintenance">${this.e(this.t('tools.clear', 'Clear'))}</button>
              </div>
            </div>
            <div class="output-body" id="maintenanceOutputBody"></div>
          </div>
        </div>
        <div id="maintenanceStatus" style="margin-top:8px; font-size:0.85rem; color:var(--text-muted);">${statusText}</div>
        </div>
      </section>`;
    },

    _srTypeLabel(point) {
      const key = point && point.restorePointTypeKey;
      const fallback = (point && point.restorePointTypeLabel) || 'Unknown';
      if (!key) return fallback;
      const translated = this.t(key, fallback, { n: point.restorePointType });
      return String(translated).replace('{n}', String(Number.isInteger(point.restorePointType) ? point.restorePointType : ''));
    },

    _renderSystemRestoreSection() {
      const state = this._systemRestore;
      const draft = state.draft ?? this.t('systemRestore.defaultDescription', 'Soterios maintenance');
      let body = '';
      if (state.state === 'idle' || state.state === 'loading') {
        body = `<span style="color:var(--text-muted);"><span class="spinner" style="width:14px;height:14px;"></span> ${this.e(this.t('systemRestore.loading', 'Loading restore points…'))}</span>`;
      } else if (state.state === 'error') {
        body = `<span style="color:var(--danger, #c0392b);">${this.e(state.error)}</span>`;
      } else {
        const shown = state.points.slice(0, 10);
        const rows = shown.map((point) => {
          const when = Number.isFinite(Date.parse(point.createdAt)) ? new Date(point.createdAt).toLocaleString() : point.createdAt;
          const typeLabel = this._srTypeLabel(point);
          return `<div style="display:grid; grid-template-columns:64px minmax(0,1fr) 170px; gap:8px; padding:6px 0; border-bottom:1px solid var(--glass-border);">
            <span style="color:var(--text-muted);">#${this.e(point.sequenceNumber)}</span>
            <span><span style="display:block;">${this.e(point.description || '—')}</span><span style="display:block; color:var(--text-muted); font-size:0.8rem;">${this.e(typeLabel)}</span></span>
            <span style="color:var(--text-muted); font-size:0.85rem;">${this.e(when)}</span>
          </div>`;
        }).join('');
        const countLine = this.t('systemRestore.showingOf', 'Showing {shown} of {total}')
          .replace('{shown}', String(shown.length)).replace('{total}', String(state.count));
        body = `${state.message ? `<p style="color:var(--text-muted); font-size:0.9rem;">${this.e(state.message)}</p>` : ''}
        ${state.lastCreated ? `<p style="color:var(--success, #1e7e34); font-size:0.9rem;">${this.e(state.lastCreated)}</p>` : ''}
        <div style="font-size:0.85rem; color:var(--text-muted); margin-bottom:4px;">${this.e(countLine)}</div>
        <div>${rows || `<span style="color:var(--text-muted);">${this.e(this.t('systemRestore.empty', 'No restore points to show.'))}</span>`}</div>`;
      }
      const busy = state.state === 'loading' || state.creating;
      return `<section class="card" id="systemRestoreSection" style="margin-top:24px;" aria-labelledby="systemRestoreTitle">
        <div class="panel-title" style="margin-bottom:8px;" id="systemRestoreTitle">${this.e(this.t('systemRestore.title', 'System Restore'))}</div>
        <p class="page-subtitle" style="font-size:0.85rem;">${this.e(this.t('systemRestore.desc', 'View Windows restore points and create a new one before risky changes. Listing is read-only; creation always asks first.'))}</p>
        <div id="systemRestoreBody" style="margin-top:8px;">${body}</div>
        ${state.createError ? `<p role="alert" style="color:var(--danger, #c0392b); font-size:0.9rem; margin-top:8px;">${this.e(state.createError)}</p>` : ''}
        <div class="field" style="margin-top:12px;">
          <label class="field-label" for="srDescription">${this.e(this.t('systemRestore.descriptionLabel', 'Description'))}</label>
          <input type="text" class="field-input" id="srDescription" maxlength="100" value="${this.e(draft)}" ${busy ? 'disabled' : ''} />
        </div>
        <div style="margin-top:12px;">
          <button class="btn btn-primary" data-action="sr-create" ${busy ? 'disabled' : ''}>${this.e(state.creating ? this.t('systemRestore.creating', 'Creating…') : this.t('systemRestore.create', 'Create restore point'))}</button>
          <button class="btn btn-secondary" data-action="sr-refresh" style="margin-left:8px;" ${busy ? 'disabled' : ''}>${this.e(this.t('systemRestore.refresh', 'Refresh'))}</button>
        </div>
      </section>`;
    },

    _paintSystemRestore() {
      const section = this._container?.querySelector('#systemRestoreSection');
      if (section) section.outerHTML = this._renderSystemRestoreSection();
    },

    async _refreshSystemRestore() {
      const state = this._systemRestore;
      if (state.state === 'loading') return;
      state.state = 'loading';
      state.error = null;
      this._paintSystemRestore();
      try {
        const result = await window.api.invoke('systemRestore:list');
        if (result && result.ok) {
          state.state = 'ready';
          state.status = result.status || 'available';
          state.points = Array.isArray(result.points) ? result.points : [];
          state.count = Number.isInteger(result.count) ? result.count : state.points.length;
          state.message = result.message || null;
          state.error = null;
        } else {
          state.state = 'error';
          state.error = (result && result.message) || this.t('systemRestore.loadFailed', 'Could not load restore points.');
        }
      } catch (error) {
        state.state = 'error';
        state.error = error?.message || String(error);
      }
      this._paintSystemRestore();
    },

    async _createSystemRestorePoint() {
      const state = this._systemRestore;
      if (state.creating) return;
      const input = this._container?.querySelector('#srDescription');
      const description = (input?.value ?? state.draft ?? '').trim();
      if (!description) {
        state.createError = this.t('systemRestore.needDescription', 'Enter a description first.');
        this._paintSystemRestore();
        return;
      }
      const confirmed = await this._confirm({
        title: this.t('systemRestore.confirmTitle', 'Create a system restore point?'),
        message: `${this.t('systemRestore.confirmMessage', 'Windows will record a restore point with the description below. This can take a few minutes, and Windows allows only one restore point per day.')}\n\n“${description}”`,
        confirmLabel: this.t('systemRestore.create', 'Create restore point'),
      });
      if (!confirmed) return;
      state.creating = true;
      state.lastCreated = null;
      state.createError = null;
      this._paintSystemRestore();
      try {
        const result = await window.api.invoke('systemRestore:create', { description });
        if (result && result.ok) {
          state.lastCreated = this.t('systemRestore.createdOk', 'Restore point created and verified.');
          state.draft = null;
        } else {
          state.createError = (result && result.message) || this.t('systemRestore.createFailed', 'Could not create the restore point.');
        }
      } catch (error) {
        state.createError = error?.message || String(error);
      } finally {
        state.creating = false;
      }
      await this._refreshSystemRestore();
    },

    _maintenanceArgRow(scriptId, args) {
      if (scriptId === 'clear-temp-files') {
        return `<div class="script-arg-row" data-arg-script="clear-temp-files" style="display:grid; grid-template-columns:minmax(0,1fr) 150px; align-items:center; gap:12px; margin-bottom:10px; margin-left:24px;">
          <label class="field-label" for="scriptArg-minimumAgeDays" style="margin:0;">${this.e(this.t('settings.tempAgeDays', 'Minimum age (days)'))}</label>
          <input type="number" class="field-input" id="scriptArg-minimumAgeDays" min="1" max="365" value="${args.minimumAgeDays ?? 7}" />
        </div>`;
      }
      if (scriptId === 'large-files-report') {
        return `<div class="script-arg-row" data-arg-script="large-files-report" style="display:grid; grid-template-columns:minmax(0,1fr) 150px; align-items:center; gap:12px; margin-bottom:10px; margin-left:24px;">
          <label class="field-label" for="scriptArg-thresholdMB" style="margin:0;">${this.e(this.t('settings.largeFileThresholdMB', 'Minimum size (MB)'))}</label>
          <input type="number" class="field-input" id="scriptArg-thresholdMB" min="1" max="100000" value="${args.thresholdMB ?? 100}" />
        </div>`;
      }
      if (scriptId === 'browser-cache-report') {
        const options = this._maintenanceBrowserOptions || [];
        const selected = (args.browsers || []).map((value) => String(value).toLowerCase());
        const checks = options.length
          ? options.map((browser) => `<label class="check-label" style="display:inline-flex; align-items:center; gap:6px; margin-right:12px;"><input type="checkbox" value="${this.e(browser.id)}" ${selected.includes(String(browser.id).toLowerCase()) ? 'checked' : ''} /> ${this.e(browser.name)}</label>`).join('')
          : `<span style="color:var(--text-muted);">${this.e(this.t('settings.noBrowsersDetected', 'No supported browsers detected.'))}</span>`;
        return `<div class="script-arg-row" data-arg-script="browser-cache-report" style="display:grid; grid-template-columns:minmax(0,1fr); gap:6px; margin-bottom:10px; margin-left:24px;">
          <label class="field-label" style="margin:0;">${this.e(this.t('settings.browserCacheBrowsers', 'Browsers to clear'))}</label>
          <div id="scriptArgBrowsers">${checks}</div>
          <span style="color:var(--text-muted); font-size:0.8rem;">${this.e(this.t('settings.browserCacheBrowsersHint', 'Leave unchecked to clear cache in all detected browsers.'))}</span>
        </div>`;
      }
      return '';
    },

    _renderHubCard(tool) {
      const text = this.toolText(tool);
      const run = this._runs[tool.id];
      const latest = this._history.find((item) => item.toolId === tool.id);
      return `<button type="button" class="maintenance-tool-card" data-action="open-tool" data-tool-id="${this.e(tool.id)}">
        <span class="maintenance-tool-card-icon">${this.icon(tool.icon)}</span>
        <span class="maintenance-tool-card-copy">
          <span class="maintenance-tool-card-title">${this.e(text.name)}</span>
          <span class="maintenance-tool-card-desc">${this.e(text.description)}</span>
          <span class="maintenance-tool-card-meta">
            ${run ? `<span class="maintenance-state running">Running · ${this.e(run.phase)}</span>`
              : latest ? `<span class="maintenance-state ${this.e(latest.status)}">Last run ${this.e(latest.status)}</span>`
                : '<span class="maintenance-state">Not run this session</span>'}
            ${tool.id === 'maintenance-safety-vault' ? '' : this._impactPill(tool.impact)}
          </span>
        </span>
        <span class="maintenance-card-arrow" aria-hidden="true">${this.icon('chevron-right')}</span>
      </button>`;
    },

    _renderDetail(toolId) {
      const tool = this._registry.find((entry) => entry.id === toolId);
      if (!tool) return '<div class="empty-state">Tool not found.</div>';
      const text = this.toolText(tool);
      const run = this._runs[toolId]
        || (this._progress[toolId]?.status === 'running' ? this._progress[toolId] : null);
      const result = this._results[toolId];
      const inlineRunAction = !run && tool.id === 'list-startup-items';
      return `<div class="maintenance-workspace">
        <div class="maintenance-workspace-nav">
          <button type="button" class="btn btn-sm btn-ghost" data-action="back-hub">All tools</button>
        </div>
        <header class="maintenance-workspace-header">
          <span class="maintenance-workspace-icon">${this.icon(tool.icon)}</span>
          <div class="maintenance-workspace-title"><h2>${this.e(text.name)}</h2><p>${this.e(text.description)}</p></div>
          <div class="maintenance-workspace-actions">
            ${tool.id === 'maintenance-safety-vault' ? '' : this._impactPill(tool.impact)}
            ${inlineRunAction ? `<button type="button" class="btn btn-sm btn-primary" data-action="run-tool">${this.e(tool.impact === 'low' ? 'Run check' : 'Run analysis')}</button>` : ''}
          </div>
        </header>
        ${this._notice ? `<div class="maintenance-notice ${this.e(this._notice.type || 'info')}" role="status">${this.e(this._notice.message)}</div>` : ''}
        ${inlineRunAction ? '' : this._renderControls(tool, run)}
        ${run ? this._renderProgress(run) : ''}
        <section class="maintenance-results" aria-label="Tool results">
          ${result ? this._renderResult(toolId, result) : this._renderNoResult(tool, run)}
        </section>
        ${this._renderHistory(toolId)}
      </div>`;
    },

    _renderControls(tool, run) {
      if (run) return '';
      const runButton = (label = 'Run analysis') => `<button type="button" class="btn btn-primary" data-action="run-tool">${this.e(label)}</button>`;
      switch (tool.id) {
        case 'clear-temp-files':
          return `<div class="maintenance-controls"><label>Minimum age <span class="field-inline"><input id="tempAgeDays" type="number" min="1" max="365" value="7"> days</span></label>${runButton('Analyze temp files')}</div>`;
        case 'large-files-report':
          return `<div class="maintenance-controls maintenance-controls-wrap">
            <label class="path-picker-label">Folder <span id="largePathLabel" class="selected-path" title="${this.e(this._largePath || 'Home folder')}">${this.e(this._largePath || 'Home folder')}</span></label>
            <button type="button" class="btn btn-ghost" data-action="browse-large">Choose folder</button>
            <label>At least <span class="field-inline"><input id="largeThreshold" type="number" min="1" value="${this.e(this._largeThreshold)}"> MB</span></label>${runButton('Find large files')}
          </div>`;
        case 'duplicate-finder':
          return `<div class="maintenance-controls maintenance-controls-wrap">
            <label class="path-picker-label">Folder <span class="selected-path" title="${this.e(this._duplicatePath || 'Choose a folder')}">${this.e(this._duplicatePath || 'Choose a folder')}</span></label>
            <button type="button" class="btn btn-ghost" data-action="browse-duplicate">Choose folder</button>
            <label>Minimum <span class="field-inline"><input id="duplicateMinMB" type="number" min="1" value="${this.e(this._duplicateMinMB)}"> MB</span></label>
            <label>Extensions <input id="duplicateExtensions" type="text" value="${this.e(this._duplicateExtensions)}" placeholder="All files"></label>${runButton('Find duplicates')}
          </div>`;
        case 'file-shredder':
          return `<div class="maintenance-controls maintenance-controls-wrap">
            <span class="selected-path" title="${this.e(this._shredPaths.join(', '))}">${this._shredPaths.length ? `${this._shredPaths.length} file(s) selected` : 'No files selected'}</span>
            <button type="button" class="btn btn-ghost" data-action="browse-shred">Choose files</button>${runButton('Preview shred')}
          </div>`;
        case 'maintenance-safety-vault':
          return `<div class="maintenance-controls"><button type="button" class="btn btn-ghost" data-action="refresh-vault">${this.e(this.t('tools.vault.refresh', 'Refresh Vault'))}</button><span>${this.e(this.t('tools.vault.expiryNote', 'Items expire seven days after they are staged.'))}</span></div>`;
        case 'persistence-change-monitor':
          return `<div class="maintenance-controls">${runButton('Scan persistence mechanisms')}</div>`;
        case 'scheduled-tasks-report':
          return `<div class="maintenance-controls"><label class="check-label"><input type="checkbox" id="showMicrosoftTasks" ${this._taskShowMicrosoft ? 'checked' : ''}> Show trusted Microsoft tasks</label>${runButton('Analyze scheduled tasks')}<button type="button" class="btn btn-ghost" data-action="open-utility" data-utility="tasks">Open Task Scheduler</button></div>`;
        case 'windows-services-report':
          return `<div class="maintenance-controls"><label class="check-label"><input type="checkbox" id="hideMicrosoftServices" ${this._serviceHideMicrosoft ? 'checked' : ''}> ${this.e(this.t('tools.services.hideMicrosoft', 'Hide Microsoft System Services'))}</label><label>Show <select id="serviceRiskFilter"><option value="all">All services</option><option value="flagged" ${this._serviceRiskFilter === 'flagged' ? 'selected' : ''}>Flagged only</option></select></label>${runButton('Analyze services')}<button type="button" class="btn btn-ghost" data-action="open-utility" data-utility="services">Open Services</button></div>`;
        case 'uninstaller-report':
          return `<div class="maintenance-controls maintenance-controls-wrap"><label>Search <input id="softwareSearch" type="search" value="${this.e(this._softwareSearch)}" placeholder="Name or publisher"></label>${runButton('Refresh installed apps')}<button type="button" class="btn btn-ghost" data-action="open-apps-settings">Windows Apps settings</button><div class="maintenance-leftover-controls"><label>Recently uninstalled app <input id="leftoverAppName" type="text" value="${this.e(this._leftoverAppName)}" placeholder="Application name"></label><button type="button" class="btn btn-ghost" data-action="scan-leftovers">Scan leftovers</button></div></div>`;
        case 'windows-debloat':
          return `<div class="maintenance-controls maintenance-controls-wrap"><span>${this.e(this.t('tools.debloat.scopeNote', 'Current user only. Nothing is removed during a scan.'))}</span>${runButton(this.t('tools.debloat.scan', 'Scan installed apps'))}<button type="button" class="btn btn-ghost" data-action="open-apps-settings">Windows Apps settings</button></div>`;
        default:
          return `<div class="maintenance-controls">${runButton(tool.impact === 'low' ? 'Run check' : 'Run analysis')}</div>`;
      }
    },

    _renderProgress(run) {
      const pct = Number.isFinite(Number(run.pct)) ? Math.max(0, Math.min(100, Number(run.pct))) : null;
      return `<section class="maintenance-progress" aria-live="polite" aria-atomic="true">
        <div class="maintenance-progress-copy"><strong>${this.e(run.phase || 'Running')}</strong><span>${this.e(run.currentActivity || '')}</span></div>
        ${pct !== null ? `<div class="maintenance-progress-track" role="progressbar" aria-label="Tool progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><span style="width:${pct}%"></span></div>` : ''}
        <div class="maintenance-progress-meta"><span>${pct !== null ? `${Math.round(pct)}%` : `${Number(run.count) || 0}${run.total ? ` of ${run.total}` : ''}`}</span>
          ${run.cancelable ? `<button type="button" class="btn btn-sm btn-ghost" data-action="cancel-run" data-run-id="${this.e(run.runId)}">Cancel</button>` : ''}
        </div>
      </section>`;
    },

    _renderNoResult(tool, run) {
      return `<div class="maintenance-empty"><span>${this.icon(run ? 'loader-circle' : 'clipboard-check')}</span><h3>${run ? 'Analysis in progress' : 'No results yet'}</h3><p>${run ? 'You can leave this page and return without losing the run.' : `Run ${this.e(tool.name)} to see a report here.`}</p></div>`;
    },

    _renderResult(toolId, result) {
      if (result.__error) return `<div class="maintenance-result-banner result-${this.e(result.__status || 'failed')}"><strong>${this.e(result.__status || 'Run failed')}</strong><span>${this.e(result.__error)}</span></div>`;
      switch (toolId) {
        case 'clear-temp-files': return this._renderTemp(result);
        case 'large-files-report': return this._renderLarge(result);
        case 'browser-cache-report': return this._renderCache(result);
        case 'disk-space-report': return this._renderDisk(result);
        case 'windows-services-report': return this._renderServices(result);
        case 'scheduled-tasks-report': return this._renderTasks(result);
        case 'hosts-file-check': return this._renderHosts(result);
        case 'duplicate-finder': return this._renderDuplicates(result);
        case 'list-startup-items': return this._renderStartup(result);
        case 'uninstaller-report': return this._renderSoftware(result);
        case 'windows-debloat': return this._renderDebloat(result);
        case 'file-shredder': return this._renderShredder(result);
        case 'maintenance-safety-vault': return this._renderVault(result);
        case 'persistence-change-monitor': return this._renderPersistence(result);
        default: return this._renderGenericResult(result);
      }
    },

    _summaryTiles(items) {
      return `<div class="maintenance-summary-grid">${items.map(([label, value, tone]) => `<div class="maintenance-summary-tile ${tone || ''}"><span>${this.e(label)}</span><strong>${this.e(value)}</strong></div>`).join('')}</div>`;
    },

    _renderTemp(result) {
      if (result.mode === 'clean') {
        return `${this._summaryTiles([['Deleted', result.deletedCount || 0, 'ok'], ['Freed', this.bytes(result.freedBytes), 'ok'], ['Skipped', result.skippedCount || 0, result.skippedCount ? 'warn' : '']])}
          ${result.skipped?.length ? this._renderIssueList(result.skipped, 'Skipped items') : '<div class="maintenance-result-banner result-completed">Approved temp files were permanently removed.</div>'}`;
      }
      const candidates = result.candidates || [];
      return `${this._summaryTiles([['Eligible files', result.candidateCount || 0], ['Potential recovery', this.bytes(result.reclaimableBytes), 'ok'], ['Scanned', result.statistics?.scanned || 0]])}
        <div class="maintenance-result-toolbar"><span>${this.e(this.t('tools.tempCleanupPermanent', 'Temp/cache cleanup is permanent.'))}</span><div class="maintenance-toolbar-actions"><button type="button" class="btn btn-danger" data-action="clean-temp" ${candidates.length ? '' : 'disabled'}>Permanently clear listed files</button>${candidates.length > 500 ? '<button type="button" class="btn btn-danger" data-action="clean-temp-all">Clear all eligible files</button>' : ''}</div></div>
        ${candidates.length ? `<div class="maintenance-table-wrap"><table class="maintenance-table"><thead><tr><th>Remove</th><th>Path</th><th>Size</th><th>Modified</th></tr></thead><tbody>
          ${candidates.slice(0, 500).map((item) => `<tr><td><input type="checkbox" class="temp-select" data-path="${this.e(item.path)}" checked aria-label="Remove ${this.e(item.path)}"></td><td class="path-cell" title="${this.e(item.path)}">${this.e(item.path)}</td><td>${this.bytes(item.sizeBytes)}</td><td>${this.e(new Date(item.modifiedAt).toLocaleString())}</td></tr>`).join('')}
        </tbody></table></div>${candidates.length > 500 ? '<p class="maintenance-footnote">Showing the first 500 eligible files. Narrow the age window to review a smaller set.</p>' : ''}` : '<div class="maintenance-empty"><h3>Nothing eligible for cleanup</h3><p>Recent, active, protected, and inaccessible files were left alone.</p></div>'}`;
    },

    _renderLarge(result) {
      const files = result.files || [];
      return `${this._summaryTiles([['Matching files', result.count || 0], ['Combined size', this.bytes(result.totalSizeBytes)], ['Scanned', result.statistics?.scannedFiles || 0]])}
        <div class="maintenance-result-toolbar"><span>Page ${result.page || 1} of ${result.pageCount || 1} · ${this.e(result.root)}</span><div class="maintenance-toolbar-actions"><button type="button" class="btn btn-primary" data-action="vault-large" ${files.length ? '' : 'disabled'}>Move selected to File Vault</button><button type="button" class="btn btn-primary" data-action="vault-all-large" ${result.count ? '' : 'disabled'}>Move all to File Vault</button></div></div>
        ${files.length ? `<div class="maintenance-table-wrap"><table class="maintenance-table"><thead><tr><th>Stage</th><th>File</th><th>Size</th><th>Modified</th><th></th></tr></thead><tbody>
          ${files.map((file) => `<tr><td><input type="checkbox" class="large-select" data-path="${this.e(file.path)}" aria-label="Stage ${this.e(file.path)}"></td><td class="path-cell" title="${this.e(file.path)}">${this.e(file.path)}</td><td>${this.bytes(file.sizeBytes)}</td><td>${this.e(new Date(file.modifiedAt).toLocaleDateString())}</td><td><button type="button" class="btn btn-xs btn-ghost" data-action="reveal" data-path="${this.e(file.path)}">Reveal</button></td></tr>`).join('')}
        </tbody></table></div><div class="pagination"><button class="btn btn-sm btn-ghost" data-action="large-page" data-page="${Math.max(1, result.page - 1)}" ${result.page <= 1 ? 'disabled' : ''}>Previous</button><button class="btn btn-sm btn-ghost" data-action="large-page" data-page="${Math.min(result.pageCount, result.page + 1)}" ${result.page >= result.pageCount ? 'disabled' : ''}>Next</button></div>`
        : '<div class="maintenance-empty"><h3>No files meet this threshold</h3><p>Choose another folder or lower the minimum file size.</p></div>'}`;
    },

    _renderCache(result) {
      const browsers = result.browsers || [];
      return `${this._summaryTiles([['Cache data', this.bytes(result.totalBytes)], ['Browsers', result.browserCount || browsers.length], ['Running', result.runningBrowsers?.length || 0, result.runningBrowsers?.length ? 'warn' : 'ok']])}
        <div class="maintenance-result-banner result-clean"><strong>Cache-only boundary</strong><span>${this.e(result.privacyGuarantee || 'Passwords, cookies, history, and site storage are excluded.')}</span></div>
        ${browsers.length ? `<div class="maintenance-browser-list">${browsers.map((browser) => `<article class="maintenance-browser-card"><div><strong>${this.e(browser.name)}</strong><span>${browser.profileCount} profile(s) · ${this.bytes(browser.sizeBytes)}</span>${browser.running ? '<span class="maintenance-state warning">Browser is running</span>' : ''}</div><button type="button" class="btn btn-sm btn-danger" data-action="clear-cache" data-browser="${this.e(browser.id)}">Clear cache</button></article>`).join('')}</div><div class="maintenance-result-toolbar"><span>Close browsers first for the most complete cleanup.</span><button type="button" class="btn btn-danger" data-action="clear-cache" data-browser="all">Clear all cache</button></div>`
        : '<div class="maintenance-empty"><h3>No supported browser cache found</h3><p>Supported browsers include Chrome, Edge, Brave, Firefox, Opera, and Vivaldi.</p></div>'}`;
    },

    _renderDisk(result) {
      const volumes = result.volumes || [];
      return volumes.length ? `<div class="volume-grid">${volumes.map((volume) => {
        const label = String(volume.label || '');
        const mount = String(volume.mount || '');
        const duplicateLabel = mount && label && mount.toLowerCase() === label.toLowerCase();
        const metadata = [mount, volume.filesystem, volume.driveType]
          .filter(Boolean).map((value) => this.e(value)).join(' · ');
        const actionLabel = (key, fallback) => this.e(this.t(key, fallback));
        return `<article class="volume-card status-${this.e(volume.status)}"><header><div>${duplicateLabel ? '' : `<strong>${this.e(label)}</strong>`}<span>${metadata}</span></div><span>${this.e(volume.status)}</span></header><div class="volume-meter"><span style="width:${Math.min(100, volume.usePercent)}%"></span></div><div class="volume-stats"><span>${volume.freeGB} GB free</span><span>${volume.usePercent}% used</span></div><div class="volume-actions"><button class="btn btn-sm btn-ghost" data-action="drill-tool" data-tool="clear-temp-files" data-path="${this.e(mount)}">${actionLabel('tools.script.clearTempFiles.name', 'Clear Temp Files')}</button><button class="btn btn-sm btn-ghost" data-action="drill-tool" data-tool="browser-cache-report" data-path="${this.e(mount)}">${actionLabel('tools.script.browserCacheReport.name', 'Browser Cache')}</button><button class="btn btn-sm btn-ghost" data-action="drill-tool" data-tool="large-files-report" data-path="${this.e(mount)}">${actionLabel('tools.script.largeFilesReport.name', 'Large Files Finder')}</button><button class="btn btn-sm btn-ghost" data-action="drill-tool" data-tool="duplicate-finder" data-path="${this.e(mount)}">${actionLabel('tools.script.duplicateFinder.name', 'Duplicate Finder')}</button></div></article>`;
      }).join('')}</div>` : '<div class="maintenance-empty"><h3>No user-facing volumes found</h3></div>';
    },

    _safetyGuidance(item, kind) {
      if (item && item.safetyGuidance && typeof item.safetyGuidance === 'object') {
        const tier = ['safe', 'caution', 'protected'].includes(item.safetyGuidance.tier)
          ? item.safetyGuidance.tier
          : 'caution';
        return {
          ...item.safetyGuidance,
          tier,
          canDisable: tier !== 'protected'
        };
      }
      const keyBase = `tools.guidance.${kind}.generic`;
      return {
        tier: 'caution',
        ruleId: `${kind}:generic`,
        summaryKey: `${keyBase}.summary`,
        breaksKey: `${keyBase}.breaks`,
        defaultSummary: '',
        defaultBreaks: '',
        isMicrosoftSystem: false,
        canDisable: true,
        confidence: 'heuristic'
      };
    },

    _safetyTierLabel(tier) {
      if (tier === 'safe') return this.t('tools.safety.tier.safe', 'Safe');
      if (tier === 'protected') return this.t('tools.safety.tier.protected', 'Core OS — protected');
      return this.t('tools.safety.tier.caution', 'Caution — breaks specific feature');
    },

    _safetyTierShortLabel(tier) {
      const full = String(this._safetyTierLabel(tier) || '');
      const compact = full.split(/\s*[—–]\s*/)[0].trim();
      return compact || full;
    },

    _safetyBadge(guidance) {
      const tier = guidance?.tier || 'caution';
      const tone = tier === 'safe' ? 'low' : (tier === 'protected' ? 'critical' : 'medium');
      const fullLabel = this._safetyTierLabel(tier);
      const shortLabel = this._safetyTierShortLabel(tier);
      return `<span class="tag-pill tag-${tone} safety-badge safety-badge-${this.e(tier)}" title="${this.e(fullLabel)}" aria-label="${this.e(fullLabel)}">${this.e(shortLabel)}</span>`;
    },

    _renderItemDetailDrawer(kind, item) {
      const key = this._aiDrawerKey(kind, item.id);
      const guidance = this._safetyGuidance(item, kind);
      const summary = this.t(guidance.summaryKey, guidance.defaultSummary || '');
      const breaks = this.t(guidance.breaksKey, guidance.defaultBreaks || this.t('tools.safety.unknownBreaks', 'Dependent features may stop working until restored.'));
      const fullCommand = kind === 'service' ? (item.pathName || item.executablePath || '') : (item.command || '');
      const secondaryMeta = kind === 'service'
        ? [item.name ? ['Service', item.name] : null, item.executablePath && item.executablePath !== fullCommand ? ['Path', item.executablePath] : null, item.flagReason ? ['Risk', item.flagReason] : null]
        : [item.location ? ['Location', item.location] : null, item.name ? ['Entry', item.name] : null, item.riskReason ? ['Risk', item.riskReason] : null];
      const metaRows = secondaryMeta.filter(Boolean).map(([label, value]) => `<div class="item-detail-meta"><strong>${this.e(label)}:</strong> <span>${this.e(value)}</span></div>`).join('');
      const aiActive = this._aiExplain && this._aiExplain.key === key;
      const aiLabel = this.t('tools.aiExplain.button', 'Explain with local AI');
      return `<div class="item-detail-drawer" data-detail-drawer="${this.e(key)}">
        <div class="item-detail-summary">
          <div class="item-detail-head">
            ${this._safetyBadge(guidance)}
            <span class="tag-pill tag-none">${this.e(this.t('tools.safety.offlineLabel', 'Offline rule-based'))}</span>
            ${item.risk && item.risk !== 'low' ? `<span class="tag-pill tag-${this.e(item.risk)}">${this.e(item.risk)}</span>` : ''}
          </div>
          ${summary ? `<p class="item-detail-text">${this.e(summary)}</p>` : ''}
          ${breaks ? `<p class="item-detail-text"><strong>${this.e(this.t('tools.safety.breaksLabel', 'If disabled:'))}</strong> ${this.e(breaks)}</p>` : ''}
          ${fullCommand ? `<div class="item-detail-meta"><strong>${this.e(kind === 'service' ? 'Command' : 'Command')}:</strong> <code>${this.e(fullCommand)}</code></div>` : ''}
          ${metaRows}
        </div>
        <div class="item-detail-actions">
          ${aiActive ? '' : `<button type="button" class="btn btn-xs btn-ghost" data-action="explain-ai" data-kind="${this.e(kind)}" data-item-id="${this.e(item.id)}">${this.e(aiLabel)}</button>`}
          ${kind === 'service' && item.executablePath ? `<button type="button" class="btn btn-xs btn-ghost" data-action="reveal" data-path="${this.e(item.executablePath)}">File</button>` : ''}
        </div>
        ${aiActive ? this._renderAiExplainDrawer(kind, item, { hideOfflineSummary: true }) : ''}
      </div>`;
    },

    _renderSafetyGuidance(item, kind) {
      const guidance = this._safetyGuidance(item, kind);
      const summary = this.t(guidance.summaryKey, guidance.defaultSummary || '');
      const breaks = this.t(guidance.breaksKey, guidance.defaultBreaks || this.t('tools.safety.unknownBreaks', 'Dependent features may stop working until restored.'));
      return `<div class="safety-guidance-cell">${this._safetyBadge(guidance)}${summary ? `<small class="safety-summary">${this.e(summary)}</small>` : ''}${breaks ? `<small class="safety-breaks"><strong>${this.e(this.t('tools.safety.breaksLabel', 'If disabled:'))}</strong> ${this.e(breaks)}</small>` : ''}</div>`;
    },

    _aiDrawerKey(kind, itemId) {
      return `${kind}:${String(itemId || '')}`;
    },

    _renderAiExplainDrawer(kind, item, options = {}) {
      const active = this._aiExplain;
      if (!active || active.key !== this._aiDrawerKey(kind, item.id)) return '';
      const hideOfflineSummary = options.hideOfflineSummary === true;
      const guidance = this._safetyGuidance(item, kind);
      const summary = this.t(guidance.summaryKey, guidance.defaultSummary || '');
      const breaks = this.t(guidance.breaksKey, guidance.defaultBreaks || '');
      let statusHtml = '';
      if (active.state === 'checking') {
        statusHtml = `<span class="spinner" style="width:12px;height:12px;"></span> ${this.e(this.t('ai.checking', 'Checking for Ollama…'))}`;
      } else if (active.state === 'streaming') {
        statusHtml = `<span class="spinner" style="width:12px;height:12px;"></span> ${this.e(this.t('ai.thinking', 'Thinking…'))}`;
      } else if (active.state === 'disabled') {
        statusHtml = this.e(this.t('tools.aiExplain.disabledInSettings', 'Local AI assistant is turned off in Settings.'));
      } else if (active.state === 'offline') {
        statusHtml = `<strong>${this.e(this.t('ai.offline', 'Unable to connect to Ollama'))}</strong> — ${this.e(this.t('ai.offlineHint', 'Make sure Ollama is running, then select Refresh.'))} ${this.e(this.t('tools.aiExplain.openAiPageHint', 'Configure Ollama in the AI Assistant page.'))}`;
      } else if (active.state === 'no-models') {
        statusHtml = this.e(this.t('ai.noModelsHint', 'Ollama is running, but no models are installed.'));
      } else if (active.state === 'cancelled') {
        statusHtml = this.e(this.t('ai.cancelled', 'Stopped'));
      } else if (active.state === 'error') {
        statusHtml = this.e(active.error || this.t('ai.error', 'Could not connect to Ollama.'));
      } else if (active.state === 'done') {
        statusHtml = this.e(active.model || '');
      }
      return `<div class="ai-explain-drawer" data-ai-drawer="${this.e(active.key)}">
        <div class="ai-explain-header">
          <strong>${this.e(this.t('tools.aiExplain.title', 'Explanation'))}</strong>
          <div class="ai-explain-actions">
            ${active.state === 'streaming'
              ? `<button type="button" class="btn btn-xs btn-danger" data-action="stop-ai-explain">${this.e(this.t('tools.aiExplain.stop', 'Stop'))}</button>`
              : `<button type="button" class="btn btn-xs btn-primary" data-action="ask-ai-explain">${this.e(this.t('tools.aiExplain.ask', 'Ask local AI'))}</button>`}
            <button type="button" class="btn btn-xs btn-ghost" data-action="close-ai-explain">${this.e(this.t('tools.aiExplain.close', 'Close'))}</button>
          </div>
        </div>
        <div class="ai-explain-offline">
          ${hideOfflineSummary ? '' : `<span class="tag-pill tag-none">${this.e(this.t('tools.safety.offlineLabel', 'Offline rule-based'))}</span><span>${this.e(summary)}${breaks ? ` ${this.e(this.t('tools.safety.breaksLabel', 'If disabled:'))} ${this.e(breaks)}` : ''}</span>`}
          <small>${this.e(this.t('tools.aiExplain.offlineFirstNote', 'Local AI runs only when requested and sends this item’s metadata to your local Ollama instance.'))}</small>
        </div>
        <div class="ai-explain-status" id="aiExplainStatus">${statusHtml}</div>
        <div class="ai-explain-output" id="aiExplainOutput" ${active.text ? '' : 'hidden'}>${this.e(active.text || '')}</div>
      </div>`;
    },

    _paintAiExplainLive() {
      const root = this._container?.querySelector('.ai-explain-drawer');
      if (!root || !this._aiExplain) {
        this._renderView();
        return;
      }
      const active = this._aiExplain;
      const statusEl = root.querySelector('#aiExplainStatus');
      const outputEl = root.querySelector('#aiExplainOutput');
      if (statusEl) {
        let msg = '';
        if (active.state === 'checking') msg = this.t('ai.checking', 'Checking for Ollama…');
        else if (active.state === 'streaming') msg = this.t('ai.thinking', 'Thinking…');
        else if (active.state === 'disabled') msg = this.t('tools.aiExplain.disabledInSettings', 'Local AI assistant is turned off in Settings.');
        else if (active.state === 'offline') msg = `${this.t('ai.offline', 'Unable to connect to Ollama')} — ${this.t('ai.offlineHint', 'Make sure Ollama is running, then select Refresh.')} ${this.t('tools.aiExplain.openAiPageHint', 'Configure Ollama in the AI Assistant page.')}`;
        else if (active.state === 'no-models') msg = this.t('ai.noModelsHint', 'Ollama is running, but no models are installed.');
        else if (active.state === 'cancelled') msg = this.t('ai.cancelled', 'Stopped');
        else if (active.state === 'error') msg = active.error || this.t('ai.error', 'Could not connect to Ollama.');
        else if (active.state === 'done') msg = active.model || '';
        statusEl.textContent = msg;
      }
      if (outputEl) {
        outputEl.textContent = active.text || '';
        outputEl.hidden = !active.text;
      }
      const actionWrap = root.querySelector('.ai-explain-actions');
      if (actionWrap) {
        const streaming = active.state === 'streaming';
        actionWrap.innerHTML = `${streaming
          ? `<button type="button" class="btn btn-xs btn-danger" data-action="stop-ai-explain">${this.e(this.t('tools.aiExplain.stop', 'Stop'))}</button>`
          : `<button type="button" class="btn btn-xs btn-primary" data-action="ask-ai-explain">${this.e(this.t('tools.aiExplain.ask', 'Ask local AI'))}</button>`}
          <button type="button" class="btn btn-xs btn-ghost" data-action="close-ai-explain">${this.e(this.t('tools.aiExplain.close', 'Close'))}</button>`;
      }
    },

    _findExplainItem(kind, itemId) {
      if (kind === 'startup') return this._results['list-startup-items']?.items?.find((entry) => entry.id === itemId) || null;
      if (kind === 'service') return this._results['windows-services-report']?.services?.find((entry) => entry.id === itemId || entry.name === itemId) || null;
      if (kind === 'task') return this._results['scheduled-tasks-report']?.tasks?.find((entry) => entry.id === itemId) || null;
      return null;
    },

    _closeAiExplain({ rerender = true } = {}) {
      if (this._aiExplain?.requestId) {
        try { window.soterios?.ai?.cancel?.(this._aiExplain.requestId); } catch (_) {}
      }
      if (this._aiExplainUnsub) {
        try { this._aiExplainUnsub(); } catch (_) {}
        this._aiExplainUnsub = null;
      }
      this._aiExplain = null;
      if (rerender && this._container) this._renderView();
    },

    async _openAiExplain(kind, itemId) {
      const key = this._aiDrawerKey(kind, itemId);
      if (this._aiExplain && this._aiExplain.key === key) {
        this._closeAiExplain({ rerender: true });
        return;
      }
      const item = this._findExplainItem(kind, itemId);
      if (!item) return;
      this._closeAiExplain({ rerender: false });
      this._expandedItemKey = key;
      this._aiExplain = {
        key, kind, item, state: 'checking', text: '', error: '', requestId: null, model: ''
      };
      this._renderView();
      await this._runAiExplain();
    },

    async _runAiExplain() {
      const active = this._aiExplain;
      if (!active) return;
      if (active.requestId) {
        try { window.soterios?.ai?.cancel?.(active.requestId); } catch (_) {}
        active.requestId = null;
      }
      active.state = 'checking';
      active.text = '';
      active.error = '';
      this._paintAiExplainLive();

      try {
        const enabled = await window.api?.invoke?.('db:getSetting', 'feature.aiAssistant', true);
        if (enabled === false) {
          if (this._aiExplain !== active) return;
          active.state = 'disabled';
          this._paintAiExplainLive();
          return;
        }
        const config = await Promise.resolve(window.soterios?.ai?.getConfig?.()).catch(() => ({ model: '' })) || { model: '' };
        const status = await Promise.resolve(window.soterios?.ai?.status?.()).catch(() => ({ ok: false })) || { ok: false };
        if (this._aiExplain !== active) return;
        if (!status.ok) {
          active.state = 'offline';
          this._paintAiExplainLive();
          return;
        }
        const models = Array.isArray(status.models) ? status.models : [];
        const model = config.model || (models[0] && models[0].name) || '';
        if (!model) {
          active.state = 'no-models';
          this._paintAiExplainLive();
          return;
        }
        active.model = model;
        active.state = 'streaming';
        this._paintAiExplainLive();

        if (this._aiExplainUnsub) {
          try { this._aiExplainUnsub(); } catch (_) {}
        }
        this._aiExplainUnsub = window.soterios.ai.onChunk((payload) => {
          if (!this._aiExplain || this._aiExplain !== active) return;
          if (!payload || payload.requestId !== active.requestId) return;
          if (payload.type === 'delta') {
            active.text += payload.delta || '';
            this._paintAiExplainLive();
          } else if (payload.type === 'done') {
            active.requestId = null;
            active.state = 'done';
            this._paintAiExplainLive();
          } else if (payload.type === 'error') {
            active.requestId = null;
            active.state = payload.error === 'cancelled' ? 'cancelled' : 'error';
            active.error = payload.error === 'cancelled' ? '' : (payload.error || '');
            this._paintAiExplainLive();
          }
        });

        const item = active.item;
        const guidance = this._safetyGuidance(item, active.kind);
        const focusItem = {
          kind: active.kind,
          name: item.rawName || item.name || '',
          displayName: item.displayName || item.friendlyName || item.name || '',
          publisher: item.publisher || '',
          signature: item.signature || '',
          state: item.state || '',
          startType: item.startType || '',
          scope: item.scope || '',
          path: item.executablePath || item.exePath || item.path || item.location || '',
          command: item.command || item.pathName || '',
          description: item.description || '',
          risk: item.risk || '',
          flagged: !!item.flagged,
          flagReason: item.flagReason || item.riskReason || '',
          safetyGuidance: {
            tier: guidance.tier,
            ruleId: guidance.ruleId,
            defaultSummary: guidance.defaultSummary,
            defaultBreaks: guidance.defaultBreaks
          }
        };
        const prompt = `Explain this Windows ${active.kind} item ("${focusItem.displayName}") concisely in under 120 words: what it does, whether it is normally safe to disable, and what specific feature stops working if disabled. Do not claim it is malware or safe solely from the metadata. Do not emit any action markers.`;
        const res = await window.soterios.ai.chat([{ role: 'user', content: prompt }], model, { focusItem });
        if (this._aiExplain !== active) {
          if (res?.requestId) try { window.soterios.ai.cancel(res.requestId); } catch (_) {}
          return;
        }
        active.requestId = res.requestId;
      } catch (err) {
        if (this._aiExplain !== active) return;
        active.requestId = null;
        active.state = 'error';
        active.error = err?.message || String(err);
        this._paintAiExplainLive();
      }
    },

    _renderServices(result) {
      const all = result.services || [];
      const microsoftCount = all.filter((service) => service.isMicrosoftSystem).length;
      const hiddenCount = this._serviceHideMicrosoft ? microsoftCount : 0;
      const visibleBase = this._serviceHideMicrosoft ? all.filter((service) => !service.isMicrosoftSystem) : all;
      const services = this._serviceRiskFilter === 'flagged' ? visibleBase.filter((service) => service.flagged) : visibleBase;
      const aiLabel = this.t('tools.aiExplain.button', 'Explain with local AI');
      return `${this._summaryTiles([
        ['Services reviewed', result.serviceCount || all.length],
        [this.t('tools.services.hiddenMicrosoft', 'Hidden Microsoft services'), hiddenCount],
        ['Auto-start', result.autoStartCount || 0],
        ['Flagged', result.flaggedCount || 0, result.flaggedCount ? 'warn' : 'ok']
      ])}
        ${services.length ? `<div class="maintenance-table-wrap"><table class="maintenance-table maintenance-table-compact maintenance-table-services"><colgroup><col style="width:38%"><col style="width:18%"><col style="width:12%"><col style="width:12%"><col style="width:20%"></colgroup><thead><tr><th>Service</th><th>Publisher</th><th>State</th><th>${this.e(this.t('tools.safety.colSafety', 'Safety to disable'))}</th><th></th></tr></thead><tbody>${services.map((service) => {
          const guidance = this._safetyGuidance(service, 'service');
          const key = this._aiDrawerKey('service', service.id);
          const expanded = this._expandedItemKey === key || this._aiExplain?.key === key;
          const isDisabled = !!service.managedDisabled || service.startType === 'Disabled';
          const canToggle = isDisabled ? !!service.vaultId || !!service.managedDisabled : guidance.canDisable;
          const subLine = [service.name, service.executablePath || service.pathName].filter(Boolean).join(' · ');
          const riskPill = service.risk && service.risk !== 'low' ? ` <span class="tag-pill tag-${this.e(service.risk)} compact-risk-pill">${this.e(service.risk)}</span>` : '';
          return `<tr class="compact-row ${expanded ? 'is-expanded' : ''}"><td class="primary-cell"><strong class="cell-truncate" title="${this.e(service.displayName)}">${this.e(service.displayName)}</strong><small class="cell-truncate" title="${this.e(`${service.name} — ${service.pathName || service.executablePath || ''}`)}">${this.e(subLine)}</small></td><td><span class="cell-truncate" title="${this.e(service.publisher || 'Unknown')}">${this.e(service.publisher || 'Unknown')}</span><small class="cell-truncate" title="${this.e(service.signature || 'Unknown signature')}">${this.e(service.signature || 'Unknown signature')}</small></td><td><span class="cell-truncate">${this.e(service.state)}</span><small class="cell-truncate">${this.e(service.startType)}</small></td><td class="safety-col-cell">${this._safetyBadge(guidance)}${riskPill}</td><td class="button-cell button-cell-compact"><button type="button" class="btn btn-xs ${isDisabled ? 'btn-primary' : 'btn-ghost'}" data-action="toggle-service" data-service-id="${this.e(service.id)}" data-enable="${isDisabled}" ${canToggle ? '' : `disabled title="${this.e(this.t('tools.safety.protectedHint', 'Core OS and security entries are protected and cannot be disabled.'))}"`}>${this.e(isDisabled ? this.t('tools.safety.restore', 'Restore') : this.t('tools.safety.disable', 'Disable'))}</button><button type="button" class="btn btn-xs btn-ghost row-expand-btn ${expanded ? 'expanded' : ''}" data-action="toggle-item-details" data-kind="service" data-item-id="${this.e(service.id)}" aria-expanded="${expanded}" aria-label="${this.e(aiLabel)}" title="${this.e(aiLabel)}">${this.icon('chevron-right')}</button></td></tr>${expanded ? `<tr class="ai-explain-row"><td colspan="5">${this._renderItemDetailDrawer('service', service)}</td></tr>` : ''}`;
        }).join('')}</tbody></table></div>` : `<div class="maintenance-empty"><h3>${this.e(this.t('tools.services.noVisible', 'No services match this filter'))}</h3><p>${this.e(this.t('tools.services.noVisibleHint', 'Turn off “Hide Microsoft System Services” or switch the filter to view all services.'))}</p></div>`}`;
    },

    _renderTasks(result) {
      const all = result.tasks || [];
      const tasks = this._taskShowMicrosoft ? all : all.filter((task) => !task.trustedMicrosoft);
      return `${this._summaryTiles([['Tasks reviewed', result.taskCount || all.length], ['Hidden trusted Microsoft', this._taskShowMicrosoft ? 0 : (result.trustedMicrosoftCount || 0)], ['Flagged', result.flaggedCount || 0, result.flaggedCount ? 'warn' : 'ok']])}
        ${tasks.length ? `<div class="maintenance-detail-list">${tasks.map((task) => {
          const guidance = this._safetyGuidance(task, 'task');
          const isDisabled = !!task.managedDisabled || task.state === 'Disabled';
          const canToggle = isDisabled ? true : guidance.canDisable;
          const drawer = this._renderAiExplainDrawer('task', task, { hideOfflineSummary: true });
          return `<details class="maintenance-detail-row task-compact-row ${task.flagged ? 'flagged' : ''}" ${drawer ? 'open' : ''}><summary><span class="task-summary-main"><strong>${this.e(task.name)}</strong><small class="cell-truncate" title="${this.e(task.description || task.purpose || 'Scheduled task')}">${this.e(task.description || task.purpose || 'Scheduled task')}</small></span><span class="maintenance-task-meta">${this._safetyBadge(guidance)} <span>${this.e(task.state)} · ${this.e(task.risk)}</span></span></summary><div class="task-guidance-bar">${this._renderSafetyGuidance(task, 'task')}<div class="task-guidance-actions"><button type="button" class="btn btn-xs ${isDisabled ? 'btn-primary' : 'btn-ghost'}" data-action="toggle-task" data-task-id="${this.e(task.id)}" data-enable="${isDisabled}" ${canToggle ? '' : `disabled title="${this.e(this.t('tools.safety.protectedHint', 'Core OS and security entries are protected and cannot be disabled.'))}"`}>${this.e(isDisabled ? this.t('tools.safety.restore', 'Restore') : this.t('tools.safety.disable', 'Disable'))}</button><button type="button" class="btn btn-xs btn-ghost" data-action="explain-ai" data-kind="task" data-item-id="${this.e(task.id)}">${this.e(this.t('tools.aiExplain.button', 'Explain with local AI'))}</button></div></div>${drawer}<div class="maintenance-detail-grid"><dl><dt>Raw task name</dt><dd>${this.e(task.rawName)}</dd><dt>Task path</dt><dd>${this.e(task.path)}</dd><dt>Publisher</dt><dd>${this.e(task.publisher || 'Unknown')}</dd><dt>Author</dt><dd>${this.e(task.author || 'Unknown')}</dd><dt>Privilege</dt><dd>${this.e(task.runLevel || 'Unknown')}</dd><dt>Last / next run</dt><dd>${this.e(task.lastRunTime || 'Never')} / ${this.e(task.nextRunTime || 'Not scheduled')}</dd><dt>Last result</dt><dd>${this.e(task.lastResult)}</dd><dt>Risk reason</dt><dd>${this.e(task.flagReason || 'No high-confidence risk signal.')}</dd></dl><div><h4>Actions</h4>${(task.actions || []).map((action) => `<div class="action-detail"><strong>${this.e(action.type)}</strong><span class="path-cell" title="${this.e(action.execute || action.classId)}">${this.e(action.execute || action.classId || 'No executable or COM class reported')}</span><small>${this.e(action.arguments || action.data || '')}</small><small>${this.e(action.publisher || '')} · ${this.e(action.signature || 'Unknown signature')}</small>${action.execute ? `<button class="btn btn-xs btn-ghost" data-action="reveal" data-path="${this.e(action.execute)}">File location</button>` : ''}</div>`).join('') || '<p>No task actions were returned.</p>'}<h4>Triggers</h4>${(task.triggers || []).map((trigger) => `<p>${this.e(trigger.Type || trigger.type)} · ${this.e(trigger.StartBoundary || trigger.startBoundary || 'No start time')}</p>`).join('') || '<p>No triggers reported.</p>'}</div></div></details>`;
        }).join('')}</div>` : '<div class="maintenance-empty"><h3>No non-Microsoft tasks to review</h3><p>Turn on “Show trusted Microsoft tasks” to see the complete collection.</p></div>'}`;
    },

    _renderHosts(result) {
      const tone = result.status === 'clean' ? 'clean' : (result.status === 'risky' ? 'failed' : 'warning');
      return `<div class="maintenance-result-banner result-${tone}"><strong>${this.e(result.verdict)}</strong><span>${this.e(result.hostsPath)}</span></div>
        ${this._summaryTiles([['Custom entries', result.entryCount || 0], ['Flagged', result.flaggedCount || 0, result.flaggedCount ? 'warn' : 'ok'], ['Lines', result.lineCount || 0], ['Size', this.bytes(result.sizeBytes)]])}
        <dl class="metadata-list"><dt>SHA-256</dt><dd class="path-cell" title="${this.e(result.hash)}">${this.e(result.hash)}</dd><dt>Modified</dt><dd>${this.e(result.modifiedAt)}</dd><dt>ACL safety</dt><dd>${this.e(result.acl?.summary || 'Unknown')}</dd><dt>Baseline</dt><dd>${this.e(result.baselineStatus || 'not-set')}</dd></dl>
        <div class="maintenance-result-toolbar"><span>This diagnostic is read-only.</span><button class="btn btn-sm" data-action="approve-hosts-baseline">Approve current hash as baseline</button></div>
        ${result.entries?.length ? `<div class="maintenance-table-wrap"><table class="maintenance-table"><thead><tr><th>Line</th><th>Destination</th><th>Host</th><th>Assessment</th></tr></thead><tbody>${result.entries.map((entry) => `<tr><td>${entry.line}</td><td>${this.e(entry.ip)}</td><td>${this.e(entry.host)}</td><td><span class="tag-pill tag-${entry.severity === 'high' ? 'critical' : entry.severity}">${this.e(entry.severity)}</span><small>${this.e(entry.flagReason)}</small></td></tr>`).join('')}</tbody></table></div>` : '<div class="maintenance-empty compact"><h3>No custom hosts entries</h3><p>The file was successfully read and verified; an empty custom-entry list is a clean result.</p></div>'}
        ${result.malformed?.length ? this._renderIssueList(result.malformed, 'Malformed lines') : ''}${result.duplicates?.length ? this._renderIssueList(result.duplicates, 'Duplicate mappings') : ''}${result.diff?.length ? this._renderIssueList(result.diff, 'Changes from baseline') : ''}`;
    },

    _renderDuplicates(result) {
      const groups = result.duplicateGroups || [];
      return `${this._summaryTiles([['Files scanned', result.totalFilesScanned || 0], ['Duplicate groups', groups.length], ['Recoverable', this.bytes(result.totalWastedSpace), groups.length ? 'ok' : '']])}
        ${groups.length ? `<div class="maintenance-result-toolbar"><span>Choose the retained copy in every group. Selected duplicates are staged for seven days.</span><button class="btn btn-primary" data-action="vault-duplicates">Move selected to File Vault</button></div><div class="duplicate-workspace">${groups.map((group) => this._renderDuplicateGroup(group)).join('')}</div>` : '<div class="maintenance-empty"><h3>No duplicate files found</h3><p>The scan completed successfully; every eligible file has unique content.</p></div>'}`;
    },

    _renderDuplicateGroup(group) {
      const keep = this._duplicateKeep.get(group.id) || group.files[0]?.path;
      const expanded = this._duplicateExpanded.has(group.id);
      return `<article class="duplicate-result-group ${expanded ? 'expanded' : ''}"><header><button class="duplicate-group-toggle" data-action="toggle-duplicate" data-group-id="${this.e(group.id)}" aria-expanded="${expanded}">${this.icon('chevron-right')}<span><strong>${group.files.length} identical files</strong><small>${this.bytes(group.size)} each · ${this.bytes(group.size * (group.files.length - 1))} recoverable</small></span></button><label>Keep <select class="duplicate-keep" data-group-id="${this.e(group.id)}" title="${this.e(keep || '')}">${group.files.map((file) => `<option value="${this.e(file.path)}" ${file.path === keep ? 'selected' : ''}>${this.e(file.path)}</option>`).join('')}</select></label><button class="btn btn-xs btn-ghost" data-action="duplicate-per-folder" data-group-id="${this.e(group.id)}">Keep one per folder</button></header>${expanded ? `<div class="duplicate-file-list">${group.files.map((file) => `<label class="duplicate-file-row"><input type="checkbox" class="duplicate-select" data-group-id="${this.e(group.id)}" data-path="${this.e(file.path)}" ${this._selectedDuplicates.has(file.path) ? 'checked' : ''}><span class="path-cell" title="${this.e(file.path)}">${this.e(file.path)}</span><small title="${this.e(file.parentFolder)}">${this.e(file.parentFolder)}</small><button type="button" class="btn btn-xs btn-ghost" data-action="reveal" data-path="${this.e(file.path)}">Reveal</button></label>`).join('')}</div>` : ''}</article>`;
    },

    _renderStartup(result) {
      const items = result.items || [];
      const aiLabel = this.t('tools.aiExplain.button', 'Explain with local AI');
      return `${this._summaryTiles([['Startup items', items.length], ['Registry', items.filter((item) => item.source === 'registry').length], ['Startup folders', items.filter((item) => item.source === 'startup-folder').length], ['Disabled', items.filter((item) => item.enabled === false).length]])}
        ${items.length ? `<div class="maintenance-table-wrap"><table class="maintenance-table maintenance-table-compact maintenance-table-startup"><colgroup><col style="width:40%"><col style="width:18%"><col style="width:12%"><col style="width:12%"><col style="width:18%"></colgroup><thead><tr><th>Application</th><th>Publisher</th><th>Source</th><th>${this.e(this.t('tools.safety.colSafety', 'Safety to disable'))}</th><th></th></tr></thead><tbody>${items.map((item) => {
          const guidance = this._safetyGuidance(item, 'startup');
          const key = this._aiDrawerKey('startup', item.id);
          const expanded = this._expandedItemKey === key || this._aiExplain?.key === key;
          const isDisabled = item.enabled === false;
          const canToggle = isDisabled || guidance.canDisable;
          const subLine = item.command || item.location || item.name || '';
          const riskPill = item.risk && item.risk !== 'low' ? ` <span class="tag-pill tag-${this.e(item.risk)} compact-risk-pill">${this.e(item.risk)}</span>` : '';
          return `<tr class="compact-row ${expanded ? 'is-expanded' : ''}"><td class="primary-cell"><strong class="cell-truncate" title="${this.e(item.friendlyName || item.name)}">${this.e(item.friendlyName || item.name)}</strong><small class="cell-truncate" title="${this.e(item.command || item.location || '')}">${this.e(subLine)}</small></td><td><span class="cell-truncate" title="${this.e(item.publisher || 'Unknown')}">${this.e(item.publisher || 'Unknown')}</span><small class="cell-truncate" title="${this.e(item.signature || 'Unknown signature')}">${this.e(item.signature || 'Unknown signature')}</small></td><td><span class="cell-truncate" title="${this.e(item.scope || '')}">${this.e(item.scope || '')}</span><small class="cell-truncate" title="${this.e(item.location || item.source || '')}">${this.e(item.source || '')}</small></td><td class="safety-col-cell">${this._safetyBadge(guidance)}${riskPill}</td><td class="button-cell button-cell-compact"><button class="btn btn-xs ${isDisabled ? 'btn-primary' : 'btn-ghost'}" data-action="toggle-startup" data-item-id="${this.e(item.id)}" data-enable="${isDisabled}" ${canToggle ? '' : `disabled title="${this.e(this.t('tools.safety.protectedHint', 'Core OS and security entries are protected and cannot be disabled.'))}"`}>${this.e(isDisabled ? this.t('tools.safety.restore', 'Restore') : this.t('tools.safety.disable', 'Disable'))}</button><button type="button" class="btn btn-xs btn-ghost row-expand-btn ${expanded ? 'expanded' : ''}" data-action="toggle-item-details" data-kind="startup" data-item-id="${this.e(item.id)}" aria-expanded="${expanded}" aria-label="${this.e(aiLabel)}" title="${this.e(aiLabel)}">${this.icon('chevron-right')}</button></td></tr>${expanded ? `<tr class="ai-explain-row"><td colspan="5">${this._renderItemDetailDrawer('startup', item)}</td></tr>` : ''}`;
        }).join('')}</tbody></table></div>` : '<div class="maintenance-empty"><h3>No startup items found</h3><p>No supported Run, RunOnce, or Startup-folder entries were returned.</p></div>'}`;
    },

    _renderSoftware(result) {
      const query = this._softwareSearch.toLowerCase();
      const apps = (result.apps || []).filter((app) => !query || `${app.name} ${app.publisher}`.toLowerCase().includes(query));
      return `${this._summaryTiles([['Installed apps', result.appCount || 0], ['Desktop', (result.apps || []).filter((app) => app.appType !== 'store').length], ['Store apps', (result.apps || []).filter((app) => app.appType === 'store').length]])}
        ${result.leftoverBlocked ? `<div class="maintenance-result-banner result-warning"><strong>Leftover scan paused</strong><span>${this.e(result.leftoverBlocked)}</span></div>` : ''}
        ${result.leftovers?.length ? this._renderLeftovers(result) : ''}
        ${apps.length ? `<div class="maintenance-table-wrap"><table class="maintenance-table"><thead><tr><th>Application</th><th>Publisher</th><th>Version</th><th>Installed</th><th>Size</th><th></th></tr></thead><tbody>${apps.map((app) => `<tr><td><strong>${this.e(app.name)}</strong><small>${app.appType === 'store' ? 'Microsoft Store app' : 'Desktop app'}</small></td><td>${this.e(app.publisher || 'Unknown')}</td><td>${this.e(app.version || '—')}</td><td>${this.e(app.installDate || 'Unknown')}</td><td>${app.estimatedSizeMB == null ? 'Unknown' : `${app.estimatedSizeMB} MB`}</td><td>${app.uninstallString ? `<button class="btn btn-sm btn-danger" data-action="launch-uninstaller" data-app-name="${this.e(app.name)}">Uninstall</button>` : `<button class="btn btn-sm btn-ghost" data-action="open-apps-settings">Manage</button>`}</td></tr>`).join('')}</tbody></table></div>` : '<div class="maintenance-empty"><h3>No applications match</h3><p>Clear the search field or refresh the installed software list.</p></div>'}`;
    },

    _renderDebloat(result) {
      if (result.supported === false) {
        return `<div class="maintenance-empty"><h3>${this.e(this.t('tools.debloat.unsupportedTitle', 'Not available on this system'))}</h3><p>${this.e(result.message || this.t('tools.debloat.unsupported', 'Windows AppX cleanup is only available on Windows.'))}</p></div>`;
      }
      if (result.mode === 'remove') return this._renderDebloatResult(result);
      const packages = result.packages || [];
      const removable = packages.filter((pkg) => pkg.canRemove);
      const recommended = removable.filter((pkg) => pkg.recommendation === 'recommended');
      const optional = removable.filter((pkg) => pkg.recommendation === 'optional');
      const sheltered = packages.filter((pkg) => !pkg.canRemove);
      const row = (pkg, checked) => `<tr><td><input type="checkbox" class="debloat-select" data-id="${this.e(pkg.catalogId)}" ${checked ? 'checked' : ''} aria-label="Remove ${this.e(pkg.name)}"></td><td><strong>${this.e(pkg.name)}</strong><small>${this.e(pkg.packageFamilyName)}</small></td><td>${this.e(pkg.version || '—')}</td><td>${this.e(pkg.publisher || 'Unknown')}</td><td><small>${this.e(pkg.reason)}</small></td></tr>`;
      const table = (items) => items.length ? `<div class="maintenance-table-wrap"><table class="maintenance-table"><thead><tr><th></th><th>${this.e(this.t('tools.debloat.colApp', 'Application'))}</th><th>${this.e(this.t('tools.debloat.colVersion', 'Version'))}</th><th>${this.e(this.t('tools.debloat.colPublisher', 'Publisher'))}</th><th>${this.e(this.t('tools.debloat.colWhy', 'Why listed'))}</th></tr></thead><tbody>${items.map((pkg) => row(pkg, this._debloatSelected.has(pkg.catalogId))).join('')}</tbody></table></div>` : '';
      return `${this._summaryTiles([[this.t('tools.debloat.installed', 'Installed AppX apps'), result.counts?.installed || 0], [this.t('tools.debloat.recommended', 'Recommended'), result.counts?.recommended || 0, result.counts?.recommended ? 'ok' : ''], [this.t('tools.debloat.optional', 'Optional'), result.counts?.optional || 0], [this.t('tools.debloat.protected', 'Protected'), result.counts?.protected || 0]])}
        <div class="maintenance-result-banner result-warning"><strong>${this.e(this.t('tools.debloat.irreversibleTitle', 'Removal may be difficult to reverse'))}</strong><span>${this.e(this.t('tools.debloat.irreversible', 'Removed apps can be reinstalled from the Microsoft Store, but Soterios cannot automatically restore them. Only the packages you explicitly select are ever removed.'))}</span></div>
        ${recommended.length ? `<h3>${this.e(this.t('tools.debloat.recommended', 'Recommended'))} (${recommended.length})</h3>${table(recommended)}` : ''}
        ${optional.length ? `<h3>${this.e(this.t('tools.debloat.optional', 'Optional'))} (${optional.length})</h3>${table(optional)}` : ''}
        ${!removable.length ? `<div class="maintenance-empty"><h3>${this.e(this.t('tools.debloat.nothingRemovable', 'Nothing eligible for removal'))}</h3><p>${this.e(this.t('tools.debloat.nothingRemovableHint', 'Every installed package is either protected, required by Windows, or outside the Soterios catalog.'))}</p></div>` : ''}
        ${sheltered.length ? `<details class="maintenance-detail-row"><summary><span><strong>${this.e(this.t('tools.debloat.protected', 'Protected'))} (${sheltered.length})</strong><small>${this.e(this.t('tools.debloat.protectedHint', 'Never offered for removal.'))}</small></span></summary><div class="maintenance-table-wrap"><table class="maintenance-table"><thead><tr><th>${this.e(this.t('tools.debloat.colApp', 'Application'))}</th><th>${this.e(this.t('tools.debloat.colWhy', 'Why listed'))}</th></tr></thead><tbody>${sheltered.slice(0, 100).map((pkg) => `<tr><td><strong>${this.e(pkg.name)}</strong><small>${this.e(pkg.packageFamilyName)}</small></td><td><small>${this.e(pkg.reason)}</small></td></tr>`).join('')}</tbody></table></div></details>` : ''}
        ${removable.length ? `<div class="maintenance-result-toolbar"><span id="debloatSelectedCount">${this.e(this.t('tools.debloat.selectedCount', '{count} selected', { count: this._debloatSelected.size }))}</span><div class="maintenance-toolbar-actions"><label class="check-label"><input type="checkbox" id="debloatRestore" ${this._debloatRestoreChecked ? 'checked' : ''}> ${this.e(this.t('tools.debloat.restorePoint', 'Create a system restore point first'))}</label><button type="button" class="btn btn-danger" data-action="debloat-remove">${this.e(this.t('tools.debloat.removeSelected', 'Remove selected'))}</button></div></div>` : ''}`;
    },

    _renderDebloatResult(result) {
      const restore = this._debloatRestore;
      return `${restore ? `<div class="maintenance-result-banner result-${restore.state === 'created' ? 'completed' : 'warning'}"><strong>${this.e(restore.state === 'created' ? this.t('tools.debloat.restoreCreated', 'Restore point created and verified.') : this.t('tools.debloat.restoreSkipped', 'No restore point was created.'))}</strong>${restore.message ? `<span>${this.e(restore.message)}</span>` : ''}</div>` : ''}
        ${this._summaryTiles([[this.t('tools.debloat.removed', 'Removed'), result.removed?.length || 0, (result.failed?.length || result.skipped?.length) ? '' : 'ok'], [this.t('tools.debloat.failed', 'Failed'), result.failed?.length || 0, result.failed?.length ? 'warn' : ''], [this.t('tools.debloat.skipped', 'Skipped'), result.skipped?.length || 0, result.skipped?.length ? 'warn' : '']])}
        ${result.removed?.length ? `<div class="maintenance-result-banner result-completed"><strong>${this.e(this.t('tools.debloat.removedTitle', 'Packages removed'))}</strong><span>${this.e(result.removed.map((item) => item.name).join(', '))}</span></div>` : ''}
        ${(result.failed?.length || result.skipped?.length) ? this._renderIssueList([...(result.failed || []).map((item) => ({ path: item.name, reason: item.error })), ...(result.skipped || []).map((item) => ({ path: item.id, reason: item.reason }))], this.t('tools.debloat.attention', 'Failed and skipped packages')) : ''}
        <div class="maintenance-result-toolbar"><span>${this.e(this.t('tools.debloat.rescanHint', 'Re-scan to verify the current package inventory.'))}</span><div class="maintenance-toolbar-actions">${result.removed?.length ? `<button type="button" class="btn btn-sm" data-action="drift-save-debloat-baseline">${this.e(this.t('tools.drift.saveDebloatBaseline', 'Save removed apps to drift baseline'))}</button>` : ''}<button type="button" class="btn btn-primary" data-action="debloat-rescan">${this.e(this.t('tools.debloat.rescan', 'Re-scan installed apps'))}</button></div></div>`;
    },

    _renderLeftovers(result) {
      const folders = result.leftovers.filter((item) => item.kind === 'directory');
      const registry = result.leftovers.filter((item) => item.kind === 'registry');
      return `<section class="leftover-results"><h3>Potential leftovers for ${this.e(result.scannedApp)}</h3><p>Folder suggestions can be staged in the File Vault. Registry suggestions are read-only.</p>${folders.map((item) => `<label class="leftover-row"><input type="checkbox" class="leftover-select" data-path="${this.e(item.path)}"><span class="path-cell">${this.e(item.path)}</span><span>${this.bytes(item.sizeBytes)} · ${item.fileCount || 0} files</span></label>`).join('')}${folders.length ? '<button class="btn btn-primary" data-action="vault-leftovers">Stage selected folders</button>' : ''}${registry.map((item) => `<div class="leftover-row"><span class="tag-pill tag-none">Read-only</span><span class="path-cell">${this.e(item.path)}</span></div>`).join('')}</section>`;
    },

    _renderShredder(result) {
      if (result.success === false) return `<div class="maintenance-result-banner result-failed"><strong>Cannot continue</strong><span>${this.e(result.error)}</span></div>`;
      if (result.mode === 'preview') {
        const multiPass = result.multiPassAvailable;
        return `${this._summaryTiles([['Files', result.fileCount || 0], ['File data', this.bytes(result.totalFileBytes)], ['Overwrite data', this.bytes(result.estimatedOverwriteBytes)]])}<div class="maintenance-result-banner result-warning"><strong>Warning: Irreversible Deletion</strong><span>This tool permanently overwrites and deletes the selected files. They cannot be recovered from the Recycle Bin or by recovery software. Make sure you have selected the right files.</span></div><div class="maintenance-result-toolbar"><label>Method <select id="shredMethod"><option value="simple">One pass (default)</option>${multiPass ? '<option value="dod">Three passes (HDD)</option><option value="schneier">Seven passes (HDD)</option>' : ''}</select></label><button class="btn btn-danger" data-action="execute-shred">Shred permanently</button></div>${this._renderPathList(result.files || [])}`;
      }
      return `${this._summaryTiles([['Shredded', result.fileCount || 0, result.errors?.length ? 'warn' : 'ok'], ['Overwrite data', this.bytes(result.estimatedOverwriteBytes)], ['Errors', result.errors?.length || 0, result.errors?.length ? 'warn' : 'ok']])}${result.errors?.length ? this._renderIssueList(result.errors, 'Files or folders retained') : '<div class="maintenance-result-banner result-completed">Selected files were overwritten and removed.</div>'}`;
    },

    _renderVault(result) {
      const items = result.items || [];
      const staged = items.filter((item) => item.status === 'staged');
      const disabledConfigs = items.filter((item) => item.status === 'disabled');
      return `${this._summaryTiles([[this.t('tools.vault.availableToRestore', 'Available to restore'), staged.length + disabledConfigs.length], [this.t('tools.vault.stagedData', 'Staged data'), this.bytes(staged.reduce((sum, item) => sum + item.sizeBytes, 0))], [this.t('tools.vault.actuallyReclaimed', 'Actually reclaimed'), this.bytes(items.filter((item) => item.status === 'purged').reduce((sum, item) => sum + item.sizeBytes, 0))]])}<div class="maintenance-result-banner result-clean"><strong>${this.e(this.t('tools.vault.stagedNotDeleted', 'Staged files are never deleted'))}</strong><span>${this.e(this.t('tools.vault.configRollbackNote', 'Disabled startup items, services, and scheduled tasks stay here until restored.'))}</span></div>${items.length ? `<div class="maintenance-table-wrap"><table class="maintenance-table"><thead><tr><th>${this.e(this.t('tools.vault.originalPath', 'Original path'))}</th><th>${this.e(this.t('tools.vault.operation', 'Operation'))}</th><th>${this.e(this.t('tools.vault.size', 'Size'))}</th><th>${this.e(this.t('tools.vault.expires', 'Expires'))}</th><th>${this.e(this.t('tools.vault.status', 'Status'))}</th><th></th></tr></thead><tbody>${items.map((item) => `<tr><td class="path-cell" title="${this.e(item.originalPath)}">${this.e(item.metadata?.displayName || item.originalPath)}${item.metadata?.displayName ? `<small>${this.e(item.originalPath)}</small>` : ''}</td><td>${this.e(item.operation)}</td><td>${this.bytes(item.sizeBytes)}</td><td>${item.status === 'disabled' || item.metadata?.persistent ? this.e(this.t('tools.vault.untilRestored', 'Until restored')) : this.e(new Date(item.expiresAt).toLocaleString())}</td><td>${this.e(this.t(`tools.vault.status.${item.status}`, item.status))}</td><td class="button-cell">${item.status === 'staged' || item.status === 'disabled' ? `<button class="btn btn-sm btn-primary" data-action="restore-vault" data-vault-id="${this.e(item.id)}">${this.e(this.t('tools.vault.restore', 'Restore'))}</button>` : ''}${item.status === 'staged' ? `<button class="btn btn-sm btn-danger" data-action="purge-vault" data-vault-id="${this.e(item.id)}">${this.e(this.t('tools.vault.purgeNow', 'Delete Now'))}</button>` : ''}${['purged', 'restored'].includes(item.status) ? `<button class="btn btn-sm btn-ghost" data-action="delete-vault-log" data-vault-id="${this.e(item.id)}">${this.e(this.t('tools.vault.removeLog', 'Remove log'))}</button>` : ''}${item.status !== 'disabled' && !item.metadata?.persistent ? `<button class="btn btn-sm btn-ghost" data-action="reveal" data-path="${this.e(item.originalPath)}">${this.e(this.t('tools.vault.originalLocation', 'Original location'))}</button>` : ''}</td></tr>`).join('')}</tbody></table></div>` : `<div class="maintenance-empty"><h3>${this.e(this.t('tools.vault.empty', 'The File Vault is empty'))}</h3><p>${this.e(this.t('tools.vault.emptyDesc', 'Files staged from Large Files, Duplicate Finder, and leftover cleanup will appear here.'))}</p></div>`}`;
    },

    _renderPersistence(result) {
      const pending = result.pending || (result.items ? result : null);
      const changes = pending?.changes || { added: [], modified: [], removed: [], total: 0 };
      const driftSection = this._renderDriftSection();
      if (!result.baselineExists && !pending) return `<div class="maintenance-empty"><h3>No approved baseline yet</h3><p>Run a scan, review the collected persistence mechanisms, then explicitly approve the first baseline.</p></div>${driftSection}`;
      return `${this._summaryTiles([['Baseline items', result.baselineItemCount || pending?.itemCount || 0], ['Added', changes.added?.length || 0, changes.added?.length ? 'warn' : ''], ['Modified', changes.modified?.length || 0, changes.modified?.length ? 'warn' : ''], ['Removed', changes.removed?.length || 0]])}<div class="maintenance-result-banner result-${pending?.needsBaselineApproval ? 'warning' : (changes.total ? 'warning' : 'clean')}"><strong>${pending?.needsBaselineApproval ? 'Baseline approval required' : (changes.total ? 'Persistence changes need review' : 'No persistence changes detected')}</strong></div>${pending?.needsBaselineApproval ? '<div class="maintenance-result-toolbar"><span>Approving establishes the first trusted state. It will never update automatically.</span><button class="btn btn-primary" data-action="approve-persistence" data-scope="all">Approve reviewed baseline</button></div>' : ''}${changes.total ? '<div class="maintenance-result-toolbar persistence-selection-toolbar"><label class="check-label"><input type="checkbox" id="persistenceSelectAll"> Select all changes</label><span>Review the selected items before approving them.</span></div>' : ''}${this._renderChangeSection('Added', changes.added)}${this._renderChangeSection('Modified', changes.modified)}${this._renderChangeSection('Removed', changes.removed)}${pending?.warnings?.length ? this._renderIssueList(pending.warnings.map((message) => ({ reason: message })), 'Collector warnings') : ''}${driftSection}`;
    },

    _syncDriftSelections() {
      const diff = this._driftStatus?.lastScan?.diff;
      this._driftSelectedAppx = new Set((diff?.reintroducedAppx || []).map((pkg) => pkg.catalogId));
      this._driftSelectedStartup = new Set((diff?.reenabledStartup || []).map((item) => item.id));
    },

    _renderDriftSection() {
      const drift = this._driftStatus;
      if (!drift && !window.soterios?.drift) return '';
      const baseline = drift?.baseline;
      const lastScan = drift?.lastScan;
      const diff = lastScan?.diff || { reintroducedAppx: [], reenabledStartup: [], skipped: [], total: 0 };
      const cp = drift?.latestCheckpoint || null;
      const summaryText = baseline
        ? this.t('tools.drift.baselineSummary', '{appx} AppX app(s), {startup} disabled startup item(s)', { appx: baseline.debloat?.length || 0, startup: baseline.startup?.length || 0 })
        : this.t('tools.drift.noBaseline', 'No post-update drift baseline saved yet.');
      const privacyHtml = drift?.privacyMode
        ? `<div class="maintenance-result-banner result-warning"><span>${this.e(this.t('tools.drift.privacyPaused', 'Automatic drift checks are paused while Privacy Mode is on. Local baseline and manual checks remain available.'))}</span></div>`
        : '';
      const appxHtml = diff.reintroducedAppx?.length
        ? `<div class="drift-group"><h4>${this.e(this.t('tools.drift.reintroducedAppx', 'Reintroduced AppX packages'))} (${diff.reintroducedAppx.length})</h4>${diff.reintroducedAppx.map((pkg) => `<label class="drift-item-row"><input type="checkbox" class="drift-appx-select" data-id="${this.e(pkg.catalogId)}" ${this._driftSelectedAppx.has(pkg.catalogId) ? 'checked' : ''}><span><strong>${this.e(pkg.name)}</strong><small>${this.e(pkg.packageFullName)}</small></span></label>`).join('')}</div>`
        : '';
      const startupHtml = diff.reenabledStartup?.length
        ? `<div class="drift-group"><h4>${this.e(this.t('tools.drift.reenabledStartup', 'Re-enabled startup items'))} (${diff.reenabledStartup.length})</h4>${diff.reenabledStartup.map((item) => `<label class="drift-item-row"><input type="checkbox" class="drift-startup-select" data-id="${this.e(item.id)}" ${this._driftSelectedStartup.has(item.id) ? 'checked' : ''}><span><strong>${this.e(item.friendlyName || item.name)}</strong><small>${this.e(item.source)} · ${this.e(item.location)}</small><small class="path-cell">${this.e(item.command)}</small></span></label>`).join('')}</div>`
        : '';
      const skippedHtml = diff.skipped?.length
        ? this._renderIssueList(diff.skipped.map((item) => ({ path: item.name || item.id, reason: item.reason })), this.t('tools.drift.skippedItems', 'Skipped items needing manual review'))
        : '';
      const statusBanner = lastScan?.baselineExists
        ? `<div class="maintenance-result-banner result-${diff.total ? 'warning' : 'clean'}"><strong>${this.e(diff.total ? this.t('tools.drift.driftFound', '{count} drifted item(s) detected', { count: diff.total }) : this.t('tools.drift.noDrift', 'No post-update drift detected'))}</strong></div>`
        : '';
      const reapplyBar = diff.total
        ? `<div class="maintenance-result-toolbar"><label class="check-label"><input type="checkbox" id="driftRestorePoint" ${this._driftRestoreChecked ? 'checked' : ''}> ${this.e(this.t('tools.drift.restorePointLabel', 'Create a System Restore point before removing AppX packages'))}</label><button type="button" class="btn btn-sm btn-primary" data-action="drift-reapply">${this.e(this.t('tools.drift.reapplySelected', 'Re-apply selected'))}</button></div>`
        : '';
      return `<section class="drift-panel" aria-label="${this.e(this.t('tools.drift.heading', 'Post-Update Drift Detection'))}">
        <div class="drift-header">
          <div>
            <h3>${this.e(this.t('tools.drift.heading', 'Post-Update Drift Detection'))}</h3>
            <p>${this.e(this.t('tools.drift.subtitle', 'Track intended debloat and disabled startup choices locally to detect changes after Windows Update.'))}</p>
            <p><strong>${this.e(summaryText)}</strong></p>
          </div>
          <div class="drift-actions">
            <button type="button" class="btn btn-sm" data-action="drift-save-baseline">${this.e(this.t('tools.drift.saveBaseline', 'Save startup baseline'))}</button>
            ${baseline ? `<button type="button" class="btn btn-sm" data-action="drift-scan" ${this._driftLoading ? 'disabled' : ''}>${this.e(this._driftLoading ? this.t('tools.drift.scanning', 'Checking drift…') : this.t('tools.drift.scan', 'Check for drift'))}</button>` : ''}
            ${cp ? `<button type="button" class="btn btn-sm btn-ghost" data-action="drift-rollback" data-vault-id="${this.e(cp.id)}">${this.e(this.t('tools.drift.rollbackLast', 'Roll back last re-apply'))}</button>` : ''}
            ${baseline ? `<button type="button" class="btn btn-sm btn-ghost" data-action="drift-clear-baseline">${this.e(this.t('tools.drift.clearBaseline', 'Clear baseline'))}</button>` : ''}
          </div>
        </div>
        ${privacyHtml}
        ${statusBanner}
        ${appxHtml}
        ${startupHtml}
        ${reapplyBar}
        ${skippedHtml}
      </section>`;
    },

    _renderChangeSection(label, changes = []) {
      if (!changes.length) return '';
      return `<section class="persistence-changes"><h3>${this.e(label)} (${changes.length})</h3>${changes.map((change) => { const item = change.after || change.before || {}; return `<label class="persistence-change-row"><input type="checkbox" class="persistence-change-select" data-change-id="${this.e(change.id)}"><span><strong>${this.e(item.friendlyName || item.name)}</strong><small>${this.e(item.source)} · ${this.e(item.location)}</small><small class="path-cell">${this.e(item.command || item.path || '')}</small><small>${this.e(item.riskReason || '')}</small></span></label>`; }).join('')}<button class="btn btn-sm" data-action="approve-persistence" data-scope="selected">Approve selected changes</button></section>`;
    },

    _renderGenericResult(result) {
      const primitives = Object.entries(result || {}).filter(([, value]) => ['string', 'number', 'boolean'].includes(typeof value));
      return primitives.length ? this._summaryTiles(primitives.map(([key, value]) => [key.replace(/([A-Z])/g, ' $1'), String(value)])) : '<div class="maintenance-result-banner result-completed">The tool completed successfully.</div>';
    },

    _renderIssueList(items, title) {
      return `<section class="maintenance-issues"><h3>${this.e(title)}</h3>${(items || []).slice(0, 200).map((item) => `<div><span class="tag-pill tag-medium">Review</span><span class="path-cell" title="${this.e(item.path || item.line || '')}">${this.e(item.path || item.text || item.line || '')}</span><small>${this.e(item.reason || item.error || item.type || '')}</small></div>`).join('')}</section>`;
    },

    _renderPathList(paths) {
      return `<div class="maintenance-path-list">${paths.map((filePath) => `<div><span class="path-cell" title="${this.e(filePath)}">${this.e(filePath)}</span><button class="btn btn-xs btn-ghost" data-action="reveal" data-path="${this.e(filePath)}">Reveal</button></div>`).join('')}</div>`;
    },

    _renderHistory(toolId) {
      const rows = this._history.filter((item) => item.toolId === toolId).slice(0, 8);
      if (!rows.length) return '';
      return `<section class="maintenance-history"><div class="flex-between"><h3>${this.e(this.t('reports.maintenanceHistory', 'Run history'))}</h3><button type="button" class="btn btn-xs btn-ghost" data-action="clear-tool-history" data-tool-id="${this.e(toolId)}">${this.e(this.t('reports.clearAllMaintenance', 'Clear all'))}</button></div><div class="maintenance-table-wrap"><table class="maintenance-table"><thead><tr><th>Started</th><th>Source</th><th>Status</th><th>Duration</th><th>Summary</th><th></th></tr></thead><tbody>${rows.map((row) => `<tr><td>${this.e(new Date(row.startedAt).toLocaleString())}</td><td>${this.e(row.source)}</td><td><span class="maintenance-state ${this.e(row.status)}">${this.e(row.status)}</span></td><td>${this.duration(row.durationMs)}</td><td>${this.e(Object.entries(row.summary || {}).map(([key, value]) => `${key}: ${value}`).join(' · ') || '—')}</td><td><button type="button" class="btn btn-xs btn-ghost" data-action="delete-tool-run" data-run-id="${this.e(row.runId)}">${this.e(this.t('reports.deleteMaintenance', 'Delete'))}</button></td></tr>`).join('')}</tbody></table></div></section>`;
    },

    _wire(root) {
      root.onclick = (event) => {
        const target = event.target.closest('[data-action]');
        if (!target) return;
        event.preventDefault();
        this._handleAction(target).catch((error) => this._setNotice(error.message || String(error), 'error'));
      };
      root.onchange = (event) => this._handleChange(event.target);
      root.oninput = (event) => {
        if (event.target.id === 'softwareSearch') {
          this._softwareSearch = event.target.value;
          const result = this._container.querySelector('.maintenance-results');
          if (result && this._results['uninstaller-report']) result.innerHTML = this._renderSoftware(this._results['uninstaller-report']);
        } else if (event.target.id === 'leftoverAppName') {
          this._leftoverAppName = event.target.value;
        } else if (event.target.id === 'srDescription') {
          this._systemRestore.draft = event.target.value;
        }
      };
    },

    async _handleAction(target) {
      const action = target.dataset.action;
      if (action === 'open-tool') {
        this._expandedItemKey = null;
        this._closeAiExplain({ rerender: false });
        this._selectedToolId = target.dataset.toolId;
        this._notice = null;
        await this._loadServiceState(this._selectedToolId);
        this._renderView();
        this._workspace()?.focus?.();
        return;
      }
      if (action === 'back-hub') { this._expandedItemKey = null; this._closeAiExplain({ rerender: false }); this._selectedToolId = null; this._notice = null; this._renderView(); return; }
      if (action === 'run-tool') { await this._runSelectedTool(); return; }
      if (action === 'sr-refresh') { await this._refreshSystemRestore(); return; }
      if (action === 'sr-create') { await this._createSystemRestorePoint(); return; }
      if (action === 'cancel-run') { await Api.cancelTool(target.dataset.runId); return; }
      if (action === 'delete-tool-run') {
        const runId = target.dataset.runId;
        if (!runId) return;
        const skipConfirm = await window.api.invoke('db:getSetting', 'reports.skipDeleteConfirm', false);
        if (!skipConfirm && window.confirm?.(this.t('reports.deleteMaintenanceConfirm', 'Delete this maintenance run from history?')) === false) return;
        const response = await window.api.invoke('maintenance:deleteToolRun', runId);
        if (!response?.ok) throw new Error(response?.error || this.t('reports.failedDeleteMaintenance', 'Unable to delete maintenance run.'));
        this._history = this._history.filter((item) => item.runId !== runId);
        this._renderView();
        return;
      }
      if (action === 'clear-tool-history') {
        const toolId = target.dataset.toolId;
        if (!toolId) return;
        const skipConfirm = await window.api.invoke('db:getSetting', 'reports.skipDeleteConfirm', false);
        if (!skipConfirm && window.confirm?.(this.t('reports.clearAllMaintenanceConfirm', 'Clear all run history for this tool?')) === false) return;
        const response = await window.api.invoke('maintenance:clearToolHistory', toolId);
        if (!response?.ok) throw new Error(response?.error || this.t('reports.failedDeleteMaintenance', 'Unable to delete maintenance history.'));
        this._history = this._history.filter((item) => item.toolId !== toolId);
        this._renderView();
        return;
      }
      if (action === 'browse-large') { const folder = await Api.pickFolder(); if (folder) this._largePath = folder; this._renderView(); return; }
      if (action === 'browse-duplicate') { const folder = await Api.pickFolder(); if (folder) this._duplicatePath = folder; this._renderView(); return; }
      if (action === 'browse-shred') { const files = await Api.pickFiles(); if (files?.length) this._shredPaths = files; this._renderView(); return; }
      if (action === 'reveal') { await Api.showItemInFolder(target.dataset.path); return; }
      if (action === 'reveal-vault') {
        try { await Api.showItemInFolder(target.dataset.path); }
        catch (error) { this._notice = { type: 'error', message: error?.message || 'Unable to open the original location.' }; this._renderView(); }
        return;
      }
      if (action === 'clean-temp') { await this._cleanTemp(false); return; }
      if (action === 'clean-temp-all') { await this._cleanTemp(true); return; }
      if (action === 'large-page') { await this._runScript('large-files-report', this._largeArgs(Number(target.dataset.page))); return; }
      if (action === 'vault-all-large') { await this._vaultAllLarge(); return; }
      if (action === 'vault-large') { await this._vaultLarge(); return; }
      if (action === 'clear-cache') { await this._clearCache(target.dataset.browser); return; }
      if (action === 'drill-tool') {
        this._selectedToolId = target.dataset.tool;
        if (target.dataset.tool === 'large-files-report') this._largePath = target.dataset.path;
        if (target.dataset.tool === 'duplicate-finder') this._duplicatePath = target.dataset.path;
        this._renderView();
        return;
      }
      if (action === 'toggle-duplicate') { const id = target.dataset.groupId; this._duplicateExpanded.has(id) ? this._duplicateExpanded.delete(id) : this._duplicateExpanded.add(id); this._renderView(); return; }
      if (action === 'duplicate-per-folder') { this._selectDuplicatePerFolder(target.dataset.groupId); this._renderView(); return; }
      if (action === 'vault-duplicates') { await this._vaultDuplicates(); return; }
      if (action === 'approve-hosts-baseline') { await this._approveHostsBaseline(); return; }
      if (action === 'toggle-startup') { await this._toggleStartup(target.dataset.itemId, target.dataset.enable === 'true'); return; }
      if (action === 'toggle-service') { await this._toggleService(target.dataset.serviceId, target.dataset.enable === 'true'); return; }
      if (action === 'toggle-task') { await this._toggleTask(target.dataset.taskId, target.dataset.enable === 'true'); return; }
      if (action === 'toggle-item-details') {
        const key = this._aiDrawerKey(target.dataset.kind, target.dataset.itemId);
        if (this._expandedItemKey === key) {
          this._expandedItemKey = null;
          if (this._aiExplain?.key === key) this._closeAiExplain({ rerender: false });
        } else {
          if (this._aiExplain && this._aiExplain.key !== key) this._closeAiExplain({ rerender: false });
          this._expandedItemKey = key;
        }
        this._renderView();
        return;
      }
      if (action === 'explain-ai') { await this._openAiExplain(target.dataset.kind, target.dataset.itemId); return; }
      if (action === 'ask-ai-explain') { await this._runAiExplain(); return; }
      if (action === 'stop-ai-explain') {
        if (this._aiExplain?.requestId) {
          try { window.soterios?.ai?.cancel?.(this._aiExplain.requestId); } catch (_) {}
          this._aiExplain.requestId = null;
        }
        if (this._aiExplain) {
          this._aiExplain.state = 'cancelled';
          this._paintAiExplainLive();
        }
        return;
      }
      if (action === 'close-ai-explain') { this._closeAiExplain({ rerender: true }); return; }
      if (action === 'launch-uninstaller') { await this._launchUninstaller(target.dataset.appName); return; }
      if (action === 'debloat-remove') { await this._removeDebloat(); return; }
      if (action === 'debloat-rescan') { this._debloatSelected.clear(); this._debloatRestore = null; await this._runScript('windows-debloat', { mode: 'analyze' }); return; }
      if (action === 'scan-leftovers') { await this._scanLeftovers(); return; }
      if (action === 'vault-leftovers') { await this._vaultLeftovers(); return; }
      if (action === 'open-apps-settings') { await window.soterios.shell.openExternal('ms-settings:appsfeatures'); return; }
      if (action === 'execute-shred') { await this._executeShred(); return; }
      if (action === 'refresh-vault') { await this._loadServiceState('maintenance-safety-vault'); this._renderView(); return; }
      if (action === 'restore-vault') { await this._restoreVault(target.dataset.vaultId); return; }
      if (action === 'purge-vault') { await this._purgeVault(target.dataset.vaultId); return; }
      if (action === 'delete-vault-log') { await this._deleteVaultLog(target.dataset.vaultId); return; }
      if (action === 'approve-persistence') { await this._approvePersistence(target.dataset.scope); return; }
      if (action === 'drift-save-baseline') { await this._driftSaveBaseline(); return; }
      if (action === 'drift-save-debloat-baseline') { await this._driftSaveDebloatBaseline(); return; }
      if (action === 'drift-clear-baseline') { await this._driftClearBaseline(); return; }
      if (action === 'drift-scan') { await this._driftScan(); return; }
      if (action === 'drift-reapply') { await this._driftReapply(); return; }
      if (action === 'drift-rollback') { await this._driftRollback(target.dataset.vaultId); return; }
      if (action === 'open-utility') { await window.soterios.shell.openWindowsUtility(target.dataset.utility); return; }
      if (action === 'save-maintenance') { await this._saveMaintenance(); return; }
      if (action === 'run-maintenance') { await this._runMaintenanceNow(); return; }
      if (action === 'cancel-maintenance') {
        await window.api.invoke('maintenance:cancel');
        const status = this._container.querySelector('#maintenanceStatus');
        if (status) status.textContent = 'Canceling maintenance…';
        return;
      }
      if (action === 'maximize-maintenance') {
        const outputPanel = this._container.querySelector('#maintenanceOutput .output-panel');
        const btn = this._container.querySelector('#maximizeMaintenanceBtn');
        if (!outputPanel || !btn) return;
        const isMaximized = outputPanel.classList.toggle('maximized');
        btn.textContent = isMaximized ? this.t('common.minimize', 'Minimize') : this.t('common.maximize', 'Maximize');
        return;
      }
      if (action === 'clear-maintenance') {
        const outputBody = this._container.querySelector('#maintenanceOutputBody');
        if (outputBody) outputBody.innerHTML = '<div class="empty-state">Cleared.</div>';
        return;
      }
    },

    _handleChange(target) {
      if (target.id === 'maintenanceEnabledToggle') {
        const details = this._container.querySelector('#maintenanceScheduleDetails');
        if (details) details.hidden = !target.checked;
        this._saveMaintenance();
        return;
      }
      if (target.id === 'showMicrosoftTasks') { this._taskShowMicrosoft = target.checked; this._renderView(); return; }
      if (target.id === 'hideMicrosoftServices') { this._serviceHideMicrosoft = target.checked; this._renderView(); return; }
      if (target.id === 'serviceRiskFilter') { this._serviceRiskFilter = target.value; this._renderView(); return; }
      if (target.id === 'maintenancePreset') {
        const wrap = this._container.querySelector('#maintenanceCustomIntervalWrap');
        if (wrap) wrap.style.display = target.value === 'custom' ? 'block' : 'none';
        return;
      }
      if (target.classList.contains('maintenance-policy-select')) {
        const row = this._container.querySelector(`.script-arg-row[data-arg-script="${target.dataset.scriptId}"]`);
        if (row) row.style.display = target.value === 'off' ? 'none' : 'grid';
        return;
      }
      if (target.classList.contains('large-select')) { target.checked ? this._selectedLarge.add(target.dataset.path) : this._selectedLarge.delete(target.dataset.path); return; }
      if (target.classList.contains('debloat-select')) {
        target.checked ? this._debloatSelected.add(target.dataset.id) : this._debloatSelected.delete(target.dataset.id);
        const counter = this._container.querySelector('#debloatSelectedCount');
        if (counter) counter.textContent = this.t('tools.debloat.selectedCount', '{count} selected', { count: this._debloatSelected.size });
        return;
      }
      if (target.id === 'debloatRestore') { this._debloatRestoreChecked = target.checked; return; }
      if (target.id === 'driftRestorePoint') { this._driftRestoreChecked = target.checked; return; }
      if (target.classList.contains('drift-appx-select')) {
        target.checked ? this._driftSelectedAppx.add(target.dataset.id) : this._driftSelectedAppx.delete(target.dataset.id);
        return;
      }
      if (target.classList.contains('drift-startup-select')) {
        target.checked ? this._driftSelectedStartup.add(target.dataset.id) : this._driftSelectedStartup.delete(target.dataset.id);
        return;
      }
      if (target.classList.contains('temp-select')) { target.checked ? this._selectedTemp.add(target.dataset.path) : this._selectedTemp.delete(target.dataset.path); return; }
      if (target.classList.contains('duplicate-select')) {
        const group = this._results['duplicate-finder']?.duplicateGroups?.find((entry) => entry.id === target.dataset.groupId);
        if (target.checked) {
          this._selectedDuplicates.add(target.dataset.path);
          // A retained copy is no longer protected from selection. Move the
          // retained marker to another unselected copy when possible, so any
          // individual file can be chosen without allowing accidental loss of
          // the entire duplicate group.
          if (group && this._duplicateKeep.get(group.id) === target.dataset.path) {
            const replacement = group.files.find((file) => file.path !== target.dataset.path && !this._selectedDuplicates.has(file.path));
            if (replacement) this._duplicateKeep.set(group.id, replacement.path);
          }
        } else {
          this._selectedDuplicates.delete(target.dataset.path);
        }
        this._renderView();
        return;
      }
      if (target.classList.contains('duplicate-keep')) {
        const previous = this._duplicateKeep.get(target.dataset.groupId);
        this._duplicateKeep.set(target.dataset.groupId, target.value);
        this._selectedDuplicates.delete(target.value);
        if (previous) this._selectedDuplicates.delete(previous);
        this._renderView();
        return;
      }
      if (target.classList.contains('leftover-select')) { target.checked ? this._selectedLeftovers.add(target.dataset.path) : this._selectedLeftovers.delete(target.dataset.path); }
      if (target.id === 'persistenceSelectAll') {
        this._container.querySelectorAll('.persistence-change-select').forEach((input) => { input.checked = target.checked; });
        target.indeterminate = false;
        return;
      }
      if (target.classList.contains('persistence-change-select')) {
        const inputs = [...this._container.querySelectorAll('.persistence-change-select')];
        const selected = inputs.filter((input) => input.checked).length;
        const selectAll = this._container.querySelector('#persistenceSelectAll');
        if (selectAll) {
          selectAll.checked = inputs.length > 0 && selected === inputs.length;
          selectAll.indeterminate = selected > 0 && selected < inputs.length;
        }
      }
    },

    async _saveMaintenance() {
      const container = this._container;
      const status = container.querySelector('#maintenanceStatus');
      const btn = container.querySelector('#saveMaintenance');
      setButtonLoading(btn, true, this.t('common.saving', 'Saving…'));
      try {
        const policies = Object.fromEntries(Array.from(container.querySelectorAll('.maintenance-policy-select'))
          .filter((el) => el.value !== 'off')
          .map((el) => [el.dataset.scriptId, el.value]));
        const scriptArgs = {};
        const ageInput = container.querySelector('#scriptArg-minimumAgeDays');
        if (ageInput) scriptArgs['clear-temp-files'] = { minimumAgeDays: Number(ageInput.value) };
        const sizeInput = container.querySelector('#scriptArg-thresholdMB');
        if (sizeInput) scriptArgs['large-files-report'] = { thresholdMB: Number(sizeInput.value) };
        const browserWrap = container.querySelector('#scriptArgBrowsers');
        if (browserWrap) {
          scriptArgs['browser-cache-report'] = { browsers: Array.from(browserWrap.querySelectorAll('input[type="checkbox"]:checked')).map((el) => el.value) };
        }
        const response = await window.api.invoke('maintenance:set', {
          enabled: container.querySelector('#maintenanceEnabledToggle').checked,
          schedulePreset: container.querySelector('#maintenancePreset').value,
          intervalHours: Number(container.querySelector('#maintenanceInterval').value || 168),
          policies,
          scriptArgs,
          notifyOnComplete: container.querySelector('#maintenanceNotifyToggle').checked
        });
        if (!response || !response.ok) throw new Error(response?.error || this.t('settings.saveMaintenanceError', 'Failed to save maintenance settings.'));
        const saved = response.data;
        this._maintenanceConfig = saved;
        const presetLabel = {
          daily: this.t('settings.daily', 'Daily'),
          weekly: this.t('settings.weekly', 'Weekly'),
          idle: this.t('settings.idle', 'When idle'),
          custom: this.t('settings.customInterval', `${saved.intervalHours} hours`, { hours: saved.intervalHours })
        }[saved.schedulePreset] || this.t('settings.customInterval', `${saved.intervalHours} hours`, { hours: saved.intervalHours });
        status.textContent = saved.enabled
          ? this.t('settings.maintenanceEnabled', `Scheduled maintenance enabled: ${presetLabel} (${Object.keys(saved.policies || {}).length} scripts)`, { preset: presetLabel, count: Object.keys(saved.policies || {}).length })
          : this.t('settings.maintenanceDisabled', 'Scheduled maintenance disabled.');
      } catch (err) {
        status.textContent = err.message || String(err);
      } finally {
        setButtonLoading(btn, false);
      }
    },

    async _runMaintenanceNow() {
      const container = this._container;
      const status = container.querySelector('#maintenanceStatus');
      const btn = container.querySelector('#runMaintenanceNow');
      const outputDiv = container.querySelector('#maintenanceOutput');
      const outputBody = container.querySelector('#maintenanceOutputBody');
      const cancelBtn = container.querySelector('#cancelMaintenance');
      setButtonLoading(btn, true, this.t('common.running', 'Running…'));
      cancelBtn.style.display = '';
      outputDiv.style.display = 'block';
      outputBody.innerHTML = '<div class="empty-state"><span class="spinner"></span>&nbsp;Running...</div>';
      try {
        const response = await window.api.invoke('maintenance:runNow');
        if (!response || !response.ok) throw new Error(response?.error || this.t('settings.runFailed', 'Maintenance run failed.'));
        const result = response.data;
        if (result.skipped) {
          const msg = this.t('settings.maintenanceSkipped', `Skipped: ${result.reason || 'unknown'}`, { reason: result.reason || 'unknown' });
          status.textContent = msg;
          outputBody.innerHTML = `<div class="log-row"><span class="log-tag warn">${this.e(this.t('common.info', 'Info'))}</span><span class="log-path">${this.e(msg)}</span></div>`;
        } else {
          const okCount = (result.results || []).filter((row) => row.ok).length;
          const total = (result.results || []).length;
          const completed = this.t('settings.maintenanceCompleted', `Completed: ${okCount}/${total}`, { ok: okCount, total });
          status.textContent = completed;
          let html = `<div class="log-row"><span class="log-tag clean">${this.e(this.t('tools.done', 'Done'))}</span><span class="log-path">${this.e(completed)}</span></div>`;
          (result.results || []).forEach((r) => {
            const summary = Object.entries(r.summary || {}).map(([key, value]) => `${key}: ${value}`).join(' · ');
            html += `<div class="log-row"><span class="log-tag ${r.ok ? 'clean' : 'match'}">${this.e(r.scriptId)}</span><span class="log-path">${this.e(r.policy || 'analyze')} · ${r.ok ? this.t('common.ok', 'OK') : (r.error || this.t('common.failed', 'Failed'))}${summary ? ` · ${this.e(summary)}` : ''}</span></div>`;
          });
          outputBody.innerHTML = html;
        }
      } catch (err) {
        status.textContent = err.message || String(err);
        outputBody.innerHTML = `<div class="log-row"><span class="log-tag match">${this.e(this.t('common.error', 'Error'))}</span><span class="log-path">${this.e(err.message || String(err))}</span></div>`;
      } finally {
        setButtonLoading(btn, false);
        cancelBtn.style.display = 'none';
      }
    },

    async _runSelectedTool() {
      const toolId = this._selectedToolId;
      if (toolId === 'maintenance-safety-vault') { await this._loadServiceState(toolId); this._renderView(); return; }
      if (toolId === 'persistence-change-monitor') {
        this._progress[toolId] = { status: 'running', phase: 'starting', pct: 0, cancelable: false };
        this._renderView();
        const response = await window.soterios.persistence.scan();
        if (!response.ok) throw new Error(response.error);
        const status = await window.soterios.persistence.getStatus();
        this._results[toolId] = status.ok ? status.data : response.data;
        delete this._progress[toolId];
        this._renderView();
        return;
      }
      let args = {};
      if (toolId === 'clear-temp-files') args = { mode: 'analyze', minimumAgeDays: Number(this._container.querySelector('#tempAgeDays')?.value || 7) };
      else if (toolId === 'large-files-report') args = this._largeArgs(1);
      else if (toolId === 'duplicate-finder') {
        if (!this._duplicatePath) throw new Error('Choose a folder before scanning for duplicates.');
        const minMB = Math.max(1, Number(this._container.querySelector('#duplicateMinMB')?.value || 1));
        this._duplicateMinMB = minMB;
        this._duplicateExtensions = this._container.querySelector('#duplicateExtensions')?.value || '';
        args = { scanPath: this._duplicatePath, minSize: minMB * 1024 * 1024, extensions: this._duplicateExtensions || null };
        this._selectedDuplicates.clear(); this._duplicateKeep.clear(); this._duplicateExpanded.clear();
      } else if (toolId === 'file-shredder') {
        if (!this._shredPaths.length) throw new Error('Choose at least one file first.');
        args = { targets: this._shredPaths, mode: 'preview', method: 'simple' };
      } else if (toolId === 'hosts-file-check') {
        const baseline = await window.api.invoke('db:getSetting', 'tools.hostsBaseline.v1', null);
        args = baseline ? { baselineHash: baseline.hash, baselineContent: baseline.content } : {};
      }
      await this._runScript(toolId, args);
    },

    _largeArgs(page = 1, all = false) {
      return {
        scanPath: this._largePath || undefined,
        thresholdMB: (() => {
          const value = Math.max(1, Number(this._container.querySelector('#largeThreshold')?.value || this._largeThreshold || 100));
          this._largeThreshold = value;
          return value;
        })(),
        page,
        pageSize: 100,
        all,
        sortBy: 'size',
        sortDirection: 'desc'
      };
    },

    async _runScript(scriptId, scriptArgs) {
      if (this._aiExplain && this._selectedToolId === scriptId) {
        this._closeAiExplain({ rerender: false });
      }
      this._notice = null;
      delete this._results[scriptId];
      const started = await Api.startTool('run-script', { scriptId, scriptArgs }, { source: 'manual' });
      if (!this._results[scriptId]) {
        this._runs[scriptId] = { ...started, status: 'running', phase: 'starting', pct: 0, cancelable: true };
        this._progress[scriptId] = this._runs[scriptId];
      }
      this._renderView();
    },

    async _removeDebloat() {
      const result = this._results['windows-debloat'];
      if (!result || result.mode !== 'analyze') throw new Error(this.t('tools.debloat.scanFirst', 'Scan installed apps before removing anything.'));
      const checked = [...this._container.querySelectorAll('.debloat-select:checked')].map((input) => input.dataset.id);
      if (!checked.length) throw new Error(this.t('tools.debloat.emptySelection', 'Select at least one package to remove.'));
      const byId = new Map((result.packages || []).filter((pkg) => pkg.canRemove).map((pkg) => [pkg.catalogId, pkg]));
      const selected = [];
      for (const id of checked) {
        const pkg = byId.get(id);
        if (!pkg) throw new Error(this.t('tools.debloat.invalidSelection', 'A selected package is no longer eligible. Refresh and try again.'));
        selected.push(pkg);
      }
      const preview = {};
      for (const pkg of selected) preview[pkg.catalogId] = pkg.packageFullName;
      const ok = await this._confirm({
        title: this.t('tools.debloat.confirmTitle', 'Remove selected Windows apps?'),
        message: `${this.t('tools.debloat.confirmMessage', 'These packages will be removed for the current user only. Reinstall them from the Microsoft Store if needed; Soterios cannot restore them automatically.')}\n\n${selected.map((pkg) => `• ${pkg.name}`).join('\n')}`,
        confirmLabel: this.t('tools.debloat.confirmLabel', 'Remove packages'),
        danger: true,
        typed: 'REMOVE'
      });
      if (!ok) return;
      this._debloatRestore = null;
      if (this._debloatRestoreChecked) {
        this._setNotice(this.t('tools.debloat.restoreCreating', 'Creating a system restore point…'), 'info');
        try {
          const response = await window.api.invoke('systemRestore:create', { description: 'Soterios Windows Debloat' });
          if (response && response.ok) {
            this._debloatRestore = { state: 'created', message: null };
          } else {
            const proceed = await this._confirm({
              title: this.t('tools.debloat.noCheckpointTitle', 'Restore point was not created'),
              message: `${(response && response.message) || this.t('tools.debloat.restoreFailed', 'Windows did not create a restore point.')}\n\n${this.t('tools.debloat.proceedMessage', 'Proceed with removal without a restore point?')}`,
              confirmLabel: this.t('tools.debloat.proceedLabel', 'Proceed without checkpoint'),
              danger: true
            });
            if (!proceed) { this._renderView(); return; }
            this._debloatRestore = { state: 'skipped', message: (response && response.message) || null };
          }
        } catch (error) {
          const proceed = await this._confirm({
            title: this.t('tools.debloat.noCheckpointTitle', 'Restore point was not created'),
            message: `${error?.message || String(error)}\n\n${this.t('tools.debloat.proceedMessage', 'Proceed with removal without a restore point?')}`,
            confirmLabel: this.t('tools.debloat.proceedLabel', 'Proceed without checkpoint'),
            danger: true
          });
          if (!proceed) { this._renderView(); return; }
          this._debloatRestore = { state: 'failed', message: error?.message || String(error) };
        }
      } else {
        this._debloatRestore = { state: 'skipped', message: this.t('tools.debloat.restoreOptOut', 'Restore-point creation was unchecked.') };
      }
      this._debloatSelected.clear();
      await this._runScript('windows-debloat', { mode: 'remove', confirmed: true, selections: selected.map((pkg) => pkg.catalogId), preview });
    },

    async _cleanTemp(allEligible = false) {
      const result = this._results['clear-temp-files'];
      if (!result?.candidates?.length) throw new Error('No eligible temp files found.');
      const displayed = (result?.candidates || []).slice(0, 500);
      const checked = allEligible
        ? result.candidates.map((item) => item.path)
        : [...this._container.querySelectorAll('.temp-select:checked')].map((input) => input.dataset.path);
      if (!checked.length) throw new Error('Select at least one temp file.');
      const ok = await this._confirm({ title: 'Permanently clear temp files?', message: `${checked.length} ${allEligible ? 'eligible' : 'selected'} file(s) will be deleted immediately and cannot be restored from the File Vault.`, confirmLabel: 'Delete permanently', danger: true });
      if (!ok) return;
      const selected = checked.map((filePath) => (allEligible ? result.candidates : displayed).find((item) => item.path === filePath)).filter(Boolean);
      await this._runScript('clear-temp-files', { mode: 'clean', minimumAgeDays: result.minimumAgeDays, selectedPaths: selected });
    },

    async _stageVault(items, operation) {
      const response = await window.soterios.vault.stage(items, { operation });
      if (!response.ok) throw new Error(response.error);
      this._setNotice(`${response.data.staged.length} item(s) staged for seven days. No space is reclaimed until they are deleted.`, response.data.failed.length ? 'warning' : 'success');
      return response.data;
    },

    async _vaultLarge() {
      const result = this._results['large-files-report'];
      const selectedPaths = [...this._container.querySelectorAll('.large-select:checked')].map((input) => input.dataset.path);
      if (!selectedPaths.length) throw new Error('Select at least one file.');
      const ok = await this._confirm({ title: 'Stage selected large files?', message: 'The files will move to the File Vault for seven days. They will still use disk space until deleted.', confirmLabel: 'Stage files' });
      if (!ok) return;
      const items = selectedPaths.map((filePath) => result.files.find((file) => file.path === filePath)).filter(Boolean);
      await this._stageVault(items, 'Large Files cleanup');
      this._selectedLarge.clear();
      await this._runScript('large-files-report', this._largeArgs(result.page || 1));
    },

    async _vaultAllLarge() {
      const result = this._results['large-files-report'];
      if (!result?.count) throw new Error('No large files found.');
      const ok = await this._confirm({ title: 'Stage all large files?', message: `${result.count} matching file(s) will move to the File Vault for seven days. They will still use disk space until deleted.`, confirmLabel: 'Stage all files' });
      if (!ok) return;
      const allResult = await Api.runTool('run-script', { scriptId: 'large-files-report', scriptArgs: this._largeArgs(1, true) });
      const items = allResult.files || [];
      if (!items.length) throw new Error('No large files were available to stage.');
      await this._stageVault(items, 'Large Files cleanup');
      this._selectedLarge.clear();
      await this._runScript('large-files-report', this._largeArgs(1));
    },

    async _clearCache(browser) {
      const names = browser === 'all' ? [] : [browser];
      const ok = await this._confirm({ title: 'Clear browser cache?', message: 'Only measured cache folders will be cleared. Close running browsers first. This cleanup is permanent.', confirmLabel: 'Clear cache', danger: true });
      if (!ok) return;
      this._setNotice('Clearing browser cache…', 'info');
      const result = await Api.runTool('run-script', { scriptId: 'clear-browser-cache', scriptArgs: { browsers: names } });
      this._setNotice(`Cleared ${this.bytes(result.totalBytes)} of cache; ${result.skippedCount || 0} item(s) were skipped.`, result.skippedCount ? 'warning' : 'success');
      this._results['browser-cache-report'] = await Api.runTool('run-script', { scriptId: 'browser-cache-report', scriptArgs: {} });
      this._renderView();
    },

    _selectDuplicatePerFolder(groupId) {
      const group = this._results['duplicate-finder']?.duplicateGroups?.find((entry) => entry.id === groupId);
      if (!group) return;
      const byFolder = new Map();
      group.files.forEach((file) => {
        const folder = file.parentFolder || file.path.replace(/[\\/][^\\/]+$/, '');
        const current = byFolder.get(folder);
        if (!current || file.path.length < current.path.length) byFolder.set(folder, file);
      });
      const keep = new Set([...byFolder.values()].map((file) => file.path));
      group.files.forEach((file) => keep.has(file.path) ? this._selectedDuplicates.delete(file.path) : this._selectedDuplicates.add(file.path));
      this._duplicateKeep.set(groupId, [...keep][0] || group.files[0].path);
    },

    async _vaultDuplicates() {
      const result = this._results['duplicate-finder'];
      const selected = [...this._selectedDuplicates];
      if (!selected.length) throw new Error('Select at least one duplicate copy.');
      for (const group of result.duplicateGroups || []) {
        const selectedCount = group.files.filter((file) => selected.includes(file.path)).length;
        if (selectedCount >= group.files.length) throw new Error('At least one file must remain in every duplicate group.');
      }
      const ok = await this._confirm({ title: 'Stage selected duplicate copies?', message: `${selected.length} file(s) will move to the File Vault for seven days. At least one copy in every group will remain.`, confirmLabel: 'Stage duplicates' });
      if (!ok) return;
      const files = (result.duplicateGroups || []).flatMap((group) => group.files);
      await this._stageVault(selected.map((filePath) => files.find((file) => file.path === filePath)).filter(Boolean), 'Duplicate Finder cleanup');
      this._selectedDuplicates.clear();
      await this._runScript('duplicate-finder', { scanPath: this._duplicatePath, minSize: this._duplicateMinMB * 1024 * 1024, extensions: this._duplicateExtensions || null });
    },

    async _approveHostsBaseline() {
      const candidate = this._results['hosts-file-check']?.baselineCandidate;
      if (!candidate) throw new Error('Run the hosts check before approving a baseline.');
      const ok = await this._confirm({ title: 'Approve current hosts file?', message: 'Future checks will explain additions and removals relative to this exact content. The tool remains read-only.', confirmLabel: 'Approve baseline' });
      if (!ok) return;
      await window.api.invoke('db:setSetting', 'tools.hostsBaseline.v1', { ...candidate, approvedAt: new Date().toISOString() });
      this._setNotice('Hosts baseline approved.', 'success');
    },

    _formatToggleError(response, fallback) {
      if (response && response.errorKey) return this.t(response.errorKey, response.error || fallback);
      return (response && response.error) || fallback;
    },

    async _toggleStartup(itemId, enable) {
      const item = this._results['list-startup-items']?.items?.find((entry) => entry.id === itemId);
      if (!item) throw new Error('Startup item is no longer available.');
      const guidance = this._safetyGuidance(item, 'startup');
      const breaks = this.t(guidance.breaksKey, guidance.defaultBreaks || '');
      const ok = await this._confirm({
        title: enable
          ? this.t('tools.startup.confirmRestoreTitle', 'Restore startup item?')
          : this.t('tools.startup.confirmDisableTitle', 'Disable startup item?'),
        message: this.t('tools.startup.confirmBody', '{name}\n{target}\n\n{tier}\n{breaks}', {
          name: item.friendlyName || item.name,
          target: item.command || item.location || '',
          tier: this._safetyTierLabel(guidance.tier),
          breaks
        }),
        confirmLabel: enable ? this.t('tools.safety.restore', 'Restore') : this.t('tools.safety.disable', 'Disable')
      });
      if (!ok) return;
      const response = await window.soterios.startup.toggle(item, enable);
      if (!response.ok) throw new Error(this._formatToggleError(response, 'Could not update startup item.'));
      await this._runScript('list-startup-items', {});
    },

    async _toggleService(serviceId, enable) {
      const service = this._results['windows-services-report']?.services?.find((entry) => entry.id === serviceId || entry.name === serviceId);
      if (!service) throw new Error('Windows service is no longer available.');
      const guidance = this._safetyGuidance(service, 'service');
      const breaks = this.t(guidance.breaksKey, guidance.defaultBreaks || '');
      const ok = await this._confirm({
        title: enable
          ? this.t('tools.services.confirmRestoreTitle', 'Restore Windows service?')
          : this.t('tools.services.confirmDisableTitle', 'Disable Windows service?'),
        message: this.t('tools.services.confirmBody', '{name} ({service})\n\n{tier}\n{breaks}', {
          name: service.displayName || service.name,
          service: service.name,
          tier: this._safetyTierLabel(guidance.tier),
          breaks
        }),
        confirmLabel: enable ? this.t('tools.safety.restore', 'Restore') : this.t('tools.safety.disable', 'Disable')
      });
      if (!ok) return;
      const response = await window.soterios.services.toggle(service, enable);
      if (!response.ok) throw new Error(this._formatToggleError(response, 'Could not update Windows service.'));
      await this._runScript('windows-services-report', {});
    },

    async _toggleTask(taskId, enable) {
      const task = this._results['scheduled-tasks-report']?.tasks?.find((entry) => entry.id === taskId);
      if (!task) throw new Error('Scheduled task is no longer available.');
      const guidance = this._safetyGuidance(task, 'task');
      const breaks = this.t(guidance.breaksKey, guidance.defaultBreaks || '');
      const ok = await this._confirm({
        title: enable
          ? this.t('tools.tasks.confirmRestoreTitle', 'Restore scheduled task?')
          : this.t('tools.tasks.confirmDisableTitle', 'Disable scheduled task?'),
        message: this.t('tools.tasks.confirmBody', '{name}\n{target}\n\n{tier}\n{breaks}', {
          name: task.name,
          target: `${task.path || '\\'}${task.rawName || ''}`,
          tier: this._safetyTierLabel(guidance.tier),
          breaks
        }),
        confirmLabel: enable ? this.t('tools.safety.restore', 'Restore') : this.t('tools.safety.disable', 'Disable')
      });
      if (!ok) return;
      const response = await window.soterios.tasks.toggle(task, enable);
      if (!response.ok) throw new Error(this._formatToggleError(response, 'Could not update scheduled task.'));
      await this._runScript('scheduled-tasks-report', {});
    },

    async _launchUninstaller(appName) {
      const app = this._results['uninstaller-report']?.apps?.find((entry) => entry.name === appName);
      if (!app?.uninstallString) throw new Error('No interactive uninstall command is available.');
      const ok = await this._confirm({ title: `Uninstall ${appName}?`, message: 'Soterios will launch the application’s native interactive uninstaller. Finish it there, then refresh this report.', confirmLabel: 'Launch uninstaller' });
      if (!ok) return;
      const result = await Api.runTool('run-script', { scriptId: 'launch-uninstaller', scriptArgs: { uninstallString: app.uninstallString } });
      if (result.ok === false) throw new Error(result.error);
      this._leftoverAppName = appName;
      await this._runScript('uninstaller-report', {});
      this._setNotice('Native uninstaller launched and the installed-app list was refreshed. Finish the native uninstaller, then use Scan leftovers.', 'success');
    },

    async _scanLeftovers() {
      const name = String(this._container.querySelector('#leftoverAppName')?.value || this._leftoverAppName).trim();
      if (!name) throw new Error('Enter the exact name of the recently uninstalled application.');
      this._leftoverAppName = name;
      this._selectedLeftovers.clear();
      await this._runScript('uninstaller-report', { scanLeftoversFor: name });
    },

    async _vaultLeftovers() {
      const result = this._results['uninstaller-report'];
      const selected = [...this._container.querySelectorAll('.leftover-select:checked')].map((input) => input.dataset.path);
      if (!selected.length) throw new Error('Select at least one leftover folder.');
      const ok = await this._confirm({ title: 'Stage leftover folders?', message: 'Selected folders will move to the File Vault for seven days. Registry suggestions are never changed.', confirmLabel: 'Stage folders' });
      if (!ok) return;
      const items = selected.map((filePath) => result.leftovers.find((item) => item.path === filePath)).filter(Boolean);
      await this._stageVault(items, `Leftovers for ${result.scannedApp}`);
    },

    async _executeShred() {
      const method = this._container.querySelector('#shredMethod')?.value || 'simple';
      const ok = await this._confirm({ title: 'Permanently shred selected files?', message: this.t('tools.shredPermanent', 'The selected files will be permanently destroyed. Backups and shadow copies are not affected.'), confirmLabel: 'Shred permanently', danger: true, typed: 'SHRED' });
      if (!ok) return;
      await this._runScript('file-shredder', { targets: this._shredPaths, method, confirmation: 'SHRED', mode: 'shred' });
    },

    async _restoreVault(id) {
      const ok = await this._confirm({ title: 'Restore this item?', message: 'If the original path is occupied, the restored item receives a timestamped name and never overwrites existing data.', confirmLabel: 'Restore' });
      if (!ok) return;
      const response = await window.soterios.vault.restore(id);
      if (!response.ok) throw new Error(response.error);
      this._setNotice(`Restored to ${response.data.restoredPath}.`, 'success');
      await this._loadServiceState('maintenance-safety-vault'); this._renderView();
    },

    async _purgeVault(id) {
      const ok = await this._confirm({ title: 'Delete this Vault item now?', message: 'The staged copy will be permanently deleted and its space reclaimed. This cannot be undone.', confirmLabel: 'Delete permanently', danger: true });
      if (!ok) return;
      const response = await window.soterios.vault.purge(id);
      if (!response.ok) throw new Error(response.error);
      this._setNotice(`Deleted ${this.bytes(response.data.reclaimedBytes)}.`, 'success');
      await this._loadServiceState('maintenance-safety-vault'); this._renderView();
    },

    async _deleteVaultLog(id) {
      const ok = await this._confirm({ title: 'Remove this Vault log?', message: 'This removes only the File Vault history entry. It does not change the restored file or recover any deleted data.', confirmLabel: 'Remove log', danger: true });
      if (!ok) return;
      const response = await window.soterios.vault.deleteLog(id);
      if (!response.ok) throw new Error(response.error);
      this._setNotice('Vault log removed.', 'success');
      await this._loadServiceState('maintenance-safety-vault'); this._renderView();
    },

    async _approvePersistence(scope) {
      const ids = scope === 'selected' ? [...this._container.querySelectorAll('.persistence-change-select:checked')].map((input) => input.dataset.changeId) : null;
      if (scope === 'selected' && !ids.length) throw new Error('Select at least one reviewed change.');
      const ok = await this._confirm({ title: scope === 'selected' ? 'Approve selected persistence changes?' : 'Approve this baseline?', message: 'Approval records the reviewed local state. The baseline is never changed automatically.', confirmLabel: 'Approve reviewed state' });
      if (!ok) return;
      const response = await window.soterios.persistence.approve(ids ? { ids } : {});
      if (!response.ok) throw new Error(response.error);
      await this._loadServiceState('persistence-change-monitor'); this._setNotice('Reviewed persistence state approved.', 'success'); this._renderView();
    },

    async _driftRefreshStatus() {
      if (!window.soterios?.drift?.getStatus) return;
      const res = await window.soterios.drift.getStatus();
      if (res?.ok) {
        this._driftStatus = res.data;
        this._syncDriftSelections();
      }
    },

    async _driftSaveBaseline() {
      const res = await window.soterios.drift.saveBaseline({ includeDisabledStartup: true });
      if (!res?.ok) throw new Error(res?.error || this.t('tools.drift.loadError', 'Post-update drift action failed.'));
      await this._driftRefreshStatus();
      this._setNotice(this.t('tools.drift.savedNotice', 'Post-update drift baseline saved locally.'), 'success');
      this._renderView();
    },

    async _driftSaveDebloatBaseline() {
      const removed = this._results['windows-debloat']?.removed || [];
      const ids = removed.map((item) => item.id).filter(Boolean);
      if (!ids.length) return;
      const res = await window.soterios.drift.saveBaseline({ appendDebloatIds: ids, includeDisabledStartup: true });
      if (!res?.ok) throw new Error(res?.error || this.t('tools.drift.loadError', 'Post-update drift action failed.'));
      this._setNotice(this.t('tools.drift.savedNotice', 'Post-update drift baseline saved locally.'), 'success');
      this._renderView();
    },

    async _driftClearBaseline() {
      const ok = await this._confirm({
        title: this.t('tools.drift.clearBaseline', 'Clear baseline'),
        message: this.t('tools.drift.clearConfirm', 'Delete the saved post-update drift baseline? Installed apps and startup items are not changed.'),
        confirmLabel: this.t('tools.drift.clearBaseline', 'Clear baseline'),
        danger: true
      });
      if (!ok) return;
      await window.soterios.drift.clearBaseline();
      await this._driftRefreshStatus();
      this._setNotice(this.t('tools.drift.clearedNotice', 'Post-update drift baseline cleared.'), 'info');
      this._renderView();
    },

    async _driftScan() {
      this._driftLoading = true;
      this._renderView();
      try {
        const res = await window.soterios.drift.scan();
        if (!res?.ok) throw new Error(res?.error || this.t('tools.drift.loadError', 'Post-update drift action failed.'));
        await this._driftRefreshStatus();
      } finally {
        this._driftLoading = false;
        this._renderView();
      }
    },

    async _driftReapply() {
      const diff = this._driftStatus?.lastScan?.diff || { reintroducedAppx: [], reenabledStartup: [] };
      const appxTargets = diff.reintroducedAppx.filter((pkg) => this._driftSelectedAppx.has(pkg.catalogId));
      const startupTargets = diff.reenabledStartup.filter((item) => this._driftSelectedStartup.has(item.id));
      if (!appxTargets.length && !startupTargets.length) {
        this._setNotice(this.t('tools.drift.reapplyEmpty', 'Select at least one drifted item to re-apply.'), 'warning');
        return;
      }
      const previewLines = [
        ...appxTargets.map((pkg) => `• [AppX] ${pkg.name} — ${pkg.packageFullName}`),
        ...startupTargets.map((item) => `• [Startup] ${item.friendlyName || item.name} — ${item.command}`)
      ];
      const ok = await this._confirm({
        title: this.t('tools.drift.reapplyConfirmTitle', 'Re-apply selected baseline choices?'),
        message: `${this.t('tools.drift.reapplyConfirmBody', 'Review the exact items below. Startup changes are reversible from File Vault. Removed AppX apps require Microsoft Store reinstall or a System Restore point.')}\n\n${previewLines.join('\n')}`,
        confirmLabel: this.t('tools.drift.reapplySelected', 'Re-apply selected'),
        danger: appxTargets.length > 0
      });
      if (!ok) return;
      const payload = {
        confirmed: true,
        selectedAppxIds: appxTargets.map((pkg) => pkg.catalogId),
        selectedStartupIds: startupTargets.map((item) => item.id),
        createRestorePoint: this._driftRestoreChecked,
        allowWithoutRestorePoint: false
      };
      let res = await window.soterios.drift.reapply(payload);
      if (!res?.ok && res?.code === 'restore_point_failed') {
        const proceed = await this._confirm({
          title: this.t('tools.drift.restorePointFailedTitle', 'System Restore point was not created'),
          message: `${res.error || ''}\n\n${this.t('tools.drift.restorePointProceed', 'Proceed without creating a System Restore point?')}`,
          confirmLabel: this.t('tools.drift.restorePointProceed', 'Proceed without creating a System Restore point?'),
          danger: true
        });
        if (!proceed) return;
        res = await window.soterios.drift.reapply({ ...payload, allowWithoutRestorePoint: true });
      }
      if (!res?.ok) throw new Error(res?.error || this.t('tools.drift.loadError', 'Post-update drift action failed.'));
      await this._driftRefreshStatus();
      const baseMsg = this.t('tools.drift.reapplyDone', 'Re-applied {appx} AppX removal(s) and {startup} startup disable(s).', {
        appx: res.removedAppx?.length || 0,
        startup: res.disabledStartup?.length || 0
      });
      const msg = res.manualAppXNote ? `${baseMsg} ${this.t('tools.drift.rollbackAppxNote', 'Removed AppX packages can only be restored from the Microsoft Store or your System Restore point.')}` : baseMsg;
      this._setNotice(msg, res.failed?.length ? 'warning' : 'success');
      this._renderView();
    },

    async _driftRollback(vaultId) {
      if (!vaultId) return;
      const ok = await this._confirm({
        title: this.t('tools.drift.rollbackLast', 'Roll back last re-apply'),
        message: this.t('tools.drift.rollbackConfirm', 'Restore startup items from this checkpoint? Removed AppX packages cannot be auto-reinstalled and must be restored via Microsoft Store or System Restore.'),
        confirmLabel: this.t('tools.drift.rollbackLast', 'Roll back last re-apply')
      });
      if (!ok) return;
      const res = await window.soterios.drift.rollback(vaultId);
      if (!res?.ok) throw new Error(res?.error || this.t('tools.drift.loadError', 'Post-update drift action failed.'));
      await this._driftRefreshStatus();
      const startupCount = res.data?.metadata?.restoredStartupCount ?? 0;
      const baseMsg = this.t('tools.drift.rollbackDone', 'Restored {startup} startup item(s) from checkpoint.', { startup: startupCount });
      const msg = res.data?.metadata?.manualAppXNote ? `${baseMsg} ${this.t('tools.drift.rollbackAppxNote', 'Removed AppX packages can only be restored from the Microsoft Store or your System Restore point.')}` : baseMsg;
      this._setNotice(msg, 'success');
      this._renderView();
    },

    _setNotice(message, type = 'info') {
      this._notice = { message, type };
      this._renderView();
    },

    _showFatal(error) {
      const root = this._workspace();
      if (root) root.innerHTML = `<div class="maintenance-result-banner result-failed"><strong>Tools could not be loaded</strong><span>${this.e(error.message || error)}</span></div>`;
    },

    _confirm({ title, message, confirmLabel = 'Continue', danger = false, typed = null }) {
      return new Promise((resolve) => {
        const overlay = document.createElement('div');
        overlay.className = 'maintenance-dialog-overlay';
        overlay.innerHTML = `<div class="maintenance-dialog" role="dialog" aria-modal="true" aria-labelledby="maintenanceDialogTitle"><h2 id="maintenanceDialogTitle">${this.e(title)}</h2><p>${this.e(message)}</p>${typed ? `<label>Type ${this.e(typed)} to confirm<input id="maintenanceDialogTyped" autocomplete="off"></label>` : ''}<div><button class="btn btn-ghost" data-dialog="cancel">Cancel</button><button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-dialog="confirm" ${typed ? 'disabled' : ''}>${this.e(confirmLabel)}</button></div></div>`;
        document.body.appendChild(overlay);
        const confirmButton = overlay.querySelector('[data-dialog="confirm"]');
        const typedInput = overlay.querySelector('#maintenanceDialogTyped');
        typedInput?.addEventListener('input', () => { confirmButton.disabled = typedInput.value !== typed; });
        const finish = (value) => { overlay.remove(); resolve(value); };
        overlay.addEventListener('click', (event) => {
          const action = event.target.closest('[data-dialog]')?.dataset.dialog;
          if (action === 'confirm') finish(true);
          else if (action === 'cancel' || event.target === overlay) finish(false);
        });
        overlay.addEventListener('keydown', (event) => { if (event.key === 'Escape') finish(false); });
        (typedInput || overlay.querySelector('[data-dialog="cancel"]'))?.focus();
      });
    }
  };

  window.Pages = window.Pages || {};
  window.Pages.tools = ToolsPage;
})();
