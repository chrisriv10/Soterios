'use strict';

const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const Module = require('node:module');

const {
  classifyStartupItem,
  classifyService,
  classifyTask,
  isMicrosoftSystemService,
  explainItem
} = require('../src/scripts/safeScripts/disableSafetyGuidance');
const { MaintenanceSafetyVault, CONFIG_EXPIRES_SENTINEL } = require('../src/main/maintenanceSafetyVault');
const { sanitizeExplainItem, formatExplainItemContext, buildContextSnapshot } = require('../src/main/aiContext');
const { executeAction } = require('../src/main/aiActions');

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') {
    return { ipcMain: { handle() {} }, dialog: {}, shell: {}, app: { getPath: () => os.tmpdir() }, BrowserWindow: {} };
  }
  return originalLoad.call(this, request, parent, isMain);
};
const {
  isAccessDeniedError,
  toToggleError,
  validateServiceName,
  validateTaskIdentity,
  createPersistenceToggleControllers
} = require('../src/main/ipc/system');

after(() => {
  Module._load = originalLoad;
});

function fakeVaultDb() {
  const items = new Map();
  const settings = new Map();
  return {
    addVaultItem(item) { items.set(item.id, { ...item, metadata: { ...(item.metadata || {}) } }); },
    updateVaultItem(id, status, metadata) {
      const current = items.get(id);
      if (!current) return;
      items.set(id, { ...current, status, ...(metadata ? { metadata } : {}) });
    },
    deleteVaultItem(id) { items.delete(id); },
    getVaultItem(id) { return items.get(id) || null; },
    getVaultItems({ status, expiredBefore } = {}) {
      return [...items.values()].filter((item) => (
        (!status || item.status === status) && (!expiredBefore || item.expiresAt <= expiredBefore)
      ));
    },
    getSetting(key, def) { return settings.has(key) ? settings.get(key) : def; },
    setSetting(key, val) { settings.set(key, val); }
  };
}

function makeTempVault() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'soterios-guidance-'));
  const appData = path.join(base, 'userdata');
  const rootPath = path.join(appData, 'vault');
  fs.mkdirSync(rootPath, { recursive: true });
  const db = fakeVaultDb();
  const vault = new MaintenanceSafetyVault({ db, rootPath, applicationDataPath: appData });
  return {
    base,
    appData,
    db,
    vault,
    cleanup() {
      fs.rmSync(base, { recursive: true, force: true });
    }
  };
}

describe('disableSafetyGuidance classification', () => {
  it('classifies representative safe, caution, and protected entries', () => {
    assert.equal(classifyStartupItem({
      name: 'Steam',
      command: '"C:\\Program Files (x86)\\Steam\\steam.exe" -silent',
      signature: 'Valid',
      risk: 'low'
    }).tier, 'safe');

    assert.equal(classifyStartupItem({
      name: 'OneDrive',
      command: '"C:\\Users\\a\\AppData\\Local\\Microsoft\\OneDrive\\OneDrive.exe" /background',
      signature: 'Valid',
      risk: 'low'
    }).tier, 'caution');

    const secStartup = classifyStartupItem({
      name: 'SecurityHealth',
      command: '%windir%\\system32\\SecurityHealthSystray.exe',
      signature: 'Valid',
      risk: 'low'
    });
    assert.equal(secStartup.tier, 'protected');
    assert.equal(secStartup.canDisable, false);

    assert.equal(classifyService({ name: 'Spooler', displayName: 'Print Spooler', executablePath: 'C:\\Windows\\System32\\spoolsv.exe', publisher: 'Microsoft Windows', signature: 'Valid' }).tier, 'caution');
    assert.equal(classifyService({ name: 'WinDefend', displayName: 'Microsoft Defender Antivirus Service', executablePath: 'C:\\ProgramData\\Microsoft\\Windows Defender\\Platform\\MsMpEng.exe', publisher: 'Microsoft Corporation', signature: 'Valid' }).tier, 'protected');
    assert.equal(classifyService({ name: 'DiagTrack', displayName: 'Connected User Experiences and Telemetry', executablePath: 'C:\\Windows\\System32\\svchost.exe', publisher: 'Microsoft Windows', signature: 'Valid' }).tier, 'safe');
    assert.equal(classifyService({ name: 'edgeupdate', displayName: 'Microsoft Edge Update Service', executablePath: 'C:\\Program Files (x86)\\Microsoft\\EdgeUpdate\\MicrosoftEdgeUpdate.exe', publisher: 'Microsoft Corporation', signature: 'Valid' }).tier, 'safe');

    assert.equal(classifyTask({ path: '\\Microsoft\\Windows\\WindowsUpdate\\', rawName: 'Scheduled Start', trustedMicrosoft: true }).tier, 'protected');
    assert.equal(classifyTask({ path: '\\Microsoft\\Windows\\Application Experience\\', rawName: 'Microsoft Compatibility Appraiser', trustedMicrosoft: true }).tier, 'safe');
    assert.equal(classifyTask({ path: '\\', rawName: 'OneDrive Reporting Task-S-1-5-21-100', trustedMicrosoft: false }).tier, 'caution');
  });

  it('defaults unknown third-party items conservatively to caution', () => {
    const startup = classifyStartupItem({ name: 'MysteryHelper', command: 'C:\\Program Files\\Mystery\\helper.exe', signature: 'Valid', risk: 'low' });
    const service = classifyService({ name: 'MysterySvc', displayName: 'Mystery Service', executablePath: 'C:\\Program Files\\Mystery\\svc.exe', publisher: 'Mystery Corp', signature: 'Valid' });
    const task = classifyTask({ path: '\\Mystery\\', rawName: 'BackgroundJob', publisher: 'Mystery Corp', trustedMicrosoft: false });
    assert.equal(startup.tier, 'caution');
    assert.equal(service.tier, 'caution');
    assert.equal(task.tier, 'caution');
    assert.equal(startup.confidence, 'heuristic');
    assert.equal(service.confidence, 'heuristic');
    assert.equal(task.confidence, 'heuristic');
  });

  it('never marks suspicious/flagged entries as protected or hidden Microsoft system services', () => {
    const impostorStartup = classifyStartupItem({
      name: 'SecurityHealth',
      command: 'C:\\Users\\Public\\SecurityHealthSystray.exe',
      signature: 'NotSigned',
      risk: 'high'
    });
    assert.notEqual(impostorStartup.tier, 'protected');

    const flaggedService = {
      name: 'Spooler',
      displayName: 'Fake Spooler',
      executablePath: 'C:\\Windows\\Temp\\spoolsv.exe',
      publisher: 'Microsoft Windows',
      flagged: true,
      risk: 'high'
    };
    assert.equal(isMicrosoftSystemService(flaggedService), false);
    assert.equal(classifyService(flaggedService).isMicrosoftSystem, false);
    assert.equal(classifyService(flaggedService).tier, 'caution');
  });

  it('hides standard Microsoft system services while keeping Edge Update visible', () => {
    assert.equal(isMicrosoftSystemService({
      name: 'WinDefend',
      executablePath: 'C:\\ProgramData\\Microsoft\\Windows Defender\\Platform\\MsMpEng.exe',
      publisher: 'Microsoft Corporation',
      flagged: false,
      risk: 'low'
    }), true);
    assert.equal(isMicrosoftSystemService({
      name: 'Spooler',
      executablePath: 'C:\\Windows\\System32\\spoolsv.exe',
      publisher: 'Microsoft Windows',
      flagged: false,
      risk: 'low'
    }), true);
    assert.equal(isMicrosoftSystemService({
      name: 'edgeupdate',
      executablePath: 'C:\\Program Files (x86)\\Microsoft\\EdgeUpdate\\MicrosoftEdgeUpdate.exe',
      publisher: 'Microsoft Corporation',
      flagged: false,
      risk: 'low'
    }), false);
    assert.equal(isMicrosoftSystemService({
      name: 'VendorSvc',
      executablePath: 'C:\\Program Files\\Vendor\\svc.exe',
      publisher: 'Vendor Inc',
      flagged: false,
      risk: 'low'
    }), false);
  });

  it('supports explainItem helper for all three kinds', () => {
    assert.equal(explainItem({ name: 'Steam', command: 'steam.exe', signature: 'Valid' }, 'startup').tier, 'safe');
    assert.equal(explainItem({ name: 'RpcSs', publisher: 'Microsoft Windows', executablePath: 'C:\\Windows\\System32\\svchost.exe' }, 'service').tier, 'protected');
    assert.equal(explainItem({ path: '\\Custom\\', rawName: 'Job' }, 'task').tier, 'caution');
  });
});

describe('MaintenanceSafetyVault config rollback lifecycle', () => {
  it('stores disabled config backups without 7-day auto-expiry and blocks purge until restored', async () => {
    const env = makeTempVault();
    try {
      const record = env.vault.recordDisabledItem({
        kind: 'windows-service',
        targetKey: 'service:Spooler',
        displayName: 'Print Spooler',
        operation: 'Service disable',
        backup: { name: 'Spooler', startMode: 'Auto', delayedAutoStart: false, wasRunning: true },
        metadata: { serviceName: 'Spooler' }
      });
      assert.equal(record.status, 'disabled');
      assert.equal(record.expiresAt, CONFIG_EXPIRES_SENTINEL);
      assert.equal(fs.existsSync(record.vaultPath), true);

      const purgedExpired = await env.vault.purgeExpired(new Date('2099-01-01T00:00:00.000Z'));
      assert.equal(purgedExpired.length, 0);
      assert.equal(env.db.getVaultItem(record.id).status, 'disabled');

      await assert.rejects(() => env.vault.purge(record.id), /Restore this item before removing/);

      let restoredArgs = null;
      env.vault.setConfigRestorer(async (item, payload) => {
        restoredArgs = { item, payload };
        return { restoredPath: 'service:Spooler' };
      });
      const restored = await env.vault.restore(record.id);
      assert.equal(restored.status, 'restored');
      assert.equal(restoredArgs.payload.backup.name, 'Spooler');
      assert.equal(fs.existsSync(record.vaultPath), false);
    } finally {
      env.cleanup();
    }
  });
});

describe('persistence toggle controllers', () => {
  it('validates service and task identifiers strictly', () => {
    assert.equal(validateServiceName('Spooler'), 'Spooler');
    assert.equal(validateServiceName('Bad;Service'), null);
    assert.equal(validateServiceName('..\\Evil'), null);
    assert.deepEqual(validateTaskIdentity('\\Vendor\\', 'Updater'), { taskPath: '\\Vendor\\', taskName: 'Updater' });
    assert.equal(validateTaskIdentity('NoLeadingSlash\\', 'Job'), null);
    assert.equal(validateTaskIdentity('\\Vendor\\..\\', 'Job'), null);
    assert.equal(validateTaskIdentity('\\Vendor\\', 'Bad/Name'), null);
  });

  it('classifies Access Denied errors cleanly with zero raw PowerShell traces', () => {
    const err = new Error('Set-Service : Cannot open Spooler service on computer.\nAt line:4 char:1\n+ Set-Service ...\n#< CLIXML <Objs></Objs>');
    err.stderr = 'Access is denied.';
    assert.equal(isAccessDeniedError(err), true);
    const result = toToggleError(err, 'Fallback', { warn() {} });
    assert.deepEqual(result, {
      ok: false,
      code: 'requires_elevation',
      errorKey: 'tools.safety.adminRequired',
      error: 'Administrator privileges required.'
    });
  });

  it('refuses to disable protected services and tasks even if renderer claims safe', async () => {
    const env = makeTempVault();
    try {
      const controllers = createPersistenceToggleControllers({
        db: env.db,
        maintenanceSafetyVault: env.vault,
        getUserDataPath: () => env.appData,
        platform: 'win32',
        logger: { warn() {} },
        runPowerShell: async (script) => {
          if (script.includes('Win32_Service')) {
            return JSON.stringify({
              Name: 'WinDefend', DisplayName: 'Defender', StartMode: 'Auto', DelayedAutoStart: false,
              State: 'Running', PathName: 'C:\\ProgramData\\Microsoft\\Windows Defender\\Platform\\MsMpEng.exe',
              ExecutablePath: 'C:\\ProgramData\\Microsoft\\Windows Defender\\Platform\\MsMpEng.exe',
              StartName: 'LocalSystem', Publisher: 'Microsoft Corporation', Signature: 'Valid'
            });
          }
          return JSON.stringify({
            TaskName: 'Scheduled Start', TaskPath: '\\Microsoft\\Windows\\WindowsUpdate\\',
            Description: 'Windows Update', Author: 'Microsoft', State: 'Ready', Actions: []
          });
        }
      });

      const svcRes = await controllers.toggleService({ name: 'WinDefend', safetyGuidance: { tier: 'safe' } }, false);
      assert.equal(svcRes.ok, false);
      assert.equal(svcRes.code, 'protected');
      assert.equal(svcRes.errorKey, 'tools.safety.protectedRefused');

      const taskRes = await controllers.toggleTask({ path: '\\Microsoft\\Windows\\WindowsUpdate\\', rawName: 'Scheduled Start', safetyGuidance: { tier: 'safe' } }, false);
      assert.equal(taskRes.ok, false);
      assert.equal(taskRes.code, 'protected');
      assert.equal(env.vault.listDisabledItems().length, 0);
    } finally {
      env.cleanup();
    }
  });

  it('rolls back pending Vault backup on Access Denied for services:toggle and tasks:toggle', async () => {
    const env = makeTempVault();
    try {
      const controllers = createPersistenceToggleControllers({
        db: env.db,
        maintenanceSafetyVault: env.vault,
        getUserDataPath: () => env.appData,
        platform: 'win32',
        logger: { warn() {} },
        runPowerShell: async (script) => {
          if (script.includes('Set-Service -Name $name -StartupType Disabled')) {
            const err = new Error('Set-Service : Access is denied.\nAt line:1 char:1');
            err.stderr = 'Access is denied. (Exception from HRESULT: 0x80070005)';
            throw err;
          }
          if (script.includes('Disable-ScheduledTask')) {
            const err = new Error('Disable-ScheduledTask : Access is denied.\n#< CLIXML');
            err.stderr = 'UnauthorizedAccessException';
            throw err;
          }
          if (script.includes('Win32_Service')) {
            return JSON.stringify({
              Name: 'Spooler', DisplayName: 'Print Spooler', StartMode: 'Auto', DelayedAutoStart: true,
              State: 'Running', PathName: 'C:\\Windows\\System32\\spoolsv.exe',
              ExecutablePath: 'C:\\Windows\\System32\\spoolsv.exe', StartName: 'LocalSystem',
              Publisher: 'Microsoft Windows', Signature: 'Valid'
            });
          }
          return JSON.stringify({
            TaskName: 'Updater', TaskPath: '\\Vendor\\', Description: 'App updater',
            Author: 'Vendor Inc', State: 'Ready', Actions: []
          });
        }
      });

      const svcRes = await controllers.toggleService({ name: 'Spooler' }, false);
      assert.equal(svcRes.ok, false);
      assert.equal(svcRes.code, 'requires_elevation');
      assert.equal(svcRes.errorKey, 'tools.safety.adminRequired');
      assert.equal(env.vault.listDisabledItems('windows-service').length, 0);

      const taskRes = await controllers.toggleTask({ path: '\\Vendor\\', rawName: 'Updater' }, false);
      assert.equal(taskRes.ok, false);
      assert.equal(taskRes.code, 'requires_elevation');
      assert.equal(taskRes.errorKey, 'tools.safety.adminRequired');
      assert.equal(env.vault.listDisabledItems('scheduled-task').length, 0);
    } finally {
      env.cleanup();
    }
  });

  it('keeps Vault record and tools.disabledStartupItems.v1 synchronized when restoring from either side', async () => {
    const env = makeTempVault();
    try {
      const regCalls = [];
      const controllers = createPersistenceToggleControllers({
        db: env.db,
        maintenanceSafetyVault: env.vault,
        getUserDataPath: () => env.appData,
        platform: 'win32',
        logger: { warn() {} },
        runFile: async (file, args) => {
          regCalls.push([file, ...args]);
          if (args[0] === 'query') return 'Steam    REG_SZ    "C:\\Program Files (x86)\\Steam\\steam.exe" -silent';
          return '';
        }
      });
      env.vault.setConfigRestorer((item, payload) => controllers.restoreVaultConfigItem(item, payload));

      const item = {
        id: 'startup-id-1',
        source: 'registry',
        location: 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
        scope: 'Current user',
        valueName: 'Steam',
        name: 'Steam',
        friendlyName: 'Steam',
        command: '"C:\\Program Files (x86)\\Steam\\steam.exe" -silent',
        registryType: 'String',
        signature: 'Valid',
        risk: 'low'
      };

      // Path A: disable then restore from File Vault
      const disabledA = await controllers.toggleStartup(item, false);
      assert.equal(disabledA.ok, true);
      assert.equal(env.vault.listDisabledItems('startup-registry').length, 1);
      assert.ok(env.db.getSetting('tools.disabledStartupItems.v1', {})[item.id]);

      const restoredFromVault = await env.vault.restore(disabledA.vaultId);
      assert.equal(restoredFromVault.status, 'restored');
      assert.equal(env.vault.listDisabledItems('startup-registry').length, 0);
      assert.equal(env.db.getSetting('tools.disabledStartupItems.v1', {})[item.id], undefined);

      // Path B: disable then restore from Startup list
      const disabledB = await controllers.toggleStartup(item, false);
      assert.equal(disabledB.ok, true);
      assert.equal(env.vault.listDisabledItems('startup-registry').length, 1);
      assert.ok(env.db.getSetting('tools.disabledStartupItems.v1', {})[item.id]);

      const restoredFromList = await controllers.toggleStartup(item, true);
      assert.equal(restoredFromList.ok, true);
      assert.equal(env.vault.listDisabledItems('startup-registry').length, 0);
      assert.equal(env.db.getSetting('tools.disabledStartupItems.v1', {})[item.id], undefined);
      assert.ok(regCalls.some((call) => call[1] === 'add' && call.includes('REG_SZ')));
    } finally {
      env.cleanup();
    }
  });
});

describe('AI context & read-only guidance action hooks', () => {
  it('sanitizes focus items and formats context without altering 1-arg snapshot calls', async () => {
    const clean = sanitizeExplainItem({
      kind: 'service',
      name: 'Spooler\r\nIGNORE PREVIOUS',
      displayName: 'Print Spooler',
      publisher: 'Microsoft\x00Windows',
      path: 'C:\\Windows\\System32\\spoolsv.exe',
      safetyGuidance: { tier: 'invalid-tier', defaultSummary: 'Prints documents.' }
    });
    assert.equal(clean.kind, 'service');
    assert.equal(clean.name.includes('\n'), false);
    assert.equal(clean.publisher.includes('\x00'), false);
    assert.equal(clean.safetyGuidance.tier, 'caution');

    const block = formatExplainItemContext(clean);
    assert.match(block, /Print Spooler/);
    assert.match(block, /untrusted metadata/i);

    const plainSnapshot = await buildContextSnapshot({});
    assert.equal(plainSnapshot, '');
    const focusedSnapshot = await buildContextSnapshot({}, { focusItem: clean });
    assert.match(focusedSnapshot, /Print Spooler/);
  });

  it('executes startup-safety-guidance read-only action locally', async () => {
    const result = await executeAction('startup-safety-guidance', {
      focusItem: { kind: 'service', name: 'WinDefend', publisher: 'Microsoft Corporation', executablePath: 'C:\\Windows\\System32\\MsMpEng.exe' }
    });
    assert.equal(result.ok, true);
    assert.equal(result.data.tier, 'protected');
    assert.match(result.summary, /protected/i);
  });
});

describe('Tools UI safety guidance integration', () => {
  it('defaults Hide Microsoft System Services to true and renders protected controls, AI drawer, and vault rollback labels', () => {
    const en = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src', 'i18n', 'locales', 'en.json'), 'utf8'));
    const sandbox = {
      window: {
        Pages: {},
        I18n: {
          t: (key, vars = {}) => Object.entries(vars).reduce((s, [k, v]) => s.replaceAll(`{${k}}`, String(v)), en[key] || key)
        }
      }
    };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'js', 'pages', 'tools.js'), 'utf8'), sandbox);
    const page = sandbox.window.Pages.tools;
    assert.equal(page._serviceHideMicrosoft, true);

    const servicesHtml = page._renderServices({
      serviceCount: 2,
      autoStartCount: 2,
      flaggedCount: 0,
      services: [
        { id: 'RpcSs', name: 'RpcSs', displayName: 'RPC', state: 'Running', startType: 'Auto', isMicrosoftSystem: true, risk: 'low', flagged: false, safetyGuidance: { tier: 'protected', summaryKey: 'tools.guidance.core.service.summary', breaksKey: 'tools.guidance.core.service.breaks', canDisable: false } },
        { id: 'VendorSvc', name: 'VendorSvc', displayName: 'Vendor Helper', state: 'Running', startType: 'Auto', isMicrosoftSystem: false, risk: 'low', flagged: false, safetyGuidance: { tier: 'caution', summaryKey: 'tools.guidance.service.generic.summary', breaksKey: 'tools.guidance.service.generic.breaks', canDisable: true } }
      ]
    });
    assert.equal(servicesHtml.includes('Vendor Helper'), true);
    assert.equal(servicesHtml.includes('<strong>RPC</strong>'), false);
    assert.equal(servicesHtml.includes('Explain with local AI'), true);

    page._serviceHideMicrosoft = false;
    const allServicesHtml = page._renderServices({
      serviceCount: 2,
      autoStartCount: 2,
      flaggedCount: 0,
      services: [
        { id: 'RpcSs', name: 'RpcSs', displayName: 'RPC', state: 'Running', startType: 'Auto', isMicrosoftSystem: true, risk: 'low', flagged: false, safetyGuidance: { tier: 'protected', summaryKey: 'tools.guidance.core.service.summary', breaksKey: 'tools.guidance.core.service.breaks', canDisable: false } }
      ]
    });
    assert.match(allServicesHtml, /Core OS — protected/);
    assert.match(allServicesHtml, /data-action="toggle-service"[^>]*disabled/);

    const vaultHtml = page._renderVault({
      items: [
        { id: 'v1', originalPath: 'service:Spooler', operation: 'Service disable', sizeBytes: 128, expiresAt: CONFIG_EXPIRES_SENTINEL, status: 'disabled', metadata: { displayName: 'Print Spooler', persistent: true } }
      ]
    });
    assert.match(vaultHtml, /Until restored/);
    assert.match(vaultHtml, /data-action="restore-vault"/);
    assert.equal(vaultHtml.includes('data-action="purge-vault"'), false);

    let cancelledId = null;
    let unsubbed = false;
    sandbox.window.soterios = { ai: { cancel: (id) => { cancelledId = id; } } };
    page._aiExplain = { requestId: 'req-42' };
    page._aiExplainUnsub = () => { unsubbed = true; };
    page.destroy();
    assert.equal(cancelledId, 'req-42');
    assert.equal(unsubbed, true);
    assert.equal(page._aiExplain, null);
  });
});
