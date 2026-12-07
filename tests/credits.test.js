'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const credits = require('../src/ui/js/data/credits');
const creditsModal = require('../src/ui/js/components/creditsModal');

const identity = (credit) => (credit.name || credit.usernames[0]).toLocaleLowerCase('en');

describe('Credits & Acknowledgments', () => {
  it('lists verified human contributors once and in alphabetical order', () => {
    const sorted = [...credits.contributors].sort((left, right) => identity(left).localeCompare(identity(right), 'en'));
    assert.deepEqual(credits.contributors.map(identity), sorted.map(identity));

    const usernames = credits.contributors.flatMap((contributor) => contributor.usernames.map((name) => name.toLowerCase()));
    assert.equal(new Set(usernames).size, usernames.length);
    assert.ok(!usernames.some((name) => /\[bot\]|dependabot|coderabbit|copilot|actions/.test(name)));
    assert.ok(!usernames.includes('chrisriv10'), 'the maintainer is listed separately');
    assert.ok(credits.contributors.some((contributor) => contributor.usernames.includes('deepakraog')));
    assert.ok(credits.contributors.some((contributor) => contributor.usernames.includes('monapdx')));
  });

  it('renders an accessible, locally populated modal without loading remote assets', () => {
    const markup = creditsModal.renderMarkup(credits, (key) => key);
    assert.match(markup, /role="dialog" aria-modal="true"/);
    assert.match(markup, /aria-labelledby="creditsModalTitle"/);
    assert.match(markup, /class="credits-modal-content"/);
    assert.doesNotMatch(markup, /<img\b|src="https?:/i);
    const styles = fs.readFileSync(path.join(__dirname, '../src/ui/css/style.css'), 'utf8');
    assert.match(styles, /\.credits-modal-content\s*\{[^}]*overflow-y:\s*auto/s);
    assert.match(styles, /@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*\.credits-launch\s*\{[^}]*transition:\s*none/);

    let cursor = markup.indexOf('credits-contributor-list');
    const sortedContributors = [...credits.contributors]
      .sort((left, right) => identity(left).localeCompare(identity(right), 'en'));
    for (const contributor of sortedContributors) {
      for (const username of contributor.usernames) {
        const url = contributor.profileUrl || `https://github.com/${username}`;
        const position = markup.indexOf(`data-credits-external="${url}"`, cursor);
        assert.ok(position >= cursor, `${username} should appear in alphabetical order`);
        cursor = position + url.length;
      }
    }
  });

  it('waits for explicit link activation, traps keyboard focus, and restores focus on close', async () => {
    class FakeElement {
      constructor(dataset = {}) { this.dataset = dataset; this.listeners = {}; this.removed = false; this.textContent = ''; }
      addEventListener(name, handler) { this.listeners[name] = handler; }
      focus() { this.document.activeElement = this; }
      remove() { this.removed = true; }
      querySelector(selector) { return this.children[selector] || null; }
      querySelectorAll(selector) { return selector.includes('credits-external') ? this.links : this.focusables; }
    }

    const closeButton = new FakeElement();
    const status = new FakeElement();
    const link = new FakeElement({ creditsExternal: credits.creator.profileUrl });
    const dialog = new FakeElement();
    dialog.focusables = [closeButton, link];
    const overlay = new FakeElement();
    overlay.links = [link];
    overlay.children = { '[role="dialog"]': dialog, '[data-credits-close]': closeButton, '[data-credits-status]': status };
    overlay.dataset = {};
    const wrapper = { firstElementChild: overlay };
    Object.defineProperty(wrapper, 'innerHTML', { set() {} });
    const trigger = new FakeElement();
    let keydown;
    const documentRef = {
      activeElement: null,
      createElement: () => wrapper,
      body: { appendChild: () => {} },
      addEventListener: (_name, handler) => { keydown = handler; },
      removeEventListener: () => { keydown = null; }
    };
    closeButton.document = documentRef;
    link.document = documentRef;
    trigger.document = documentRef;
    const opened = [];
    const modal = creditsModal.open({ document: documentRef, data: credits, t: (key) => key, trigger, openExternal: async (url) => { opened.push(url); return { success: true }; } });

    assert.deepEqual(opened, []);
    assert.equal(documentRef.activeElement, closeButton);
    let prevented = false;
    keydown({ key: 'Tab', shiftKey: true, preventDefault: () => { prevented = true; } });
    assert.equal(prevented, true);
    assert.equal(documentRef.activeElement, link);
    let linkPrevented = false;
    await link.listeners.click({ preventDefault: () => { linkPrevented = true; } });
    assert.equal(linkPrevented, true);
    assert.deepEqual(opened, [credits.creator.profileUrl]);
    let escapePrevented = false;
    keydown({ key: 'Escape', preventDefault: () => { escapePrevented = true; } });
    assert.equal(escapePrevented, true);
    assert.equal(overlay.removed, true);
    assert.equal(documentRef.activeElement, trigger);
    assert.equal(keydown, null);
  });
});
