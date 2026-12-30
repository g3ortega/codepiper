import type { Database, SQLQueryBindings } from "bun:sqlite";

/** Sets the fields that are not undefined. Table and column names come from the code, never from a request. */
export function updateRow(
  db: Database,
  table: string,
  id: string | number,
  fields: Record<string, SQLQueryBindings | undefined>
) {
  const set = Object.entries(fields).filter(
    (entry): entry is [string, SQLQueryBindings] => entry[1] !== undefined
  );
  if (!set.length) return;
  db.query(`UPDATE ${table} SET ${set.map(([name]) => `${name} = ?`).join(", ")} WHERE id = ?`).run(
    ...set.map(([, value]) => value),
    id
  );
}
