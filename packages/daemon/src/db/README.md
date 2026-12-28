# Work with the daemon database

The daemon uses [`CODEPIPER_DB_PATH`](../../../core/src/daemonOptions.ts) or `~/.codepiper/codepiper.db`. [Database](db.ts) opens an in-memory SQLite database when called without a path. Use that default for tests. Call `await db.init()` before the first query and `db.close()` when done.

Run `bun test packages/daemon/src/db/db.test.ts` from the repository root for executable examples.

## Read history

`db.getEventsBySessionId(id, options)` returns events in ascending ID order by default. Both `since` and `before` are exclusive event IDs. To fetch the latest hook events and continue backward, use the smallest ID in each descending page.

```ts
const latest = db.getEventsBySessionId(id, { source: "hook", order: "desc", limit: 25 });
const before = latest.at(-1)?.id;
if (before !== undefined) {
  const earlier = db.getEventsBySessionId(id, { source: "hook", order: "desc", before, limit: 25 });
  console.log(earlier.length);
}
```

[History search](history.ts) uses the same `events(session_id, id)` index. It limits the number of rows examined, so a page can be empty even when older matches exist. Follow the [response cursors](../../../../docs/api/history.md#follow-the-cursors).

[Transcript ingestion](../sessions/TRANSCRIPT_TAILING.md) commits events, usage and the accepted byte offset together. The legacy `lastLineHash` field stores a versioned digest of the accepted file prefix. Advancing only the offset can lose events after a restart.

## Change the schema

1. Update [schema.sql](schema.sql) for fresh databases. Foreign keys are enabled on each connection.
2. Check the upgrade from a previous database. `CREATE TABLE IF NOT EXISTS` leaves an existing table unchanged. Put required upgrades in `Database.init()` and test a second initialization against the same file.
3. Check affected deletion and [retention](retention.ts) paths, including retained sessions and dependent rows. Run the database tests from the repository root.

```sh
bun test packages/daemon/src/db
```

[MigrationManager](migrations.ts) is a separate utility. It tracks explicitly registered versions in `schema_migrations`. Calling `migrate()` applies newer versions in order. A rollback requires a `down` function for each version it crosses. Registering a migration in the example does not make the daemon run it at startup.
