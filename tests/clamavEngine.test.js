'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');

// Mock the spawn function to avoid actually running clamscan
let mockSpawn = null;
let mockSpawnArgs = [];
let mockSpawnCallbacks = {};

function createMockProcess() {
  const proc = new EventEmitter();
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.kill = () => {
    proc.emit('close', 1);
  };
  return proc;
}

describe('ClamAVEngine', () => {
  let tmp;
  let ClamAVEngine;
  let originalSpawn;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'soterios-clamav-'));
    
    // Create mock clamav directory structure
    const clamavDir = path.join(tmp, 'clamav');
    fs.mkdirSync(clamavDir, { recursive: true });
    fs.mkdirSync(path.join(clamavDir, 'database'), { recursive: true });
    fs.mkdirSync(path.join(clamavDir, 'certs'), { recursive: true });
    
    // Create mock executables
    fs.writeFileSync(path.join(clamavDir, 'clamscan.exe'), 'mock');
    fs.writeFileSync(path.join(clamavDir, 'freshclam.exe'), 'mock');
    
    // Mock spawn
    originalSpawn = require('child_process').spawn;
    mockSpawnArgs = [];
    mockSpawnCallbacks = {};
    
    require('child_process').spawn = function(exe, args, options) {
      mockSpawnArgs.push({ exe, args, options });
      const proc = createMockProcess();
      
      // Simulate successful freshclam update
      if (exe.includes('freshclam')) {
        setTimeout(() => {
          proc.stdout.emit('data', 'ClamAV update process started\n');
          proc.stdout.emit('data', 'Downloading main.cvd\n');
          proc.stdout.emit('data', 'Downloading daily.cvd\n');
          proc.emit('close', 0);
        }, 10);
      }
      
      // Simulate successful clamscan
      if (exe.includes('clamscan')) {
        setTimeout(() => {
          proc.stdout.emit('data', '/test/file: OK\n');
          proc.emit('close', 0);
        }, 10);
      }
      
      return proc;
    };
    
    // Clear require cache to get fresh module
    delete require.cache[require.resolve('../src/security/ClamAVEngine')];
    ClamAVEngine = require('../src/security/ClamAVEngine');
  });

  afterEach(() => {
    require('child_process').spawn = originalSpawn;
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {}
  });

  it('constructor resolves baseDir from candidates', () => {
    const engine = new ClamAVEngine({ baseDir: path.join(tmp, 'clamav') });
    assert.ok(engine.baseDir.includes('clamav'));
    assert.ok(engine.clamscanPath.includes('clamscan.exe'));
    assert.ok(engine.freshclamPath.includes('freshclam.exe'));
    assert.equal(engine.isReady, false);
  });

  it('constructor uses fallback when baseDir not provided', () => {
    const engine = new ClamAVEngine();
    assert.ok(engine.baseDir);
    assert.ok(engine.clamscanPath);
    assert.ok(engine.freshclamPath);
  });

  it('init creates dbDir and sets isReady when clamscan exists', async () => {
    const engine = new ClamAVEngine({ baseDir: path.join(tmp, 'clamav') });
    await engine.init();
    assert.equal(engine.isReady, true);
    assert.ok(fs.existsSync(engine.dbDir));
  });

  it('init sets isReady false when clamscan not found', async () => {
    const badDir = path.join(tmp, 'bad-clamav');
    fs.mkdirSync(badDir, { recursive: true });
    const originalExistsSync = fs.existsSync;
    fs.existsSync = (p) => {
      if (typeof p === 'string' && p.includes('clamscan.exe')) return false;
      return originalExistsSync(p);
    };
    try {
      const engine = new ClamAVEngine({ baseDir: badDir });
      await engine.init();
      assert.equal(engine.isReady, false);
    } finally {
      fs.existsSync = originalExistsSync;
    }
  });

  it('getStatus returns current engine state', async () => {
    const engine = new ClamAVEngine({ baseDir: path.join(tmp, 'clamav') });
    await engine.init();
    const status = engine.getStatus();
    assert.equal(status.ready, true);
    assert.equal(typeof status.hasDefinitions, 'boolean');
    assert.equal(status.baseDir, engine.baseDir);
    assert.equal(status.dbDir, engine.dbDir);
  });

  it('hasVirusDatabase returns false when no db files exist', () => {
    const engine = new ClamAVEngine({ baseDir: path.join(tmp, 'clamav') });
    assert.equal(engine.hasVirusDatabase(), false);
  });

  it('hasVirusDatabase returns true when cvd files exist', () => {
    const engine = new ClamAVEngine({ baseDir: path.join(tmp, 'clamav') });
    fs.writeFileSync(path.join(engine.dbDir, 'main.cvd'), 'mock');
    assert.equal(engine.hasVirusDatabase(), true);
  });

  it('hasVirusDatabase returns true when cld files exist', () => {
    const engine = new ClamAVEngine({ baseDir: path.join(tmp, 'clamav') });
    fs.writeFileSync(path.join(engine.dbDir, 'daily.cld'), 'mock');
    assert.equal(engine.hasVirusDatabase(), true);
  });

  it('hasVirusDatabase returns true when hdb files exist', () => {
    const engine = new ClamAVEngine({ baseDir: path.join(tmp, 'clamav') });
    fs.writeFileSync(path.join(engine.dbDir, 'test.hdb'), 'mock');
    assert.equal(engine.hasVirusDatabase(), true);
  });

  it('toClamPath converts Windows paths to forward slashes', () => {
    const engine = new ClamAVEngine({ baseDir: path.join(tmp, 'clamav') });
    const result = engine.toClamPath('C:\\Program Files\\test');
    assert.equal(result, 'C:/Program Files/test');
  });

  it('ensureFreshclamConfig creates config file', () => {
    const engine = new ClamAVEngine({ baseDir: path.join(tmp, 'clamav') });
    const configPath = engine.ensureFreshclamConfig();
    assert.ok(fs.existsSync(configPath));
    const content = fs.readFileSync(configPath, 'utf8');
    assert.ok(content.includes('DatabaseDirectory'));
    assert.ok(content.includes('DatabaseMirror'));
  });

  it('ensureFreshclamConfig includes certs dir when exists', () => {
    const engine = new ClamAVEngine({ baseDir: path.join(tmp, 'clamav') });
    const configPath = engine.ensureFreshclamConfig();
    const content = fs.readFileSync(configPath, 'utf8');
    assert.ok(content.includes('CVDCertsDirectory'));
  });

  it('updateDefinitions returns success when freshclam succeeds', async () => {
    const engine = new ClamAVEngine({ baseDir: path.join(tmp, 'clamav') });
    const result = await engine.updateDefinitions();
    assert.equal(result.success, true);
  });

  it('shares an in-flight definition update instead of spawning freshclam twice', async () => {
    const engine = new ClamAVEngine({ baseDir: path.join(tmp, 'clamav') });
    const first = engine.updateDefinitions();
    const second = engine.updateDefinitions();
    assert.equal(first, second);
    const [firstResult, secondResult] = await Promise.all([first, second]);
    assert.equal(firstResult.success, true);
    assert.equal(secondResult.success, true);
    assert.equal(mockSpawnArgs.filter(({ exe }) => exe.includes('freshclam')).length, 1);
  });

  it('updateDefinitions returns error when freshclam not found', async () => {
    const badDir = path.join(tmp, 'bad-clamav');
    fs.mkdirSync(badDir, { recursive: true });
    const originalExistsSync = fs.existsSync;
    fs.existsSync = (p) => {
      if (typeof p === 'string' && (p.includes('clamscan.exe') || p.includes('freshclam.exe'))) return false;
      return originalExistsSync(p);
    };
    try {
      const engine = new ClamAVEngine({ baseDir: badDir });
      const result = await engine.updateDefinitions();
      assert.equal(result.success, false);
      assert.ok(result.error.includes('not found'));
    } finally {
      fs.existsSync = originalExistsSync;
    }
  });

  it('scanFile returns error when not ready', async () => {
    const engine = new ClamAVEngine({ baseDir: path.join(tmp, 'clamav') });
    const result = await engine.scanFile(path.join(tmp, 'test.txt'));
    assert.equal(result.success, false);
    assert.ok(result.error.includes('not ready'));
  });

  it('scanFile scans file successfully when ready', async () => {
    const engine = new ClamAVEngine({ baseDir: path.join(tmp, 'clamav') });
    // Create a mock database file to make it ready
    fs.writeFileSync(path.join(engine.dbDir, 'main.cvd'), 'mock');
    await engine.init();
    
    const testFile = path.join(tmp, 'test.txt');
    fs.writeFileSync(testFile, 'test content');
    
    const result = await engine.scanFile(testFile);
    assert.equal(result.success, true);
    assert.equal(result.threatsFound, 0);
  });

  it('scanFile returns error for non-existent file', async () => {
    const engine = new ClamAVEngine({ baseDir: path.join(tmp, 'clamav') });
    fs.writeFileSync(path.join(engine.dbDir, 'main.cvd'), 'mock');
    await engine.init();
    
    const result = await engine.scanFile(path.join(tmp, 'nonexistent.txt'));
    assert.equal(result.success, false);
  });

  it('scanFile scans directory recursively', async () => {
    const engine = new ClamAVEngine({ baseDir: path.join(tmp, 'clamav') });
    fs.writeFileSync(path.join(engine.dbDir, 'main.cvd'), 'mock');
    await engine.init();
    
    const testDir = path.join(tmp, 'testdir');
    fs.mkdirSync(testDir);
    fs.writeFileSync(path.join(testDir, 'file.txt'), 'content');
    
    const result = await engine.scanFile(testDir);
    assert.equal(result.success, true);
  });

  it('abortCurrentScan kills active scan process', async () => {
    const engine = new ClamAVEngine({ baseDir: path.join(tmp, 'clamav') });
    fs.writeFileSync(path.join(engine.dbDir, 'main.cvd'), 'mock');
    await engine.init();
    
    const testFile = path.join(tmp, 'test.txt');
    fs.writeFileSync(testFile, 'test');
    
    // Start a scan (it will be mocked)
    const scanPromise = engine.scanFile(testFile);
    
    // Abort immediately
    const killed = engine.abortCurrentScan();
    assert.equal(killed, true);
  });

  it('abortCurrentScan returns false when no active process', () => {
    const engine = new ClamAVEngine({ baseDir: path.join(tmp, 'clamav') });
    const killed = engine.abortCurrentScan();
    assert.equal(killed, false);
  });

  it('abortCurrentScan kills an active definition update', () => {
    const engine = new ClamAVEngine({ baseDir: path.join(tmp, 'clamav') });
    let updateKills = 0;
    engine.activeUpdateProcess = { kill() { updateKills += 1; } };
    const killed = engine.abortCurrentScan();
    assert.equal(killed, true);
    assert.equal(updateKills, 1);
    assert.equal(engine.cancelUpdateRequested, true);
    assert.equal(engine.cancelScanRequested, false);
  });

  it('abortCurrentScan kills both active scan and update children in one call', () => {
    const engine = new ClamAVEngine({ baseDir: path.join(tmp, 'clamav') });
    let scanKills = 0;
    let updateKills = 0;
    engine.activeScanProcess = { kill() { scanKills += 1; } };
    engine.activeUpdateProcess = { kill() { updateKills += 1; } };
    const killed = engine.abortCurrentScan();
    assert.equal(killed, true);
    assert.equal(scanKills, 1);
    assert.equal(updateKills, 1);
    assert.equal(engine.cancelScanRequested, true);
    assert.equal(engine.cancelUpdateRequested, true);
  });

  it('init attempts update when no database exists', async () => {
    const engine = new ClamAVEngine({ baseDir: path.join(tmp, 'clamav') });
    // Ensure no database files exist
    const dbFiles = fs.readdirSync(engine.dbDir);
    dbFiles.forEach(f => fs.unlinkSync(path.join(engine.dbDir, f)));
    
    await engine.init();
    // Should still be ready even if update fails (graceful degradation)
    assert.equal(engine.isReady, true);
  });

  it('scanFile times out when clamscan hangs and recovers scan state', async () => {
    // A hung clamscan (no output, no exit) previously left isScanning true
    // forever, blocking every later scan with "Scan already in progress".
    // Regression: scanFile must resolve via the inactivity timeout, kill the
    // subprocess, and clear activeScanProcess so the engine can scan again.
    // The engine's timeout timer is unref'd, so a ref'd keep-alive timer is
    // required to let the event loop advance in this test.
    let kills = 0;
    require('child_process').spawn = () => {
      const p = new EventEmitter();
      p.stdout = new EventEmitter();
      p.stderr = new EventEmitter();
      p.kill = () => {
        kills += 1;
        p.emit('close', 1); // simulate the OS reporting the kill
      };
      return p;
    };
    delete require.cache[require.resolve('../src/security/ClamAVEngine')];
    const FreshClamAVEngine = require('../src/security/ClamAVEngine');
    const engine = new FreshClamAVEngine({ baseDir: path.join(tmp, 'clamav') });
    fs.writeFileSync(path.join(engine.dbDir, 'main.cvd'), 'mock');
    await engine.init();

    const testFile = path.join(tmp, 'hung.bin');
    fs.writeFileSync(testFile, 'x');

    const keepAlive = setTimeout(() => {}, 500);
    try {
      const result = await engine.scanFile(testFile, null, { inactivityTimeoutMs: 50 });
      assert.equal(result.success, false);
      assert.equal(result.error, 'Scan timed out');
      assert.equal(kills, 1);
      assert.equal(engine.activeScanProcess, null);

      // A subsequent scan is not blocked by the timed-out one.
      const again = await engine.scanFile(testFile, null, { inactivityTimeoutMs: 50 });
      assert.equal(again.error, 'Scan timed out');
      assert.equal(engine.activeScanProcess, null);
    } finally {
      clearTimeout(keepAlive);
    }
  });

  it('updateDefinitions times out when freshclam hangs', async () => {
    const proc = new EventEmitter();
    proc.stdout = new EventEmitter();
    proc.stderr = new EventEmitter();
    let killed = false;
    proc.kill = () => {
      killed = true;
      proc.emit('close', 1); // simulate the OS reporting the kill
    };

    require('child_process').spawn = () => proc;
    delete require.cache[require.resolve('../src/security/ClamAVEngine')];
    const FreshClamAVEngine = require('../src/security/ClamAVEngine');
    const engine = new FreshClamAVEngine({ baseDir: path.join(tmp, 'clamav') });

    const keepAlive = setTimeout(() => {}, 500);
    try {
      const result = await engine.updateDefinitions(null, { timeoutMs: 50 });
      assert.equal(result.success, false);
      assert.equal(result.error, 'Definition update timed out');
      assert.equal(killed, true);
      assert.equal(engine.activeUpdateProcess, null);
    } finally {
      clearTimeout(keepAlive);
    }
  });

  it('resolves an app.asar baseDir to the app.asar.unpacked directory', () => {
    // Packaged layout: the real executables live under app.asar.unpacked,
    // while fs lookups through the virtual app.asar path still "succeed"
    // under Electron's asar redirection. spawn() is not redirected, so the
    // engine must resolve to the unpacked directory.
    const unpackedDir = path.join(tmp, 'resources', 'app.asar.unpacked', 'assets', 'clamav');
    fs.mkdirSync(unpackedDir, { recursive: true });
    fs.writeFileSync(path.join(unpackedDir, 'clamscan.exe'), 'mock');
    fs.writeFileSync(path.join(unpackedDir, 'freshclam.exe'), 'mock');
    const asarDir = path.join(tmp, 'resources', 'app.asar', 'assets', 'clamav');
    const engine = new ClamAVEngine({ baseDir: asarDir });
    assert.equal(engine.baseDir, unpackedDir);
    assert.equal(engine.clamscanPath, path.join(unpackedDir, 'clamscan.exe'));
    assert.equal(engine.freshclamPath, path.join(unpackedDir, 'freshclam.exe'));
  });

  it('spawns freshclam from app.asar.unpacked when baseDir is an asar path', async () => {
    const unpackedDir = path.join(tmp, 'resources', 'app.asar.unpacked', 'assets', 'clamav');
    fs.mkdirSync(unpackedDir, { recursive: true });
    fs.writeFileSync(path.join(unpackedDir, 'clamscan.exe'), 'mock');
    fs.writeFileSync(path.join(unpackedDir, 'freshclam.exe'), 'mock');
    const engine = new ClamAVEngine({
      baseDir: path.join(tmp, 'resources', 'app.asar', 'assets', 'clamav')
    });
    const result = await engine.updateDefinitions();
    assert.equal(result.success, true);
    assert.equal(mockSpawnArgs.length, 1);
    assert.equal(mockSpawnArgs[0].exe, path.join(unpackedDir, 'freshclam.exe'));
    assert.equal(mockSpawnArgs[0].options.cwd, unpackedDir);
  });

  it('leaves plain and already-unpacked baseDirs unchanged', () => {
    const plain = new ClamAVEngine({ baseDir: path.join(tmp, 'clamav') });
    assert.equal(plain.baseDir, path.join(tmp, 'clamav'));

    const unpackedDir = path.join(tmp, 'resources', 'app.asar.unpacked', 'assets', 'clamav');
    fs.mkdirSync(unpackedDir, { recursive: true });
    fs.writeFileSync(path.join(unpackedDir, 'clamscan.exe'), 'mock');
    const unpacked = new ClamAVEngine({ baseDir: unpackedDir });
    assert.equal(unpacked.baseDir, unpackedDir);

    assert.equal(
      ClamAVEngine.toUnpackedPath(path.join(tmp, 'app.asar')),
      path.join(tmp, 'app.asar.unpacked')
    );
    assert.equal(
      ClamAVEngine.toUnpackedPath(path.join(tmp, 'app.asar.unpacked')),
      path.join(tmp, 'app.asar.unpacked')
    );
    // Only a whole `app.asar` segment is rewritten — not a longer name
    // ending in that suffix, and a bare `app.asar` segment still matches.
    assert.equal(
      ClamAVEngine.toUnpackedPath(path.join(tmp, 'myapp.asar', 'clamav')),
      path.join(tmp, 'myapp.asar', 'clamav')
    );
    assert.equal(ClamAVEngine.toUnpackedPath('app.asar'), 'app.asar.unpacked');
  });
});

describe('ClamAVEngine exit-code semantics (BUG-5)', () => {
  let tmp;
  let ClamAVEngine;
  let originalSpawn;

  function mockClamExit(exitCode, stdoutLines = []) {
    require('child_process').spawn = function (exe, args, options) {
      const proc = createMockProcess();
      if (String(exe).includes('clamscan')) {
        setTimeout(() => {
          for (const line of stdoutLines) proc.stdout.emit('data', line);
          proc.emit('close', exitCode);
        }, 10);
      } else {
        setTimeout(() => proc.emit('close', 0), 10);
      }
      return proc;
    };
    // ClamAVEngine destructures spawn at load: re-require so the mock takes effect.
    delete require.cache[require.resolve('../src/security/ClamAVEngine')];
    ClamAVEngine = require('../src/security/ClamAVEngine');
  }

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'soterios-clamav-exit-'));
    const clamavDir = path.join(tmp, 'clamav');
    fs.mkdirSync(clamavDir, { recursive: true });
    fs.mkdirSync(path.join(clamavDir, 'database'), { recursive: true });
    fs.mkdirSync(path.join(clamavDir, 'certs'), { recursive: true });
    fs.writeFileSync(path.join(clamavDir, 'clamscan.exe'), 'mock');
    fs.writeFileSync(path.join(clamavDir, 'freshclam.exe'), 'mock');
    originalSpawn = require('child_process').spawn;
    delete require.cache[require.resolve('../src/security/ClamAVEngine')];
    ClamAVEngine = require('../src/security/ClamAVEngine');
  });

  afterEach(() => {
    require('child_process').spawn = originalSpawn;
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {}
  });

  async function readyEngine() {
    const engine = new ClamAVEngine({ baseDir: path.join(tmp, 'clamav') });
    fs.writeFileSync(path.join(engine.dbDir, 'main.cvd'), 'mock');
    await engine.init();
    const target = path.join(tmp, 'target.txt');
    fs.writeFileSync(target, 'content');
    return { engine, target };
  }

  it('exit 0 reports a successful clean scan', async () => {
    mockClamExit(0, ['C:\\t\\a.txt: OK\n']);
    const { engine, target } = await readyEngine();
    const result = await engine.scanFile(target);
    assert.equal(result.success, true);
    assert.equal(result.threatsFound, 0);
  });

  it('exit 1 with a finding reports success with the detection', async () => {
    mockClamExit(1, ['C:\\t\\a.txt: Win.Test.Eicar FOUND\n']);
    const { engine, target } = await readyEngine();
    const result = await engine.scanFile(target);
    assert.equal(result.success, true);
    assert.equal(result.threatsFound, 1);
    assert.equal(result.threats[0].name, 'Win.Test.Eicar');
  });

  it('access-denied-only code 2 preserves the warning behavior', async () => {
    mockClamExit(2, ["C:\\t\\locked.txt: Can't open file: Access is denied. ERROR\n"]);
    const { engine, target } = await readyEngine();
    const result = await engine.scanFile(target);
    assert.equal(result.success, true);
    assert.ok(Array.isArray(result.warnings) && result.warnings.length > 0);
    assert.match(String(result.note || ''), /protected file/i);
  });

  it('genuine code-2 scanner error reports failure', async () => {
    mockClamExit(2, ['LibClamAV ERROR: broken database\n']);
    const { engine, target } = await readyEngine();
    const result = await engine.scanFile(target);
    assert.equal(result.success, false);
    assert.ok(result.error);
  });

  it('exit 3 reports failure, never a clean scan', async () => {
    mockClamExit(3, ['C:\\t\\a.txt: OK\n']);
    const { engine, target } = await readyEngine();
    const result = await engine.scanFile(target);
    assert.equal(result.success, false);
    assert.ok(result.error);
  });

  it('another unexpected nonzero exit reports failure', async () => {
    mockClamExit(5, []);
    const { engine, target } = await readyEngine();
    const result = await engine.scanFile(target);
    assert.equal(result.success, false);
  });

  it('null/signal termination reports failure', async () => {
    mockClamExit(null, ['C:\\t\\a.txt: OK\n']);
    const { engine, target } = await readyEngine();
    const result = await engine.scanFile(target);
    assert.equal(result.success, false);
    assert.ok(result.error);
  });
});
