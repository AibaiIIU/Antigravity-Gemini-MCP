import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Map an arbitrary sessionId string to a safe filename stem.
 * @param {string} rawId
 * @returns {string}
 */
export function safeSessionFilename(rawId) {
  const cleaned = String(rawId || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80);
  if (cleaned && cleaned !== '_' && cleaned !== '__') {
    return cleaned;
  }
  return `session_${crypto.createHash('sha256').update(String(rawId || 'default')).digest('hex').slice(0, 12)}`;
}

function normalizeTurn(turn) {
  const safeTurn = turn && typeof turn === 'object' ? turn : {};
  return {
    role: String(safeTurn.role || 'exchange'),
    prompt: String(safeTurn.prompt || ''),
    thinking: String(safeTurn.thinking || ''),
    answer: String(safeTurn.answer || ''),
    updatedAt: String(safeTurn.updatedAt || new Date().toISOString())
  };
}

/**
 * Read persisted sessions directly from disk (read-only fallback when daemon is offline).
 * @param {string} dataDir
 * @returns {Array<object>}
 */
export function readSessionsFromDisk(dataDir) {
  const sessionsDir = path.join(dataDir, 'sessions');
  if (!fs.existsSync(sessionsDir)) return [];
  const results = [];
  for (const ent of fs.readdirSync(sessionsDir, { withFileTypes: true })) {
    if (!ent.isFile() || !ent.name.endsWith('.json')) continue;
    const fullPath = path.join(sessionsDir, ent.name);
    try {
      const parsed = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
      if (parsed && typeof parsed.sessionId === 'string') {
        results.push(parsed);
      }
    } catch {
      // Skip corrupted or transient files.
    }
  }
  results.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  return results;
}

export class SessionStore {
  constructor({ dataDir, maxSessions = 20, maxTurnsPerSession = 50, logger }) {
    this.dataDir = dataDir;
    this.sessionsDir = path.join(dataDir, 'sessions');
    this.maxSessions = maxSessions;
    this.maxTurnsPerSession = maxTurnsPerSession;
    this.logger = logger;
    this.sessions = new Map();
    fs.mkdirSync(this.sessionsDir, { recursive: true });
    this._loadFromDisk();
  }

  _loadFromDisk() {
    const existing = readSessionsFromDisk(this.dataDir);
    for (const session of existing.slice(0, this.maxSessions)) {
      this.sessions.set(session.sessionId, session);
    }
    this._evictIfNeeded();
  }

  _filePathFor(sessionId) {
    return path.join(this.sessionsDir, `${safeSessionFilename(sessionId)}.json`);
  }

  _writeAtomic(session) {
    const target = this._filePathFor(session.sessionId);
    const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(session, null, 2), 'utf8');
    fs.renameSync(tmp, target);
  }

  _evictIfNeeded() {
    if (this.sessions.size <= this.maxSessions) return;
    const sorted = Array.from(this.sessions.values()).sort((a, b) =>
      String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))
    );
    const keepIds = new Set(sorted.slice(0, this.maxSessions).map((s) => s.sessionId));
    for (const [id] of this.sessions) {
      if (!keepIds.has(id)) {
        this.sessions.delete(id);
        const fp = this._filePathFor(id);
        try {
          if (fs.existsSync(fp)) fs.unlinkSync(fp);
        } catch (err) {
          this.logger?.warn('Failed to remove evicted session file', { id, error: err.message });
        }
      }
    }
  }

  upsertSession(payload) {
    const sessionId = String(payload.sessionId || '').trim();
    if (!sessionId) {
      throw new Error('sessionId is required');
    }
    const rawTurns = Array.isArray(payload.turns) ? payload.turns : [];
    const trimmedTurns = rawTurns.slice(-this.maxTurnsPerSession).map(normalizeTurn);
    const nowIso = new Date().toISOString();

    const record = {
      sessionId,
      title: String(payload.title || 'Gemini Chat').trim() || 'Gemini Chat',
      url: String(payload.url || ''),
      isGenerating: Boolean(payload.isGenerating),
      turnCount: trimmedTurns.length,
      turns: trimmedTurns,
      updatedAt: nowIso
    };

    this.sessions.set(sessionId, record);
    this._writeAtomic(record);
    this._evictIfNeeded();
    return record;
  }

  listSessions() {
    return Array.from(this.sessions.values())
      .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
      .map((s) => {
        const lastTurn = s.turns.length > 0 ? s.turns[s.turns.length - 1] : null;
        return {
          sessionId: s.sessionId,
          title: s.title,
          url: s.url,
          turnCount: s.turns.length,
          isGenerating: Boolean(s.isGenerating),
          latestHasThinking: Boolean(lastTurn && lastTurn.thinking),
          updatedAt: s.updatedAt
        };
      });
  }

  getLatestSession() {
    const sorted = Array.from(this.sessions.values()).sort((a, b) =>
      String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))
    );
    return sorted[0] || null;
  }

  getSession(sessionId) {
    return this.sessions.get(sessionId) || null;
  }
}
