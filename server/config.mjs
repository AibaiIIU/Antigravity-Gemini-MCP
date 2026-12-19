import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(__dirname, '..');
export const DEFAULT_ENV_ROOT = 'D:\\AntiGravity Project\\Gemini_Bridge_Env';

/**
 * Parse a local .env file without overwriting variables already set in process.env.
 * @param {string} envPath
 * @returns {Record<string, string>}
 */
function parseEnvFile(envPath) {
  if (!fs.existsSync(envPath)) return {};
  const raw = fs.readFileSync(envPath, 'utf8').replace(/^\uFEFF/, '');
  const parsed = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = trimmed.slice(0, eqIndex).trim();
    let val = trimmed.slice(eqIndex + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    parsed[key] = val;
  }
  return parsed;
}

function clampInt(rawValue, fallback, min, max) {
  const num = Number.parseInt(String(rawValue ?? ''), 10);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

/**
 * Load runtime configuration from process.env and project .env, enforcing loopback binding.
 * @returns {object}
 */
export function loadConfig() {
  const envFilePath = path.join(PROJECT_ROOT, '.env');
  const fileEnv = parseEnvFile(envFilePath);
  const getVar = (name, fallback = '') => {
    if (process.env[name] !== undefined && process.env[name] !== '') {
      return process.env[name];
    }
    if (fileEnv[name] !== undefined && fileEnv[name] !== '') {
      return fileEnv[name];
    }
    return fallback;
  };

  const host = getVar('GEMINI_BRIDGE_HOST', '127.0.0.1').trim();
  if (host !== '127.0.0.1' && host !== 'localhost') {
    throw new Error(
      `Security violation: GEMINI_BRIDGE_HOST must be 127.0.0.1 or localhost, got "${host}"`
    );
  }

  const port = clampInt(getVar('GEMINI_BRIDGE_PORT', '47831'), 47831, 1, 65535);
  const token = getVar('GEMINI_BRIDGE_TOKEN', '').trim();
  const maxSessions = clampInt(getVar('GEMINI_BRIDGE_MAX_SESSIONS', '20'), 20, 1, 200);
  const maxTurnsPerSession = clampInt(
    getVar('GEMINI_BRIDGE_MAX_TURNS_PER_SESSION', '50'),
    50,
    1,
    500
  );
  const envRoot = getVar('GEMINI_BRIDGE_ENV_ROOT', DEFAULT_ENV_ROOT);
  const dataDir = getVar('GEMINI_BRIDGE_DATA_DIR', path.join(envRoot, 'data'));
  const logFile = getVar('GEMINI_BRIDGE_LOG_FILE', path.join(PROJECT_ROOT, 'logs', 'runtime.log'));

  return {
    projectRoot: PROJECT_ROOT,
    envRoot,
    dataDir,
    logFile,
    host,
    port,
    token,
    maxSessions,
    maxTurnsPerSession,
    maxBodyBytes: 4 * 1024 * 1024
  };
}
