const logger = require('../utils/logger');
const { execFile } = require('child_process');
const net = require('node:net');
const path = require('node:path');
const util = require('util');
const execFilePromise = util.promisify(execFile);

// Prefix used for every rule this app creates. Destructive/mutating actions
// (delete, enable/disable) are restricted to rules carrying this prefix so a
// stray click can never touch a built-in Windows rule.
const APP_RULE_PREFIX = 'Soterios - ';
const UNSAFE_PROGRAM_CHARS_RE = /[\0\r\n"'*?[\]()|^${};&<>`]/;
const WINDOWS_DRIVE_PATH_RE = /^[A-Za-z]:[\\/]/;

function validateExecutablePath(program) {
  if (typeof program !== 'string') {
    throw new Error('An executable path is required.');
  }
  const trimmed = program.trim();
  if (!trimmed) {
    throw new Error('An executable path is required.');
  }
  if (UNSAFE_PROGRAM_CHARS_RE.test(trimmed)) {
    throw new Error('Executable path cannot contain wildcards, quotes, regex syntax, or shell characters.');
  }
  if (!WINDOWS_DRIVE_PATH_RE.test(trimmed)) {
    throw new Error('Executable path must be an absolute local Windows path ending in .exe.');
  }
  const rawSegments = trimmed.split(/[\\/]+/);
  if (rawSegments.some((seg) => seg === '.' || seg === '..')) {
    throw new Error('Executable path cannot contain relative traversal segments.');
  }
  const normalized = path.win32.normalize(trimmed);
  if (normalized.endsWith('\\') || !/\.exe$/i.test(normalized)) {
    throw new Error('Rule target must be a single .exe file with no arguments.');
  }
  return normalized;
}

function isSystemExecutablePath(exePath) {
  if (!exePath || typeof exePath !== 'string') return false;
  const { isWindowsSystemPath } = require('../scripts/safeScripts/disableSafetyGuidance');
  if (isWindowsSystemPath(exePath)) return true;
  const lower = exePath.trim().toLowerCase().replace(/\//g, '\\');
  return (
    lower.startsWith('c:\\programdata\\microsoft\\windows defender\\platform\\') ||
    lower.startsWith('c:\\program files\\windows defender\\') ||
    lower.startsWith('c:\\program files (x86)\\windows defender\\') ||
    lower.startsWith('c:\\windows\\servicing\\') ||
    lower.startsWith('c:\\windows\\winsxs\\') ||
    lower === 'c:\\windows\\explorer.exe'
  );
}

function sanitizeRuleLabel(value, fallbackExe) {
  let label = String(value || '').trim();
  if (!label) label = path.win32.basename(fallbackExe);
  label = label.replace(/^Soterios\s*-\s*/i, '').replace(/\s*\((?:In|Out)\)\s*$/i, '').trim();
  label = label.replace(/[\r\n\0]+/g, ' ').slice(0, 120).trim();
  return label || path.win32.basename(fallbackExe);
}

function psEscape(value) {
  // Escape for embedding inside a single-quoted PowerShell string.
  return String(value).replace(/'/g, "''");
}

function isValidIp(ip) {
  // Standard parser, not syntactic regexes: rejects octet overflow such as
  // 999.999.999.999 and malformed IPv6 that shape-based checks accept.
  return typeof ip === 'string' && net.isIP(ip.trim()) !== 0;
}

// PowerShell/Windows errors are long, technical, and often include a stack
// trace with line/column info that means nothing to an end user. This maps
// the common cases to a short, actionable sentence and falls back to a
// generic message for anything unrecognized (the raw error is still logged
// to the console for debugging).
function friendlyFirewallError(e, fallback) {
  const raw = (e && e.message) || String(e);
  logger.error('Firewall operation failed', { error: raw });
  if (/access is denied/i.test(raw)) return new Error('Access denied. Try running the app as Administrator.');
  if (/requires elevation/i.test(raw)) return new Error('This action requires administrator privileges.');
  if (/cannot find.*rule|no rules? (were)? ?found|no matching rules/i.test(raw)) return new Error('That rule could not be found — it may have already been removed.');
  if (/already exists/i.test(raw)) return new Error('A rule with that name already exists.');
  if (/timed out/i.test(raw)) return new Error('The operation timed out. Please try again.');
  if (/cannot find path|does not exist/i.test(raw)) return new Error('That file or path could not be found.');
  return new Error(fallback || 'Something went wrong updating the firewall. Please try again.');
}

class FirewallManager {
  constructor() {
    // The Windows firewall CIM provider is prone to timing out when several
    // queries hit it at once (dashboard, AI context, and firewall page).
    this._powerShellQueue = Promise.resolve();
  }

  async runPowerShell(command) {
    const run = () => execFilePromise('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command], {
      timeout: 30000,
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024
    }).then(({ stdout }) => stdout);
    const pending = this._powerShellQueue.then(run, run);
    this._powerShellQueue = pending.catch(() => {});
    return pending;
  }

  async getStatus() {
    try {
      const stdout = await this.runPowerShell('Get-NetFirewallProfile -ErrorAction Stop | Select-Object Name, Enabled | ConvertTo-Json');
      return JSON.parse(stdout);
    } catch (e) {
      logger.error('Failed to get firewall status', e);
      throw friendlyFirewallError(e, 'Could not read firewall status.');
    }
  }

  async getRules() {
    try {
      const command = [
        '$rules = Get-NetFirewallRule -PolicyStore ActiveStore | Select-Object DisplayName, Direction, Action, Enabled, Profile;',
        '$total = $rules.Count;',
        '$inbound = ($rules | Where-Object Direction -eq "Inbound").Count;',
        '$outbound = ($rules | Where-Object Direction -eq "Outbound").Count;',
        '$enabled = ($rules | Where-Object Enabled -eq "True").Count;',
        '$disabled = $total - $enabled;',
        '$allow = ($rules | Where-Object Action -eq "Allow").Count;',
        '$block = ($rules | Where-Object Action -eq "Block").Count;',
        '$profDomain = ($rules | Where-Object Profile -eq "Domain").Count;',
        '$profPrivate = ($rules | Where-Object Profile -eq "Private").Count;',
        '$profPublic = ($rules | Where-Object Profile -eq "Public").Count;',
        'Write-Output "$total|$inbound|$outbound|$enabled|$disabled|$allow|$block|$profDomain|$profPrivate|$profPublic"'
      ].join(' ');
      const stdout = await this.runPowerShell(command);
      const parts = stdout.trim().split('|');
      return {
        total: parseInt(parts[0], 10) || 0,
        inbound: parseInt(parts[1], 10) || 0,
        outbound: parseInt(parts[2], 10) || 0,
        enabled: parseInt(parts[3], 10) || 0,
        disabled: parseInt(parts[4], 10) || 0,
        allow: parseInt(parts[5], 10) || 0,
        block: parseInt(parts[6], 10) || 0,
        profiles: {
          domain: parseInt(parts[7], 10) || 0,
          private: parseInt(parts[8], 10) || 0,
          public: parseInt(parts[9], 10) || 0
        }
      };
    } catch (e) {
      logger.error('Failed to get firewall rules', e);
      return {
        total: 0,
        inbound: 0,
        outbound: 0,
        enabled: 0,
        disabled: 0,
        allow: 0,
        block: 0,
        profiles: {
          domain: 0,
          private: 0,
          public: 0
        }
      };
    }
  }

  async _fetchRulesRaw() {
    const command = [
      '$rules = Get-NetFirewallRule -PolicyStore ActiveStore;',
      // Filter enumeration can be access-denied for a standard user even
      // though basic rule enumeration is allowed. Preserve the basic list.
      '$appFilters = @{}; try { Get-NetFirewallApplicationFilter -PolicyStore ActiveStore -ErrorAction Stop | ForEach-Object { $appFilters[$_.InstanceID] = $_ } } catch {};',
      '$portFilters = @{}; try { Get-NetFirewallPortFilter -PolicyStore ActiveStore -ErrorAction Stop | ForEach-Object { $portFilters[$_.InstanceID] = $_ } } catch {};',
      '$addrFilters = @{}; try { Get-NetFirewallAddressFilter -PolicyStore ActiveStore -ErrorAction Stop | ForEach-Object { $addrFilters[$_.InstanceID] = $_ } } catch {};',
      '$out = foreach ($r in $rules) {',
      '  $app = $appFilters[$r.InstanceID]; $port = $portFilters[$r.InstanceID]; $addr = $addrFilters[$r.InstanceID];',
      '  [PSCustomObject]@{',
      '    Name = $r.DisplayName; Direction = $r.Direction.ToString(); Action = $r.Action.ToString();',
      '    Enabled = $r.Enabled.ToString(); Profile = $r.Profile.ToString();',
      '    Program = if ($app) { $app.Program } else { $null };',
      '    Protocol = if ($port) { $port.Protocol } else { $null };',
      '    LocalPort = if ($port) { $port.LocalPort -join "," } else { $null };',
      '    RemotePort = if ($port) { $port.RemotePort -join "," } else { $null };',
      '    RemoteAddress = if ($addr) { $addr.RemoteAddress -join "," } else { $null };',
      '  }',
      '}',
      '$out | ConvertTo-Json -Compress'
    ].join(' ');
    const stdout = await this.runPowerShell(command);
    let rules = JSON.parse(stdout || '[]');
    if (!Array.isArray(rules)) rules = [rules];
    return rules.map((r) => ({
      name: r.Name,
      direction: r.Direction,
      action: r.Action,
      enabled: r.Enabled === 'True',
      profile: r.Profile,
      program: r.Program || null,
      protocol: r.Protocol || null,
      localPort: r.LocalPort || null,
      remotePort: r.RemotePort || null,
      remoteAddress: r.RemoteAddress || null,
      managedByApp: typeof r.Name === 'string' && r.Name.startsWith(APP_RULE_PREFIX)
    }));
  }

  async listRules() {
    try {
      return await this._fetchRulesRaw();
    } catch (e) {
      logger.error('Failed to list firewall rules', e);
      return [];
    }
  }

  // Generic rule creator. Only include the params you have — anything
  // omitted is left unrestricted by Windows Firewall's defaults.
  async createRule(spec) {
    const { name, direction, action, protocol, remoteAddress, remotePort, localPort, program } = spec || {};
    if (!name || !direction || !action) throw new Error('name, direction, and action are required.');
    if (remoteAddress && !isValidIp(remoteAddress)) throw new Error('Invalid remote address.');

    const fullName = name.startsWith(APP_RULE_PREFIX) ? name : `${APP_RULE_PREFIX}${name}`;
    const parts = [
      `-DisplayName '${psEscape(fullName)}'`,
      `-Direction ${direction === 'Inbound' ? 'Inbound' : 'Outbound'}`,
      `-Action ${action === 'Allow' ? 'Allow' : 'Block'}`
    ];
    if (protocol != null && protocol !== '') {
      // Reuse the import-path allowlist (TCP/UDP/ICMPv4/ICMPv6/Any): anything
      // else is rejected before PowerShell execution, and the validated
      // value stays single-quoted as defense in depth. 'Any' normalizes to
      // undefined (flag omitted), matching import behavior.
      const normalized = this._normalizeProtocol(protocol);
      if (normalized !== undefined) parts.push(`-Protocol '${normalized}'`);
    }
    if (remoteAddress) parts.push(`-RemoteAddress '${psEscape(remoteAddress)}'`);
    if (remotePort != null && remotePort !== '') {
      const port = Number(remotePort);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error(`Invalid remotePort: ${remotePort}`);
      }
      parts.push(`-RemotePort ${port}`);
    }
    if (localPort != null && localPort !== '') {
      const port = Number(localPort);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error(`Invalid localPort: ${localPort}`);
      }
      parts.push(`-LocalPort ${port}`);
    }
    if (program != null && program !== '') {
      const validatedProgram = validateExecutablePath(program);
      parts.push(`-Program '${psEscape(validatedProgram)}'`);
    }

    try {
      await this.runPowerShell(`New-NetFirewallRule ${parts.join(' ')} | Out-Null`);
    } catch (e) {
      throw friendlyFirewallError(e, 'Could not create the firewall rule.');
    }
    return { success: true, name: fullName };
  }

  async previewAppRule(spec = {}) {
    const safeSpec = spec && typeof spec === 'object' && !Array.isArray(spec) ? spec : {};
    const validatedProgram = validateExecutablePath(safeSpec.program);
    const action = safeSpec.action === 'Allow' ? 'Allow' : (safeSpec.action === 'Block' ? 'Block' : null);
    if (!action) throw new Error('Action must be Allow or Block.');
    const direction = ['Outbound', 'Inbound', 'Both'].includes(safeSpec.direction) ? safeSpec.direction : null;
    if (!direction) throw new Error('Direction must be Outbound, Inbound, or Both.');

    const label = sanitizeRuleLabel(safeSpec.name || safeSpec.processName, validatedProgram);
    const directions = direction === 'Both' ? ['Outbound', 'Inbound'] : [direction];
    let existingNames = new Set();
    let existingKnown = true;
    try {
      const existing = this.listRules === FirewallManager.prototype.listRules
        ? await this._fetchRulesRaw()
        : await this.listRules();
      existingNames = new Set(
        (existing || [])
          .filter((r) => r && typeof r.name === 'string')
          .map((r) => r.name.toLowerCase())
      );
    } catch (_) {
      existingKnown = false;
    }

    const rules = directions.map((dir) => {
      const suffix = dir === 'Inbound' ? 'In' : 'Out';
      const name = `${APP_RULE_PREFIX}${action} App ${label} (${suffix})`;
      return {
        name,
        direction: dir,
        action,
        program: validatedProgram,
        exists: existingNames.has(name.toLowerCase())
      };
    });

    return {
      program: validatedProgram,
      label,
      action,
      direction,
      rules,
      systemPathCaution: isSystemExecutablePath(validatedProgram),
      hasConflicts: rules.some((r) => r.exists),
      existingKnown
    };
  }

  async createAppRule(spec = {}) {
    const safeSpec = spec && typeof spec === 'object' && !Array.isArray(spec) ? spec : {};
    const preview = await this.previewAppRule(safeSpec);
    if (preview.hasConflicts) {
      const conflicting = preview.rules.filter((r) => r.exists).map((r) => r.name);
      throw new Error(`Rule already exists: ${conflicting.join(', ')}`);
    }

    const createdNow = [];
    for (const rule of preview.rules) {
      try {
        const res = await this.createRule({
          name: rule.name,
          direction: rule.direction,
          action: rule.action,
          program: rule.program
        });
        createdNow.push((res && res.name) || rule.name);
      } catch (createErr) {
        const rollbackFailed = [];
        for (const createdName of createdNow.slice().reverse()) {
          try {
            await this.deleteRule(createdName);
          } catch (rbErr) {
            rollbackFailed.push({ name: createdName, error: rbErr.message || String(rbErr) });
          }
        }
        const detail = createErr.message || String(createErr);
        if (rollbackFailed.length) {
          throw new Error(
            `Failed to create rule "${rule.name}": ${detail}. Partial rollback failed for: ${rollbackFailed.map((f) => f.name).join(', ')}.`
          );
        }
        throw new Error(`Failed to create rule "${rule.name}": ${detail}`);
      }
    }

    return {
      success: true,
      program: preview.program,
      label: preview.label,
      action: preview.action,
      direction: preview.direction,
      rules: createdNow.slice(),
      rollbackNames: createdNow.slice(),
      systemPathCaution: preview.systemPathCaution
    };
  }

  async deleteRule(name) {
    if (!name || !name.startsWith(APP_RULE_PREFIX)) {
      throw new Error('Only rules created in this app can be deleted here.');
    }
    try {
      await this.runPowerShell(`Remove-NetFirewallRule -DisplayName '${psEscape(name)}'`);
    } catch (e) {
      throw friendlyFirewallError(e, 'Could not delete that rule.');
    }
    return { success: true };
  }

  async setRuleEnabled(name, enabled) {
    if (!name || !name.startsWith(APP_RULE_PREFIX)) {
      throw new Error('Only rules created in this app can be toggled here.');
    }
    try {
      await this.runPowerShell(`Set-NetFirewallRule -DisplayName '${psEscape(name)}' -Enabled ${enabled ? 'True' : 'False'}`);
    } catch (e) {
      throw friendlyFirewallError(e, 'Could not update that rule.');
    }
    return { success: true };
  }

  // Batch variants for the multi-select bulk bar. Each name goes through the
  // same per-rule guards and friendly error mapping; failures are collected
  // per rule so one bad entry never aborts the rest (same pattern as
  // enableAllProfiles / importRules).
  async deleteRules(names) {
    const list = Array.isArray(names) ? names : [];
    if (!Array.isArray(names)) {
      throw new Error('Expected an array of rule names.');
    }
    if (list.length > 500) {
      throw new Error('Too many rules in one batch (limit 500).');
    }
    const deleted = [];
    const failed = [];
    for (const name of list) {
      try {
        await this.deleteRule(name);
        deleted.push(name);
      } catch (e) {
        failed.push({ name, error: e.message || String(e) });
      }
    }
    return { success: failed.length === 0, deleted, failed };
  }

  async setRulesEnabled(names, enabled) {
    const list = Array.isArray(names) ? names : [];
    if (!Array.isArray(names)) {
      throw new Error('Expected an array of rule names.');
    }
    if (list.length > 500) {
      throw new Error('Too many rules in one batch (limit 500).');
    }
    const updated = [];
    const failed = [];
    for (const name of list) {
      try {
        await this.setRuleEnabled(name, enabled);
        updated.push(name);
      } catch (e) {
        failed.push({ name, error: e.message || String(e) });
      }
    }
    return { success: failed.length === 0, updated, failed };
  }

  // Turns Windows Firewall on/off for a given profile (Domain/Private/Public).
  // The IPC layer already validates `profile` against the same whitelist
  // before this is ever called, but we check again here since this class
  // shells out to PowerShell and should never trust its inputs blindly.
  async setProfileEnabled(profile, enabled) {
    const VALID_PROFILES = ['Domain', 'Private', 'Public'];
    if (!VALID_PROFILES.includes(profile)) {
      throw new Error('Invalid firewall profile.');
    }
    try {
      await this.runPowerShell(`Set-NetFirewallProfile -Name ${profile} -Enabled ${enabled ? 'True' : 'False'}`);
    } catch (e) {
      throw friendlyFirewallError(e, `Could not ${enabled ? 'turn on' : 'turn off'} the ${profile} firewall profile.`);
    }
    return { success: true };
  }

  // Best-effort enable of every Windows Firewall profile. Unlike
  // setProfileEnabled, one failing profile does not abort the rest; failures
  // are collected so the caller can surface partial state (same pattern as
  // importRules).
  async enableAllProfiles() {
    const enabled = [];
    const errors = [];
    for (const profile of ['Domain', 'Private', 'Public']) {
      try {
        await this.setProfileEnabled(profile, true);
        enabled.push(profile);
      } catch (e) {
        errors.push({ profile, error: e.message || String(e) });
      }
    }
    return { success: errors.length === 0, enabled, errors };
  }

  // Snapshot of Soterios-managed rules for backup / migrate across machines.
  async exportRules() {
    const rules = await this.listRules();
    const managed = rules.filter((r) => r.managedByApp);
    return {
      version: 1,
      exportedAt: new Date().toISOString(),
      prefix: APP_RULE_PREFIX,
      rules: managed.map((r) => ({
        name: r.name,
        direction: r.direction,
        action: r.action,
        enabled: !!r.enabled,
        profile: r.profile || null,
        program: r.program || null,
        protocol: r.protocol || null,
        localPort: r.localPort || null,
        remotePort: r.remotePort || null,
        remoteAddress: r.remoteAddress || null
      }))
    };
  }

  _normalizePort(value) {
    if (value == null || value === '') return undefined;
    const raw = String(value).trim();
    if (/^any$/i.test(raw)) return undefined;
    // Fail closed: do not silently drop ranges/lists/keywords (e.g. "80,443", "1-65535", "RPC").
    if (!/^\d{1,5}$/.test(raw)) {
      throw new Error(`Unsupported port expression (import supports a single numeric port only): ${value}`);
    }
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1 || n > 65535) {
      throw new Error(`Invalid port value: ${value}`);
    }
    return n;
  }

  _normalizeProtocol(value) {
    if (value == null || value === '') return undefined;
    const protocol = String(value).trim();
    const allowed = new Set(['TCP', 'UDP', 'ICMPv4', 'ICMPv6', 'Any']);
    if (!allowed.has(protocol)) {
      throw new Error(`Unsupported protocol: ${protocol}`);
    }
    return protocol === 'Any' ? undefined : protocol;
  }

  _normalizeRemoteAddress(value) {
    if (value == null || value === '') return undefined;
    const raw = String(value).trim();
    if (!raw || /^any$/i.test(raw)) return undefined;
    if (isValidIp(raw)) return raw;
    // Fail closed like _normalizePort: the importer supports a single IP
    // address only. Anything else — address lists, CIDR, ranges, keywords,
    // or malformed values — must reject the rule instead of silently
    // widening it to unrestricted.
    if (/[,/*\s]/.test(raw) || /[^0-9a-fA-F.:]/.test(raw)) {
      throw new Error(`Unsupported remote address expression (import supports a single IP address only): ${raw}`);
    }
    throw new Error(`Invalid remote address: ${raw}`);
  }

  _validateImportRule(rule, index) {
    if (!rule || typeof rule !== 'object' || Array.isArray(rule)) {
      throw new Error(`Rule at index ${index} is invalid.`);
    }
    if (!rule.name || !rule.direction || !rule.action) {
      throw new Error(`Rule at index ${index} is missing name, direction, or action.`);
    }
    if (String(rule.name).length > 256) {
      throw new Error(`Rule at index ${index} has a name that is too long.`);
    }
    const dir = String(rule.direction);
    const action = String(rule.action);
    if (dir !== 'Inbound' && dir !== 'Outbound') {
      throw new Error(`Rule "${rule.name}" has an invalid direction.`);
    }
    if (action !== 'Allow' && action !== 'Block') {
      throw new Error(`Rule "${rule.name}" has an invalid action.`);
    }
    // Throw early for bad address/port/protocol shapes before shelling out.
    this._normalizeRemoteAddress(rule.remoteAddress);
    this._normalizePort(rule.remotePort);
    this._normalizePort(rule.localPort);
    this._normalizeProtocol(rule.protocol);
  }

  async importRules(payload, options = {}) {
    const onConflict = ['skip', 'overwrite', 'rename'].includes(options.onConflict)
      ? options.onConflict
      : 'skip';

    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new Error('Import payload must be a JSON object.');
    }
    if (payload.version != null && Number(payload.version) !== 1) {
      throw new Error(`Unsupported firewall export version: ${payload.version}`);
    }
    const rules = Array.isArray(payload.rules) ? payload.rules : null;
    if (!rules) {
      throw new Error('Import file must include a "rules" array.');
    }
    if (rules.length > 500) {
      throw new Error('Import file contains too many rules (limit 500).');
    }

    const existing = await this.listRules();
    const existingNames = new Set(existing.map((r) => r.name));

    const summary = { created: 0, skipped: 0, overwritten: 0, renamed: 0, errors: [] };

    for (let i = 0; i < rules.length; i++) {
      const rule = rules[i];
      try {
        this._validateImportRule(rule, i);
        let name = String(rule.name);
        if (!name.startsWith(APP_RULE_PREFIX)) {
          name = `${APP_RULE_PREFIX}${name.replace(/^Soterios\s*-\s*/i, '')}`;
        }

        const exists = existingNames.has(name);
        let mode = 'create';
        if (exists && onConflict === 'skip') {
          summary.skipped += 1;
          continue;
        }
        if (exists && onConflict === 'overwrite') {
          mode = 'overwrite';
          await this.deleteRule(name);
          existingNames.delete(name);
        }
        if (exists && onConflict === 'rename') {
          mode = 'rename';
          let suffix = 2;
          let candidate = `${name} (${suffix})`;
          while (existingNames.has(candidate)) {
            suffix += 1;
            candidate = `${name} (${suffix})`;
          }
          name = candidate;
        }

        let created;
        try {
          created = await this.createRule({
            name,
            direction: rule.direction,
            action: rule.action,
            protocol: this._normalizeProtocol(rule.protocol),
            remoteAddress: this._normalizeRemoteAddress(rule.remoteAddress),
            remotePort: this._normalizePort(rule.remotePort),
            localPort: this._normalizePort(rule.localPort),
            program: rule.program || undefined
          });
        } catch (createErr) {
          if (mode === 'overwrite') {
            throw new Error(
              `Rule "${name}" was removed during overwrite but could not be recreated: ${createErr.message || createErr}`
            );
          }
          throw createErr;
        }

        if (rule.enabled === false && created && created.name) {
          try {
            await this.setRuleEnabled(created.name, false);
          } catch (_) {
            /* created as enabled; toggle is best-effort */
          }
        }

        existingNames.add(created.name);
        if (mode === 'overwrite') summary.overwritten += 1;
        else if (mode === 'rename') summary.renamed += 1;
        else summary.created += 1;
      } catch (e) {
        summary.errors.push(e.message || String(e));
      }
    }

    return { success: summary.errors.length === 0, ...summary };
  }
}

module.exports = FirewallManager;
module.exports.APP_RULE_PREFIX = APP_RULE_PREFIX;
module.exports.validateExecutablePath = validateExecutablePath;
module.exports.isSystemExecutablePath = isSystemExecutablePath;
