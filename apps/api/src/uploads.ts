import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

/** Largest single attachment the API accepts: 10 MB. */
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

export interface AttachmentRow {
  id: number;
  result_id: number;
  filename: string;
  stored_name: string;
  mime_type: string;
  size: number;
  created_at: string;
}

/** Public shape of an attachment: the internal stored name never leaves the server. */
export function attachmentView(row: AttachmentRow) {
  const { stored_name: _stored, ...rest } = row;
  return rest;
}

/**
 * Where attachment files live on disk. Configurable with CASERRA_UPLOADS_DIR;
 * defaults to data/uploads next to the working directory. Never inside the repo.
 */
export function uploadsDir(): string {
  return process.env.CASERRA_UPLOADS_DIR ?? join(process.cwd(), "data", "uploads");
}

export function attachmentPath(storedName: string): string {
  return join(uploadsDir(), storedName);
}

/** Strip any directory parts and unsafe characters from a client-supplied name. */
export function sanitizeFilename(name: string): string {
  const cleaned = basename(name)
    .replace(/[^\w.\-]+/g, "_")
    .replace(/^\.+/, "");
  return cleaned.slice(0, 100) || "file";
}

/**
 * Write an uploaded file to disk and record its metadata. The stored name is
 * server-generated (result id + random id + sanitised name) so a client can
 * never pick the path. If the database insert fails, the file is removed.
 */
export function storeAttachment(
  db: DatabaseSync,
  resultId: number,
  filename: string,
  mimeType: string,
  data: Buffer,
): AttachmentRow {
  const dir = uploadsDir();
  mkdirSync(dir, { recursive: true });
  const storedName = `${resultId}_${randomUUID()}_${sanitizeFilename(filename)}`;
  const path = join(dir, storedName);
  writeFileSync(path, data);
  try {
    const { lastInsertRowid } = db
      .prepare(
        `INSERT INTO attachments (result_id, filename, stored_name, mime_type, size)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(resultId, filename, storedName, mimeType || "application/octet-stream", data.length);
    return db.prepare("SELECT * FROM attachments WHERE id = ?").get(lastInsertRowid) as unknown as AttachmentRow;
  } catch (err) {
    rmSync(path, { force: true });
    throw err;
  }
}

/** Remove a stored file. Missing files are ignored. */
export function removeAttachmentFile(storedName: string): void {
  rmSync(attachmentPath(storedName), { force: true });
}
