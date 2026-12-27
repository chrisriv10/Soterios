const Api = {
  applyTheme(themeName) {
    const theme = typeof themeName === 'string' && themeName ? themeName : 'dark';
    const normalized = {
      'black-red': 'crimson',
      'black-green': 'terminal'
    }[theme] || theme;
    const allowed = ['dark', 'light', 'ocean', 'emerald', 'sunset', 'violet', 'crimson', 'terminal', 'midnight', 'bumblebee', 'monochrome', 'rose', 'aurora', 'sand', 'cyber', 'mint'];
    const finalTheme = allowed.includes(normalized) ? normalized : 'dark';
    document.documentElement.setAttribute('data-theme', finalTheme);
    document.documentElement.style.setProperty('--theme-name', finalTheme);
    if (window.AppState) window.AppState.currentTheme = finalTheme;
    try {
      if (window.localStorage) window.localStorage.setItem('soterios.theme', finalTheme);
    } catch (_) {}
  },
  async initializeTheme() {
    if (window.AppState && window.AppState.currentTheme) {
      this.applyTheme(window.AppState.currentTheme);
      return;
    }
    try {
      const theme = await window.api.invoke('db:getSetting', 'ui.theme', 'dark');
      if (theme) {
        this.applyTheme(theme);
        return;
      }
    } catch (_) {}
    try {
      const storedTheme = window.localStorage && window.localStorage.getItem('soterios.theme');
      if (storedTheme) {
        this.applyTheme(storedTheme);
        return;
      }
    } catch (_) {}
    this.applyTheme('dark');
  },
  async initializeLanguage() {
    if (!window.I18n) return;
    try {
      const saved = await window.api.invoke('db:getSetting', 'ui.language', '');
      let locale = saved;
      if (!locale) {
        const systemLocale = await window.api.invoke('i18n:getSystemLocale');
        locale = await window.api.invoke('i18n:normalizeLocale', systemLocale);
      }
      // Only persist when we're establishing a fresh default (no saved
      // preference yet) - applying an already-saved preference shouldn't
      // re-write it, and the transient failure fallback below must never
      // clobber it.
      await window.I18n.setLocale(locale || 'en', { persist: !saved });
    } catch (_) {
      try {
        await window.I18n.setLocale('en', { persist: false });
      } catch (_) {}
    }
  },
  async listTools() { return window.soterios.tools.list(); },
  async runTool(toolId, args) {
    const result = await window.soterios.tools.run(toolId, args);
    if (!result.ok) throw new Error(result.error || `Tool "${toolId}" failed`);
    return result.data;
  },
  async startTool(toolId, args, options) {
    const result = await window.soterios.tools.start(toolId, args, options);
    if (!result.ok) throw new Error(result.error || `Tool "${toolId}" could not start`);
    return result.data;
  },
  async cancelTool(runId) {
    const result = await window.soterios.tools.cancel(runId);
    if (!result.ok) throw new Error(result.error || 'Tool run could not be canceled');
    return true;
  },
  async getActiveTools() {
    const result = await window.soterios.tools.getActive();
    return result.ok ? result.data : [];
  },
  async getToolHistory(limit, toolId) {
    const result = await window.soterios.tools.getHistory(limit || 50, toolId || null);
    return result.ok ? result.data : [];
  },
  onToolRunProgress(callback) { return window.soterios.tools.onRunProgress(callback); },
  onToolRunComplete(callback) { return window.soterios.tools.onRunComplete(callback); },
  onToolProgress(toolId, callback) { return window.soterios.tools.onProgress(toolId, callback); },
  onWindowVisibilityChanged(callback) {
    if (typeof window.soterios?.app?.onVisibilityChanged !== 'function') return () => {};
    return window.soterios.app.onVisibilityChanged(callback);
  },
  async pickFolder() { return window.soterios.dialog.pickFolder(); },
  async pickFiles() { return window.soterios.dialog.pickFiles(); },
  async showItemInFolder(filePath) { return window.soterios.shell.showItemInFolder(filePath); },
  async openPath(filePath) { return window.soterios.shell.openPath(filePath); },
  async openFolder(filePath) { return window.soterios.shell.openFolder(filePath); },
  async getStoreSnapshot() { return {}; },
  async getSettings() {
    const realtimeProtection = await window.api.invoke('db:getSetting', 'feature.realtimeProtection', true);
    const autoReports = await window.api.invoke('db:getSetting', 'feature.autoReports', true);
    const autoUpdates = await window.api.invoke('db:getSetting', 'feature.autoUpdates', true);
    const vpnAutoConnect = await window.api.invoke('db:getSetting', 'feature.vpnAutoConnect', false);
    const scanHistory = await window.api.invoke('db:getSetting', 'feature.scanHistory', true);
    const externalLookups = await window.api.invoke('db:getSetting', 'feature.externalLookups', true);
    const geoLookup = await window.api.invoke('db:getSetting', 'feature.geoLookup', true);
    const networkPerimeterMap = await window.api.invoke('db:getSetting', 'feature.networkPerimeterMap', true);
    const notificationsEnabled = await window.api.invoke('db:getSetting', 'feature.notificationsEnabled', true);
    const scanNotifications = await window.api.invoke('db:getSetting', 'feature.scanNotifications', true);
    const emergencyLockdown = await window.api.invoke('db:getSetting', 'feature.emergencyLockdown', false);
    const generateToolRunReports = await window.api.invoke('db:getSetting', 'reports.generateToolRunReports', true);
    const skipDeleteConfirm = await window.api.invoke('db:getSetting', 'reports.skipDeleteConfirm', false);
    // Cached fallback only -- settings.js queries 'app:getLaunchAtStartup'
    // directly for the real OS-level state and uses this purely as a
    // fallback if that IPC call fails.
    const launchAtStartup = await window.api.invoke('db:getSetting', 'feature.launchAtStartup', false);
    const folderWatch = await window.api.invoke('db:getSetting', 'feature.folderWatch', true);
    const networkAlerts = await window.api.invoke('db:getSetting', 'feature.networkAlerts', true);
    const networkTrafficHistory = await window.api.invoke('db:getSetting', 'feature.networkTrafficHistory', true);
    const aiAssistant = await window.api.invoke('db:getSetting', 'feature.aiAssistant', true);
    const privacyMode = await window.api.invoke('db:getSetting', 'feature.privacyMode', false);
    // Plain (non-feature) preference: removable-drive auto-scan. Defaults
    // false so fresh installs never scan media without explicit opt-in.
    const autoScanRemovableDrives = await window.api.invoke('db:getSetting', 'scan.autoScanRemovableDrives', false);
    const dbTheme = await window.api.invoke('db:getSetting', 'ui.theme', 'dark');
    const savedLanguage = await window.api.invoke('db:getSetting', 'ui.language', '');
    let language = savedLanguage;
    if (!language) {
      if (window.AppState && window.AppState.currentLanguage) {
        language = window.AppState.currentLanguage;
      } else if (window.I18n && window.I18n.locale) {
        language = window.I18n.locale;
      } else {
        try {
          const systemLocale = await window.api.invoke('i18n:getSystemLocale');
          language = await window.api.invoke('i18n:normalizeLocale', systemLocale);
        } catch (_) {
          language = 'en';
        }
      }
    }
    let storedTheme = null;
    try {
      storedTheme = window.localStorage && window.localStorage.getItem('soterios.theme');
    } catch (_) {
      storedTheme = null;
    }
    const theme = (window.AppState && window.AppState.currentTheme)
      || dbTheme
      || storedTheme
      || 'dark';
    if (window.AppState) window.AppState.currentTheme = theme;
    return {
      features: {
        realtimeProtection,
        autoReports,
        autoUpdates,
        vpnAutoConnect,
        scanHistory,
        externalLookups,
        geoLookup,
        networkPerimeterMap,
        notificationsEnabled,
        scanNotifications,
        launchAtStartup,
        folderWatch,
        networkAlerts,
        networkTrafficHistory,
        aiAssistant,
        emergencyLockdown,
        privacyMode,
        generateToolRunReports,
        skipDeleteConfirm,
        autoScanRemovableDrives: autoScanRemovableDrives === true
      },      ui: { theme, language }
    };
  },
  async updateSettings(patch) {
    if (patch.features) {
      const f = patch.features;
      if (Object.prototype.hasOwnProperty.call(f, 'realtimeProtection')) {
        const enable = !!f.realtimeProtection;
        const result = await window.api.invoke('rtp:toggle', enable);
        await window.api.invoke('db:setSetting', 'feature.realtimeProtection', !!result);
      }
      if (Object.prototype.hasOwnProperty.call(f, 'autoReports')) await window.api.invoke('db:setSetting', 'feature.autoReports', !!f.autoReports);
      if (Object.prototype.hasOwnProperty.call(f, 'autoUpdates')) await window.api.invoke('db:setSetting', 'feature.autoUpdates', !!f.autoUpdates);
      if (Object.prototype.hasOwnProperty.call(f, 'vpnAutoConnect')) await window.api.invoke('db:setSetting', 'feature.vpnAutoConnect', !!f.vpnAutoConnect);
      if (Object.prototype.hasOwnProperty.call(f, 'scanHistory')) await window.api.invoke('db:setSetting', 'feature.scanHistory', !!f.scanHistory);
      if (Object.prototype.hasOwnProperty.call(f, 'externalLookups')) await window.api.invoke('db:setSetting', 'feature.externalLookups', !!f.externalLookups);
      if (Object.prototype.hasOwnProperty.call(f, 'geoLookup')) await window.api.invoke('db:setSetting', 'feature.geoLookup', !!f.geoLookup);
      if (Object.prototype.hasOwnProperty.call(f, 'networkPerimeterMap')) await window.api.invoke('db:setSetting', 'feature.networkPerimeterMap', !!f.networkPerimeterMap);
      if (Object.prototype.hasOwnProperty.call(f, 'notificationsEnabled')) await window.api.invoke('db:setSetting', 'feature.notificationsEnabled', !!f.notificationsEnabled);
      if (Object.prototype.hasOwnProperty.call(f, 'scanNotifications')) await window.api.invoke('db:setSetting', 'feature.scanNotifications', !!f.scanNotifications);
      if (Object.prototype.hasOwnProperty.call(f, 'launchAtStartup')) await window.api.invoke('db:setSetting', 'feature.launchAtStartup', !!f.launchAtStartup);
      if (Object.prototype.hasOwnProperty.call(f, 'folderWatch')) {
        const enable = !!f.folderWatch;
        const result = await window.api.invoke('folderwatch:toggle', enable);
        await window.api.invoke('db:setSetting', 'feature.folderWatch', !!(result && result.running));
      }
      if (Object.prototype.hasOwnProperty.call(f, 'networkAlerts')) {
        const enable = !!f.networkAlerts;
        const result = await window.api.invoke('network-alerts:toggle', enable);
        await window.api.invoke('db:setSetting', 'feature.networkAlerts', !!(result && result.running));
      }
      if (Object.prototype.hasOwnProperty.call(f, 'networkTrafficHistory')) {
        const enable = !!f.networkTrafficHistory;
        const result = await window.api.invoke('network-traffic-history:toggle', enable);
        await window.api.invoke('db:setSetting', 'feature.networkTrafficHistory', !!(result && result.running));
      }
      if (Object.prototype.hasOwnProperty.call(f, 'aiAssistant')) {
        await window.api.invoke('db:setSetting', 'feature.aiAssistant', !!f.aiAssistant);
      }
      if (Object.prototype.hasOwnProperty.call(f, 'emergencyLockdown')) {
        await window.api.invoke('db:setSetting', 'feature.emergencyLockdown', !!f.emergencyLockdown);
      }
      if (Object.prototype.hasOwnProperty.call(f, 'privacyMode')) {
        await window.api.invoke('db:setSetting', 'feature.privacyMode', !!f.privacyMode);
      }
      if (Object.prototype.hasOwnProperty.call(f, 'generateToolRunReports')) {
        await window.api.invoke('db:setSetting', 'reports.generateToolRunReports', !!f.generateToolRunReports);
      }
      if (Object.prototype.hasOwnProperty.call(f, 'skipDeleteConfirm')) {
        await window.api.invoke('db:setSetting', 'reports.skipDeleteConfirm', !!f.skipDeleteConfirm);
      }
      if (Object.prototype.hasOwnProperty.call(f, 'autoScanRemovableDrives')) {
        await window.api.invoke('db:setSetting', 'scan.autoScanRemovableDrives', !!f.autoScanRemovableDrives);
      }
    }
    if (patch.ui) {
      const u = patch.ui;
      if (Object.prototype.hasOwnProperty.call(u, 'theme')) {
        await window.api.invoke('db:setSetting', 'ui.theme', u.theme || 'dark');
        try {
          if (window.localStorage) window.localStorage.setItem('soterios.theme', u.theme || 'dark');
        } catch (_) {}
      }
      if (Object.prototype.hasOwnProperty.call(u, 'language') && window.I18n) {
        await window.I18n.setLocale(u.language || 'en');
      }
    }
  },
  async getHistory(kind, limit) { try { return await window.api.invoke('db:getScanHistory', limit || 10); } catch (e) { return []; } },
  async getQuarantine() { try { return await window.api.invoke('quarantine:list', 'quarantined'); } catch (e) { return []; } },
  async getAppInfo() { return window.soterios.app.info(); }
};

window.Api = Api;
