import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, expect, test } from "vitest";

const db = new PGlite();
const contents = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8");
const today = "(now() at time zone 'America/New_York')::date";

async function migrate(db: PGlite) {
  await db.exec("create role anon; create role authenticated; create role service_role; create schema auth; create table auth.users(id uuid primary key);");
  for (const migration of ["content_foundation", "editorial_workflow", "studio", "reviewed_play", "launch_inventory", "bulk_drafts", "content_reports", "editorial_audit"].entries()) {
    const [index, name] = migration;
    await db.exec(contents(`../supabase/migrations/20261119000${index + 1}_${name}.sql`));
  }
  await db.exec(contents("../supabase/migrations/202612050009_saved_learning.sql"));
  await db.exec(contents("../supabase/migrations/202612050010_generated_drafts.sql"));
}
beforeAll(() => migrate(db), 30_000);
afterAll(async () => { await db.close(); });

test("reviewed inventory gates play, limits archive dates, and keeps current answers out of practice", async () => {
  expect((await db.query("select * from coptle.play_ready()")).rows).toEqual([]);
  const empty = await db.query("select daily_ready, practice_ready, jsonb_array_length(gaps) as missing from coptle.launch_inventory()");
  expect(empty.rows).toHaveLength(9);
  expect(empty.rows).toEqual(Array.from({ length: 9 }, () => ({ daily_ready: 0, practice_ready: 0, missing: 30 })));
  await db.exec(contents("./sql/reviewed-play-fixture.sql"));
  expect((await db.query("select daily_ready, practice_ready, gaps from coptle.launch_inventory() where game = 'word' and difficulty = 'beginner'")).rows)
    .toEqual([{ daily_ready: 30, practice_ready: 2, gaps: [] }]);
  expect((await db.query("select * from coptle.play_ready()")).rows).toEqual([{ game: "word", difficulty: "beginner" }]);
  await db.exec("create role reviewed_test in role coptle_play; set role reviewed_test");
  try {
    await expect(db.query("select * from coptle.studio_launch_inventory()")).rejects.toMatchObject({ code: "42501" });
    await expect(db.query("select * from coptle.puzzle_versions")).rejects.toMatchObject({ code: "42501" });
    expect((await db.query(`select * from coptle.play_pick('word','beginner','daily',${today}+1)`)).rows).toEqual([]);
    const result = await db.query<{ answer: string }>(`select payload->>'answer' as answer from coptle.play_pick('word','beginner','daily',${today})`);
    expect(result.rows).toEqual([{ answer: "stone" }]);
    const practice = await db.query<{ answer: string }>(`select payload->>'answer' as answer from coptle.play_pick('word','beginner','practice',${today})`);
    expect(["light", "plant"]).toContain(practice.rows[0].answer);
    expect((await db.query("select game from coptle.play_archive('beginner')")).rows).toEqual([{ game: "word" }]);
  } finally { await db.exec("reset role"); }
  await db.exec(`insert into coptle.withdrawn_versions(version_id, reason)
    select version_id, 'Synthetic withdrawal' from coptle.daily_puzzles where puzzle_date = ${today} + 29`);
  expect((await db.query("select * from coptle.play_ready()")).rows).toEqual([]);
  await db.exec(`create role launch_staff login in role coptle_studio;
    insert into coptle.studio_permissions values ('00000000-0000-0000-0000-000000000001', 'publish');
    set session authorization launch_staff;`);
  try {
    await expect(db.query("select * from coptle.studio_launch_inventory()")).rejects.toMatchObject({ code: "42501" });
    await db.transaction(async (tx) => {
      await tx.query("select set_config('coptle.studio_subject', '00000000-0000-0000-0000-000000000001', true)");
      expect((await tx.query("select daily_ready, practice_ready, gaps from coptle.studio_launch_inventory() where game = 'word' and difficulty = 'beginner'")).rows)
        .toMatchObject([{ daily_ready: 29, practice_ready: 2, gaps: [{ reason: "withdrawn" }] }]);
    });
  } finally { await db.exec("reset session authorization"); }
});

test("reviewed content reports verify ownership, retain the exact version, and are private", async () => {
  const db = new PGlite();
  try {
    await migrate(db);
    await db.exec(contents("./sql/reviewed-play-fixture.sql"));
    await db.exec("create role launch_staff login in role coptle_studio; insert into coptle.studio_permissions values ('00000000-0000-0000-0000-000000000001', 'publish');");
    const owner = "a".repeat(64);
    const stranger = "b".repeat(64);
    const board = "00000000-0000-0000-0000-000000000009";
    await db.query("insert into coptle.play_guests(token_hash, expires_at) values ($1, now() + interval '1 day'), ($2, now() + interval '1 day')", [owner, stranger]);
    await db.query(`insert into coptle.play_sessions(token_hash, game, difficulty, mode, slot, version_id, board)
      select $1, game, difficulty, 'daily', puzzle_date::text, version_id, jsonb_build_object('id', $2::text)
      from coptle.daily_puzzles where puzzle_date = ${today}`, [owner, board]);
    await db.exec("create role report_player in role coptle_play; set role report_player");
    try {
      await expect(db.query("select * from coptle.content_reports")).rejects.toMatchObject({ code: "42501" });
      const report = (hash: string) => db.query("select coptle.play_report($1, $2, 'answer', 'Synthetic report') as result", [hash, board]);
      expect((await report(stranger)).rows).toEqual([{ result: "unavailable" }]);
      expect((await report(owner)).rows).toEqual([{ result: "saved" }]);
      expect((await report(owner)).rows).toEqual([{ result: "duplicate" }]);
    } finally { await db.exec("reset role"); }
    await db.exec("set session authorization launch_staff");
    try {
      await expect(db.query("select * from coptle.studio_reports()")).rejects.toMatchObject({ code: "42501" });
      await db.transaction(async (tx) => {
        await tx.query("select set_config('coptle.studio_subject', '00000000-0000-0000-0000-000000000001', true)");
        const report = (await tx.query<{ id: string }>("select id from coptle.studio_reports()")).rows[0];
        await tx.query("select coptle.studio_moderate_report($1, 'open', 'resolved', 'Synthetic resolution')", [report.id]);
        expect((await tx.query("select action, actor_id, metadata from coptle.studio_editorial_audit() limit 1")).rows).toMatchObject([
        { action: "report_moderated", actor_id: "00000000-0000-0000-0000-000000000001", metadata: { report_id: report.id, status: "resolved" } },
      ]);
      expect((await tx.query("select status, history from coptle.studio_reports()")).rows).toMatchObject([
          { status: "resolved", history: [{ status: "resolved", note: "Synthetic resolution", moderator_id: "00000000-0000-0000-0000-000000000001" }] },
        ]);
      });
    } finally { await db.exec("reset session authorization"); }
  } finally { await db.close(); }
}, 30_000);

test("learning library requires completion and ownership and hides withdrawn content", async () => {
  const database = new PGlite();
  const owner = "a".repeat(64);
  const stranger = "b".repeat(64);
  const board = "00000000-0000-0000-0000-000000000009";
  try {
    await migrate(database);
    await database.exec(contents("./sql/reviewed-play-fixture.sql"));
    await database.query("insert into coptle.play_guests(token_hash, expires_at) values ($1, now() + interval '1 day'), ($2, now() + interval '1 day')", [owner, stranger]);
    const [version] = (await database.query<{ version_id: string }>(`insert into coptle.play_sessions(token_hash, game, difficulty, mode, slot, version_id, board)
      select $1, game, difficulty, 'daily', puzzle_date::text, version_id, jsonb_build_object('id', $2::text, 'outcome', 'playing')
      from coptle.daily_puzzles where puzzle_date = ${today} returning version_id`, [owner, board])).rows;
    await database.exec("create role learn_test in role coptle_play; set role learn_test");
    const save = (hash: string) => database.query("select coptle.play_save_learning($1, $2) as result", [hash, board]);
    const list = (hash: string) => database.query("select answer from coptle.play_list_learning($1)", [hash]);
    expect((await save(owner)).rows).toEqual([{ result: "unavailable" }]);
    await database.query("update coptle.play_sessions set board = jsonb_set(board, '{outcome}', '\"won\"') where token_hash = $1", [owner]);
    expect((await save(stranger)).rows).toEqual([{ result: "unavailable" }]);
    expect((await save(owner)).rows).toEqual([{ result: "saved" }]);
    expect((await save(owner)).rows).toEqual([{ result: "duplicate" }]);
    await expect(database.query("select * from coptle.saved_learning")).rejects.toMatchObject({ code: "42501" });
    expect((await list(stranger)).rows).toEqual([]);
    await database.query("select coptle.play_remove_learning($1, $2)", [stranger, version.version_id]);
    expect((await list(owner)).rows).toEqual([{ answer: "stone" }]);
    await database.query("select coptle.play_remove_learning($1, $2)", [owner, version.version_id]);
    expect((await list(owner)).rows).toEqual([]);
    await save(owner);
    await database.exec("reset role");
    await database.query("insert into coptle.withdrawn_versions(version_id, reason) values ($1, 'Test withdrawal')", [version.version_id]);
    expect((await list(owner)).rows).toEqual([]);
  } finally { await database.close(); }
}, 30_000);

test("generator creates drafts only and one human action records reviews and schedules", async () => {
  const database = new PGlite();
  const generator = "00000000-0000-0000-0000-000000000001";
  const reviewer = "00000000-0000-0000-0000-000000000002";
  try {
    await migrate(database);
    await database.exec(`create role generated_test login in role coptle_studio;
      insert into auth.users values ('${generator}'), ('${reviewer}');
      insert into coptle.studio_permissions values ('${generator}', 'draft'), ('${reviewer}', 'publish'),
        ('${reviewer}', 'source'), ('${reviewer}', 'theology'), ('${reviewer}', 'gameplay');
      set session authorization generated_test;`);
    const batch = [{ game: "word", difficulty: "beginner", inventory: "daily", category: "Synthetic", citation: "Test only",
      payload: { answer: "stone", aliases: [], explanation: "Test only" } }];
    const version = await database.transaction(async (tx) => {
      await tx.query("select set_config('coptle.studio_subject', $1, true)", [generator]);
      expect((await tx.query("select coptle.studio_store_generated($1::jsonb) as count", [JSON.stringify(batch)])).rows).toEqual([{ count: 1 }]);
      expect((await tx.query("select coptle.studio_store_generated($1::jsonb) as count", [JSON.stringify(batch)])).rows).toEqual([{ count: 0 }]);
      const { rows } = await tx.query<{ version_id: string; approved: boolean; reviews: object }>("select version_id, approved, reviews from coptle.editorial_versions()");
      expect(rows).toMatchObject([{ approved: false, reviews: {} }]);
      return rows[0].version_id;
    });
    await expect(database.transaction(async (tx) => {
      await tx.query("select set_config('coptle.studio_subject', $1, true)", [generator]);
      await tx.query("select coptle.studio_approve_generated($1::uuid)", [version]);
    })).rejects.toMatchObject({ code: "42501" });
    await database.transaction(async (tx) => {
      await tx.query("select set_config('coptle.studio_subject', $1, true)", [reviewer]);
      await tx.query("select coptle.studio_approve_generated($1::uuid)", [version]);
      expect((await tx.query("select approved, reviews from coptle.editorial_versions()")).rows).toMatchObject([{
        approved: true, reviews: { source: { reviewer_id: reviewer }, theology: { reviewer_id: reviewer }, gameplay: { reviewer_id: reviewer } },
      }]);
      expect((await tx.query("select version_id from coptle.studio_schedule()")).rows).toEqual([{ version_id: version }]);
    });
  } finally { await database.close(); }
}, 30_000);
