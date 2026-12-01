import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { deflateSync, inflateSync } from 'node:zlib';
import { stableStringify } from './prime-api.mjs';

export class BackupStore {
  constructor(filename = path.join(homedir(), '.local/share/headrushprimectrl/web-controller.sqlite')) {
    mkdirSync(path.dirname(filename), { recursive: true });
    this.db = new DatabaseSync(filename);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS payloads (
        hash TEXT PRIMARY KEY,
        body BLOB NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS backups (
        id TEXT PRIMARY KEY,
        created_at TEXT NOT NULL,
        rig_id TEXT NOT NULL,
        rig_name TEXT NOT NULL,
        firmware TEXT NOT NULL,
        snapshot_hash TEXT NOT NULL REFERENCES payloads(hash)
      );
      CREATE TABLE IF NOT EXISTS operations (
        id TEXT PRIMARY KEY,
        backup_id TEXT NOT NULL REFERENCES backups(id),
        kind TEXT NOT NULL,
        rig_id TEXT NOT NULL,
        firmware TEXT NOT NULL,
        before_hash TEXT NOT NULL REFERENCES payloads(hash),
        after_hash TEXT NOT NULL REFERENCES payloads(hash),
        status TEXT NOT NULL,
        progress_json TEXT NOT NULL,
        verified_json TEXT NOT NULL,
        error TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS operations_status_updated ON operations(status, updated_at DESC);
      CREATE INDEX IF NOT EXISTS backups_rig_created ON backups(rig_id, created_at DESC);
    `);
  }

  transaction(callback) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = callback();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  putPayload(value) {
    const json = stableStringify(value);
    const bytes = Buffer.from(json, 'utf8');
    const hash = createHash('sha256').update(bytes).digest('hex');
    this.db.prepare('INSERT OR IGNORE INTO payloads(hash, body, created_at) VALUES (?, ?, ?)')
      .run(hash, deflateSync(bytes), new Date().toISOString());
    return hash;
  }

  getPayload(hash) {
    const row = this.db.prepare('SELECT body FROM payloads WHERE hash = ?').get(hash);
    if (!row) return null;
    return JSON.parse(inflateSync(row.body).toString('utf8'));
  }

  createBackup(snapshot) {
    const createdAt = new Date().toISOString();
    const id = randomUUID();
    return this.transaction(() => {
      const snapshotHash = this.putPayload(snapshot);
      const duplicate = this.db.prepare(`SELECT id, created_at, rig_id, rig_name, firmware, snapshot_hash
        FROM backups WHERE rig_id = ? AND firmware = ? AND snapshot_hash = ? ORDER BY created_at DESC LIMIT 1`)
        .get(snapshot.rigId, snapshot.firmware, snapshotHash);
      if (duplicate) return {
        id: duplicate.id,
        createdAt: duplicate.created_at,
        rigId: duplicate.rig_id,
        rigName: duplicate.rig_name,
        firmware: duplicate.firmware,
        snapshotHash: duplicate.snapshot_hash,
        reused: true,
      };
      this.db.prepare(`INSERT INTO backups(id, created_at, rig_id, rig_name, firmware, snapshot_hash)
        VALUES (?, ?, ?, ?, ?, ?)`)
        .run(id, createdAt, snapshot.rigId, snapshot.rigName, snapshot.firmware, snapshotHash);
      return { id, createdAt, rigId: snapshot.rigId, rigName: snapshot.rigName, firmware: snapshot.firmware, snapshotHash, reused: false };
    });
  }

  getBackup(id) {
    const row = this.db.prepare(`SELECT id, created_at, rig_id, rig_name, firmware, snapshot_hash
      FROM backups WHERE id = ?`).get(id);
    if (!row) return null;
    const snapshot = this.getPayload(row.snapshot_hash);
    if (!snapshot) return null;
    return {
      id: row.id,
      createdAt: row.created_at,
      rigId: row.rig_id,
      rigName: row.rig_name,
      firmware: row.firmware,
      snapshotHash: row.snapshot_hash,
      snapshot,
    };
  }

  listBackups(limit = 50) {
    return this.db.prepare(`SELECT b.id, b.created_at, b.rig_id, b.rig_name, b.firmware, b.snapshot_hash,
        SUM(CASE WHEN o.status <> 'prepared' THEN 1 ELSE 0 END) AS operation_count,
        SUM(CASE WHEN o.status IN ('applying', 'interrupted') THEN 1 ELSE 0 END) AS active_operation_count,
        SUM(CASE WHEN o.status = 'partial' THEN 1 ELSE 0 END) AS partial_operation_count
      FROM backups b LEFT JOIN operations o ON o.backup_id = b.id
      GROUP BY b.id ORDER BY b.created_at DESC LIMIT ?`).all(limit).map((row) => ({
      id: row.id,
      createdAt: row.created_at,
      rigId: row.rig_id,
      rigName: row.rig_name,
      firmware: row.firmware,
      snapshotHash: row.snapshot_hash,
      operationCount: Number(row.operation_count),
      canDelete: Number(row.active_operation_count || 0) === 0,
      hasPartialOperation: Number(row.partial_operation_count || 0) > 0,
    }));
  }

  deleteBackup(id) {
    return this.transaction(() => {
      const backup = this.db.prepare('SELECT id FROM backups WHERE id = ?').get(id);
      if (!backup) return { deleted: false, reason: 'Backup was not found' };
      const active = this.db.prepare(`SELECT status FROM operations WHERE backup_id = ?
        AND status IN ('applying', 'interrupted') LIMIT 1`).get(id);
      if (active) return { deleted: false, reason: `Backup is needed by a ${active.status} operation` };

      this.db.prepare('DELETE FROM operations WHERE backup_id = ?').run(id);
      this.db.prepare('DELETE FROM backups WHERE id = ?').run(id);
      this.db.exec(`DELETE FROM payloads
        WHERE NOT EXISTS (SELECT 1 FROM backups WHERE backups.snapshot_hash = payloads.hash)
          AND NOT EXISTS (SELECT 1 FROM operations WHERE operations.before_hash = payloads.hash OR operations.after_hash = payloads.hash)`);
      return { deleted: true };
    });
  }

  createOperation({ backupId, kind, rigId, firmware, before, after }) {
    const now = new Date().toISOString();
    const id = randomUUID();
    return this.transaction(() => {
      const beforeHash = this.putPayload(before);
      const afterHash = this.putPayload(after);
      this.db.prepare(`INSERT INTO operations(
        id, backup_id, kind, rig_id, firmware, before_hash, after_hash,
        status, progress_json, verified_json, error, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'prepared', '[]', '[]', '', ?, ?)`)
        .run(id, backupId, kind, rigId, firmware, beforeHash, afterHash, now, now);
      return id;
    });
  }

  getOperation(id) {
    const row = this.db.prepare('SELECT * FROM operations WHERE id = ?').get(id);
    if (!row) return null;
    return {
      id: row.id,
      backupId: row.backup_id,
      kind: row.kind,
      rigId: row.rig_id,
      firmware: row.firmware,
      before: this.getPayload(row.before_hash),
      after: this.getPayload(row.after_hash),
      status: row.status,
      progress: JSON.parse(row.progress_json),
      verified: JSON.parse(row.verified_json),
      error: row.error,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  listPendingOperations() {
    return this.db.prepare(`SELECT id, backup_id, kind, rig_id, firmware, status, progress_json, error, created_at
      FROM operations WHERE status IN ('prepared', 'applying', 'interrupted', 'partial') ORDER BY created_at DESC`).all()
      .map((row) => ({
        id: row.id,
        backupId: row.backup_id,
        kind: row.kind,
        rigId: row.rig_id,
        firmware: row.firmware,
        status: row.status,
        progress: JSON.parse(row.progress_json),
        error: row.error,
        createdAt: row.created_at,
      }));
  }

  updateOperation(id, { status, progress, verified, error = '' }) {
    const current = this.getOperation(id);
    if (!current) throw new Error('Reviewed operation was not found');
    this.db.prepare(`UPDATE operations SET status = ?, progress_json = ?, verified_json = ?, error = ?, updated_at = ?
      WHERE id = ?`).run(
      status ?? current.status,
      JSON.stringify(progress ?? current.progress),
      JSON.stringify(verified ?? current.verified),
      error,
      new Date().toISOString(),
      id,
    );
    return this.getOperation(id);
  }

  close() {
    this.db.close();
  }
}
