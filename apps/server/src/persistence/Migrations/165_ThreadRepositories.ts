import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS thread_repositories (
      thread_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      attachment_id TEXT NOT NULL UNIQUE,
      attachment_json TEXT NOT NULL,
      PRIMARY KEY (thread_id, project_id)
    )
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS thread_work (
      thread_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      work_key TEXT NOT NULL,
      state_json TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (thread_id, project_id, work_key)
    )
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS thread_work_investigations (
      thread_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      started_ms INTEGER NOT NULL,
      checks_json TEXT NOT NULL,
      bytes_used INTEGER NOT NULL,
      PRIMARY KEY (thread_id,run_id)
    )
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS thread_work_lookup ON thread_work (project_id, work_key, updated_at DESC)`;
});
