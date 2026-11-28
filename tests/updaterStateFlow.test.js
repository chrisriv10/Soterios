'use strict';

const { it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

function loadUpdater(checkForUpdates) {
  const listeners = new Map();
  const warnings = [];
  const autoUpdater = {
    on(event, listener) {
      const group = listeners.get(event) || [];
      group.push(listener);
      listeners.set(event, group);
    },
    emit(event, ...args) {
      for (const listener of listeners.get(event) || []) listener(...args);
    },
    checkForUpdates,
  };
  const module = { exports: {} };
  const sandbox = {
    module,
    exports: module.exports,
    require(name) {
      if (name === 'electron') return { app: { isPackaged: true } };
      if (name === 'electron-updater') return { autoUpdater };
      if (name === '../utils/logger') return { warn(message, details) { warnings.push({ message, details }); } };
      throw new Error(`Unexpected require: ${name}`);
    },
    Promise,
    Object,
    Set,
    setTimeout,
    clearTimeout,
  };
  vm.runInNewContext(read('src/main/updater.js'), sandbox, {
    filename: path.join(__dirname, '..', 'src', 'main', 'updater.js'),
  });
  return { updater: module.exports, autoUpdater, warnings };
}

it('maps updater event failures to a localized missing-metadata message', async () => {
  let autoUpdater;
  const failure = Object.assign(new Error('latest.yml missing at https://example.invalid/latest.yml'), {
    code: 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND',
    headers: { authorization: 'Bearer secret-value' },
  });
  const loaded = loadUpdater(() => {
    autoUpdater.emit('checking-for-update');
    autoUpdater.emit('error', failure);
    return Promise.resolve();
  });
  autoUpdater = loaded.autoUpdater;
  loaded.updater.initAutoUpdater();

  const status = await loaded.updater.checkForUpdates();
  assert.equal(status.status, 'error');
  assert.equal(status.message, '');
  assert.equal(status.messageKey, 'settings.updates.errorMetadata');
  assert.equal(status.error, 'metadata');
  assert.equal(JSON.stringify(loaded.warnings).includes('secret-value'), false);
  assert.equal(JSON.stringify(loaded.warnings).includes('https://'), false);

  const settings = read('src/ui/js/pages/settings.js');
  const start = settings.indexOf('function translateUpdateStatus(status) {');
  const end = settings.indexOf('\n}\n\nwindow.Pages', start) + 2;
  const translateStatus = vm.runInNewContext(`(${settings.slice(start, end)})`, {
    window: { I18n: { t: (key) => key === 'settings.updates.errorMetadata' ? 'Update information is missing.' : key } },
  });
  assert.equal(translateStatus(status), 'Update information is missing.');
});

it('maps rejected update checks to a localized network message without exposing the exception', async () => {
  const failure = Object.assign(new Error('getaddrinfo ENOTFOUND updates.invalid C:\\Users\\Alice\\AppData\\auth-token'), {
    code: 'ENOTFOUND',
  });
  const loaded = loadUpdater(() => Promise.reject(failure));
  loaded.updater.initAutoUpdater();

  const status = await loaded.updater.checkForUpdates();
  assert.equal(status.status, 'error');
  assert.equal(status.message, '');
  assert.equal(status.messageKey, 'settings.updates.errorNetwork');
  assert.equal(status.error, 'network');
  assert.equal(status.progress, null);
  assert.equal(status.version, null);
  assert.equal(JSON.stringify(loaded.warnings).includes('Alice'), false);
  assert.equal(JSON.stringify(loaded.warnings).includes('auth-token'), false);
});

it('clears stale progress and version when a new update check starts', async () => {
  const loaded = loadUpdater(() => Promise.resolve());
  loaded.updater.initAutoUpdater();
  loaded.autoUpdater.emit('update-available', { version: '1.5.0' });
  loaded.autoUpdater.emit('download-progress', { percent: 42 });
  await loaded.updater.checkForUpdates();
  const status = loaded.updater.getUpdateStatus();
  assert.equal(status.status, 'checking');
  assert.equal(status.progress, null);
  assert.equal(status.version, null);
});
