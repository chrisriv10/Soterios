'use strict';

const { app } = require('electron');
const logger = require('../utils/logger');

let autoUpdater = null;
try {
  ({ autoUpdater } = require('electron-updater'));
} catch (_) {
  autoUpdater = null;
}

let initialized = false;
let activeCheck = null;
const UPDATE_CHECK_TIMEOUT_MS = 30_000;
const RELEASES_URL = 'https://github.com/chrisriv10/Soterios/releases/latest';

const state = {
  status: 'idle',
  message: '',
  progress: null,
  version: null,
  error: null
};

function setState(patch) {
  Object.assign(state, patch);
  for (const listener of setState._listeners) {
    try { listener({ ...state }); } catch (_) {}
  }
}
setState._listeners = new Set();

function onStatus(channel, handler) {
  if (!autoUpdater) return;
  autoUpdater.on(channel, handler);
}

function withTimeout(promise, timeoutMs) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error('Update check timed out');
      error.code = 'ERR_SOTERIOS_UPDATE_CHECK_TIMEOUT';
      reject(error);
    }, timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function getErrorDetails(err, phase = 'check') {
  const error = err && typeof err === 'object' ? err : { message: String(err || '') };
  const code = String(error.code || error.cause?.code || '').toUpperCase();
  const statusValue = error.statusCode || error.status || error.response?.statusCode || error.response?.status;
  const httpStatus = Number.isInteger(Number(statusValue)) ? Number(statusValue) : null;
  const rawMessage = String(error.message || err || 'Update failed').split(/[\r\n]/, 1)[0];
  const message = rawMessage
    .replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [redacted]')
    .replace(/(authorization|proxy-authorization|cookie|set-cookie)\s*[:=]\s*[^,;]+/gi, '$1: [redacted]')
    .replace(/https?:\/\/[^\s"'<>]+/gi, '[URL]')
    .replace(/\b[A-Z]:\\[^\s"'<>]+/gi, '[path]')
    .replace(/\\\\[^\\\s]+\\[^\s"'<>]+/g, '[path]')
    .replace(/\b(token|api[_ -]?key|password)\s*[:=]\s*[^\s,;]+/gi, '$1=[redacted]')
    .slice(0, 240);

  let category = 'unexpected';
  if (/ERR_SOTERIOS_UPDATE_CHECK_TIMEOUT|ETIMEDOUT|ESOCKETTIMEDOUT/.test(code) || /timed?\s*out|timeout/i.test(rawMessage)) {
    category = 'timeout';
  } else if (/ERR_UPDATER_(CHANNEL_FILE_NOT_FOUND|INVALID_UPDATE_INFO|NO_FILES_PROVIDED|NO_CHECKSUM|ASSET_NOT_FOUND|NO_PUBLISHED_VERSIONS|LATEST_VERSION_NOT_FOUND)/.test(code)
    || (httpStatus === 404 && /latest\.ya?ml|channel|update info|metadata/i.test(rawMessage))) {
    category = 'metadata';
  } else if (phase === 'download') {
    category = 'download';
  } else if (/^(?:ECONN|ENOTFOUND|EAI_AGAIN|ERR_NETWORK|ERR_INTERNET_DISCONNECTED|ERR_PROXY)/.test(code)
    || [408, 429].includes(httpStatus) || httpStatus >= 500
    || /network|connection (?:refused|reset|failed)|offline|unreachable/i.test(rawMessage)) {
    category = 'network';
  }

  return { category, code: /^[A-Z0-9_-]{1,80}$/.test(code) ? code : '', httpStatus, message };
}

function setUpdaterError(err, phase) {
  const details = getErrorDetails(err, phase);
  logger.warn('Auto-updater failed', details);
  const key = `settings.updates.error${details.category[0].toUpperCase()}${details.category.slice(1)}`;
  setState({
    status: 'error',
    message: '',
    messageKey: key,
    error: details.category,
    progress: null,
    version: null
  });
}

function initAutoUpdater({ onNotify } = {}) {
  if (initialized) return state;
  if (!autoUpdater || !app.isPackaged) {
    setState({ status: 'unsupported', message: 'Updates are available in packaged builds only.', messageKey: 'settings.updates.onlyPackaged' });
    return state;
  }
  initialized = true;

  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  onStatus('checking-for-update', () => {
    setState({ status: 'checking', message: 'Checking for updates...', messageKey: 'settings.updates.checking', error: null, progress: null, version: null });
  });
  onStatus('update-not-available', () => {
    setState({ status: 'idle', message: 'You are on the latest version.', messageKey: 'settings.updates.upToDate', error: null, progress: null, version: null });
  });
  onStatus('update-available', (info) => {
    setState({
      status: 'available',
      message: `Update ${info.version} is downloading...`,
      messageKey: 'settings.updates.downloading',
      version: info.version,
      progress: null,
      error: null
    });
    if (onNotify) onNotify('Update available', `Downloading Soterios ${info.version}...`, 'info');
  });
  onStatus('download-progress', (progress) => {
    setState({
      status: 'downloading',
      message: `Downloading update (${Math.round(progress.percent)}%)...`,
      messageKey: 'settings.updates.downloadingProgress',
      progress,
      error: null
    });
  });
  onStatus('update-downloaded', (info) => {
    setState({
      status: 'ready',
      message: `Update ${info.version} is ready to install.`,
      messageKey: 'settings.updates.ready',
      version: info.version,
      progress: null,
      error: null
    });
    if (onNotify) onNotify('Update ready', 'Restart Soterios to install the update.', 'success');
  });
  onStatus('error', (err) => {
    const phase = state.status === 'available' || state.status === 'downloading' ? 'download' : 'check';
    setUpdaterError(err, phase);
  });

  return state;
}

async function checkForUpdates() {
  if (!autoUpdater || !app.isPackaged) {
    return { ...state, status: 'unsupported', message: 'Updates are available in packaged builds only.', messageKey: 'settings.updates.onlyPackaged' };
  }
  if (activeCheck) return activeCheck;

  setState({ status: 'checking', message: 'Checking for updates...', messageKey: 'settings.updates.checking', error: null, progress: null, version: null });
  const check = (async () => {
    try {
      // electron-updater can leave its promise pending when the provider or
      // update metadata endpoint is unreachable. Do not leave the UI stuck in
      // the checking state forever in that case.
      await withTimeout(autoUpdater.checkForUpdates(), UPDATE_CHECK_TIMEOUT_MS);
    } catch (err) {
      if (state.status !== 'error') setUpdaterError(err, 'check');
    }
    return { ...state };
  })();

  const trackedCheck = check.finally(() => {
    if (activeCheck === trackedCheck) activeCheck = null;
  });
  activeCheck = trackedCheck;
  return trackedCheck;
}

function quitAndInstall() {
  if (!autoUpdater || state.status !== 'ready') {
    return { success: false, error: 'No downloaded update is ready to install.' };
  }
  autoUpdater.quitAndInstall();
  return { success: true };
}

function getUpdateStatus() {
  return { ...state };
}

function subscribe(listener) {
  setState._listeners.add(listener);
  return () => setState._listeners.delete(listener);
}

module.exports = {
  initAutoUpdater,
  checkForUpdates,
  quitAndInstall,
  getUpdateStatus,
  subscribe,
  RELEASES_URL
};
