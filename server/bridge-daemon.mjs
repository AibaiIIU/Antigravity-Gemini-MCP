import crypto from 'node:crypto';
import http from 'node:http';
import { loadConfig } from './config.mjs';
import { createLogger } from './logger.mjs';
import { SessionStore } from './store.mjs';

const config = loadConfig();
const logger = createLogger({ logFile: config.logFile, component: 'bridge-daemon' });

if (!config.token) {
  logger.error('GEMINI_BRIDGE_TOKEN is missing; refusing to start unauthenticated daemon');
  console.error('[gemini-bridge] ERROR: GEMINI_BRIDGE_TOKEN is empty. Check your .env file.');
  process.exit(1);
}

const store = new SessionStore({
  dataDir: config.dataDir,
  maxSessions: config.maxSessions,
  maxTurnsPerSession: config.maxTurnsPerSession,
  logger
});

const startedAt = Date.now();

function isAllowedOrigin(origin) {
  if (!origin) return false;
  return origin.startsWith('chrome-extension://') || origin === 'https://gemini.google.com';
}

function setCorsHeaders(req, res) {
  const origin = req.headers.origin;
  if (isAllowedOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Bridge-Token');
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Length', Buffer.byteLength(body));
  res.end(body);
}

function verifyToken(req) {
  const provided = String(req.headers['x-bridge-token'] || '');
  const expected = config.token;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function readJsonBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    req.on('data', (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        reject(Object.assign(new Error('Payload too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(Object.assign(new Error('Invalid JSON body'), { statusCode: 400 }));
      }
    });
    req.on('error', (err) => reject(err));
  });
}

const server = http.createServer(async (req, res) => {
  setCorsHeaders(req, res);

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }

  const reqUrl = new URL(req.url || '/', `http://${config.host}:${config.port}`);
  const pathname = reqUrl.pathname;

  if (req.method === 'GET' && pathname === '/health') {
    sendJson(res, 200, {
      ok: true,
      service: 'gemini-bridge-daemon',
      host: config.host,
      port: config.port,
      sessionsCount: store.sessions.size,
      uptimeSec: Math.floor((Date.now() - startedAt) / 1000)
    });
    return;
  }

  if (!verifyToken(req)) {
    logger.warn('Rejected unauthorized request', { method: req.method, pathname });
    sendJson(res, 401, { ok: false, error: 'Unauthorized: invalid or missing X-Bridge-Token' });
    return;
  }

  try {
    if (req.method === 'POST' && pathname === '/api/sync') {
      const body = await readJsonBody(req, config.maxBodyBytes);
      if (!body || typeof body.sessionId !== 'string' || !body.sessionId.trim()) {
        sendJson(res, 400, { ok: false, error: 'sessionId must be a non-empty string' });
        return;
      }
      if (!Array.isArray(body.turns)) {
        sendJson(res, 400, { ok: false, error: 'turns must be an array' });
        return;
      }

      const saved = store.upsertSession(body);
      logger.info('Synced Gemini session', {
        sessionId: saved.sessionId,
        turnCount: saved.turnCount,
        isGenerating: saved.isGenerating
      });
      sendJson(res, 200, {
        ok: true,
        sessionId: saved.sessionId,
        turnCount: saved.turnCount,
        isGenerating: saved.isGenerating,
        updatedAt: saved.updatedAt
      });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/sessions') {
      sendJson(res, 200, { ok: true, sessions: store.listSessions() });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/sessions/latest') {
      const latest = store.getLatestSession();
      if (!latest) {
        sendJson(res, 404, { ok: false, error: 'No synced Gemini sessions available' });
        return;
      }
      sendJson(res, 200, { ok: true, session: latest });
      return;
    }

    if (req.method === 'GET' && pathname.startsWith('/api/sessions/')) {
      const sessionId = decodeURIComponent(pathname.slice('/api/sessions/'.length));
      const session = store.getSession(sessionId);
      if (!session) {
        sendJson(res, 404, { ok: false, error: `Session not found: ${sessionId}` });
        return;
      }
      sendJson(res, 200, { ok: true, session });
      return;
    }

    sendJson(res, 404, { ok: false, error: 'Not found' });
  } catch (err) {
    const statusCode = err.statusCode || 500;
    logger.error('Request handling error', {
      method: req.method,
      pathname,
      error: err.message,
      stack: err.stack
    });
    sendJson(res, statusCode, { ok: false, error: err.message || 'Internal server error' });
  }
});

server.listen(config.port, config.host, () => {
  logger.info('Daemon started', { host: config.host, port: config.port, dataDir: config.dataDir });
  console.log(`[gemini-bridge] Listening on http://${config.host}:${config.port}`);
  console.log(`[gemini-bridge] Data dir : ${config.dataDir}`);
  console.log(`[gemini-bridge] Log file : ${config.logFile}`);
});

function shutdown(signal) {
  logger.info('Daemon shutting down', { signal });
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
