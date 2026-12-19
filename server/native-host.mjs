import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.mjs';
import { createLogger } from './logger.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MAX_FRAME_BYTES = 1024 * 1024;
const HEALTH_TIMEOUT_MS = 1000;
const STARTUP_TIMEOUT_MS = 6000;
const POLL_INTERVAL_MS = 150;

const config = loadConfig();
const logger = createLogger({ logFile: config.logFile, component: 'native-host' });

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Read a single Native Messaging JSON frame (4-byte UInt32LE length prefix + UTF-8 JSON).
 * @returns {Promise<any>}
 */
function readNativeMessage() {
  return new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0);
    let settled = false;

    const cleanup = () => {
      process.stdin.off('data', onData);
      process.stdin.off('end', onEnd);
      process.stdin.off('error', onError);
    };

    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const onData = (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length < 4) return;

      const msgLen = buffer.readUInt32LE(0);
      if (msgLen === 0 || msgLen > MAX_FRAME_BYTES) {
        fail(new Error(`Invalid native message frame length: ${msgLen}`));
        return;
      }

      if (buffer.length < 4 + msgLen) return;

      const raw = buffer.subarray(4, 4 + msgLen).toString('utf8');
      settled = true;
      cleanup();
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(new Error(`Invalid JSON in native message: ${err.message}`));
      }
    };

    const onEnd = () => {
      if (!settled) {
        fail(new Error('Unexpected EOF while reading native message'));
      }
    };

    const onError = (err) => fail(err);

    process.stdin.on('data', onData);
    process.stdin.on('end', onEnd);
    process.stdin.on('error', onError);
    process.stdin.resume();
  });
}

/**
 * Write a single Native Messaging JSON frame to stdout without any extra text.
 * @param {object} payload
 * @returns {Promise<void>}
 */
function sendNativeMessage(payload) {
  return new Promise((resolve) => {
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    const header = Buffer.allocUnsafe(4);
    header.writeUInt32LE(body.length, 0);
    const frame = Buffer.concat([header, body]);
    process.stdout.write(frame, () => resolve());
  });
}

async function checkDaemonHealth(host, port) {
  try {
    const res = await fetch(`http://${host}:${port}/health`, {
      method: 'GET',
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS)
    });
    if (!res.ok) return false;
    const data = await res.json().catch(() => null);
    return Boolean(data && data.ok === true);
  } catch {
    return false;
  }
}

function escapePsSingleQuoted(value) {
  return String(value).replace(/'/g, "''");
}

/**
 * Launch bridge-daemon via WMI Win32_Process.Create so it escapes any Edge/parent Windows Job Object.
 * @param {string} runNodeBat
 * @param {string} daemonScript
 * @param {string} cwd
 * @returns {Promise<{ ok: boolean, pid?: number, error?: string }>}
 */
function launchDaemonViaWmi(runNodeBat, daemonScript, cwd) {
  return new Promise((resolve) => {
    const cmdLine = `cmd.exe /d /c ""${runNodeBat}" "${daemonScript}""`;
    const psScript = [
      "$ErrorActionPreference = 'Stop'",
      "$startup = ([wmiclass]'Win32_ProcessStartup').CreateInstance()",
      '$startup.ShowWindow = 0',
      `$cmd = '${escapePsSingleQuoted(cmdLine)}'`,
      `$cwd = '${escapePsSingleQuoted(cwd)}'`,
      "$res = ([wmiclass]'Win32_Process').Create($cmd, $cwd, $startup)",
      'if ($res.ReturnValue -ne 0) { throw ("Win32_Process.Create failed with ReturnValue=" + $res.ReturnValue) }',
      'Write-Output $res.ProcessId'
    ].join('; ');
    const encoded = Buffer.from(psScript, 'utf16le').toString('base64');

    const ps = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded],
      {
        cwd,
        env: process.env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      }
    );

    let out = '';
    let err = '';
    ps.stdout.on('data', (chunk) => {
      out += chunk.toString('utf8');
    });
    ps.stderr.on('data', (chunk) => {
      err += chunk.toString('utf8');
    });
    ps.on('error', (spawnErr) => {
      resolve({ ok: false, error: spawnErr.message });
    });
    ps.on('exit', (code) => {
      if (code !== 0) {
        resolve({ ok: false, error: (err || out || `powershell exited with ${code}`).trim() });
        return;
      }
      const pid = Number.parseInt(out.trim(), 10);
      resolve({ ok: true, pid: Number.isFinite(pid) ? pid : undefined });
    });
  });
}

async function ensureDaemonRunning() {
  const { host, port } = config;
  if (await checkDaemonHealth(host, port)) {
    logger.info('Daemon already healthy', { host, port });
    return { ok: true, alreadyRunning: true, host, port };
  }

  const runNodeBat = path.join(config.envRoot, 'scripts', 'run_node.bat');
  const daemonScript = path.join(__dirname, 'bridge-daemon.mjs');
  logger.info('Launching bridge-daemon in background via WMI', { host, port, daemonScript });

  const deadline = Date.now() + STARTUP_TIMEOUT_MS;
  let launchedPid;

  const wmiRes = await launchDaemonViaWmi(runNodeBat, daemonScript, config.projectRoot);
  if (wmiRes.ok) {
    launchedPid = wmiRes.pid;
  } else {
    logger.warn('WMI Win32_Process.Create failed; falling back to detached spawn', { error: wmiRes.error });
    const child = spawn(process.execPath, [daemonScript], {
      cwd: config.projectRoot,
      env: process.env,
      detached: true,
      windowsHide: true,
      stdio: 'ignore'
    });
    child.unref();
    launchedPid = child.pid;
  }

  while (Date.now() < deadline) {
    if (await checkDaemonHealth(host, port)) {
      logger.info('Daemon started via native-host', { host, port, pid: launchedPid });
      return { ok: true, started: true, host, port };
    }
    await sleep(POLL_INTERVAL_MS);
  }

  logger.error('Daemon failed to become healthy in time', { host, port, timeoutMs: STARTUP_TIMEOUT_MS });
  return { ok: false, error: 'Daemon failed to become healthy in time' };
}

async function main() {
  let response;
  try {
    const message = await readNativeMessage();
    if (message?.action === 'ensure_daemon') {
      response = await ensureDaemonRunning();
    } else {
      response = { ok: false, error: `Unsupported action: ${String(message?.action || '')}` };
    }
  } catch (err) {
    logger.error('Native host error', { error: err.message, stack: err.stack });
    response = { ok: false, error: err.message || 'Native host failed' };
  }

  await sendNativeMessage(response);
  process.exit(response.ok ? 0 : 1);
}

main();
