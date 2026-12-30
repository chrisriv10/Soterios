'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ExtensionBridge } = require('../src/main/extensionBridge');
const featureFlags = require('../src/core/featureFlags');
const { resolveThemeName } = require('../src/utils/themes');

function makeBridge(options = {}) {
  const replies = [];
  const alerts = [];
  const events = [];
  const bridge = new ExtensionBridge({
    db: { addAlert: (alert) => alerts.push(alert) },
    eventBus: { emit: (name, payload) => events.push({ name, payload }) },
    getTheme: options.getTheme || (() => 'dark'),
    getPrivacyMode: options.getPrivacyMode,
    openApp: options.openApp || (() => {}),
    log: () => {},
  });
  bridge.reply = (_socket, requestId, ok, payload, code, message) => {
    replies.push({ requestId, ok, payload, code, message });
  };
  return { bridge, replies, alerts, events };
}

describe('ExtensionBridge NativeEnvelopeV2 handlers', () => {
  it('reports privacyMode in HELLO and PING using featureFlags.getFlag wiring', async () => {
    const settings = { 'feature.privacyMode': true };
    const db = { getSetting: (key, fallback) => (key in settings ? settings[key] : fallback) };
    const { bridge, replies } = makeBridge({
      getPrivacyMode: () => Boolean(featureFlags.getFlag(db, 'privacyMode', false)),
    });

    await bridge.handleMessage({}, { protocol: 2, requestId: 'req_hello_1234', type: 'HELLO', payload: {} });
    await bridge.handleMessage({}, { protocol: 2, requestId: 'req_ping_12345', type: 'PING', payload: {} });

    assert.equal(replies[0].ok, true);
    assert.equal(replies[0].payload.desktopRunning, true);
    assert.equal(replies[0].payload.privacyMode, true);
    assert.ok(replies[0].payload.capabilities.includes('privacy-mode'));

    assert.equal(replies[1].ok, true);
    assert.equal(replies[1].payload.pong, true);
    assert.equal(replies[1].payload.privacyMode, true);

    settings['feature.privacyMode'] = false;
    await bridge.handleMessage({}, { protocol: 2, requestId: 'req_ping_67890', type: 'PING', payload: {} });
    assert.equal(replies[2].payload.privacyMode, false);
  });

  it('defaults privacyMode to false when getPrivacyMode is omitted', async () => {
    const { bridge, replies } = makeBridge();
    await bridge.handleMessage({}, { protocol: 2, requestId: 'req_hello_def1', type: 'HELLO', payload: {} });
    await bridge.handleMessage({}, { protocol: 2, requestId: 'req_ping_def12', type: 'PING', payload: {} });
    assert.equal(replies[0].payload.privacyMode, false);
    assert.equal(replies[1].payload.privacyMode, false);
  });

  it('handles GET_THEME, OPEN_APP, and REPORT_FINDING', async () => {
    let opened = 0;
    const { bridge, replies, alerts, events } = makeBridge({
      getTheme: () => 'sand',
      openApp: () => { opened += 1; },
    });

    await bridge.handleMessage({}, { protocol: 2, requestId: 'req_theme_1234', type: 'GET_THEME', payload: {} });
    await bridge.handleMessage({}, { protocol: 2, requestId: 'req_open_12345', type: 'OPEN_APP', payload: {} });
    await bridge.handleMessage({}, {
      protocol: 2,
      requestId: 'req_find_12345',
      type: 'REPORT_FINDING',
      payload: { category: 'phishing', severity: 'danger', domain: 'example.com' },
    });

    assert.deepEqual(replies[0].payload, { theme: 'sand' });
    assert.deepEqual(replies[1].payload, { opened: true });
    assert.equal(opened, 1);
    assert.deepEqual(replies[2].payload, { accepted: true });
    assert.equal(alerts.length, 1);
    assert.equal(events.length, 1);
    assert.equal(events[0].name, 'alert:new');
  });

  it('keeps native-host mayLaunch false for HELLO, PING, and GET_THEME', () => {
    const hostSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'native-host', 'host.js'), 'utf8');
    assert.match(hostSource, /const mayLaunch = envelope\.type === 'REPORT_FINDING' \|\| envelope\.type === 'OPEN_APP';/);
    assert.doesNotMatch(hostSource, /mayLaunch[^\n]*HELLO|mayLaunch[^\n]*PING|mayLaunch[^\n]*GET_THEME/);
  });

  it('resolves desktop GET_THEME default to dark matching main.js wiring', async () => {
    const settings = {};
    const db = { getSetting: (key, fallback) => (key in settings ? settings[key] : fallback) };
    const { bridge, replies } = makeBridge({
      getTheme: () => resolveThemeName(db.getSetting('ui.theme', 'dark')),
    });

    await bridge.handleMessage({}, { protocol: 2, requestId: 'req_theme_def1', type: 'GET_THEME', payload: {} });
    assert.deepEqual(replies[0].payload, { theme: 'dark' });

    settings['ui.theme'] = 'system';
    await bridge.handleMessage({}, { protocol: 2, requestId: 'req_theme_sys1', type: 'GET_THEME', payload: {} });
    assert.deepEqual(replies[1].payload, { theme: 'dark' });

    settings['ui.theme'] = 'black-red';
    await bridge.handleMessage({}, { protocol: 2, requestId: 'req_theme_leg1', type: 'GET_THEME', payload: {} });
    assert.deepEqual(replies[2].payload, { theme: 'crimson' });

    const mainSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');
    assert.match(mainSource, /getTheme:\s*\(\)\s*=>\s*resolveThemeName\(db\.getSetting\('ui\.theme',\s*'dark'\)\)/);
  });
});
