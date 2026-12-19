import fs from 'node:fs';
import path from 'node:path';

const MAX_LOG_BYTES = 5 * 1024 * 1024;
const MAX_BACKUPS = 3;

/**
 * Rotate log files when the active log exceeds 5MB, keeping 3 backups (.1 to .3).
 * @param {string} logFile
 */
function rotateIfNeeded(logFile) {
  try {
    if (!fs.existsSync(logFile)) return;
    const stat = fs.statSync(logFile);
    if (stat.size < MAX_LOG_BYTES) return;

    const oldest = `${logFile}.${MAX_BACKUPS}`;
    if (fs.existsSync(oldest)) {
      fs.unlinkSync(oldest);
    }
    for (let i = MAX_BACKUPS - 1; i >= 1; i -= 1) {
      const src = `${logFile}.${i}`;
      const dst = `${logFile}.${i + 1}`;
      if (fs.existsSync(src)) {
        fs.renameSync(src, dst);
      }
    }
    fs.renameSync(logFile, `${logFile}.1`);
  } catch {
    // Logging rotation errors must never crash the server or leak to MCP stdout.
  }
}

/**
 * Create a rolling file logger that never writes to stdout.
 * @param {{ logFile: string, component?: string }} options
 */
export function createLogger({ logFile, component = 'bridge' }) {
  const dir = path.dirname(logFile);
  fs.mkdirSync(dir, { recursive: true });

  function write(level, message, extra) {
    rotateIfNeeded(logFile);
    const ts = new Date().toISOString();
    let suffix = '';
    if (extra !== undefined) {
      try {
        suffix = ` ${typeof extra === 'string' ? extra : JSON.stringify(extra)}`;
      } catch {
        suffix = ' [unserializable]';
      }
    }
    const line = `${ts} [${level}] [${component}] ${message}${suffix}\n`;
    try {
      fs.appendFileSync(logFile, line, 'utf8');
    } catch {
      // Ignore write failures rather than polluting stdout.
    }
  }

  return {
    info: (msg, extra) => write('INFO', msg, extra),
    warn: (msg, extra) => write('WARN', msg, extra),
    error: (msg, extra) => write('ERROR', msg, extra)
  };
}
