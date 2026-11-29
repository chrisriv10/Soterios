'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const CONFIG_PATH = path.join(__dirname, '..', '.github', 'dependabot.yml');

// Minimal parser for the block-style YAML subset used by dependabot.yml:
// nested mappings, block sequences of scalars or mappings, quoted scalars, and comments.
// It parses structure, so a string that only appears in a comment does not count.
function parseYamlSubset(source) {
  const lines = source.split(/\r?\n/)
    .map((raw) => ({ indent: raw.length - raw.trimStart().length, text: raw.trim() }))
    .filter((line) => line.text && !line.text.startsWith('#'));
  let pos = 0;

  const unquote = (value) => (/^(["']).*\1$/.test(value) ? value.slice(1, -1) : value);

  function parseNode() {
    const line = lines[pos];
    return line.text === '-' || line.text.startsWith('- ')
      ? parseSeq(line.indent)
      : parseMap(line.indent);
  }

  function parseMap(indent) {
    const obj = {};
    while (pos < lines.length && lines[pos].indent === indent && !lines[pos].text.startsWith('-')) {
      const match = lines[pos].text.match(/^([^:]+):(?:\s+(.*))?$/);
      if (!match) throw new Error(`Unsupported YAML line: ${lines[pos].text}`);
      pos += 1;
      const key = match[1].trim();
      const value = match[2];
      if (value !== undefined) {
        obj[key] = unquote(value);
      } else if (pos < lines.length && (lines[pos].indent > indent
        || (lines[pos].indent === indent && lines[pos].text.startsWith('-')))) {
        obj[key] = parseNode();
      } else {
        obj[key] = null;
      }
    }
    return obj;
  }

  function parseSeq(indent) {
    const items = [];
    while (pos < lines.length && lines[pos].indent === indent
      && (lines[pos].text === '-' || lines[pos].text.startsWith('- '))) {
      const rest = lines[pos].text.slice(1).trim();
      if (/^[^"']+:(\s|$)/.test(rest)) {
        // "- key: value" opens a mapping whose remaining keys sit two columns deeper.
        lines[pos] = { indent: indent + 2, text: rest };
        items.push(parseMap(indent + 2));
      } else {
        pos += 1;
        items.push(unquote(rest));
      }
    }
    return items;
  }

  const result = parseNode();
  if (pos !== lines.length) {
    throw new Error(`Unparsed YAML starting at line: ${lines[pos].text}`);
  }
  return result;
}

function loadConfig() {
  assert.ok(fs.existsSync(CONFIG_PATH), 'Dependabot config missing: .github/dependabot.yml');
  return parseYamlSubset(fs.readFileSync(CONFIG_PATH, 'utf8'));
}

const EXPECTED = [
  { ecosystem: 'npm', directory: '/' },
  { ecosystem: 'github-actions', directory: '/' },
  { ecosystem: 'cargo', directory: '/native/process-inspector' }
];

test('dependabot config declares npm, github-actions, and cargo with weekly schedules', () => {
  const config = loadConfig();
  assert.equal(String(config.version), '2');
  assert.equal(config.updates.length, EXPECTED.length);

  for (const { ecosystem, directory } of EXPECTED) {
    const entry = config.updates.find((update) => update['package-ecosystem'] === ecosystem);
    assert.ok(entry, `missing package-ecosystem entry: ${ecosystem}`);
    assert.equal(entry.directory, directory, `${ecosystem} directory`);
    assert.equal(entry.schedule.interval, 'weekly', `${ecosystem} schedule.interval`);
  }
});

test('every dependabot update group is limited to minor and patch so major bumps need manual review', () => {
  const config = loadConfig();

  for (const { ecosystem } of EXPECTED) {
    const entry = config.updates.find((update) => update['package-ecosystem'] === ecosystem);
    const groups = entry.groups || {};
    assert.ok(Object.keys(groups).length > 0, `${ecosystem} must define at least one group`);
    for (const [name, group] of Object.entries(groups)) {
      assert.deepEqual(
        group['update-types'],
        ['minor', 'patch'],
        `${ecosystem} group "${name}" must set update-types to minor and patch`
      );
    }
  }
});
