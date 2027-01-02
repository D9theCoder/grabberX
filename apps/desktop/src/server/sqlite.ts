import "server-only";
import type { DatabaseSync } from "node:sqlite";

/** Everything `change` does, or nothing of it. A transaction left open would make every later one fail. */
export function inTransaction(db: DatabaseSync, change: () => void): void {
  db.exec("BEGIN");
  try {
    change();
    db.exec("COMMIT");
  } catch (error) {
    // SQLite ends it by itself after some errors, such as a full disk.
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}
