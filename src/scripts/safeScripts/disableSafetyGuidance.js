'use strict';

/**
 * Deterministic offline "Safe to Disable" guidance for Startup Items,
 * Windows Services, and Scheduled Tasks.
 *
 * Pure Node module — no Electron, filesystem mutation, or network access so
 * it runs safely inside worker threads, main-process IPC guards, AI context
 * helpers, and unit tests.
 *
 * Note: This module answers "what may break if this entry is disabled?"
 * It does NOT measure boot/logon performance impact (see docs/design/startup-impact.md)
 * and does NOT issue a malware verdict.
 */

const TIERS = Object.freeze({
  SAFE: 'safe',
  CAUTION: 'caution',
  PROTECTED: 'protected'
});

const ENTRIES = Object.freeze({
  // Generic fallbacks (unknown third-party defaults conservatively to caution)
  'startup:generic': {
    tier: TIERS.CAUTION,
    summary: 'Unrecognized startup program. Verify its publisher and command before disabling it.',
    breaks: 'Its background features, tray icon, or automatic launch at sign-in will stop until you open it manually.'
  },
  'startup:unsigned': {
    tier: TIERS.CAUTION,
    summary: 'Startup entry without a verified digital signature. Review its file path and publisher before changing it.',
    breaks: 'If it belongs to an app you use, that app will stop launching automatically at sign-in.'
  },
  'startup:suspicious': {
    tier: TIERS.CAUTION,
    summary: 'Flagged because it runs from a user-writable or temporary location. Inspect the file before trusting or keeping it enabled.',
    breaks: 'Disabling stops it from launching at sign-in; restore it from the File Vault if it belongs to a trusted tool.'
  },
  'service:generic': {
    tier: TIERS.CAUTION,
    summary: 'Unrecognized background service. Confirm what installed it before disabling.',
    breaks: 'Features or companion apps that depend on this service may stop working until restored.'
  },
  'service:microsoftGeneric': {
    tier: TIERS.CAUTION,
    summary: 'Built-in Microsoft Windows service without a specific guidance rule.',
    breaks: 'Certain Windows features or built-in apps may stop working properly until restored.'
  },
  'service:flagged': {
    tier: TIERS.CAUTION,
    summary: 'Flagged by local path or signature checks. Inspect the executable before trusting it.',
    breaks: 'Disabling prevents this service from running at boot; restore it from the File Vault if needed.'
  },
  'task:generic': {
    tier: TIERS.CAUTION,
    summary: 'Unrecognized scheduled task. Review its actions and triggers before disabling.',
    breaks: 'Automatic updates, reminders, or background jobs run by this task will stop.'
  },
  'task:microsoftGeneric': {
    tier: TIERS.CAUTION,
    summary: 'Built-in Microsoft Windows scheduled task without a specific guidance rule.',
    breaks: 'Background Windows maintenance or feature tasks may stop running until restored.'
  },
  'task:flagged': {
    tier: TIERS.CAUTION,
    summary: 'Flagged by local action checks (temporary path or encoded/remote command). Inspect before keeping enabled.',
    breaks: 'Disabling stops the task from running on its trigger; restore it from the File Vault if legitimate.'
  },

  // Protected Core OS & Security
  'core:service': {
    tier: TIERS.PROTECTED,
    summary: 'Core Windows operating system service required for normal startup, networking, or stability.',
    breaks: 'Protected — disabling can prevent Windows from booting or break essential OS features.'
  },
  'security:service': {
    tier: TIERS.PROTECTED,
    summary: 'Core Windows security, firewall, update, or cryptographic protection service.',
    breaks: 'Protected — disabling weakens built-in security protections or blocks security updates.'
  },
  'core:startup': {
    tier: TIERS.PROTECTED,
    summary: 'Core Windows sign-in or shell component required for your desktop session.',
    breaks: 'Protected — disabling can prevent your desktop or sign-in screen from loading.'
  },
  'security:startup': {
    tier: TIERS.PROTECTED,
    summary: 'Windows Security tray and protection health component.',
    breaks: 'Protected — disabling hides security alerts and protection status.'
  },
  'core:task': {
    tier: TIERS.PROTECTED,
    summary: 'Core Windows maintenance, servicing, security, or update task.',
    breaks: 'Protected — disabling can break Windows Updates, servicing, or security checks.'
  },

  // Caution — breaks specific feature
  'service:spooler': {
    tier: TIERS.CAUTION,
    summary: 'Manages print queues and document printing jobs.',
    breaks: 'Disabling breaks printing to physical printers and Microsoft Print to PDF.'
  },
  'service:bluetooth': {
    tier: TIERS.CAUTION,
    summary: 'Supports pairing and communication with Bluetooth devices.',
    breaks: 'Disabling breaks Bluetooth headphones, mice, keyboards, and file transfers.'
  },
  'service:audio': {
    tier: TIERS.CAUTION,
    summary: 'Manages Windows audio playback and recording devices.',
    breaks: 'Disabling mutes system sound and stops microphones from working.'
  },
  'service:search': {
    tier: TIERS.CAUTION,
    summary: 'Indexes local files, emails, and settings for fast searching.',
    breaks: 'Disabling makes Start menu and File Explorer searches noticeably slower.'
  },
  'service:sysmain': {
    tier: TIERS.CAUTION,
    summary: 'Preloads frequently used apps into memory based on usage patterns.',
    breaks: 'Disabling may slow app launches slightly on spinning hard drives.'
  },
  'service:wifi': {
    tier: TIERS.CAUTION,
    summary: 'Configures and manages wireless Wi-Fi network connections.',
    breaks: 'Disabling disconnects Wi-Fi and prevents connecting to wireless networks.'
  },
  'service:vm': {
    tier: TIERS.CAUTION,
    summary: 'Supports Hyper-V, Windows containers, or Windows Subsystem for Linux (WSL).',
    breaks: 'Disabling stops virtual machines, Docker/containers, or WSL distributions.'
  },
  'service:onesync': {
    tier: TIERS.CAUTION,
    summary: 'Synchronizes Mail, Calendar, Contacts, and account data for Microsoft apps.',
    breaks: 'Disabling stops background sync for built-in Mail, Calendar, and People apps.'
  },
  'service:xbox': {
    tier: TIERS.CAUTION,
    summary: 'Supports Xbox sign-in, Game Bar networking, and cloud game saves.',
    breaks: 'Disabling breaks Xbox app features, multiplayer authentication, and Game Pass saves.'
  },
  'service:rdp': {
    tier: TIERS.CAUTION,
    summary: 'Handles inbound Remote Desktop connections to this PC.',
    breaks: 'Disabling prevents connecting to this PC with Remote Desktop.'
  },
  'service:clipboard': {
    tier: TIERS.CAUTION,
    summary: 'Powers Windows clipboard history and cross-device clipboard sync.',
    breaks: 'Disabling turns off Win+V clipboard history and synced clipboard items.'
  },
  'service:biometrics': {
    tier: TIERS.CAUTION,
    summary: 'Supports Windows Hello fingerprint and facial-recognition sign-in.',
    breaks: 'Disabling prevents signing in with biometrics (PIN/password still work).'
  },
  'service:location': {
    tier: TIERS.CAUTION,
    summary: 'Monitors device location for Windows and approved apps.',
    breaks: 'Disabling breaks location-aware apps, Maps, and Find My Device.'
  },
  'startup:cloudSync': {
    tier: TIERS.CAUTION,
    summary: 'Cloud storage sync client that launches at sign-in.',
    breaks: 'Disabling pauses automatic file syncing until you open the app manually.'
  },
  'startup:chat': {
    tier: TIERS.CAUTION,
    summary: 'Messaging or meeting app configured to launch at sign-in.',
    breaks: 'Disabling stops automatic sign-in launch and background call/message notifications.'
  },
  'startup:hardwareCompanion': {
    tier: TIERS.CAUTION,
    summary: 'Audio or graphics driver companion utility.',
    breaks: 'Disabling may turn off tray controls, custom EQ, or hotkeys; core display/audio still work.'
  },
  'task:onedrive': {
    tier: TIERS.CAUTION,
    summary: 'Microsoft OneDrive background maintenance or update task.',
    breaks: 'Disabling pauses scheduled OneDrive checks or automatic updates.'
  },

  // Safe to disable (optional updaters, launchers, telemetry helpers)
  'startup:launcher': {
    tier: TIERS.SAFE,
    summary: 'Optional app or game launcher that starts automatically at sign-in.',
    breaks: 'The app will simply open when you launch it yourself instead of running in the background.'
  },
  'startup:updater': {
    tier: TIERS.SAFE,
    summary: 'Optional background update checker for a third-party app or browser.',
    breaks: 'Updates will check when you open the app instead of running automatically at sign-in.'
  },
  'service:updater': {
    tier: TIERS.SAFE,
    summary: 'Background update service for a browser or third-party app.',
    breaks: 'The app may stop updating silently in the background until you open it or check for updates.'
  },
  'service:telemetry': {
    tier: TIERS.SAFE,
    summary: 'Optional diagnostics, telemetry, or rarely used legacy Windows service.',
    breaks: 'Optional diagnostic data sharing or legacy fax/demo features are turned off; core apps keep working.'
  },
  'task:telemetry': {
    tier: TIERS.SAFE,
    summary: 'Optional Windows diagnostics, usage-reporting, or feedback scheduled task.',
    breaks: 'Stops optional telemetry and feedback uploads; Windows continues operating normally.'
  },
  'task:updater': {
    tier: TIERS.SAFE,
    summary: 'Optional scheduled update checker for a browser or third-party app.',
    breaks: 'Updates run when you launch the app instead of on a background schedule.'
  }
});

const PROTECTED_CORE_SERVICES = new Set([
  'rpcss', 'dcomlaunch', 'rpceptmapper', 'lsm', 'samss', 'eventlog', 'plugplay',
  'winmgmt', 'power', 'brokerinfrastructure', 'systemeventsbroker', 'timebrokersvc',
  'dhcp', 'dnscache', 'nsi', 'netprofm', 'wininit', 'profsvc', 'gpsvc',
  'coremessagingregistrar', 'staterepository', 'trustedinstaller', 'appinfo',
  'schedule', 'usermanager', 'eventSystem'.toLowerCase(), 'themes', 'fontcache',
  'deviceassociationservice', 'textinputmanagementservice', 'appxsvc', 'clipsvc'
]);

const PROTECTED_SECURITY_SERVICES = new Set([
  'windefend', 'mpssvc', 'bfe', 'securityhealthservice', 'sense', 'wscsvc',
  'mdcoresvc', 'wdnissvc', 'cryptsvc', 'keyiso', 'vaultsvc', 'wuauserv',
  'usosvc', 'waasmedicsvc', 'dosvc', 'bits', 'winhttpautoproxysvc', 'sppsvc',
  'ngcsvc', 'ngcctnrsvc'
]);

const CAUTION_SERVICE_RULES = [
  [/^(spooler|printworkflowusersvc|printnotify)/i, 'service:spooler'],
  [/^(bthserv|btagservice|bthavctpsvc|bthenum|bthtel|bthusersvc)/i, 'service:bluetooth'],
  [/^(audiosrv|audioendpointbuilder)/i, 'service:audio'],
  [/^wsearch$/i, 'service:search'],
  [/^sysmain$/i, 'service:sysmain'],
  [/^wlansvc$/i, 'service:wifi'],
  [/^(vmms|vmcompute|vmic|hvhost|wslservice|lxssmanager)/i, 'service:vm'],
  [/^onesyncsvc/i, 'service:onesync'],
  [/^(xblauthmanager|xblgamesave|xboxnetapisvc|xboxgipsvc|gamingservices)/i, 'service:xbox'],
  [/^(termservice|umrdpservice|sessionenv)/i, 'service:rdp'],
  [/^cbdhsvc/i, 'service:clipboard'],
  [/^wbiosrvc$/i, 'service:biometrics'],
  [/^lfsvc$/i, 'service:location']
];

const SAFE_SERVICE_RULES = [
  [/^(edgeupdate|edgeupdatem|gupdate|gupdatem|googleupdaterservice|braveupdate|braveupdatem|adobeupdateservice|adobearmservice|mozillamaintenance|operaautoupdate|zoomsharingservice)/i, 'service:updater'],
  [/^(diagtrack|dmwappushservice|fax|retaildemo|wisvc|remoteregistry|mapsbroker|walletservice|xbl.*none)/i, 'service:telemetry']
];

const PROTECTED_TASK_PATH_PATTERNS = [
  /^\\microsoft\\windows\\windows defender\\/i,
  /^\\microsoft\\windows\\windowsupdate\\/i,
  /^\\microsoft\\windows\\updateorchestrator\\/i,
  /^\\microsoft\\windows\\servicing\\/i,
  /^\\microsoft\\windows\\cryptography\\/i,
  /^\\microsoft\\windows\\certificateservicesclient\\/i,
  /^\\microsoft\\windows\\plug and play\\/i,
  /^\\microsoft\\windows\\time synchronization\\/i,
  /^\\microsoft\\windows\\task scheduler\\/i,
  /^\\microsoft\\windows\\systemrestore\\/i,
  /^\\microsoft\\windows\\winlogon\\/i,
  /^\\microsoft\\windows\\tpm\\/i,
  /^\\microsoft\\windows\\bitlocker\\/i,
  /^\\microsoft\\windows\\chkdsk\\/i,
  /^\\microsoft\\windows\\memorydiagnostic\\/i,
  /^\\microsoft\\windows\\registry\\/i
];

const SAFE_TASK_PATTERNS = [
  [/^\\microsoft\\windows\\(application experience|customer experience improvement program|feedback\\siuf|autochk\\proxy|diskdiagnostic|power efficiency diagnostics|cloudexperiencehost)/i, 'task:telemetry'],
  [/(googleupdate|adobe.*update|edgeupdate|braveupdate|firefox default browser agent|opera scheduled|ccleaner|zoom.*update)/i, 'task:updater']
];

function normalizeText(value) {
  return String(value || '').trim();
}

function isWindowsSystemPath(filePath) {
  const value = normalizeText(filePath).replace(/^"+|"+$/g, '');
  if (!value) return false;
  return /^(?:%SystemRoot%|%WINDIR%|C:\\Windows)(?:\\|$)/i.test(value);
}

function isMicrosoftPublisher(value) {
  return /\bmicrosoft(?:\s+corporation|\s+windows)?\b/i.test(normalizeText(value));
}

function buildGuidance(ruleId, { isMicrosoftSystem = false, confidence = 'curated' } = {}) {
  const entry = ENTRIES[ruleId] || ENTRIES['startup:generic'];
  const keyBase = `tools.guidance.${ruleId.replace(/:/g, '.')}`;
  return {
    tier: entry.tier,
    ruleId,
    summaryKey: `${keyBase}.summary`,
    breaksKey: `${keyBase}.breaks`,
    defaultSummary: entry.summary,
    defaultBreaks: entry.breaks,
    isMicrosoftSystem: !!isMicrosoftSystem,
    canDisable: entry.tier !== TIERS.PROTECTED,
    confidence
  };
}

/**
 * Determine whether a Windows service is a built-in Microsoft system service
 * that should be hidden when "Hide Microsoft System Services" is enabled.
 * Flagged services are NEVER treated as Microsoft system services so risky
 * entries always remain visible.
 */
function isMicrosoftSystemService(service = {}) {
  if (!service || service.flagged || service.risk === 'high' || service.risk === 'medium') return false;
  const name = normalizeText(service.name).toLowerCase();
  const exePath = normalizeText(service.executablePath || service.pathName);
  const publisher = normalizeText(service.publisher);
  if (PROTECTED_CORE_SERVICES.has(name) || PROTECTED_SECURITY_SERVICES.has(name)) {
    return isWindowsSystemPath(exePath) || isMicrosoftPublisher(publisher) || !publisher;
  }
  if (/^(edgeupdate|edgeupdatem|onedrive)/i.test(name)) return false;
  if (isWindowsSystemPath(exePath)) {
    return !publisher || isMicrosoftPublisher(publisher);
  }
  return false;
}

function classifyStartupItem(item = {}) {
  const name = normalizeText(item.name);
  const friendlyName = normalizeText(item.friendlyName || item.productName || item.name);
  const command = normalizeText(item.command);
  const exePath = normalizeText(item.exePath);
  const publisher = normalizeText(item.publisher);
  const location = normalizeText(item.location);
  const combined = `${name} ${friendlyName} ${command} ${exePath} ${publisher}`.toLowerCase();
  const flaggedPath = /\\temp\\|\\users\\public\\|\\appdata\\roaming\\/i.test(command) && item.signature !== 'Valid';
  const isRiskHigh = item.risk === 'high' || flaggedPath;

  // Core Windows sign-in / security entries (only when NOT running from a suspicious user-writable path).
  if (!isRiskHigh && (
    (/winlogon/i.test(location) && /^(shell|userinit|taskman)$/i.test(name))
    || /securityhealthsystray\.exe/i.test(command)
    || (/windows defender/i.test(combined) && isWindowsSystemPath(exePath || command))
  )) {
    const isSecurity = /securityhealth|defender/i.test(combined);
    return buildGuidance(isSecurity ? 'security:startup' : 'core:startup', {
      isMicrosoftSystem: true,
      confidence: 'curated'
    });
  }

  if (isRiskHigh) {
    return buildGuidance('startup:suspicious', { isMicrosoftSystem: false, confidence: 'heuristic' });
  }

  // Known optional cloud/chat/hardware companion entries -> caution.
  if (/(onedrive|dropbox|googledrive|google drive|icloud)/i.test(combined)) {
    return buildGuidance('startup:cloudSync', { isMicrosoftSystem: false, confidence: 'curated' });
  }
  if (/(microsoft teams|\bteams\.exe|\bmsteams\b)/i.test(combined)) {
    return buildGuidance('startup:chat', { isMicrosoftSystem: false, confidence: 'curated' });
  }
  if (/(realtek|rtkaud|wavesmaxx|dolby|igfx|nvbackend|nvidia container|radeonsoftware|amdsoftware)/i.test(combined)) {
    return buildGuidance('startup:hardwareCompanion', { isMicrosoftSystem: false, confidence: 'curated' });
  }

  // Known optional launchers and updaters -> safe.
  if (/(steam\.exe|discord\.exe|\bdiscord\b|spotify\.exe|\bspotify\b|epicgameslauncher|battle\.net|ubisoftconnect|eadesktop|origin\.exe|gog galaxy|riotclient|\bzoom\.exe|\bslack\.exe)/i.test(combined)) {
    return buildGuidance('startup:launcher', { isMicrosoftSystem: false, confidence: 'curated' });
  }
  if (/(googleupdate|microsoftedgeautolaunch|braveupdate|adobe.*updater|adobearm|adobegcclient|jusched|ituneshelper|mozilla maintenance|ccleaner)/i.test(combined)) {
    return buildGuidance('startup:updater', { isMicrosoftSystem: false, confidence: 'curated' });
  }

  if (item.signature && !['Valid', 'NotSupported', 'TrustedSystemPath'].includes(item.signature)) {
    return buildGuidance('startup:unsigned', { isMicrosoftSystem: false, confidence: 'heuristic' });
  }

  // Conservative fallback: unknown third-party items default to caution.
  return buildGuidance('startup:generic', { isMicrosoftSystem: false, confidence: 'heuristic' });
}

function classifyService(service = {}) {
  const name = normalizeText(service.name).toLowerCase();
  const displayName = normalizeText(service.displayName);
  const exePath = normalizeText(service.executablePath || service.pathName);
  const signature = normalizeText(service.signature);
  const msSystem = isMicrosoftSystemService(service);
  const isHighRiskPath = service.risk === 'high' || /\\temp\\|\\users\\public\\|\\appdata\\roaming\\/i.test(exePath);
  const hasTrustedSignature = !signature || ['Valid', 'TrustedSystemPath', 'NotSupported'].includes(signature);

  // Protect verified core OS and security services even if a quoting quirk triggers a medium warning.
  if (!isHighRiskPath && hasTrustedSignature) {
    if (PROTECTED_SECURITY_SERVICES.has(name)) {
      return buildGuidance('security:service', { isMicrosoftSystem: msSystem, confidence: 'curated' });
    }
    if (PROTECTED_CORE_SERVICES.has(name)) {
      return buildGuidance('core:service', { isMicrosoftSystem: msSystem, confidence: 'curated' });
    }
  }

  if (service.flagged || isHighRiskPath) {
    return buildGuidance('service:flagged', { isMicrosoftSystem: false, confidence: 'heuristic' });
  }

  for (const [pattern, ruleId] of CAUTION_SERVICE_RULES) {
    if (pattern.test(name)) {
      return buildGuidance(ruleId, { isMicrosoftSystem: msSystem, confidence: 'curated' });
    }
  }

  for (const [pattern, ruleId] of SAFE_SERVICE_RULES) {
    if (pattern.test(name) || pattern.test(displayName)) {
      return buildGuidance(ruleId, { isMicrosoftSystem: msSystem, confidence: 'curated' });
    }
  }

  if (msSystem || (isWindowsSystemPath(exePath) && isMicrosoftPublisher(service.publisher))) {
    return buildGuidance('service:microsoftGeneric', { isMicrosoftSystem: msSystem, confidence: 'heuristic' });
  }

  // Conservative fallback: unknown third-party services default to caution.
  return buildGuidance('service:generic', { isMicrosoftSystem: false, confidence: 'heuristic' });
}

function classifyTask(task = {}) {
  const rawName = normalizeText(task.rawName || task.name);
  const taskPath = normalizeText(task.path || '\\');
  const fullPath = `${taskPath}${rawName}`;
  const combined = `${fullPath} ${normalizeText(task.description)} ${normalizeText(task.publisher)}`.toLowerCase();

  if (task.flagged || task.risk === 'high') {
    return buildGuidance('task:flagged', { isMicrosoftSystem: false, confidence: 'heuristic' });
  }

  if (PROTECTED_TASK_PATH_PATTERNS.some((pattern) => pattern.test(taskPath))) {
    return buildGuidance('core:task', { isMicrosoftSystem: true, confidence: 'curated' });
  }

  if (/onedrive/i.test(fullPath)) {
    return buildGuidance('task:onedrive', { isMicrosoftSystem: false, confidence: 'curated' });
  }

  for (const [pattern, ruleId] of SAFE_TASK_PATTERNS) {
    if (pattern.test(taskPath) || pattern.test(combined)) {
      return buildGuidance(ruleId, { isMicrosoftSystem: !!task.trustedMicrosoft, confidence: 'curated' });
    }
  }

  if (task.trustedMicrosoft || /^\\microsoft\\/i.test(taskPath)) {
    return buildGuidance('task:microsoftGeneric', { isMicrosoftSystem: !!task.trustedMicrosoft, confidence: 'heuristic' });
  }

  // Conservative fallback: unknown third-party tasks default to caution.
  return buildGuidance('task:generic', { isMicrosoftSystem: false, confidence: 'heuristic' });
}

function explainItem(item, kind = 'startup') {
  const normalizedKind = String(kind || 'startup').toLowerCase();
  if (normalizedKind === 'service') return classifyService(item);
  if (normalizedKind === 'task') return classifyTask(item);
  return classifyStartupItem(item);
}

module.exports = {
  TIERS,
  ENTRIES,
  classifyStartupItem,
  classifyService,
  classifyTask,
  explainItem,
  isMicrosoftSystemService,
  isWindowsSystemPath,
  isMicrosoftPublisher
};
