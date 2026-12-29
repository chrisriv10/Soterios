window.Pages = window.Pages || {};
window.Pages['firewall'] = {
  REFRESH_INTERVAL_MS: 4000,
  _summaryTimer: null,
  _perimeterTimer: null,
  _activeContainer: null,
  _hidden: false,
  _visHandler: null,
  _visUnsub: null,
  _ruleQuery: '',
  _ruleActionFilter: 'all',
  _ruleDirectionFilter: 'all',
  _ruleFilterEls: null,
  _ruleFilterHandlers: null,
  _selectedRules: new Set(),
  _hygieneStatus: null,
  _hygieneNotice: '',
  _appRulePreview: null,
  _appRuleNotice: null,
  _lastCreatedRollback: null,

  t(key, vars) {
    return window.I18n?.t(key, vars) ?? key;
  },

  render(container) {
    if (this._summaryTimer) {
      clearInterval(this._summaryTimer);
      this._summaryTimer = null;
    }
    const t = (key, vars) => window.I18n?.t(key, vars) ?? key;
    container.innerHTML = `
      <header class="page-header">
        <h1 class="page-title">${escapeHtml(t('firewall.title'))}</h1>
        <p class="page-subtitle">${escapeHtml(t('firewall.subtitle'))}</p>
      </header>
      <div id="firewallContent">
        <div class="analysis-loading">
          <div class="analysis-loading-status"><span class="spinner"></span><span>${escapeHtml(t('firewall.loading'))}</span></div>
        </div>
      </div>
    `;
    this.load(container);
  },
  async load(container) {
    const t = (key, vars) => window.I18n?.t(key, vars) ?? key;
    const content = container.querySelector('#firewallContent');
    try {
      const profilesPromise = window.api.invoke('firewall:status');
      const rulesPromise = window.api.invoke('firewall:rules');
      const hygienePromise = window.api.invoke('network-alerts:status').catch(() => null);
      const profiles = await profilesPromise;
      const rules = await rulesPromise;
      this._hygieneStatus = await hygienePromise;
      const settings = await Api.getSettings();
      const showPerimeterMap = settings.features.networkPerimeterMap !== false;

      let html = '';
      html += `<div id="firewallSummary">${this._renderSummaryHtml(profiles, rules, t)}</div>`;
      html += `<div id="firewallHygiene">${this._renderHygieneHtml(this._hygieneStatus, t)}</div>`;

      if (showPerimeterMap) html += this._renderPerimeterHtml(t);
      else {
        html += `
        <div class="card" style="margin-top:24px; padding:20px 24px;">
          <div class="empty-state" style="margin:0;">
            ${escapeHtml(t('firewall.perimeterDisabled'))} <a href="#" class="goto-settings" style="color:var(--accent-primary);">${escapeHtml(t('nav.settings'))}</a>.
          </div>
        </div>`;
      }

      html += this._renderRulesHtml(t);
      content.innerHTML = html;

      const settingsLink = content.querySelector('.goto-settings');
      if (settingsLink) {
        settingsLink.addEventListener('click', (e) => {
          e.preventDefault();
          if (window.AppRouter) window.AppRouter.navigate('settings');
        });
      }

      this._wireHygiene(container, t);
      this._wireAppRulePanel(container, t);
      if (showPerimeterMap) await this._initPerimeter(container);
      await this._initRuleList(container);
      this._wireRuleBulkBar(container, t);
      this._wireImportExport(container);

      content.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-profile-toggle]');
        if (!btn) return;
        const name = btn.getAttribute('data-profile-toggle');
        const enabled = btn.getAttribute('data-enabled') === 'true';
        this._toggleProfile(container, name, enabled, t);
      });

    this._activeContainer = container;
    this._hidden = Boolean(typeof document !== 'undefined' && document.hidden);
    this._bindVisibility(container, t);
    this._startSummaryTimer(container, t);

    } catch (e) {
      content.innerHTML = `<div class="empty-state">${escapeHtml(t('firewall.error', { error: e.message }))}</div>`;
    }
  },

  _renderSummaryHtml(profiles, rules, t) {
    const safeRules = rules || {
      total: 0, inbound: 0, outbound: 0, allow: 0, block: 0, enabled: 0, disabled: 0,
      profiles: { domain: 0, private: 0, public: 0 }
    };

    let html = '';
    html += `<div class="grid grid-4" style="margin-bottom:18px;">
      <div class="stat-tile"><div class="stat-label">${escapeHtml(t('firewall.totalRules'))}</div><div class="stat-value">${safeRules.total}</div></div>
      <div class="stat-tile"><div class="stat-label">${escapeHtml(t('firewall.inboundOutbound'))}</div><div class="stat-value">${safeRules.inbound} / ${safeRules.outbound}</div></div>
      <div class="stat-tile"><div class="stat-label">${escapeHtml(t('firewall.allowBlock'))}</div><div class="stat-value" style="color:var(--ok);">${safeRules.allow} / <span style="color:var(--danger);">${safeRules.block}</span></div></div>
      <div class="stat-tile"><div class="stat-label">${escapeHtml(t('firewall.enabledDisabled'))}</div><div class="stat-value" style="color:var(--ok);">${safeRules.enabled} / <span style="color:var(--text-dim);">${safeRules.disabled}</span></div></div>
    </div>`;
    html += `<div class="grid grid-3" style="margin-bottom:18px;">
      <div class="stat-tile"><div class="stat-label">${escapeHtml(t('firewall.domainRules'))}</div><div class="stat-value">${safeRules.profiles.domain}</div></div>
      <div class="stat-tile"><div class="stat-label">${escapeHtml(t('firewall.privateRules'))}</div><div class="stat-value">${safeRules.profiles.private}</div></div>
      <div class="stat-tile"><div class="stat-label">${escapeHtml(t('firewall.publicRules'))}</div><div class="stat-value">${safeRules.profiles.public}</div></div>
    </div>`;

    let list = profiles;
    if (!Array.isArray(list)) list = [list];
    html += '<div class="grid grid-3">';
    for (const res of list) {
      if (!res) continue;
      const name = res.Name || 'Profile';
      const enabled = res.Enabled === 1 || res.Enabled === true;
      const iconClass = enabled ? 'safe' : 'danger';
      const iconSvg = enabled
        ? '<path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/>'
        : '<circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/>';
      html += `<div class="card" style="display:flex; flex-direction:column; gap:12px;">
        <div style="display:flex; align-items:center; gap:16px;">
          <div class="status-icon ${iconClass}" style="width:40px;height:40px;">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:20px;height:20px;">${iconSvg}</svg>
          </div>
          <div style="flex:1; display:flex; justify-content:space-between; align-items:center; gap:12px;">
            <div>
              <div style="font-weight:600; font-size:1.1rem;">${escapeHtml(name)}</div>
              <div class="page-subtitle" style="font-size:0.85rem; margin-top:2px;">
                ${escapeHtml(t('firewall.profileStatus', { status: enabled ? t('firewall.on') : t('firewall.off') }))}
              </div>
            </div>
            <button
              class="btn btn-sm"
              style="${enabled ? 'color:var(--danger);' : 'color:var(--ok);'} white-space:nowrap;"
              data-profile-toggle="${escapeHtml(name)}"
              data-enabled="${enabled}"
            >${escapeHtml(enabled ? t('firewall.turnOff') : t('firewall.turnOn'))}</button>
          </div>
        </div>
        ${rules ? `<div style="display:flex; gap:16px; font-size:0.85rem; color:var(--text-dim);">
          <span>${escapeHtml(t('firewall.rulesAffecting', { count: rules.profiles[((res.Name || '').toLowerCase())] || 0 }))}</span>
        </div>` : ''}
      </div>`;
    }
    html += '</div>';
    return html;
  },

  _renderPerimeterHtml(t) {
    return `
      <div class="list-row" id="perimeterCard" style="margin-top:24px; padding:24px 28px;">
        <div style="display:flex; align-items:center; gap:10px; margin-bottom:14px; flex-wrap:wrap;">
          <svg viewBox="0 0 24 24" fill="none" stroke="var(--accent-primary)" stroke-width="2" style="width:18px;height:18px;flex-shrink:0;">
            <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
          </svg>
          <span style="font-weight:600; font-size:0.95rem; letter-spacing:0.3px;">${escapeHtml(t('firewall.perimeterTitle'))}</span>
          <span id="perimeterSummary" style="margin-left:auto; font-size:0.78rem; color:var(--text-muted);"></span>
        </div>

        <div style="display:flex; align-items:center; gap:14px; flex-wrap:wrap; margin-bottom:16px; padding:12px 14px; background:var(--bg-surface-hover); border-radius:8px;">
          <input type="text" id="connSearchInput" placeholder="${escapeHtml(t('firewall.searchPlaceholder'))}"
            style="flex:1; min-width:200px; padding:7px 12px; border-radius:8px; border:1px solid var(--glass-border); background:var(--bg-surface); color:var(--text-main);" />
          <label style="font-size:0.8rem; color:var(--text-dim); display:flex; align-items:center; gap:6px; white-space:nowrap;">
            ${escapeHtml(t('firewall.showOnMap'))}
            <select id="maxNodesSelect" class="btn btn-sm">
              <option value="20">20</option>
              <option value="50" selected>50</option>
              <option value="100">100</option>
              <option value="200">200</option>
              <option value="all">${escapeHtml(t('common.all'))}</option>
            </select>
          </label>
          <label style="font-size:0.8rem; color:var(--text-dim); display:flex; align-items:center; gap:6px; white-space:nowrap;">
            ${escapeHtml(t('firewall.direction'))}
            <select id="directionFilterSelect" class="btn btn-sm">
              <option value="all" selected>${escapeHtml(t('firewall.directionAll'))}</option>
              <option value="inbound">${escapeHtml(t('firewall.directionInbound'))}</option>
              <option value="outbound">${escapeHtml(t('firewall.directionOutbound'))}</option>
            </select>
          </label>
          <label style="font-size:0.8rem; color:var(--text-dim); display:flex; align-items:center; gap:6px; white-space:nowrap;">
            ${escapeHtml(t('firewall.process'))}
            <select id="processFilterSelect" class="btn btn-sm">
              <option value="all" selected>${escapeHtml(t('common.all'))}</option>
            </select>
          </label>
          <div style="display:flex; gap:12px; font-size:0.8rem;">
            <label title="${escapeHtml(this._riskTooltip('SAFE'))}" style="display:flex; align-items:center; gap:5px; cursor:pointer;"><input type="checkbox" id="filterSafe" checked/> <span style="color:var(--ok);">${escapeHtml(t('firewall.filterAllowed'))}</span></label>
            <label title="${escapeHtml(this._riskTooltip('UNKNOWN'))}" style="display:flex; align-items:center; gap:5px; cursor:pointer;"><input type="checkbox" id="filterUnknown" checked/> <span style="color:var(--warn);">${escapeHtml(t('firewall.filterUnverified'))}</span></label>
            <label title="${escapeHtml(this._riskTooltip('MALICIOUS'))}" style="display:flex; align-items:center; gap:5px; cursor:pointer;"><input type="checkbox" id="filterMalicious" checked/> <span style="color:var(--danger);">${escapeHtml(t('firewall.filterBlocked'))}</span></label>
          </div>
        </div>

        <div style="display:flex; gap:20px; flex-wrap:wrap; align-items:flex-start;">
          <div style="flex:2; min-width:320px;" id="perimeterVisualContainer">
            <svg id="perimeterSvg" class="perimeter-radar" viewBox="0 0 600 420" style="width:100%; height:auto; display:block;"></svg>
            <div style="display:flex; justify-content:center; gap:20px; margin-top:10px; flex-wrap:wrap; font-size:0.78rem; color:var(--text-dim);">
              <span title="${escapeHtml(this._riskTooltip('SAFE'))}"><span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:var(--ok);margin-right:5px;"></span>${escapeHtml(t('firewall.legendAllowed'))}</span>
              <span title="${escapeHtml(this._riskTooltip('UNKNOWN'))}"><span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:var(--warn);margin-right:5px;"></span>${escapeHtml(t('firewall.legendUnverified'))}</span>
              <span title="${escapeHtml(this._riskTooltip('MALICIOUS'))}"><span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:var(--danger);margin-right:5px;"></span>${escapeHtml(t('firewall.legendBlocked'))}</span>
            </div>
          </div>
          <div style="flex:1; min-width:270px; max-width:340px; display:flex; flex-direction:column; gap:8px;" id="connectionDetailPanel">
            <div style="display:flex; align-items:center; justify-content:space-between; gap:8px;">
              <span style="font-weight:600; font-size:0.85rem;">${escapeHtml(t('firewall.whatAmILookingAt'))}</span>
            </div>
            <div id="connectionDetailContent"></div>
          </div>
        </div>
        <div style="display:flex; justify-content:center; margin-top:12px;">
          <button class="btn btn-sm btn-ghost" id="minimizeDetailBtn" style="padding:4px 8px; font-size:0.75rem;">${escapeHtml(t('common.minimize'))}</button>
        </div>

        <div style="margin-top:24px; padding-top:20px; border-top:1px solid var(--glass-border);">
          <div style="display:flex; align-items:center; justify-content:space-between; gap:12px; flex-wrap:wrap; margin-bottom:10px;">
            <h3 style="margin:0; font-size:0.95rem;">${escapeHtml(t('firewall.allConnections'))}</h3>
            <span id="connTableCount" style="font-size:0.78rem; color:var(--text-muted);"></span>
          </div>
          <div id="connTableContainer" style="max-height:340px; overflow-y:auto; display:flex; flex-direction:column; gap:6px;">
            <div class="empty-state">${escapeHtml(t('firewall.loadingConnections'))}</div>
          </div>
        </div>
      </div>`;
  },

  _renderRulesHtml(t) {
    return `
      <div class="card" style="margin-top:24px; padding:20px 24px;">
        <div style="display:flex; align-items:center; justify-content:space-between; gap:12px; flex-wrap:wrap; margin-bottom:12px;">
          <h3 style="margin:0;">${escapeHtml(t('firewall.firewallRules'))}</h3>
          <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
            <button class="btn btn-sm" id="exportFirewallRulesBtn" type="button">${escapeHtml(t('firewall.exportRules'))}</button>
            <button class="btn btn-sm" id="importFirewallRulesBtn" type="button">${escapeHtml(t('firewall.importRules'))}</button>
            <select id="ruleActionFilter" style="padding:6px 10px; border-radius:8px; border:1px solid var(--glass-border); background:var(--bg-surface); color:inherit; font-size:0.85rem;">
              <option value="all" ${this._ruleActionFilter === 'all' ? 'selected' : ''}>${escapeHtml(t('firewall.ruleActionFilter'))}</option>
              <option value="Allow" ${this._ruleActionFilter === 'Allow' ? 'selected' : ''}>${escapeHtml(t('firewall.ruleActionAllow'))}</option>
              <option value="Block" ${this._ruleActionFilter === 'Block' ? 'selected' : ''}>${escapeHtml(t('firewall.ruleActionBlock'))}</option>
            </select>
            <select id="ruleDirectionFilter" style="padding:6px 10px; border-radius:8px; border:1px solid var(--glass-border); background:var(--bg-surface); color:inherit; font-size:0.85rem;">
              <option value="all" ${this._ruleDirectionFilter === 'all' ? 'selected' : ''}>${escapeHtml(t('firewall.ruleDirectionFilter'))}</option>
              <option value="Inbound" ${this._ruleDirectionFilter === 'Inbound' ? 'selected' : ''}>${escapeHtml(t('firewall.ruleDirectionInbound'))}</option>
              <option value="Outbound" ${this._ruleDirectionFilter === 'Outbound' ? 'selected' : ''}>${escapeHtml(t('firewall.ruleDirectionOutbound'))}</option>
            </select>
            <input type="text" id="ruleSearchInput" placeholder="${escapeHtml(t('firewall.ruleSearchPlaceholder'))}"
              value="${escapeHtml(this._ruleQuery || '')}"
              style="min-width:240px; padding:8px 12px; border-radius:8px; border:1px solid var(--glass-border); background:var(--bg-surface); color:var(--text-main);" />
          </div>
        </div>
        <div id="appRulePanel" class="fw-app-rule-panel">
          <div class="fw-app-rule-head">
            <span class="fw-app-rule-title">${escapeHtml(t('firewall.appRule.title'))}</span>
          </div>
          <div class="fw-app-rule-controls">
            <input type="text" id="appRulePathInput" class="fw-app-rule-input" placeholder="${escapeHtml(t('firewall.appRule.pathPlaceholder'))}" />
            <label class="fw-inline-label">
              <span>${escapeHtml(t('firewall.appRule.actionLabel'))}</span>
              <select id="appRuleActionSelect" class="fw-inline-select">
                <option value="Block">${escapeHtml(t('firewall.ruleActionBlock'))}</option>
                <option value="Allow">${escapeHtml(t('firewall.ruleActionAllow'))}</option>
              </select>
            </label>
            <label class="fw-inline-label">
              <span>${escapeHtml(t('firewall.appRule.directionLabel'))}</span>
              <select id="appRuleDirectionSelect" class="fw-inline-select">
                <option value="Both">${escapeHtml(t('firewall.appRule.directionBoth'))}</option>
                <option value="Outbound">${escapeHtml(t('firewall.ruleDirectionOutbound'))}</option>
                <option value="Inbound">${escapeHtml(t('firewall.ruleDirectionInbound'))}</option>
              </select>
            </label>
            <button type="button" class="btn btn-sm" id="appRulePreviewBtn">${escapeHtml(t('firewall.appRule.preview'))}</button>
          </div>
          <div id="appRulePreviewContainer">${this._renderAppRulePreviewHtml(t)}</div>
          <div id="appRuleNoticeContainer">${this._renderAppRuleNoticeHtml(t)}</div>
        </div>
        <div id="ruleBulkBar" style="display:flex; align-items:center; gap:12px; flex-wrap:wrap; padding:10px 12px; margin-bottom:10px; background:var(--bg-surface-hover); border-radius:8px;">
          <label style="display:flex; align-items:center; gap:6px; font-size:0.8rem; color:var(--text-dim); cursor:pointer;">
            <input type="checkbox" id="ruleSelectAll" /> <span>${escapeHtml(t('firewall.selectAll'))}</span>
          </label>
          <span id="ruleSelectedCount" style="font-size:0.8rem; color:var(--text-muted);"></span>
          <div style="display:flex; gap:8px; margin-left:auto; flex-wrap:wrap;">
            <button class="btn btn-sm" id="ruleBulkToggle" type="button" disabled>${escapeHtml(t('firewall.ruleDisable'))}</button>
            <button class="btn btn-sm" style="color:var(--accent-danger);" id="ruleBulkDelete" type="button" disabled>${escapeHtml(t('firewall.deleteSelected'))}</button>
            <button class="btn btn-sm btn-ghost" id="ruleBulkClear" type="button" disabled>${escapeHtml(t('firewall.clearSelection'))}</button>
          </div>
        </div>
        <div id="ruleListContainer" style="max-height:380px; overflow-y:auto; display:flex; flex-direction:column; gap:6px;">
          <div class="empty-state">${escapeHtml(t('firewall.loadingRules'))}</div>
        </div>
      </div>`;
  },

  async _toggleProfile(container, profileName, currentlyEnabled, t) {
    const turningOff = currentlyEnabled;
    const verb = turningOff ? t('firewall.turnOff') : t('firewall.turnOn');
    const warning = turningOff
      ? t('firewall.confirmTurnOff', { profile: profileName })
      : t('firewall.confirmTurnOn', { profile: profileName });
    if (!window.confirm(warning)) return;

    const btn = container.querySelector(`[data-profile-toggle="${CSS.escape(profileName)}"]`);
    if (btn) { btn.disabled = true; btn.textContent = turningOff ? t('firewall.turningOff') : t('firewall.turningOn'); }

    try {
      await window.api.invoke('firewall:setProfileEnabled', { profile: profileName, enabled: !currentlyEnabled });
      window.DashboardCache?.invalidate?.();
      await this._refreshSummary(container, t);
    } catch (e) {
      alert(this._friendlyError(e, t('firewall.failedToggle', { action: turningOff ? t('common.disable') : t('common.enable'), profile: profileName })));
      if (btn) { btn.disabled = false; btn.textContent = turningOff ? t('firewall.turnOff') : t('firewall.turnOn'); }
    }
  },

  _attributionLabel(attribution, t) {
    const tier = attribution && attribution.tier;
    if (tier === 'windows-maintenance') return t('firewall.attribution.windowsComponent');
    if (tier === 'third-party-utility') return t('firewall.attribution.thirdParty');
    return t('firewall.attribution.unverified');
  },

  _formatLocalExpiry(untilMs) {
    if (!Number.isFinite(Number(untilMs))) return '';
    try {
      return new Date(Number(untilMs)).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch (_) {
      return new Date(Number(untilMs)).toISOString();
    }
  },

  _formatRemaining(remainingMs, t) {
    const totalSec = Math.max(0, Math.ceil((Number(remainingMs) || 0) / 1000));
    if (totalSec < 60) return t('firewall.perimeterDurationSeconds', { count: totalSec });
    const mins = Math.ceil(totalSec / 60);
    return t('firewall.hygiene.windowMinutes', { count: mins });
  },

  _renderHygieneHtml(status, t) {
    const st = status || { running: false, coalesceWindowMinutes: 5, coalescedTotal: 0, snooze: { active: false }, recentHits: [] };
    const snooze = st.snooze && st.snooze.active ? st.snooze : null;
    const windowMins = Number(st.coalesceWindowMinutes) || 5;
    const windowOptions = [1, 5, 15, 30, 60];
    const snoozeOptions = [15, 30, 60, 120];
    const hits = Array.isArray(st.recentHits) ? st.recentHits : [];

    let bannerHtml = '';
    if (snooze) {
      const expiryLabel = this._formatLocalExpiry(snooze.until);
      const remainingLabel = this._formatRemaining(snooze.remainingMs, t);
      const suppressed = Number(snooze.suppressedCount) || 0;
      bannerHtml = `
        <div class="fw-snooze-banner is-active" role="status">
          <div class="fw-snooze-banner-text">
            <strong>${escapeHtml(t('firewall.snooze.activeBanner', { time: expiryLabel, remaining: remainingLabel }))}</strong>
            ${suppressed > 0 ? `<span class="fw-snooze-suppressed">${escapeHtml(t('firewall.snooze.suppressedCount', { count: suppressed }))}</span>` : ''}
          </div>
          <button type="button" class="btn btn-sm" id="snoozeResumeBtn">${escapeHtml(t('firewall.snooze.resume'))}</button>
        </div>`;
    } else if (st.privacyMode) {
      bannerHtml = `<div class="fw-hygiene-note is-warn">${escapeHtml(t('firewall.hygiene.privacyPaused'))}</div>`;
    } else if (!st.running) {
      bannerHtml = `<div class="fw-hygiene-note">${escapeHtml(t('firewall.hygiene.monitorPaused'))}</div>`;
    } else {
      bannerHtml = `<div class="fw-hygiene-note is-ok">${escapeHtml(t('firewall.snooze.inactive'))}</div>`;
    }

    const hitsHtml = hits.length
      ? hits.slice(0, 6).map((h) => {
          const count = Math.max(1, Number(h.count) || 1);
          const attr = h.attribution || null;
          const attrLabel = this._attributionLabel(attr, t);
          const sigText = attr && attr.signatureState
            ? t('firewall.attribution.signature', { status: attr.signatureState })
            : '';
          const riskText = attr && attr.riskLevel
            ? t('firewall.attribution.risk', { level: attr.riskLevel })
            : '';
          const seenTime = this._formatLocalExpiry(Date.parse(h.lastSeen || h.at || ''));
          return `
            <div class="fw-hygiene-hit" data-hygiene-key="${escapeHtml(h.key || '')}">
              <div class="fw-hygiene-hit-main">
                <div class="fw-hygiene-hit-line">
                  <strong>${escapeHtml(h.processName || t('network.unknownProcess'))}</strong>
                  <span class="fw-mono">${escapeHtml(h.remoteAddress || '')}${h.remotePort ? `:${escapeHtml(h.remotePort)}` : ''}</span>
                  <span class="log-tag info">${escapeHtml(attrLabel)}</span>
                  ${count > 1 ? `<span class="log-tag fw-coalesce-badge">${escapeHtml(t('firewall.hygiene.retryCount', { count }))}</span>` : ''}
                  ${h.suppressed ? `<span class="log-tag fw-snooze-badge">${escapeHtml(t('network.alert.suppressedBadge'))}</span>` : ''}
                </div>
                <div class="fw-hygiene-hit-meta">
                  ${escapeHtml([
                    t('network.alertPidState', { pid: h.pid || 'n/a', state: h.state || '' }),
                    sigText,
                    riskText,
                    seenTime ? t('firewall.hygiene.lastSeen', { time: seenTime }) : ''
                  ].filter(Boolean).join(' · '))}
                </div>
              </div>
              <div class="fw-hygiene-hit-actions">
                ${h.exePath ? `<button type="button" class="btn btn-sm" data-hygiene-block-exe="${escapeHtml(h.exePath)}" data-hygiene-proc="${escapeHtml(h.processName || '')}">${escapeHtml(t('firewall.blockApp'))}</button>` : ''}
                <button type="button" class="btn btn-sm" data-hygiene-ignore="${escapeHtml(h.key || '')}">${escapeHtml(t('network.alertIgnore'))}</button>
              </div>
            </div>`;
        }).join('')
      : `<div class="fw-hygiene-empty">${escapeHtml(t('firewall.hygiene.noAlerts'))}</div>`;

    return `
      <section class="card fw-hygiene-card" aria-label="${escapeHtml(t('firewall.hygiene.title'))}">
        <div class="fw-hygiene-header">
          <div>
            <h3 class="fw-hygiene-title">${escapeHtml(t('firewall.hygiene.title'))}</h3>
            <p class="fw-hygiene-subtitle">${escapeHtml(t('firewall.hygiene.subtitle'))}</p>
          </div>
          <div class="fw-hygiene-stats">
            <span class="fw-hygiene-pill">${escapeHtml(t('firewall.hygiene.coalescedTotal', { count: Number(st.coalescedTotal) || 0 }))}</span>
            <label class="fw-inline-label">
              <span>${escapeHtml(t('firewall.hygiene.windowLabel'))}</span>
              <select id="alertCoalesceWindowSelect" class="fw-inline-select">
                ${windowOptions.map((mins) => `<option value="${mins}" ${mins === windowMins ? 'selected' : ''}>${escapeHtml(t('firewall.hygiene.windowMinutes', { count: mins }))}</option>`).join('')}
              </select>
            </label>
          </div>
        </div>
        ${bannerHtml}
        ${this._hygieneNotice ? `<div class="fw-hygiene-notice" role="status">${escapeHtml(this._hygieneNotice)}</div>` : ''}
        <div class="fw-snooze-controls">
          <span class="fw-snooze-label">${escapeHtml(t('firewall.snooze.title'))}</span>
          <label class="fw-inline-label">
            <span>${escapeHtml(t('firewall.snooze.durationLabel'))}</span>
            <select id="snoozeDurationSelect" class="fw-inline-select">
              ${snoozeOptions.map((mins) => `<option value="${mins}" ${mins === 60 ? 'selected' : ''}>${escapeHtml(t('firewall.hygiene.windowMinutes', { count: mins }))}</option>`).join('')}
            </select>
          </label>
          <label class="fw-snooze-optin">
            <input type="checkbox" id="snoozeSwitchGaming" />
            <span>${escapeHtml(t('firewall.snooze.switchGaming'))}</span>
          </label>
          <button type="button" class="btn btn-sm" id="snoozeStartBtn">${escapeHtml(t('firewall.snooze.start'))}</button>
        </div>
        <div class="fw-hygiene-hits">${hitsHtml}</div>
      </section>`;
  },

  _renderAppRulePreviewHtml(t) {
    const preview = this._appRulePreview;
    if (!preview) return '';
    if (preview.error) {
      return `<div class="fw-app-rule-error" role="alert">${escapeHtml(preview.error)}</div>`;
    }
    const rulesList = (preview.rules || []).map((r) => (
      `<li><span class="fw-mono">${escapeHtml(r.name)}</span> — ${escapeHtml(r.direction)} · ${escapeHtml(r.action)}${r.exists ? ` (${escapeHtml(t('firewall.appRule.existsWarning'))})` : ''}</li>`
    )).join('');
    return `
      <div class="fw-app-rule-preview">
        <div class="fw-app-rule-preview-title">${escapeHtml(t('firewall.appRule.previewTitle'))}</div>
        <div class="fw-mono fw-app-rule-path">${escapeHtml(preview.program)}</div>
        <div class="fw-app-rule-names-label">${escapeHtml(t('firewall.appRule.ruleNamePreview'))}</div>
        <ul class="fw-app-rule-list">${rulesList}</ul>
        ${preview.systemPathCaution ? `<div class="fw-hygiene-note is-warn">${escapeHtml(t('firewall.appRule.systemCaution'))}</div>` : ''}
        ${preview.hasConflicts ? `<div class="fw-hygiene-note is-warn">${escapeHtml(t('firewall.appRule.existsWarning'))}</div>` : ''}
        <div class="fw-app-rule-preview-actions">
          <button type="button" class="btn btn-sm btn-primary" id="appRuleConfirmBtn" ${preview.hasConflicts ? 'disabled' : ''}>${escapeHtml(t('firewall.appRule.confirmCreate'))}</button>
          <button type="button" class="btn btn-sm btn-ghost" id="appRuleCancelBtn">${escapeHtml(t('firewall.appRule.cancel'))}</button>
        </div>
      </div>`;
  },

  _renderAppRuleNoticeHtml(t) {
    const notice = this._appRuleNotice;
    if (!notice) return '';
    const hasUndo = Array.isArray(this._lastCreatedRollback) && this._lastCreatedRollback.length > 0;
    return `
      <div class="fw-app-rule-notice ${notice.isError ? 'is-error' : ''}" role="status">
        <span>${escapeHtml(notice.text)}</span>
        ${hasUndo ? `<button type="button" class="btn btn-sm" id="appRuleUndoBtn">${escapeHtml(t('firewall.appRule.undo'))}</button>` : ''}
      </div>`;
  },

  _wireHygiene(container, t) {
    const host = container.querySelector('#firewallHygiene');
    if (!host) return;
    const winSelect = host.querySelector('#alertCoalesceWindowSelect');
    if (winSelect) {
      winSelect.addEventListener('change', async () => {
        try {
          await window.api.invoke('network-alerts:setWindow', Number(winSelect.value));
          this._hygieneNotice = '';
          await this._refreshHygiene(container, t);
        } catch (e) {
          this._hygieneNotice = this._friendlyError(e, t('common.error'));
          this._renderHygieneInto(container, t);
        }
      });
    }
    const startBtn = host.querySelector('#snoozeStartBtn');
    if (startBtn) {
      startBtn.addEventListener('click', async () => {
        const minsEl = host.querySelector('#snoozeDurationSelect');
        const gamingEl = host.querySelector('#snoozeSwitchGaming');
        try {
          await window.api.invoke('network-alerts:snooze', {
            minutes: Number(minsEl && minsEl.value) || 60,
            reason: gamingEl && gamingEl.checked ? 'gaming' : 'focus',
            switchToGaming: Boolean(gamingEl && gamingEl.checked)
          });
          this._hygieneNotice = '';
          await this._refreshHygiene(container, t);
        } catch (e) {
          this._hygieneNotice = this._friendlyError(e, t('common.error'));
          this._renderHygieneInto(container, t);
        }
      });
    }
    const resumeBtn = host.querySelector('#snoozeResumeBtn');
    if (resumeBtn) {
      resumeBtn.addEventListener('click', async () => {
        try {
          const res = await window.api.invoke('network-alerts:clearSnooze', { restorePowerMode: true });
          const modeLabel = res && res.restoredMode
            ? t(`settings.performanceMode.${res.restoredMode}.name`)
            : '';
          this._hygieneNotice = res && res.powerModeRestored && res.restoredMode
            ? t('firewall.snooze.powerRestored', { mode: modeLabel !== `settings.performanceMode.${res.restoredMode}.name` ? modeLabel : res.restoredMode })
            : '';
          await this._refreshHygiene(container, t);
        } catch (e) {
          this._hygieneNotice = this._friendlyError(e, t('common.error'));
          this._renderHygieneInto(container, t);
        }
      });
    }
    host.querySelectorAll('[data-hygiene-ignore]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await window.api.invoke('network-alerts:ignore', btn.getAttribute('data-hygiene-ignore'));
          await this._refreshHygiene(container, t);
        } catch (e) {
          this._hygieneNotice = this._friendlyError(e, t('common.error'));
          this._renderHygieneInto(container, t);
        }
      });
    });
    host.querySelectorAll('[data-hygiene-block-exe]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const exePath = btn.getAttribute('data-hygiene-block-exe');
        const procName = btn.getAttribute('data-hygiene-proc') || '';
        this._openAppRulePreview(container, { program: exePath, action: 'Block', direction: 'Both', processName: procName }, t);
      });
    });
  },

  _renderHygieneInto(container, t) {
    const host = container.querySelector('#firewallHygiene');
    if (!host) return;
    host.innerHTML = this._renderHygieneHtml(this._hygieneStatus, t);
    this._wireHygiene(container, t);
  },

  async _refreshHygiene(container, t) {
    const host = container.querySelector('#firewallHygiene');
    if (!host) return;
    try {
      this._hygieneStatus = await window.api.invoke('network-alerts:status');
      this._renderHygieneInto(container, t);
    } catch (_) {}
  },

  _wireAppRulePanel(container, t) {
    const previewBtn = container.querySelector('#appRulePreviewBtn');
    if (previewBtn) {
      previewBtn.addEventListener('click', () => {
        const pathInput = container.querySelector('#appRulePathInput');
        const actionSelect = container.querySelector('#appRuleActionSelect');
        const dirSelect = container.querySelector('#appRuleDirectionSelect');
        this._openAppRulePreview(container, {
          program: pathInput ? pathInput.value.trim() : '',
          action: actionSelect ? actionSelect.value : 'Block',
          direction: dirSelect ? dirSelect.value : 'Both'
        }, t);
      });
    }
    this._wireAppRuleDynamicActions(container, t);
  },

  _wireAppRuleDynamicActions(container, t) {
    const confirmBtn = container.querySelector('#appRuleConfirmBtn');
    if (confirmBtn && this._appRulePreview && !this._appRulePreview.error) {
      confirmBtn.addEventListener('click', async () => {
        const preview = this._appRulePreview;
        confirmBtn.disabled = true;
        try {
          const res = await window.api.invoke('firewall:createAppRule', {
            program: preview.program,
            action: preview.action,
            direction: preview.direction,
            processName: preview.label
          });
          this._appRulePreview = null;
          this._lastCreatedRollback = Array.isArray(res && res.rollbackNames) ? res.rollbackNames : [];
          this._appRuleNotice = {
            isError: false,
            text: t('firewall.appRule.createdBanner', {
              count: this._lastCreatedRollback.length,
              path: res.program || preview.program
            })
          };
          this._updateAppRuleContainers(container, t);
          await this._initRuleList(container);
          this._refreshSummary(container, t);
        } catch (e) {
          this._appRulePreview = null;
          this._lastCreatedRollback = null;
          this._appRuleNotice = { isError: true, text: this._friendlyError(e, t('firewall.failedCreateRule')) };
          this._updateAppRuleContainers(container, t);
        }
      });
    }
    const cancelBtn = container.querySelector('#appRuleCancelBtn');
    if (cancelBtn) {
      cancelBtn.addEventListener('click', () => {
        this._appRulePreview = null;
        this._updateAppRuleContainers(container, t);
      });
    }
    const undoBtn = container.querySelector('#appRuleUndoBtn');
    if (undoBtn && Array.isArray(this._lastCreatedRollback) && this._lastCreatedRollback.length) {
      undoBtn.addEventListener('click', async () => {
        const names = this._lastCreatedRollback.slice();
        undoBtn.disabled = true;
        try {
          await window.api.invoke('firewall:deleteRules', names);
          this._lastCreatedRollback = null;
          this._appRuleNotice = { isError: false, text: t('firewall.appRule.undone') };
          this._updateAppRuleContainers(container, t);
          await this._initRuleList(container);
          this._refreshSummary(container, t);
        } catch (e) {
          this._appRuleNotice = { isError: true, text: this._friendlyError(e, t('firewall.failedDeleteRule')) };
          this._updateAppRuleContainers(container, t);
        }
      });
    }
  },

  _updateAppRuleContainers(container, t) {
    const previewBox = container.querySelector('#appRulePreviewContainer');
    const noticeBox = container.querySelector('#appRuleNoticeContainer');
    if (previewBox) previewBox.innerHTML = this._renderAppRulePreviewHtml(t);
    if (noticeBox) noticeBox.innerHTML = this._renderAppRuleNoticeHtml(t);
    this._wireAppRuleDynamicActions(container, t);
  },

  async _openAppRulePreview(container, spec, t) {
    const pathInput = container.querySelector('#appRulePathInput');
    const actionSelect = container.querySelector('#appRuleActionSelect');
    const dirSelect = container.querySelector('#appRuleDirectionSelect');
    if (pathInput) pathInput.value = spec.program || '';
    if (actionSelect && spec.action) actionSelect.value = spec.action;
    if (dirSelect && spec.direction) dirSelect.value = spec.direction;

    this._appRuleNotice = null;
    try {
      const preview = await window.api.invoke('firewall:previewAppRule', {
        program: spec.program || '',
        action: spec.action || 'Block',
        direction: spec.direction || 'Both',
        processName: spec.processName || undefined
      });
      this._appRulePreview = preview;
    } catch (e) {
      this._appRulePreview = { error: this._friendlyError(e, t('firewall.appRule.invalidPath')) };
    }
    this._updateAppRuleContainers(container, t);
    const panel = container.querySelector('#appRulePanel');
    if (panel && typeof panel.scrollIntoView === 'function') {
      panel.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  },

  async _refreshSummary(container, t) {
    const summaryEl = container.querySelector('#firewallSummary');
    if (!summaryEl) return;
    try {
      const [profiles, rules] = await Promise.all([
        window.api.invoke('firewall:status'),
        window.api.invoke('firewall:rules')
      ]);
      summaryEl.innerHTML = this._renderSummaryHtml(profiles, rules, t);
      await this._refreshHygiene(container, t);
    } catch (e) {
      console.error('Firewall summary refresh failed:', e);
    }
  },

  _perimeterTimer: null,
  _particleRaf: null,
  _perimeterNodes: new Map(),
  _perimeterNodeEls: new Map(),
  _perimeterActivity: new Map(),
  _perimeterConnToGroup: new Map(),
  _selectedKey: null,
  _trustedIps: [],
  _lastConnections: [],
  _searchQuery: '',
  _riskFilter: { SAFE: true, UNKNOWN: true, MALICIOUS: true },
  _directionFilter: 'all',
  _processFilter: 'all',
  _maxVisualNodes: 50,

  _riskRank(risk) {
    return risk === 'MALICIOUS' ? 3 : risk === 'UNKNOWN' ? 2 : 1;
  },

  _stableHash(value) {
    const text = String(value || '');
    let hash = 2166136261;
    for (let i = 0; i < text.length; i++) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
  },

  _endpointGroupKey(c) {
    const pid = this._field(c, 'pid', 'OwningProcess');
    const processName = this._field(c, 'processName') || 'unknown';
    const remoteAddress = this._field(c, 'remoteAddress', 'RemoteAddress') || 'unknown';
    return `${pid || processName}|${remoteAddress}`;
  },

  _aggregatePerimeterEndpoints(connections, applyFilters = true) {
    const groups = new Map();
    if (applyFilters) this._perimeterConnToGroup = new Map();

    for (const c of connections || []) {
      const connKey = this._connKey(c);
      const memberRisk = this._classifyRisk(c, connKey);
      if (applyFilters && !this._matchesFilters(c, memberRisk)) continue;

      const key = this._endpointGroupKey(c);
      const localPort = this._field(c, 'localPort', 'LocalPort');
      const remotePort = this._field(c, 'remotePort', 'RemotePort');
      const direction = this._getDirection(c, localPort, remotePort);
      let group = groups.get(key);
      if (!group) {
        group = {
          key,
          c,
          members: [],
          risk: memberRisk,
          processName: this._field(c, 'processName') || this.t('network.unknownProcess'),
          pid: this._field(c, 'pid', 'OwningProcess'),
          remoteAddress: this._field(c, 'remoteAddress', 'RemoteAddress'),
          hostname: this._field(c, 'hostname'),
          services: new Set(),
          states: new Set(),
          directions: new Set(),
          count: 0
        };
        groups.set(key, group);
      }
      group.members.push(c);
      group.count++;
      group.directions.add(direction);
      const service = this._field(c, 'serviceName');
      const state = this._getConnState(c);
      if (service) group.services.add(service);
      if (state) group.states.add(state);
      if (!group.hostname && this._field(c, 'hostname')) group.hostname = this._field(c, 'hostname');
      if (this._riskRank(memberRisk) > this._riskRank(group.risk)) group.risk = memberRisk;
      if (applyFilters) this._perimeterConnToGroup.set(connKey, key);
    }

    for (const group of groups.values()) {
      group.direction = group.directions.size > 1 ? 'mixed' : [...group.directions][0] || 'outbound';
      group.blocked = group.risk === 'MALICIOUS';
      const digitRadius = String(group.count).length * 3.8 + 2;
      group.nodeRadius = Math.min(15, Math.max(9, 6 + Math.log2(group.count + 1) * 2.2, digitRadius));
      group.edgeWidth = Math.min(2.6, 0.8 + Math.log2(group.count + 1) * 0.45);
    }
    return [...groups.values()];
  },

  _recordPerimeterActivity(connections, now = Date.now()) {
    const groups = this._aggregatePerimeterEndpoints(connections, false);
    const current = new Map(groups.map((group) => [group.key, group]));
    const staleAfterMs = 10 * 60 * 1000;

    for (const [key, activity] of this._perimeterActivity) {
      const group = current.get(key);
      const previous = activity.samples[activity.samples.length - 1];
      if (!group) {
        activity.samples.push({ at: now, count: 0, risk: activity.lastRisk });
        activity.samples = activity.samples.slice(-20);
        activity.activeSince = null;
        if (now - activity.lastSeen > staleAfterMs) this._perimeterActivity.delete(key);
        continue;
      }
      if (!previous || previous.count === 0 || activity.activeSince == null) activity.activeSince = now;
      activity.lastSeen = now;
      activity.lastRisk = group.risk;
      activity.samples.push({ at: now, count: group.count, risk: group.risk });
      activity.samples = activity.samples.slice(-20);
      current.delete(key);
    }

    for (const group of current.values()) {
      this._perimeterActivity.set(group.key, {
        firstSeen: now,
        activeSince: now,
        lastSeen: now,
        lastRisk: group.risk,
        samples: [{ at: now, count: group.count, risk: group.risk }]
      });
    }
  },

  _layoutPerimeterGroups(groups, cx = 300, cy = 210) {
    const ringSpec = {
      SAFE: { radii: [76, 96, 112] },
      UNKNOWN: { radii: [128, 145] },
      MALICIOUS: { radii: [174, 190] }
    };
    const placed = [];
    const sectorSpan = Math.PI * 0.9;
    const slotCount = 25;
    const ordered = [...(groups || [])].sort((a, b) => {
      const pa = this._stableHash(`${a.pid || a.processName}|angle`);
      const pb = this._stableHash(`${b.pid || b.processName}|angle`);
      return pa - pb || String(a.key).localeCompare(String(b.key));
    });
    for (const group of ordered) {
      const processKey = `${group.pid || group.processName}`;
      const processAngle = (this._stableHash(`${processKey}|angle`) / 0x100000000) * Math.PI * 2 - Math.PI / 2;
      const spec = ringSpec[group.risk] || ringSpec.UNKNOWN;
      const seed = this._stableHash(group.key);
      const targetOffset = ((seed % 1001) / 1000 - 0.5) * sectorSpan;
      const candidates = [];
      for (let lane = 0; lane < spec.radii.length; lane++) {
        for (let slot = 0; slot < slotCount; slot++) {
          const slotOffset = ((slot / (slotCount - 1)) - 0.5) * sectorSpan;
          const angle = processAngle + slotOffset + targetOffset * 0.22;
          const radius = spec.radii[lane];
          const x = cx + Math.cos(angle) * radius;
          const y = cy + Math.sin(angle) * radius;
          let overlap = 0;
          for (const other of placed) {
            const distance = Math.hypot(x - other.x, y - other.y);
            const required = group.nodeRadius + other.nodeRadius + 4;
            if (distance < required) overlap += required - distance;
          }
          candidates.push({ angle, radius, x, y, overlap, distanceFromTarget: Math.abs(slotOffset - targetOffset) });
        }
      }
      candidates.sort((a, b) => a.overlap - b.overlap || a.distanceFromTarget - b.distanceFromTarget || a.radius - b.radius);
      const chosen = candidates[0];
      const item = { ...group, angle: chosen.angle, radius: chosen.radius, x: chosen.x, y: chosen.y };
      placed.push(item);
    }

    // Repair the rare case where every deterministic slot is occupied. Keep
    // each endpoint in its risk band while making the adjustment repeatable.
    for (let pass = 0; pass < 8; pass++) {
      let changed = false;
      for (let i = 0; i < placed.length; i++) {
        for (let j = i + 1; j < placed.length; j++) {
          const a = placed[i], b = placed[j];
          let dx = b.x - a.x, dy = b.y - a.y;
          let distance = Math.hypot(dx, dy);
          if (!distance) {
            const angle = (this._stableHash(`${a.key}|${b.key}|repair`) / 0x100000000) * Math.PI * 2;
            dx = Math.cos(angle); dy = Math.sin(angle); distance = 1;
          }
          const required = a.nodeRadius + b.nodeRadius + 4;
          if (distance >= required) continue;
          const push = (required - distance) / 2;
          const ux = dx / distance, uy = dy / distance;
          a.x -= ux * push; a.y -= uy * push;
          b.x += ux * push; b.y += uy * push;
          for (const item of [a, b]) {
            const spec = ringSpec[item.risk] || ringSpec.UNKNOWN;
            const radial = Math.hypot(item.x - cx, item.y - cy) || spec.radii[0];
            const boundedRadius = Math.max(spec.radii[0], Math.min(spec.radii.at(-1), radial));
            item.angle = Math.atan2(item.y - cy, item.x - cx);
            item.radius = boundedRadius;
            item.x = cx + Math.cos(item.angle) * boundedRadius;
            item.y = cy + Math.sin(item.angle) * boundedRadius;
          }
          changed = true;
        }
      }
      if (!changed) break;
    }
    return placed;
  },

  _orderPerimeterEndpoints(groups) {
    const priority = { MALICIOUS: 0, UNKNOWN: 1, SAFE: 2 };
    return [...(groups || [])].sort((a, b) => (
      priority[a.risk] - priority[b.risk] || b.count - a.count || a.key.localeCompare(b.key)
    ));
  },

  _formatObservedDuration(ms) {
    const seconds = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    if (seconds < 60) return this.t('firewall.perimeterDurationSeconds', { count: seconds });
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return this.t('firewall.perimeterDurationMinutes', { count: minutes });
    return this.t('firewall.perimeterDurationHours', { count: Math.floor(minutes / 60) });
  },

  _activitySparkline(samples, width = 220, height = 42) {
    const values = (samples || []).map((sample) => Number(sample.count) || 0);
    if (!values.length) return '';
    const max = Math.max(1, ...values);
    return values.map((value, index) => {
      const x = values.length === 1 ? width : (index / (values.length - 1)) * width;
      const y = height - 4 - (value / max) * (height - 8);
      return `${index ? 'L' : 'M'} ${x.toFixed(1)} ${y.toFixed(1)}`;
    }).join(' ');
  },

  _glossary(key) {
    return this.t(`firewall.glossary.${key}`);
  },

  _riskLabel(risk) {
    return risk === 'SAFE' ? window.I18n?.t('network.flagSafe') ?? 'Low concern' : risk === 'MALICIOUS' ? window.I18n?.t('network.flagMalicious') ?? 'Flagged' : window.I18n?.t('common.unverified') ?? 'Unverified';
  },

  _riskTooltip(risk) {
    const key = risk === 'SAFE' ? 'network.classificationTooltipSafe'
      : risk === 'MALICIOUS' ? 'network.classificationTooltipMalicious'
        : 'network.classificationTooltipUnverified';
    return window.I18n?.t(key) ?? '';
  },

  STATE_CODE_MAP: {
    1: 'CLOSED', 2: 'LISTEN', 3: 'SYN_SENT', 4: 'SYN_RECEIVED',
    5: 'ESTABLISHED', 6: 'FIN_WAIT_1', 7: 'FIN_WAIT_2', 8: 'CLOSE_WAIT',
    9: 'CLOSING', 10: 'LAST_ACK', 11: 'TIME_WAIT', 12: 'DELETE_TCB', 100: 'BOUND'
  },

  _getConnState(c) {
    const raw = c.state ?? c.State ?? c.connectionState ?? c.ConnectionState ?? c.status ?? c.Status ?? '';
    return (this.STATE_CODE_MAP[raw] || raw || 'UNKNOWN').toString().toUpperCase();
  },

  _field(c, ...names) {
    for (const n of names) { if (c[n] !== undefined && c[n] !== null && c[n] !== '') return c[n]; }
    return '';
  },

  _isIPv4(ip) {
    return typeof ip === 'string' && /^(\d{1,3}\.){3}\d{1,3}$/.test(ip);
  },

  _getDirection(c, localPort, remotePort) {
    const lp = Number(localPort) || 0;
    const rp = Number(remotePort) || 0;
    if (lp > 0 && lp < 1024 && rp >= 1024) return 'inbound';
    return 'outbound';
  },

  _connKey(c) {
    return [
      this._field(c, 'localAddress', 'LocalAddress'), this._field(c, 'localPort', 'LocalPort'),
      this._field(c, 'remoteAddress', 'RemoteAddress'), this._field(c, 'remotePort', 'RemotePort')
    ].join('|');
  },

  _friendlyError(e, fallback) {
    const t = (key, vars) => window.I18n?.t(key, vars) ?? key;
    let raw = String(e?.message ?? e ?? '');
    raw = raw.replace(/^Error invoking remote method '[^']*':\s*/i, '');
    raw = raw.replace(/^Error:\s*/i, '');
    if (!raw || raw.length > 160 || /\bat line:|exception calling|\bstack\b/i.test(raw)) {
      return fallback || t('common.error');
    }
    return raw;
  },

  async _initPerimeter(container) {
    try { this._trustedIps = (await window.api.invoke('firewall:getTrusted')) || []; } catch (_) { this._trustedIps = []; }

    this._renderDetailPanel(container, null);
    await this._pollPerimeter(container);
    this._startParticleLoop(container);

    const searchInput = container.querySelector('#connSearchInput');
    const maxNodesSelect = container.querySelector('#maxNodesSelect');
    const directionFilterSelect = container.querySelector('#directionFilterSelect');
    const processFilterSelect = container.querySelector('#processFilterSelect');
    const filterSafe = container.querySelector('#filterSafe');
    const filterUnknown = container.querySelector('#filterUnknown');
    const filterMalicious = container.querySelector('#filterMalicious');

    const reRenderFromCache = () => {
      this._renderPerimeter(container, this._lastConnections);
      this._renderConnectionsTable(container, this._lastConnections);
    };

    if (searchInput) {
      searchInput.addEventListener('input', () => {
        this._searchQuery = searchInput.value.trim().toLowerCase();
        reRenderFromCache();
      });
    }
    if (maxNodesSelect) {
      maxNodesSelect.addEventListener('change', () => {
        this._maxVisualNodes = maxNodesSelect.value === 'all' ? Infinity : (Number(maxNodesSelect.value) || 50);
        reRenderFromCache();
      });
    }
    if (directionFilterSelect) {
      directionFilterSelect.addEventListener('change', () => {
        this._directionFilter = directionFilterSelect.value;
        reRenderFromCache();
      });
    }
    if (processFilterSelect) {
      processFilterSelect.addEventListener('change', () => {
        this._processFilter = processFilterSelect.value;
        reRenderFromCache();
      });
    }
    [['SAFE', filterSafe], ['UNKNOWN', filterUnknown], ['MALICIOUS', filterMalicious]].forEach(([risk, el]) => {
      if (!el) return;
      el.addEventListener('change', () => {
        this._riskFilter[risk] = el.checked;
        reRenderFromCache();
      });
    });

    const minimizeBtn = container.querySelector('#minimizeDetailBtn');
    if (minimizeBtn) {
      minimizeBtn.addEventListener('click', () => {
        const detailPanel = container.querySelector('#connectionDetailPanel');
        const visualContainer = container.querySelector('#perimeterVisualContainer');
        if (!detailPanel || !visualContainer) return;
        
        const isMinimized = detailPanel.style.display === 'none';
        detailPanel.style.display = isMinimized ? 'flex' : 'none';
        minimizeBtn.textContent = isMinimized ? (window.I18n?.t('common.minimize') ?? 'Minimize') : (window.I18n?.t('common.expand') ?? 'Expand');
        
        if (!isMinimized) {
          visualContainer.style.flex = '1';
          visualContainer.style.margin = '0 auto';
          visualContainer.style.maxWidth = '600px';
        } else {
          visualContainer.style.flex = '2';
          visualContainer.style.margin = '';
          visualContainer.style.maxWidth = '';
        }
      });
    }

    this._startPerimeterTimer(container);
  },

  async _pollPerimeter(container) {
    const svg = container.querySelector('#perimeterSvg');
    if (!svg) return;
    let connections = [];
    try {
      const res = await window.api.invoke('network:connections');
      connections = Array.isArray(res) ? res : [];
    } catch (_) { return; }
    this._lastConnections = connections;
    this._recordPerimeterActivity(connections);
    this._updateProcessFilterOptions(container, connections);
    this._renderPerimeter(container, connections);
    this._renderConnectionsTable(container, connections);
  },

  _classifyRisk(c, key) {
    const remoteAddress = this._field(c, 'remoteAddress', 'RemoteAddress');
    if (c.classification === 'MALICIOUS') return 'MALICIOUS';
    if (this._trustedIps.includes(remoteAddress)) return 'SAFE';
    if (c.classification === 'SAFE') return 'SAFE';
    return 'UNKNOWN';
  },

  _riskColor(risk) {
    return risk === 'SAFE' ? 'var(--ok)' : risk === 'MALICIOUS' ? 'var(--danger)' : 'var(--warn)';
  },

  _matchesFilters(c, risk) {
    const t = (key, vars) => window.I18n?.t(key, vars) ?? key;
    if (!this._riskFilter[risk]) return false;
    if (this._directionFilter !== 'all') {
      const localPort = this._field(c, 'localPort', 'LocalPort');
      const remotePort = this._field(c, 'remotePort', 'RemotePort');
      if (this._getDirection(c, localPort, remotePort) !== this._directionFilter) return false;
    }
    if (this._processFilter !== 'all') {
      if ((this._field(c, 'processName') || '(unknown process)') !== this._processFilter) return false;
    }
    if (!this._searchQuery) return true;
    const haystack = [
      this._field(c, 'processName'), this._field(c, 'remoteAddress', 'RemoteAddress'),
      this._field(c, 'hostname'), this._field(c, 'serviceName')
    ].join(' ').toLowerCase();
    return haystack.includes(this._searchQuery);
  },

  _updateProcessFilterOptions(container, connections) {
    const select = container.querySelector('#processFilterSelect');
    if (!select) return;
    const t = (key, vars) => window.I18n?.t(key, vars) ?? key;
    const names = [...new Set(connections.map((c) => this._field(c, 'processName') || t('common.unknown')))].sort();
    const previousValue = select.value;
    select.innerHTML = `<option value="all">${escapeHtml(t('common.all'))}</option>` + names.map((n) => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join('');
    if (previousValue && (previousValue === 'all' || names.includes(previousValue))) {
      select.value = previousValue;
    } else {
      select.value = 'all';
      this._processFilter = 'all';
    }
  },

  _renderPerimeter(container, connections) {
    const t = (key, vars) => window.I18n?.t(key, vars) ?? key;
    const svg = container.querySelector('#perimeterSvg');
    const summary = container.querySelector('#perimeterSummary');
    if (!svg) return;

    const cx = 300, cy = 210;
    const boundaryR = 158;
    const endpointGroups = this._orderPerimeterEndpoints(this._aggregatePerimeterEndpoints(connections, true));
    const cap = Number.isFinite(this._maxVisualNodes) ? this._maxVisualNodes : endpointGroups.length;
    const allItems = this._layoutPerimeterGroups(endpointGroups.slice(0, cap), cx, cy);
    const hiddenCount = Math.max(0, endpointGroups.length - allItems.length);

    for (const item of allItems) item.activity = this._perimeterActivity.get(item.key) || null;
    const newKeys = new Set(allItems.map((i) => i.key));
    const prevKeys = new Set(this._perimeterNodes.keys());
    const enteringKeys = new Set([...newKeys].filter((k) => !prevKeys.has(k)));

    if (this._selectedKey && !newKeys.has(this._selectedKey)) {
      this._selectedKey = null;
      this._renderDetailPanel(container, null);
    }

    const nodeMap = new Map(allItems.map((i) => [i.key, i]));
    this._perimeterNodes = nodeMap;

    let chromeG = svg.querySelector('#perimStaticChrome');
    let foregroundG = svg.querySelector('#perimForegroundChrome');
    let nodesG = svg.querySelector('#perimNodesLayer');
    if (!chromeG || !foregroundG || !nodesG) {
      svg.innerHTML = '<g id="perimStaticChrome"></g><g id="perimNodesLayer"></g><g id="perimForegroundChrome"></g>';
      chromeG = svg.querySelector('#perimStaticChrome');
      nodesG = svg.querySelector('#perimNodesLayer');
      foregroundG = svg.querySelector('#perimForegroundChrome');
      this._perimeterNodeEls = new Map();
    }

    const socketsShown = allItems.reduce((sum, item) => sum + item.count, 0);
    const blocklistMatchCount = allItems.filter((item) => item.risk === 'MALICIOUS').length;
    const hubCount = String(t('firewall.perimeterHubCount', { endpoints: allItems.length, sockets: socketsShown }));
    const hubLines = hubCount.split(/\s*[·•]\s*/);
    const endpointLine = hubLines[0] || `${allItems.length}`;
    const socketLine = hubLines[1] || `${socketsShown}`;
    const chromeHtml = `
      <circle class="perim-risk-band perim-risk-band-safe" cx="${cx}" cy="${cy}" r="114"/>
      <circle class="perim-risk-band perim-risk-band-unknown" cx="${cx}" cy="${cy}" r="149"/>
      <g class="perim-hub">
        <circle cx="${cx}" cy="${cy}" r="34"/>
        <circle class="perim-hub-core" cx="${cx}" cy="${cy}" r="27"/>
        <text x="${cx}" y="${cy - 6}" text-anchor="middle" dominant-baseline="middle">${escapeHtml(t('firewall.thisPC'))}</text>
        <text class="perim-hub-count" x="${cx}" y="${cy + 8}" text-anchor="middle" dominant-baseline="middle"><tspan x="${cx}" dy="0">${escapeHtml(endpointLine)}</tspan><tspan x="${cx}" dy="9">${escapeHtml(socketLine)}</tspan></text>
      </g>`;
    chromeG.innerHTML = chromeHtml;

    for (const item of allItems) {
      const existing = this._perimeterNodeEls.get(item.key);

      if (existing) {
        this._updatePerimeterNodeEl(existing, item, cx, cy);
        item.particleEls = existing.particleEls;
        continue;
      }

      const entering = enteringKeys.has(item.key);
      const el = this._createPerimeterNodeEl(item, cx, cy, entering, container, svg);
      nodesG.appendChild(el.g);
      this._perimeterNodeEls.set(item.key, el);
      item.particleEls = el.particleEls;
    }

    for (const [key, el] of this._perimeterNodeEls) {
      if (!nodeMap.has(key)) {
        this._perimeterNodeEls.delete(key);
        if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
          el.g.remove();
        } else {
          el.g.classList.add('leaving');
          el.g.addEventListener('animationend', () => el.g.remove(), { once: true });
        }
      }
    }

    foregroundG.innerHTML = `
      <circle class="perim-boundary-glow" cx="${cx}" cy="${cy}" r="${boundaryR}"/>
      <circle class="perim-boundary" cx="${cx}" cy="${cy}" r="${boundaryR}"/>
      <circle class="perim-risk-outline perim-risk-outline-safe" cx="${cx}" cy="${cy}" r="114"/>
      <circle class="perim-risk-outline perim-risk-outline-unknown" cx="${cx}" cy="${cy}" r="149"/>
      <circle class="perim-risk-outline perim-risk-outline-malicious ${blocklistMatchCount ? 'has-blocked' : ''}" cx="${cx}" cy="${cy}" r="184"/>
      <g class="perim-ring-label perim-ring-label-safe" data-ring="safe" tabindex="0" aria-label="${escapeHtml(`${t('firewall.perimeterBandSafe')}. ${this._riskTooltip('SAFE')}`)}"><title>${escapeHtml(this._riskTooltip('SAFE'))}</title><rect x="18" y="18" width="128" height="16" rx="8"/><text x="28" y="29" text-anchor="start">${escapeHtml(t('firewall.perimeterBandSafe'))}</text></g>
      <g class="perim-ring-label perim-ring-label-unknown" data-ring="unknown" tabindex="0" aria-label="${escapeHtml(`${t('firewall.perimeterBandUnknown')}. ${this._riskTooltip('UNKNOWN')}`)}"><title>${escapeHtml(this._riskTooltip('UNKNOWN'))}</title><rect x="18" y="40" width="148" height="16" rx="8"/><text x="28" y="51" text-anchor="start">${escapeHtml(t('firewall.perimeterBandUnknown'))}</text></g>
      <g class="perim-ring-label perim-ring-label-malicious" data-ring="malicious" tabindex="0" aria-label="${escapeHtml(`${t('firewall.perimeterBandMalicious')}. ${this._riskTooltip('MALICIOUS')}`)}"><title>${escapeHtml(this._riskTooltip('MALICIOUS'))}</title><rect x="18" y="62" width="148" height="16" rx="8"/><text x="28" y="73" text-anchor="start">${escapeHtml(t('firewall.perimeterBandMalicious'))}</text></g>`;

    // Let users identify a ring without making the decorative boundaries
    // interfere with node hit targets. Keyboard focus mirrors pointer hover.
    foregroundG.querySelectorAll('.perim-ring-label').forEach((label) => {
      const ring = label.dataset.ring;
      const setHighlight = (active) => svg.classList.toggle(`perim-label-focus-${ring}`, active);
      label.addEventListener('mouseenter', () => setHighlight(true));
      label.addEventListener('mouseleave', () => setHighlight(false));
      label.addEventListener('focus', () => setHighlight(true));
      label.addEventListener('blur', () => setHighlight(false));
    });

    if (this._selectedKey && nodeMap.has(this._selectedKey)) {
      this._renderDetailPanel(container, nodeMap.get(this._selectedKey));
    }

    if (summary) {
      const unknownCount = allItems.filter((i) => i.risk === 'UNKNOWN').length;
      const totalConnections = connections.length;
      let countText = t('firewall.perimeterEndpointSummary', {
        total: totalConnections,
        endpoints: endpointGroups.length,
        shown: allItems.length
      });
      if (hiddenCount > 0) {
        countText += t('firewall.perimeterSummaryHidden', { hidden: hiddenCount });
      }
      summary.textContent = `${countText} · ${blocklistMatchCount} ${t('firewall.perimeterBandMalicious')} · ${unknownCount} ${t('common.unverified')}`;
    }
  },

  _createPerimeterNodeEl(item, cx, cy, entering, container, svg) {
    const t = (key, vars) => window.I18n?.t(key, vars) ?? key;
    const color = this._riskColor(item.risk);
    const label = `${t('firewall.perimeterNodeAria', {
      process: item.processName,
      address: item.remoteAddress,
      count: item.count,
      risk: this._riskLabel(item.risk)
    })}. ${this._riskTooltip(item.risk)}`;
    const selected = this._selectedKey === item.key ? 'selected' : '';

    const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    g.setAttribute('class', `perim-node direction-${item.direction} ${item.blocked ? 'is-blocked' : ''} ${entering ? 'entering' : ''} ${selected}`.trim());
    g.setAttribute('data-key', item.key);
    g.style.transform = `translate(${item.x}px, ${item.y}px)`;
    g.style.pointerEvents = 'all';
    g.setAttribute('role', 'button');
    g.setAttribute('tabindex', '0');
    g.setAttribute('aria-label', label);

    const edgeStartR = item.blocked ? 158 : 34;
    const startX = cx + Math.cos(item.angle) * edgeStartR - item.x;
    const startY = cy + Math.sin(item.angle) * edgeStartR - item.y;
    g.innerHTML = `
      <title>${escapeHtml(label)}</title>
      <line class="perim-line" x1="${startX}" y1="${startY}" x2="0" y2="0" stroke="${color}" stroke-width="${item.edgeWidth}"/>
      <circle class="perim-particle perim-particle-a" data-key="${escapeHtml(item.key)}" cx="${startX}" cy="${startY}" r="2.2" fill="${color}"/>
      <circle class="perim-particle perim-particle-b" data-key="${escapeHtml(item.key)}" cx="0" cy="0" r="2.2" fill="${color}"/>
      <circle class="perim-blocked-ring" cx="0" cy="0" r="${item.nodeRadius + 3}" stroke="${color}"/>
      <g class="perim-node-core">
        <circle class="perim-hit" r="${Math.max(13, item.nodeRadius + 5)}" cx="0" cy="0"/>
        <circle class="perim-dot" cx="0" cy="0" r="${item.nodeRadius}" fill="${color}"/>
        <text class="perim-node-count" x="0" y="0" dominant-baseline="middle">${item.count}</text>
      </g>`;

    const handleNodeClick = () => {
      this._selectedKey = item.key;
      svg.querySelectorAll('.perim-node').forEach((n) => n.classList.remove('selected'));
      g.classList.add('selected');
      if (g.parentNode) g.parentNode.appendChild(g);
      this._renderDetailPanel(container, this._perimeterNodes.get(item.key));
    };
    g.addEventListener('click', handleNodeClick);

    // Keyboard accessibility: Enter/Space to activate
    g.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        handleNodeClick();
      }
    });

    return {
      g,
      dotEl: g.querySelector('.perim-dot'),
      lineEl: g.querySelector('.perim-line'),
      blockedRingEl: g.querySelector('.perim-blocked-ring'),
      countEl: g.querySelector('.perim-node-count'),
      particleEls: Array.from(g.querySelectorAll('.perim-particle'))
    };
  },

  _updatePerimeterNodeEl(existing, item, cx, cy) {
    const color = this._riskColor(item.risk);
    const { g, dotEl, lineEl, blockedRingEl, countEl, particleEls } = existing;

    g.classList.toggle('selected', this._selectedKey === item.key);
    g.classList.toggle('is-blocked', item.blocked);
    ['inbound', 'outbound', 'mixed'].forEach((direction) => {
      g.classList.toggle(`direction-${direction}`, item.direction === direction);
    });
    g.style.transform = `translate(${item.x}px, ${item.y}px)`;

    if (dotEl) {
      dotEl.setAttribute('fill', color);
      dotEl.setAttribute('r', item.nodeRadius);
    }

    if (blockedRingEl) {
      blockedRingEl.setAttribute('r', item.nodeRadius + 3);
      blockedRingEl.setAttribute('stroke', color);
    }
    const edgeStartR = item.blocked ? 158 : 34;
    const startX = cx + Math.cos(item.angle) * edgeStartR - item.x;
    const startY = cy + Math.sin(item.angle) * edgeStartR - item.y;
    if (lineEl) {
      lineEl.setAttribute('x1', startX);
      lineEl.setAttribute('y1', startY);
      lineEl.setAttribute('stroke', color);
      lineEl.setAttribute('stroke-width', item.edgeWidth);
    }
    for (const particleEl of particleEls || []) {
      particleEl.setAttribute('fill', color);
    }
    if (countEl) countEl.textContent = item.count;

    const titleEl = g.querySelector('title');
    const label = `${this.t('firewall.perimeterNodeAria', {
      process: item.processName,
      address: item.remoteAddress,
      count: item.count,
      risk: this._riskLabel(item.risk)
    })}. ${this._riskTooltip(item.risk)}`;
    if (titleEl && titleEl.textContent !== label) titleEl.textContent = label;
    g.setAttribute('aria-label', label);
  },

  _startParticleLoop(container) {
    if (this._particleRaf) cancelAnimationFrame(this._particleRaf);
    if (this._particleObserver) {
      this._particleObserver.disconnect();
      this._particleObserver = null;
    }
    const svg = container.querySelector('#perimeterSvg');
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const cx = 300, cy = 210;
    const speed = 0.00045;
    const FRAME_INTERVAL_MS = 50;
    let lastFrameTime = 0;
    this._particleVisible = true;

    const loop = (t) => {
      if (!document.body.contains(container) || this._hidden || (typeof document !== 'undefined' && document.hidden)) {
        this._particleRaf = null;
        return;
      }
      if (this._particleVisible && !document.hidden && (t - lastFrameTime) >= FRAME_INTERVAL_MS) {
        lastFrameTime = t;
        for (const [key, item] of this._perimeterNodes) {
          if (item.blocked || !item.particleEls?.length) continue;
          const hubR = 34;
          const phase = (key.length * 37) % 1000;
          const frac = ((t * speed) + phase / 1000) % 1;
          const startX = cx + Math.cos(item.angle) * hubR;
          const startY = cy + Math.sin(item.angle) * hubR;
          const travels = item.direction === 'mixed'
            ? [frac, 1 - ((frac + 0.42) % 1)]
            : [item.direction === 'inbound' ? 1 - frac : frac];
          item.particleEls.forEach((particle, index) => {
            if (index >= travels.length) return;
            const travel = travels[index];
            particle.setAttribute('cx', startX + (item.x - startX) * travel - item.x);
            particle.setAttribute('cy', startY + (item.y - startY) * travel - item.y);
          });
        }
      }
      this._particleRaf = requestAnimationFrame(loop);
    };
    this._particleRaf = requestAnimationFrame(loop);

    if (this._hidden || (typeof document !== 'undefined' && document.hidden)) return;
    if (svg && 'IntersectionObserver' in window) {
      this._particleObserver = new IntersectionObserver((entries) => {
        for (const entry of entries) this._particleVisible = entry.isIntersecting;
      }, { threshold: 0 });
      this._particleObserver.observe(svg);
    }
  },

  _renderDetailPanel(container, item) {
    const t = (key, vars) => window.I18n?.t(key, vars) ?? key;
    const panel = container.querySelector('#connectionDetailPanel');
    const contentDiv = container.querySelector('#connectionDetailContent');
    if (!panel) return;
    if (!item) {
      if (contentDiv) {
        contentDiv.innerHTML = `
          <div class="card compact" style="display:flex; flex-direction:column; gap:8px;">
            <div style="font-size:0.78rem; color:var(--text-dim); display:flex; flex-direction:column; gap:6px;">
              <div>${escapeHtml(t('firewall.perimeterDesc1'))}</div>
              <div style="margin-top:6px;">${t('firewall.perimeterDesc2', { unverified: `<span class="glossary-term" title="${escapeHtml(this._riskTooltip('UNKNOWN'))}">${escapeHtml(t('common.unverified'))}</span>` })}</div>
              <div><span class="glossary-term" title="${escapeHtml(this._glossary('inbound'))}">${escapeHtml(t('firewall.inbound'))}</span> / <span class="glossary-term" title="${escapeHtml(this._glossary('outbound'))}">${escapeHtml(t('firewall.outbound'))}</span> ${escapeHtml(t('firewall.perimeterDesc3'))}</div>
              <div><span class="glossary-term" title="${escapeHtml(this._glossary('established'))}">${escapeHtml(t('firewall.established'))}</span>, <span class="glossary-term" title="${escapeHtml(this._glossary('listen'))}">${escapeHtml(t('firewall.listen'))}</span>, <span class="glossary-term" title="${escapeHtml(this._glossary('time_wait'))}">${escapeHtml(t('firewall.time_wait'))}</span> ${escapeHtml(t('firewall.perimeterDesc4'))}</div>
            </div>
          </div>`;
      }
      return;
    }
    const members = item.members?.length ? item.members : [item.c].filter(Boolean);
    const c = members[0] || item.c;
    const remoteAddress = item.remoteAddress || this._field(c, 'remoteAddress', 'RemoteAddress');
    const pid = item.pid || this._field(c, 'pid', 'OwningProcess');
    const processName = item.processName || this._field(c, 'processName') || t('network.unknownProcess');
    const hostname = item.hostname || this._field(c, 'hostname');
    const risk = item.risk;
    const riskLabel = this._riskLabel(risk);
    const color = this._riskColor(risk);
    const isTrusted = this._trustedIps.includes(remoteAddress);
    const activity = item.activity || this._perimeterActivity.get(item.key);
    const activeFor = activity?.activeSince ? this._formatObservedDuration(Date.now() - activity.activeSince) : t('common.unknown');
    const sparklinePath = this._activitySparkline(activity?.samples || []);
    const directionLabel = item.direction === 'mixed'
      ? t('firewall.perimeterDirectionMixed')
      : item.direction === 'inbound' ? t('firewall.detailDirectionIn') : t('firewall.detailDirectionOut');
    const services = [...(item.services || [])];
    const states = [...(item.states || [])];

    const memberRows = members.map((member, index) => {
      const memberRemotePort = this._field(member, 'remotePort', 'RemotePort');
      const memberLocalAddress = this._field(member, 'localAddress', 'LocalAddress');
      const memberLocalPort = this._field(member, 'localPort', 'LocalPort');
      const memberState = this._getConnState(member);
      const memberService = this._field(member, 'serviceName');
      const memberDirection = this._getDirection(member, memberLocalPort, memberRemotePort);
      const bandwidthEligible = this._isIPv4(memberLocalAddress) && this._isIPv4(remoteAddress) && memberState === 'ESTABLISHED';
      return `<div class="perim-member-row" data-member-index="${index}">
        <div class="perim-member-main">
          <span>${escapeHtml(memberLocalAddress)}:${escapeHtml(memberLocalPort)}</span>
          <span class="perim-member-arrow">${memberDirection === 'inbound' ? '&#8592;' : '&#8594;'}</span>
          <span>${escapeHtml(remoteAddress)}:${escapeHtml(memberRemotePort)}</span>
        </div>
        <div class="perim-member-meta">
          <span>${escapeHtml(memberService || t('common.unknown'))}</span>
          <span>${escapeHtml(memberState)}</span>
        </div>
        <div class="perim-member-actions">
          ${bandwidthEligible ? `<button class="btn btn-sm" data-member-bandwidth="${index}">${escapeHtml(t('firewall.measureBandwidth'))}</button>` : ''}
          <button class="btn btn-sm" data-member-block="${index}">${escapeHtml(t('firewall.blockConnection'))}</button>
        </div>
        <div class="perim-member-result" data-member-result="${index}"></div>
      </div>`;
    }).join('');

    if (contentDiv) {
      contentDiv.innerHTML = `
      <div class="card compact perim-detail-card">
        <div class="perim-detail-heading">
          <span style="font-weight:600;">${escapeHtml(processName)}</span>
          <span class="glossary-term perim-risk-badge" title="${escapeHtml(this._riskTooltip(risk))}" style="--perim-risk:${color};">${escapeHtml(riskLabel)}</span>
        </div>
        <div class="perim-endpoint-address">${escapeHtml(remoteAddress)}${hostname ? ` <span>${escapeHtml(hostname)}</span>` : ''}</div>
        <div class="perim-kpi-grid">
          <div><strong>${item.count}</strong><span>${escapeHtml(t('firewall.perimeterSockets'))}</span></div>
          <div><strong>${escapeHtml(activeFor)}</strong><span>${escapeHtml(t('firewall.perimeterObservedFor'))}</span></div>
          <div><strong>${escapeHtml(directionLabel)}</strong><span>${escapeHtml(t('firewall.direction'))}</span></div>
        </div>
        <div class="perim-activity-chart">
          <div><span>${escapeHtml(t('firewall.perimeterRecentActivity'))}</span><span>${escapeHtml(t('firewall.perimeterPollWindow'))}</span></div>
          <svg viewBox="0 0 220 42" preserveAspectRatio="none" role="img" aria-label="${escapeHtml(t('firewall.perimeterActivityAria'))}">
            <path class="perim-sparkline-fill" d="${sparklinePath ? `${sparklinePath} L 220 42 L 0 42 Z` : ''}"></path>
            <path class="perim-sparkline-line" d="${sparklinePath}"></path>
          </svg>
        </div>
        <div class="perim-detail-meta">
          <div>${escapeHtml(t('firewall.detailPid', { pid: pid || t('common.unknown') }))}</div>
          ${services.length ? `<div>${escapeHtml(t('firewall.perimeterServices', { services: services.join(', ') }))}</div>` : ''}
          ${states.length ? `<div>${escapeHtml(t('firewall.perimeterStates', { states: states.join(', ') }))}</div>` : ''}
        </div>
        <div id="detailWhoisResult" style="font-size:0.78rem; color:var(--text-dim);"></div>
        <div id="detailProcessResult" style="font-size:0.78rem; color:var(--text-dim);"></div>
        <div class="perim-group-actions">
          <button class="btn btn-sm" data-action="block-ip">${escapeHtml(t('firewall.blockIp'))}</button>
          <button class="btn btn-sm" data-action="block-app" ${pid ? '' : 'disabled'}>${escapeHtml(t('firewall.blockApp'))}</button>
          <button class="btn btn-sm" data-action="trust">${escapeHtml(isTrusted ? t('firewall.untrust') : t('firewall.trust'))}</button>
          <button class="btn btn-sm" data-action="whois" title="${escapeHtml(this._glossary('whois'))}">${escapeHtml(t('firewall.whois'))}</button>
          <button class="btn btn-sm" data-action="process" ${pid ? '' : 'disabled'}>${escapeHtml(t('firewall.viewProcess'))}</button>
        </div>
        <div class="perim-members-heading">${escapeHtml(t('firewall.perimeterMemberConnections', { count: members.length }))}</div>
        <div class="perim-members-list">${memberRows}</div>
      </div>
      `;

      contentDiv.querySelector('[data-action="block-ip"]').addEventListener('click', () => this._blockIp(container, remoteAddress));
      contentDiv.querySelector('[data-action="block-app"]').addEventListener('click', () => this._blockApp(container, pid, processName));
      contentDiv.querySelector('[data-action="trust"]').addEventListener('click', () => this._toggleTrust(container, remoteAddress, isTrusted));
      contentDiv.querySelector('[data-action="whois"]').addEventListener('click', () => this._runWhois(container, remoteAddress));
      contentDiv.querySelector('[data-action="process"]').addEventListener('click', () => this._showProcessDetails(container, pid));
      contentDiv.querySelectorAll('[data-member-block]').forEach((btn) => {
        const member = members[Number(btn.dataset.memberBlock)];
        btn.addEventListener('click', () => this._blockConnection(container, member));
      });
      contentDiv.querySelectorAll('[data-member-bandwidth]').forEach((btn) => {
        const index = Number(btn.dataset.memberBandwidth);
        const member = members[index];
        const target = contentDiv.querySelector(`[data-member-result="${index}"]`);
        btn.addEventListener('click', () => this._measureBandwidth(container, btn, {
          localAddress: this._field(member, 'localAddress', 'LocalAddress'),
          localPort: this._field(member, 'localPort', 'LocalPort'),
          remoteAddress,
          remotePort: this._field(member, 'remotePort', 'RemotePort')
        }, target));
      });
    }
  },

  _renderConnectionsTable(container, connections) {
    const t = (key, vars) => window.I18n?.t(key, vars) ?? key;
    const tableEl = container.querySelector('#connTableContainer');
    const countEl = container.querySelector('#connTableCount');
    if (!tableEl) return;

    const withMeta = connections
      .map((c) => {
        const key = this._connKey(c);
        const risk = this._classifyRisk(c, key);
        return { c, key, risk };
      })
      .filter((item) => this._matchesFilters(item.c, item.risk));

    if (countEl) countEl.textContent = `${withMeta.length} of ${connections.length}`;

    if (!withMeta.length) {
      tableEl.innerHTML = `<div class="empty-state">${escapeHtml(t('firewall.noConnectionsMatch'))}</div>`;
      return;
    }

    tableEl.innerHTML = withMeta.slice(0, 400).map((item) => {
      const c = item.c;
      const color = this._riskColor(item.risk);
      const remoteAddress = this._field(c, 'remoteAddress', 'RemoteAddress');
      const remotePort = this._field(c, 'remotePort', 'RemotePort');
      const processName = this._field(c, 'processName') || '(unknown process)';
      const localPort = this._field(c, 'localPort', 'LocalPort');
      const direction = this._getDirection(c, localPort, remotePort);
      const state = this._getConnState(c);
      return `<div class="log-row" data-conn-key="${escapeHtml(item.key)}" style="display:flex; align-items:center; gap:10px; cursor:pointer; content-visibility:auto; contain-intrinsic-size: 0 30px;">
        <span class="log-tag" title="${escapeHtml(this._riskTooltip(item.risk))}" style="background:${color}22; color:${color};">${escapeHtml(this._riskLabel(item.risk))}</span>
        <span class="log-tag info">${direction === 'inbound' ? 'IN' : 'OUT'}</span>
        <span class="log-path" style="flex:1;">${escapeHtml(processName)} — ${escapeHtml(remoteAddress)}:${escapeHtml(remotePort)}</span>
        <span style="font-size:0.72rem; color:var(--text-dim);">${escapeHtml(state)}</span>
      </div>`;
    }).join('');

    tableEl.querySelectorAll('[data-conn-key]').forEach((row) => {
      row.addEventListener('click', () => {
        const key = row.getAttribute('data-conn-key');
        const groupKey = this._perimeterConnToGroup.get(key) || this._endpointGroupKey((withMeta.find((m) => m.key === key) || {}).c || {});
        const node = this._perimeterNodes.get(groupKey);
        if (node) {
          this._selectedKey = groupKey;
          const svg = container.querySelector('#perimeterSvg');
          if (svg) {
            svg.querySelectorAll('.perim-node').forEach((n) => n.classList.remove('selected'));
            const match = svg.querySelector(`[data-key="${CSS.escape(groupKey)}"]`);
            if (match) match.classList.add('selected');
          }
          this._renderDetailPanel(container, node);
        } else {
          const found = withMeta.find((m) => m.key === key);
          if (found) {
            const fallbackGroup = this._aggregatePerimeterEndpoints([found.c], false)[0];
            if (fallbackGroup) {
              fallbackGroup.activity = this._perimeterActivity.get(fallbackGroup.key) || null;
              this._renderDetailPanel(container, fallbackGroup);
            }
          }
        }
      });
    });
  },

  async _blockConnection(container, c) {
    const t = (key, vars) => window.I18n?.t(key, vars) ?? key;
    const remoteAddress = this._field(c, 'remoteAddress', 'RemoteAddress');
    const remotePort = this._field(c, 'remotePort', 'RemotePort');
    if (!window.confirm(t('firewall.confirmBlockConn', { ip: remoteAddress, port: remotePort }))) return;
    try {
      await window.api.invoke('firewall:createRule', {
        name: `Block ${remoteAddress}:${remotePort} (Out)`, direction: 'Outbound', action: 'Block',
        protocol: 'TCP', remoteAddress, remotePort
      });
      await window.api.invoke('firewall:createRule', {
        name: `Block ${remoteAddress}:${remotePort} (In)`, direction: 'Inbound', action: 'Block',
        protocol: 'TCP', remoteAddress, remotePort
      });
      alert(t('firewall.ruleCreated'));
      this._initRuleList(container);
      this._refreshSummary(container);
    } catch (e) { alert(this._friendlyError(e, t('firewall.failedCreateRule'))); }
  },

  async _blockIp(container, ip) {
    const t = (key, vars) => window.I18n?.t(key, vars) ?? key;
    if (!window.confirm(t('firewall.confirmBlockIp', { ip }))) return;
    try {
      await window.api.invoke('firewall:createRule', { name: `Block IP ${ip} (Out)`, direction: 'Outbound', action: 'Block', remoteAddress: ip });
      await window.api.invoke('firewall:createRule', { name: `Block IP ${ip} (In)`, direction: 'Inbound', action: 'Block', remoteAddress: ip });
      alert(t('firewall.ipBlocked'));
      this._initRuleList(container);
      this._refreshSummary(container);
    } catch (e) { alert(this._friendlyError(e, t('firewall.failedBlockIp'))); }
  },

  _findProcessPath(proc) {
    if (!proc) return null;
    const candidates = [
      'path', 'execPath', 'exe', 'exePath', 'filePath', 'fullPath', 'processPath', 'image', 'imagePath',
      'ExecutablePath', 'FilePath', 'FullPath', 'ProcessPath', 'ImagePath', 'Path'
    ];
    for (const key of candidates) {
      if (proc[key]) return proc[key];
    }
    return null;
  },

  async _blockApp(container, pid, processName) {
    const t = (key, vars) => window.I18n?.t(key, vars) ?? key;
    try {
      const processes = await window.api.invoke('process:list');
      const proc = (processes || []).find((p) => String(p.pid ?? p.Pid ?? p.PID) === String(pid));
      const programPath = this._findProcessPath(proc);
      if (!programPath) { alert(t('firewall.noProcessPath')); return; }
      await this._openAppRulePreview(container, {
        program: programPath,
        action: 'Block',
        direction: 'Both',
        processName
      }, t);
    } catch (e) { alert(this._friendlyError(e, t('firewall.failedBlockApp'))); }
  },

  async _toggleTrust(container, ip, currentlyTrusted) {
    const t = (key, vars) => window.I18n?.t(key, vars) ?? key;
    try {
      this._trustedIps = currentlyTrusted
        ? await window.api.invoke('firewall:untrustConnection', ip)
        : await window.api.invoke('firewall:trustConnection', ip);
      if (this._selectedKey) this._renderDetailPanel(container, this._perimeterNodes.get(this._selectedKey));
    } catch (e) { alert(this._friendlyError(e, t('firewall.failedTrust'))); }
  },

  async _measureBandwidth(container, btn, spec, resultTarget = null) {
    const t = (key, vars) => window.I18n?.t(key, vars) ?? key;
    const target = resultTarget || container.querySelector('#detailBandwidthResult');
    const originalLabel = btn.textContent;
    btn.disabled = true;
    btn.textContent = t('firewall.measuringBandwidth');
    if (target) target.textContent = t('firewall.measuringBandwidth');
    try {
      const result = await window.api.invoke('network:measureBandwidth', spec);
      if (target) {
        target.innerHTML = `${t('firewall.bandwidthResult', { out: result.outboundKBps.toFixed(1), in: result.inboundKBps.toFixed(1) })}`;
      }
    } catch (e) {
      if (target) target.textContent = this._friendlyError(e, t('firewall.bandwidthFailed'));
    } finally {
      btn.disabled = false;
      btn.textContent = originalLabel;
    }
  },

  async _runWhois(container, ip) {
    const t = (key, vars) => window.I18n?.t(key, vars) ?? key;
    const target = container.querySelector('#detailWhoisResult');
    if (target) target.textContent = t('firewall.whoisLookingUp');
    try {
      const info = await window.api.invoke('network:whois', ip);
      if (!target) return;
      if (!info || !info.found) { target.textContent = t('firewall.whoisNoData'); return; }
      target.innerHTML = `${t('firewall.whoisResult', { org: escapeHtml(info.org || info.isp || t('common.unknownOrg')), city: escapeHtml(info.city || ''), cityCountry: info.city && info.country ? ', ' : '', country: escapeHtml(info.country || '') })}`;
    } catch (e) {
      if (target) target.textContent = this._friendlyError(e, t('firewall.whoisFailed'));
    }
  },

  async _showProcessDetails(container, pid) {
    const t = (key, vars) => window.I18n?.t(key, vars) ?? key;
    const target = container.querySelector('#detailProcessResult');
    if (target) target.textContent = t('firewall.processLoading');
    try {
      const processes = await window.api.invoke('process:list');
      const proc = (processes || []).find((p) => String(p.pid ?? p.Pid ?? p.PID) === String(pid));
      if (!target) return;
      if (!proc) { target.textContent = t('firewall.processNotFound'); return; }
      const path = this._findProcessPath(proc);
      const mem = proc.memory;
      const pathHtml = path
        ? `${t('firewall.processPath', { path: escapeHtml(path) })}`
        : t('firewall.processPathUnavailable');
      target.innerHTML = `${pathHtml}${mem !== undefined ? ` ${t('firewall.processMemory', { mem: escapeHtml(mem.toFixed ? mem.toFixed(1) : String(mem)) })}` : ''}`;
    } catch (e) {
      if (target) target.textContent = this._friendlyError(e, t('firewall.failedProcessDetails'));
    }
  },

  _wireImportExport(container) {
    const t = (key, vars) => window.I18n?.t(key, vars) ?? key;
    const exportBtn = container.querySelector('#exportFirewallRulesBtn');
    const importBtn = container.querySelector('#importFirewallRulesBtn');
    if (exportBtn) {
      exportBtn.addEventListener('click', async () => {
        exportBtn.disabled = true;
        try {
          const res = await window.api.invoke('firewall:exportRules');
          if (!res || res.canceled) return;
          alert(t('firewall.exportSuccess', { count: res.count, path: res.path }));
        } catch (e) {
          alert(this._friendlyError(e, t('common.failed')));
        } finally {
          exportBtn.disabled = false;
        }
      });
    }
    if (importBtn) {
      importBtn.addEventListener('click', async () => {
        const choice = window.prompt(t('firewall.importPrompt'), 'skip');
        if (choice === null) return;
        const onConflict = ['skip', 'overwrite', 'rename'].includes(String(choice).trim().toLowerCase())
          ? String(choice).trim().toLowerCase()
          : 'skip';
        importBtn.disabled = true;
        try {
          const res = await window.api.invoke('firewall:importRules', { onConflict });
          if (!res || res.canceled) return;
          const errNote = res.errors && res.errors.length
            ? t('firewall.importErrors', { errors: res.errors.slice(0, 5).join('\n- ') })
            : '';
          const { created, skipped, overwritten, renamed } = res;
          alert(t('firewall.importSuccess', { created, skipped, overwritten, renamed }) + errNote);
          await this._initRuleList(container);
          this._refreshSummary(container);
        } catch (e) {
          alert(this._friendlyError(e, t('common.failed')));
        } finally {
          importBtn.disabled = false;
        }
      });
    }
  },

  _wireRuleBulkBar(container, t) {
    const selectAll = container.querySelector('#ruleSelectAll');
    const bulkToggle = container.querySelector('#ruleBulkToggle');
    const bulkDelete = container.querySelector('#ruleBulkDelete');
    const bulkClear = container.querySelector('#ruleBulkClear');

    if (selectAll) {
      selectAll.addEventListener('change', () => {
        const managed = (this._ruleCache || []).filter((r) => r.managedByApp);
        if (selectAll.checked) managed.forEach((r) => this._selectedRules.add(r.name));
        else this._selectedRules.clear();
        this._updateRuleSelectionUi(container, t);
      });
    }

    if (bulkToggle) {
      bulkToggle.addEventListener('click', async () => {
        const names = [...this._selectedRules];
        if (!names.length) return;
        const allEnabled = names.every((n) => {
          const rule = (this._ruleCache || []).find((r) => r.name === n);
          return rule ? rule.enabled : false;
        });
        try {
          const res = await window.api.invoke('firewall:setRulesEnabled', { names, enabled: !allEnabled });
          this._selectedRules.clear();
          await this._initRuleList(container);
          this._refreshSummary(container);
          if (res && res.failed && res.failed.length) {
            alert(t('firewall.bulkTogglePartial', { updated: res.updated ? res.updated.length : 0, failed: res.failed.length }));
          }
        } catch (e) { alert(this._friendlyError(e, t('firewall.failedToggleRule'))); }
      });
    }

    if (bulkDelete) {
      bulkDelete.addEventListener('click', async () => {
        const names = [...this._selectedRules];
        if (!names.length) return;
        if (!window.confirm(t('firewall.confirmDeleteRules', { count: names.length }))) return;
        try {
          const res = await window.api.invoke('firewall:deleteRules', names);
          this._selectedRules.clear();
          await this._initRuleList(container);
          this._refreshSummary(container);
          if (res && res.failed && res.failed.length) {
            alert(t('firewall.bulkDeletePartial', { deleted: res.deleted ? res.deleted.length : 0, failed: res.failed.length }));
          }
        } catch (e) { alert(this._friendlyError(e, t('firewall.failedDeleteRule'))); }
      });
    }

    if (bulkClear) {
      bulkClear.addEventListener('click', () => {
        this._selectedRules.clear();
        this._updateRuleSelectionUi(container, t);
      });
    }
  },

  _updateRuleSelectionUi(container, t) {
    const selectAll = container.querySelector('#ruleSelectAll');
    const countEl = container.querySelector('#ruleSelectedCount');
    const bulkToggle = container.querySelector('#ruleBulkToggle');
    const bulkDelete = container.querySelector('#ruleBulkDelete');
    const bulkClear = container.querySelector('#ruleBulkClear');
    const count = this._selectedRules.size;
    if (countEl) countEl.textContent = count ? t('firewall.selectedCount', { count }) : '';
    const managedVisible = (this._ruleCache || []).filter((r) => r.managedByApp);
    const visibleSelected = managedVisible.filter((r) => this._selectedRules.has(r.name)).length;
    if (selectAll) {
      selectAll.checked = managedVisible.length > 0 && visibleSelected === managedVisible.length;
      selectAll.indeterminate = visibleSelected > 0 && visibleSelected < managedVisible.length;
    }
    if (bulkToggle) {
      bulkToggle.disabled = count === 0;
      if (count) {
        const allEnabled = [...this._selectedRules].every((n) => {
          const rule = (this._ruleCache || []).find((r) => r.name === n);
          return rule ? rule.enabled : false;
        });
        bulkToggle.textContent = allEnabled ? t('firewall.ruleDisable') : t('firewall.ruleEnable');
      } else {
        bulkToggle.textContent = t('firewall.ruleDisable');
      }
    }
    if (bulkDelete) bulkDelete.disabled = count === 0;
    if (bulkClear) bulkClear.disabled = count === 0;
  },

  _applyRuleFilters(container) {
    const q = (this._ruleQuery || '').trim().toLowerCase();
    const action = this._ruleActionFilter || 'all';
    const direction = this._ruleDirectionFilter || 'all';
    const list = Array.isArray(this._ruleCache) ? this._ruleCache : [];
    const filtered = list.filter((r) => {
      const matchesSearch = !q || (r.name || '').toLowerCase().includes(q) || (r.program || '').toLowerCase().includes(q) || (r.remoteAddress || '').toLowerCase().includes(q);
      const matchesAction = action === 'all' || r.action === action;
      const matchesDirection = direction === 'all' || r.direction === direction;
      return matchesSearch && matchesAction && matchesDirection;
    });
    this._renderRuleList(container, filtered);
  },

  _unbindRuleFilterListeners() {
    const els = this._ruleFilterEls;
    const handlers = this._ruleFilterHandlers;
    if (els && handlers) {
      if (els.searchInput && handlers.onSearch) els.searchInput.removeEventListener('input', handlers.onSearch);
      if (els.actionSelect && handlers.onAction) els.actionSelect.removeEventListener('change', handlers.onAction);
      if (els.directionSelect && handlers.onDirection) els.directionSelect.removeEventListener('change', handlers.onDirection);
    }
    this._ruleFilterEls = null;
    this._ruleFilterHandlers = null;
  },

  _bindRuleFilterListeners(container) {
    const searchInput = container.querySelector('#ruleSearchInput');
    const actionSelect = container.querySelector('#ruleActionFilter');
    const directionSelect = container.querySelector('#ruleDirectionFilter');
    if (this._ruleFilterEls
      && this._ruleFilterEls.searchInput === searchInput
      && this._ruleFilterEls.actionSelect === actionSelect
      && this._ruleFilterEls.directionSelect === directionSelect) {
      return;
    }
    this._unbindRuleFilterListeners();
    const handlers = {
      onSearch: () => {
        this._ruleQuery = searchInput ? searchInput.value : '';
        this._applyRuleFilters(container);
      },
      onAction: () => {
        this._ruleActionFilter = actionSelect ? actionSelect.value : 'all';
        this._applyRuleFilters(container);
      },
      onDirection: () => {
        this._ruleDirectionFilter = directionSelect ? directionSelect.value : 'all';
        this._applyRuleFilters(container);
      }
    };
    if (searchInput) searchInput.addEventListener('input', handlers.onSearch);
    if (actionSelect) actionSelect.addEventListener('change', handlers.onAction);
    if (directionSelect) directionSelect.addEventListener('change', handlers.onDirection);
    this._ruleFilterEls = { searchInput, actionSelect, directionSelect };
    this._ruleFilterHandlers = handlers;
  },

  async _initRuleList(container) {
    const t = (key, vars) => window.I18n?.t(key, vars) ?? key;
    const listEl = container.querySelector('#ruleListContainer');
    if (!listEl) return;

    this._bindRuleFilterListeners(container);

    try {
      this._ruleCache = (await window.api.invoke('firewall:listRules')) || [];
      const known = new Set(this._ruleCache.map((r) => r.name));
      for (const name of [...this._selectedRules]) {
        if (!known.has(name)) this._selectedRules.delete(name);
      }
      this._applyRuleFilters(container);
    } catch (e) {
      listEl.innerHTML = `<div class="empty-state">${escapeHtml(t('firewall.error', { error: this._friendlyError(e) }))}</div>`;
    }
  },

  _renderRuleList(container, rules) {
    const t = (key, vars) => window.I18n?.t(key, vars) ?? key;
    const listEl = container.querySelector('#ruleListContainer');
    if (!listEl) return;
    if (!rules.length) {
      listEl.innerHTML = `<div class="empty-state">${escapeHtml(t('firewall.noMatchingRules'))}</div>`;
      return;
    }
    listEl.innerHTML = rules.slice(0, 300).map((r) => {
      const actionColor = r.action === 'Allow' ? 'var(--ok)' : 'var(--danger)';
      const dirLabel = r.direction === 'Inbound' ? 'IN' : 'OUT';
      return `<div class="log-row" style="display:flex; align-items:center; gap:10px; content-visibility:auto; contain-intrinsic-size: 0 30px; ${r.enabled ? '' : 'opacity:0.5;'}">
        ${r.managedByApp ? `<input type="checkbox" data-rule-select="${escapeHtml(r.name)}" ${this._selectedRules.has(r.name) ? 'checked' : ''} style="flex-shrink:0;" />` : ''}
        <span class="log-tag" style="background:${actionColor}22; color:${actionColor};">${escapeHtml(r.action || '')}</span>
        <span class="log-tag info">${dirLabel}</span>
        <span class="log-path" style="flex:1;">${escapeHtml(r.name || '')}${r.program ? ` — ${escapeHtml(r.program)}` : ''}${r.remoteAddress ? ` — ${escapeHtml(r.remoteAddress)}` : ''}</span>
        ${r.managedByApp ? `
          <button class="btn btn-sm" data-rule-toggle="${escapeHtml(r.name)}" data-enabled="${r.enabled}">${escapeHtml(r.enabled ? t('firewall.ruleDisable') : t('firewall.ruleEnable'))}</button>
          <button class="btn btn-sm" style="color:var(--accent-danger);" data-rule-delete="${escapeHtml(r.name)}">${escapeHtml(t('firewall.ruleDelete'))}</button>
        ` : ''}
      </div>`;
    }).join('');

    listEl.querySelectorAll('[data-rule-select]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const name = cb.getAttribute('data-rule-select');
        if (cb.checked) this._selectedRules.add(name);
        else this._selectedRules.delete(name);
        this._updateRuleSelectionUi(container, t);
      });
    });
    this._updateRuleSelectionUi(container, t);

    listEl.querySelectorAll('[data-rule-toggle]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const name = btn.getAttribute('data-rule-toggle');
        const enabled = btn.getAttribute('data-enabled') === 'true';
        try {
          await window.api.invoke('firewall:setRuleEnabled', { name, enabled: !enabled });
          this._initRuleList(container);
          this._refreshSummary(container);
        } catch (e) { alert(this._friendlyError(e, t('firewall.failedToggleRule'))); }
      });
    });
    listEl.querySelectorAll('[data-rule-delete]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const name = btn.getAttribute('data-rule-delete');
        if (!window.confirm(t('firewall.confirmDeleteRule', { name }))) return;
        try {
          await window.api.invoke('firewall:deleteRule', name);
          this._initRuleList(container);
          this._refreshSummary(container);
        } catch (e) { alert(this._friendlyError(e, t('firewall.failedDeleteRule'))); }
      });
    });
  },

  _stopTimers() {
    if (this._summaryTimer) clearInterval(this._summaryTimer);
    if (this._perimeterTimer) clearInterval(this._perimeterTimer);
    if (this._particleRaf) cancelAnimationFrame(this._particleRaf);
    this._summaryTimer = null;
    this._perimeterTimer = null;
    this._particleRaf = null;
  },

  _startSummaryTimer(container, t) {
    if (this._summaryTimer) clearInterval(this._summaryTimer);
    if (this._hidden || (typeof document !== 'undefined' && document.hidden)) return;
    this._summaryTimer = setInterval(() => {
      if (!document.body.contains(container) || this._hidden) {
        if (this._summaryTimer) clearInterval(this._summaryTimer);
        this._summaryTimer = null;
        return;
      }
      this._refreshSummary(container, t);
    }, this.REFRESH_INTERVAL_MS);
  },

  _startPerimeterTimer(container) {
    if (this._perimeterTimer) clearInterval(this._perimeterTimer);
    if (this._hidden || (typeof document !== 'undefined' && document.hidden)) return;
    this._perimeterTimer = setInterval(() => {
      if (!document.body.contains(container) || this._hidden) {
        if (this._perimeterTimer) clearInterval(this._perimeterTimer);
        this._perimeterTimer = null;
        if (this._particleRaf) { cancelAnimationFrame(this._particleRaf); this._particleRaf = null; }
        return;
      }
      if (this._perimeterPolling) return;
      this._perimeterPolling = true;
      this._pollPerimeter(container).finally(() => {
        this._perimeterPolling = false;
      });
    }, 6000);
  },

  _handleVisibilityChange(hidden) {
    if (hidden) {
      this._hidden = true;
      this._stopTimers();
      return;
    }
    this._hidden = false;
    if (this._activeContainer && document.body.contains(this._activeContainer)) {
      const t = (key, vars) => window.I18n?.t(key, vars) ?? key;
      this._startSummaryTimer(this._activeContainer, t);
      if (this._activeContainer.querySelector('#perimeterSvg')) {
        this._startPerimeterTimer(this._activeContainer);
        this._startParticleLoop(this._activeContainer);
      }
    }
  },

  _bindVisibility() {
    if (this._visHandler && typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', this._visHandler);
    }
    if (this._visUnsub) {
      try { this._visUnsub(); } catch (_) {}
      this._visUnsub = null;
    }
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      this._visHandler = () => this._handleVisibilityChange(Boolean(document.hidden));
      document.addEventListener('visibilitychange', this._visHandler);
    }
    if (window.Api && typeof window.Api.onWindowVisibilityChanged === 'function') {
      this._visUnsub = window.Api.onWindowVisibilityChanged((payload) => this._handleVisibilityChange(Boolean(payload?.hidden)));
    }
  },

  destroy() {
    this._stopTimers();
    this._unbindRuleFilterListeners();
    if (this._visHandler && typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', this._visHandler);
    }
    this._visHandler = null;
    if (this._visUnsub) {
      try { this._visUnsub(); } catch (_) {}
      this._visUnsub = null;
    }
    this._activeContainer = null;
    this._hidden = false;
    if (this._particleObserver) this._particleObserver.disconnect();
    this._particleObserver = null;
    this._perimeterPolling = false;
    this._perimeterNodes = new Map();
    this._perimeterNodeEls = new Map();
    this._perimeterActivity = new Map();
    this._perimeterConnToGroup = new Map();
    this._selectedKey = null;
    this._lastConnections = [];
    this._selectedRules = new Set();
    this._hygieneStatus = null;
    this._hygieneNotice = '';
    this._appRulePreview = null;
    this._appRuleNotice = null;
    this._lastCreatedRollback = null;
  }
};
