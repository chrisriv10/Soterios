'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const english = JSON.parse(fs.readFileSync(path.join(root, 'src/i18n/locales/en.json'), 'utf8'));
const source = fs.readFileSync(path.join(root, 'src/ui/js/pages/ai.js'), 'utf8');

function createStatusHarness(status) {
  const openedUrls = [];
  const link = {
    listeners: {},
    addEventListener(type, listener) { this.listeners[type] = listener; },
  };
  const banner = {
    className: '',
    innerHTML: '',
    style: {},
    querySelector(selector) {
      return selector === '#aiDownloadLink' && this.innerHTML.includes('id="aiDownloadLink"') ? link : null;
    },
  };
  const select = { innerHTML: '', insertAdjacentHTML() {} };
  const container = {
    querySelector(selector) {
      if (selector === '#aiStatusBanner') return banner;
      if (selector === '#aiModelSelect') return select;
      return null;
    },
  };
  const window = {
    Pages: {},
    I18n: { t: (key) => english[key] || key },
    soterios: {
      ai: { status: async () => status },
      shell: { openExternal: (url) => openedUrls.push(url) },
    },
  };
  vm.runInNewContext(source, { window, escapeHtml: (value) => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;') });
  return { page: window.Pages.ai, container, banner, select, link, openedUrls };
}

describe('AI Assistant Ollama status messages', () => {
  it('shows a concise connection message without exposing technical errors', async () => {
    const h = createStatusHarness({ ok: false, running: false, error: 'fetch failed: ECONNREFUSED 127.0.0.1:11434' });
    await h.page.refreshStatus(h.container, true);

    assert.match(h.banner.innerHTML, /<strong>Unable to connect to Ollama<\/strong>/);
    assert.match(h.banner.innerHTML, /Make sure Ollama is running, then select Refresh\./);
    assert.match(h.banner.innerHTML, /ollama\.com\/download/);
    assert.doesNotMatch(h.banner.innerHTML, /fetch failed|ECONNREFUSED|ollama pull/);

    h.link.listeners.click({ preventDefault() {} });
    assert.deepEqual(h.openedUrls, ['https://ollama.com/download']);
  });

  it('keeps model setup instructions for the running-with-no-models state', async () => {
    const h = createStatusHarness({ ok: true, running: true, models: [] });
    await h.page.refreshStatus(h.container, true);

    assert.match(h.banner.innerHTML, /Ollama is running, but no models are installed/);
    assert.match(h.banner.innerHTML, /ollama pull llama3\.2/);
    assert.doesNotMatch(h.banner.innerHTML, /aiDownloadLink|Unable to connect/);
  });
});
