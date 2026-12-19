import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { loadConfig } from './config.mjs';
import { createLogger } from './logger.mjs';
import { OutboxStore } from './outbox.mjs';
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

const outbox = new OutboxStore({
  dataDir: config.dataDir,
  maxItems: 20,
  logger
});

const startedAt = Date.now();

function escapePsSingleQuoted(value) {
  return String(value).replace(/'/g, "''");
}

function copyFilesToWindowsClipboard(filePaths) {
  return new Promise((resolve, reject) => {
    if (!Array.isArray(filePaths) || filePaths.length === 0) {
      reject(Object.assign(new Error('No files to copy'), { statusCode: 400 }));
      return;
    }
    for (const fp of filePaths) {
      if (!fs.existsSync(fp)) {
        reject(Object.assign(new Error(`Attachment file missing on disk: ${fp}`), { statusCode: 404 }));
        return;
      }
    }

    const arrayLiteral = filePaths.map((fp) => `'${escapePsSingleQuoted(fp)}'`).join(',');
    const psScript = [
      "$ErrorActionPreference = 'Stop'",
      `Set-Clipboard -Path @(${arrayLiteral})`
    ].join('; ');
    const encoded = Buffer.from(psScript, 'utf16le').toString('base64');

    const ps = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-STA', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded],
      {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      }
    );

    let err = '';
    ps.stderr.on('data', (chunk) => {
      err += chunk.toString('utf8');
    });
    ps.on('error', (spawnErr) => reject(spawnErr));
    ps.on('exit', (code) => {
      if (code === 0) {
        resolve({ ok: true, count: filePaths.length });
      } else {
        reject(new Error((err || `powershell Set-Clipboard exited with ${code}`).trim()));
      }
    });
  });
}

function revealFileInExplorer(filePath) {
  if (!fs.existsSync(filePath)) {
    throw Object.assign(new Error(`Attachment file missing on disk: ${filePath}`), { statusCode: 404 });
  }
  const child = spawn('explorer.exe', [`/select,"${filePath}"`], {
    detached: true,
    windowsVerbatimArguments: true,
    stdio: 'ignore'
  });
  child.unref();
}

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
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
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
      outboxCount: outbox.items.size,
      outboxUnreadCount: outbox.getUnreadCount(),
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

    if (req.method === 'POST' && pathname === '/api/outbox') {
      const body = await readJsonBody(req, config.maxBodyBytes);
      const item = outbox.createItem(body);
      logger.info('Created outbox item', {
        id: item.id,
        title: item.title,
        attachmentCount: item.attachments.length
      });
      sendJson(res, 200, {
        ok: true,
        item,
        unreadCount: outbox.getUnreadCount()
      });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/outbox') {
      const unreadOnly = reqUrl.searchParams.get('unreadOnly') === 'true';
      sendJson(res, 200, {
        ok: true,
        unreadCount: outbox.getUnreadCount(),
        items: outbox.listItems({ unreadOnly })
      });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/outbox/latest') {
      const latest = outbox.getLatestItem();
      if (!latest) {
        sendJson(res, 404, { ok: false, error: 'No outbox items available' });
        return;
      }
      sendJson(res, 200, { ok: true, item: latest, unreadCount: outbox.getUnreadCount() });
      return;
    }

    const attachmentMatch = pathname.match(/^\/api\/outbox\/([^/]+)\/attachment\/([^/]+)$/);
    if (req.method === 'GET' && attachmentMatch) {
      const itemId = decodeURIComponent(attachmentMatch[1]);
      const attId = decodeURIComponent(attachmentMatch[2]);
      const item = outbox.getItem(itemId);
      if (!item) {
        sendJson(res, 404, { ok: false, error: `Outbox item not found: ${itemId}` });
        return;
      }
      const att = (item.attachments || []).find((a) => a.id === attId);
      if (!att) {
        sendJson(res, 404, { ok: false, error: `Attachment not found: ${attId}` });
        return;
      }
      if (!fs.existsSync(att.path)) {
        sendJson(res, 404, { ok: false, error: `Attachment file missing on disk: ${att.name}` });
        return;
      }
      const stat = fs.statSync(att.path);
      res.statusCode = 200;
      res.setHeader('Content-Type', att.mimeType || 'application/octet-stream');
      res.setHeader('Content-Length', stat.size);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Attachment-Name', encodeURIComponent(att.name));
      fs.createReadStream(att.path).pipe(res);
      return;
    }

    const readMatch = pathname.match(/^\/api\/outbox\/([^/]+)\/read$/);
    if (req.method === 'POST' && readMatch) {
      const itemId = decodeURIComponent(readMatch[1]);
      const body = await readJsonBody(req, config.maxBodyBytes).catch(() => ({}));
      const readFlag = body && typeof body.read === 'boolean' ? body.read : true;
      const updated = outbox.markRead(itemId, readFlag);
      if (!updated) {
        sendJson(res, 404, { ok: false, error: `Outbox item not found: ${itemId}` });
        return;
      }
      sendJson(res, 200, { ok: true, item: updated, unreadCount: outbox.getUnreadCount() });
      return;
    }

    const copyFilesMatch = pathname.match(/^\/api\/outbox\/([^/]+)\/copy-files$/);
    if (req.method === 'POST' && copyFilesMatch) {
      const itemId = decodeURIComponent(copyFilesMatch[1]);
      const body = await readJsonBody(req, config.maxBodyBytes).catch(() => ({}));
      const item = outbox.getItem(itemId);
      if (!item) {
        sendJson(res, 404, { ok: false, error: `Outbox item not found: ${itemId}` });
        return;
      }
      const allAtts = item.attachments || [];
      const targetAtts = body?.attId
        ? allAtts.filter((a) => a.id === String(body.attId))
        : allAtts;
      if (targetAtts.length === 0) {
        sendJson(res, 404, { ok: false, error: 'No matching attachments to copy' });
        return;
      }
      const copied = await copyFilesToWindowsClipboard(targetAtts.map((a) => a.path));
      logger.info('Copied outbox attachments to clipboard', { itemId, count: copied.count });
      sendJson(res, 200, { ok: true, count: copied.count });
      return;
    }

    const revealMatch = pathname.match(/^\/api\/outbox\/([^/]+)\/reveal$/);
    if (req.method === 'POST' && revealMatch) {
      const itemId = decodeURIComponent(revealMatch[1]);
      const body = await readJsonBody(req, config.maxBodyBytes).catch(() => ({}));
      const item = outbox.getItem(itemId);
      if (!item) {
        sendJson(res, 404, { ok: false, error: `Outbox item not found: ${itemId}` });
        return;
      }
      const allAtts = item.attachments || [];
      const target = body?.attId
        ? allAtts.find((a) => a.id === String(body.attId))
        : allAtts[0];
      if (!target) {
        sendJson(res, 404, { ok: false, error: 'No matching attachment to reveal' });
        return;
      }
      revealFileInExplorer(target.path);
      sendJson(res, 200, { ok: true, path: target.path });
      return;
    }

    const outboxIdMatch = pathname.match(/^\/api\/outbox\/([^/]+)$/);
    if (outboxIdMatch) {
      const itemId = decodeURIComponent(outboxIdMatch[1]);
      if (req.method === 'GET') {
        const item = outbox.getItem(itemId);
        if (!item) {
          sendJson(res, 404, { ok: false, error: `Outbox item not found: ${itemId}` });
          return;
        }
        sendJson(res, 200, { ok: true, item, unreadCount: outbox.getUnreadCount() });
        return;
      }
      if (req.method === 'DELETE') {
        const deleted = outbox.deleteItem(itemId);
        if (!deleted) {
          sendJson(res, 404, { ok: false, error: `Outbox item not found: ${itemId}` });
          return;
        }
        logger.info('Deleted outbox item', { itemId });
        sendJson(res, 200, { ok: true, deletedId: itemId, unreadCount: outbox.getUnreadCount() });
        return;
      }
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
