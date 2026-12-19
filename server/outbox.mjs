import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const MAX_ATTACHMENTS_PER_ITEM = 12;
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;

const IMAGE_MIME_TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp'
};

const FILE_MIME_TYPES = {
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.pdf': 'application/pdf',
  '.zip': 'application/zip',
  '.js': 'text/plain; charset=utf-8',
  '.mjs': 'text/plain; charset=utf-8',
  '.ts': 'text/plain; charset=utf-8',
  '.py': 'text/plain; charset=utf-8',
  '.html': 'text/plain; charset=utf-8',
  '.css': 'text/plain; charset=utf-8',
  '.log': 'text/plain; charset=utf-8'
};

const SENSITIVE_EXACT_NAMES = new Set([
  '.env',
  'id_rsa',
  'id_ed25519',
  'credentials.json',
  'secrets.json',
  'auth.json'
]);

const SENSITIVE_EXTS = new Set(['.pem', '.key', '.p12', '.pfx']);

function createHttpError(message, statusCode = 400) {
  return Object.assign(new Error(message), { statusCode });
}

export function safeOutboxId(rawId) {
  const cleaned = String(rawId || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80);
  if (cleaned && cleaned !== '_' && cleaned !== '__') {
    return cleaned;
  }
  return `outbox_${crypto.createHash('sha256').update(String(rawId || 'item')).digest('hex').slice(0, 12)}`;
}

export function isSensitiveFilename(fileName) {
  const lower = path.basename(String(fileName || '')).toLowerCase();
  if (!lower) return false;
  if (lower === '.env.example') return false;
  if (SENSITIVE_EXACT_NAMES.has(lower)) return true;
  if (lower.startsWith('.env.')) return true;
  const ext = path.extname(lower);
  if (SENSITIVE_EXTS.has(ext)) return true;
  return false;
}

function classifyAttachment(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (Object.prototype.hasOwnProperty.call(IMAGE_MIME_TYPES, ext)) {
    return { kind: 'image', mimeType: IMAGE_MIME_TYPES[ext] };
  }
  return {
    kind: 'file',
    mimeType: FILE_MIME_TYPES[ext] || 'application/octet-stream'
  };
}

function normalizeAttachments(rawAttachments) {
  if (rawAttachments === undefined || rawAttachments === null) return [];
  if (!Array.isArray(rawAttachments)) {
    throw createHttpError('attachments must be an array of file paths', 400);
  }
  if (rawAttachments.length > MAX_ATTACHMENTS_PER_ITEM) {
    throw createHttpError(`Too many attachments (max ${MAX_ATTACHMENTS_PER_ITEM})`, 400);
  }

  const normalized = [];
  const seenPaths = new Set();

  for (let i = 0; i < rawAttachments.length; i += 1) {
    const entry = rawAttachments[i];
    const rawPath = typeof entry === 'string' ? entry : entry?.path;
    const trimmed = String(rawPath || '').trim();
    if (!trimmed) {
      throw createHttpError(`Attachment #${i + 1} path is empty`, 400);
    }

    const resolved = path.resolve(trimmed);
    const dedupeKey = resolved.toLowerCase();
    if (seenPaths.has(dedupeKey)) continue;
    seenPaths.add(dedupeKey);

    const fileName = path.basename(resolved);
    if (isSensitiveFilename(fileName)) {
      throw createHttpError(`Blocked sensitive attachment file: ${fileName}`, 400);
    }

    if (!fs.existsSync(resolved)) {
      throw createHttpError(`Attachment file not found: ${resolved}`, 400);
    }

    const stat = fs.statSync(resolved);
    if (!stat.isFile()) {
      throw createHttpError(`Attachment path is not a regular file: ${resolved}`, 400);
    }
    if (stat.size > MAX_ATTACHMENT_BYTES) {
      throw createHttpError(
        `Attachment exceeds ${Math.floor(MAX_ATTACHMENT_BYTES / (1024 * 1024))}MB limit: ${fileName}`,
        400
      );
    }

    const { kind, mimeType } = classifyAttachment(resolved);
    const attId = `att_${crypto.createHash('sha256').update(`${resolved}|${i}`).digest('hex').slice(0, 12)}`;
    normalized.push({
      id: attId,
      name: fileName,
      path: resolved,
      kind,
      mimeType,
      size: stat.size
    });
  }

  return normalized;
}

/**
 * Read persisted outbox items directly from disk (fallback when daemon is offline).
 * @param {string} dataDir
 * @returns {Array<object>}
 */
export function readOutboxFromDisk(dataDir) {
  const outboxDir = path.join(dataDir, 'outbox');
  if (!fs.existsSync(outboxDir)) return [];
  const results = [];
  for (const ent of fs.readdirSync(outboxDir, { withFileTypes: true })) {
    if (!ent.isFile() || !ent.name.endsWith('.json')) continue;
    const fullPath = path.join(outboxDir, ent.name);
    try {
      const parsed = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
      if (parsed && typeof parsed.id === 'string') {
        results.push(parsed);
      }
    } catch {
      // Skip corrupted or transient files.
    }
  }
  results.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  return results;
}

export class OutboxStore {
  constructor({ dataDir, maxItems = 20, logger }) {
    this.dataDir = dataDir;
    this.outboxDir = path.join(dataDir, 'outbox');
    this.maxItems = maxItems;
    this.logger = logger;
    this.items = new Map();
    fs.mkdirSync(this.outboxDir, { recursive: true });
    this._loadFromDisk();
  }

  _loadFromDisk() {
    const existing = readOutboxFromDisk(this.dataDir);
    for (const item of existing.slice(0, this.maxItems)) {
      this.items.set(item.id, item);
    }
    this._evictIfNeeded();
  }

  _filePathFor(id) {
    return path.join(this.outboxDir, `${safeOutboxId(id)}.json`);
  }

  _writeAtomic(item) {
    const target = this._filePathFor(item.id);
    const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(item, null, 2), 'utf8');
    fs.renameSync(tmp, target);
  }

  _evictIfNeeded() {
    if (this.items.size <= this.maxItems) return;
    const sorted = Array.from(this.items.values()).sort((a, b) =>
      String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
    );
    const keepIds = new Set(sorted.slice(0, this.maxItems).map((x) => x.id));
    for (const [id] of this.items) {
      if (!keepIds.has(id)) {
        this.items.delete(id);
        const fp = this._filePathFor(id);
        try {
          if (fs.existsSync(fp)) fs.unlinkSync(fp);
        } catch (err) {
          this.logger?.warn('Failed to remove evicted outbox file', { id, error: err.message });
        }
      }
    }
  }

  createItem(payload) {
    const title = String(payload?.title || '').trim();
    const markdown = String(payload?.markdown || '');
    if (!title) {
      throw createHttpError('title must be a non-empty string', 400);
    }
    if (!markdown.trim()) {
      throw createHttpError('markdown must be a non-empty string', 400);
    }

    const attachments = normalizeAttachments(payload?.attachments);
    const nowIso = new Date().toISOString();
    const id = `ob_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;

    const record = {
      id,
      title,
      markdown,
      sessionId: payload?.sessionId ? String(payload.sessionId).trim() : null,
      attachments,
      read: false,
      createdAt: nowIso,
      updatedAt: nowIso
    };

    this.items.set(id, record);
    this._writeAtomic(record);
    this._evictIfNeeded();
    return record;
  }

  listItems({ unreadOnly = false } = {}) {
    const all = Array.from(this.items.values()).sort((a, b) =>
      String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
    );
    return unreadOnly ? all.filter((item) => !item.read) : all;
  }

  getItem(id) {
    return this.items.get(id) || null;
  }

  getLatestItem() {
    const sorted = this.listItems();
    return sorted[0] || null;
  }

  getUnreadCount() {
    let count = 0;
    for (const item of this.items.values()) {
      if (!item.read) count += 1;
    }
    return count;
  }

  markRead(id, read = true) {
    const existing = this.items.get(id);
    if (!existing) return null;
    existing.read = Boolean(read);
    existing.updatedAt = new Date().toISOString();
    this._writeAtomic(existing);
    return existing;
  }

  deleteItem(id) {
    const existing = this.items.get(id);
    if (!existing) return false;
    this.items.delete(id);
    const fp = this._filePathFor(id);
    try {
      if (fs.existsSync(fp)) fs.unlinkSync(fp);
    } catch (err) {
      this.logger?.warn('Failed to delete outbox file', { id, error: err.message });
    }
    return true;
  }
}
