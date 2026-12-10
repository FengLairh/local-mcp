import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  clearCanonicalProjectCache,
  isNoiseProjectPath,
  readCodexSqliteProjects,
  resolveCanonicalGitProject,
  resolveSessionProjectMeta,
  stripExtendedPathPrefix,
} from "../src/agents/project-grouping.js";
import { discoverAgentProjects } from "../src/agents/projects.js";
import {
  classifyToolVariant,
  convertCodexHistoryItems,
  convertDshExtraEvent,
  normalizeToolStep,
  unwrapStructuredToolOutput,
} from "../src/ui/tool-normalizer.js";
import {
  buildFastDshIndexEntries,
  listAllCodexRolloutFiles,
  loadCodexThreadHistoryItems,
  paginateSessionsIndex,
  readCodexSqliteThreads,
} from "../src/ui/session-index.js";

async function temporary(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "lmcp-perf-"));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  return dir;
}

test("project-grouping cleans noise paths, strips \\\\?\\ prefix, and folds live & deleted Git worktrees into canonical repo", async (t) => {
  clearCanonicalProjectCache();
  const root = await realpath(await temporary(t));
  const mainRepo = path.join(root, "up_amz");
  const wtDir = path.join(mainRepo, ".worktrees", "v2");
  const wtGitMeta = path.join(mainRepo, ".git", "worktrees", "v2");
  const forkDir = path.join(mainRepo, "up_amz-fork-20261210-0945-22a9a8aa");
  const noiseUuid = path.join(root, "workspace", "1795424931473-93a77681-7511-40d6-b1cd-d2eaedba7c74");
  const noiseTs = path.join(root, "WorkBuddy", "2026-11-02-15-40-53");

  await mkdir(wtGitMeta, { recursive: true });
  await mkdir(wtDir, { recursive: true });
  await mkdir(forkDir, { recursive: true });
  await mkdir(noiseUuid, { recursive: true });
  await mkdir(noiseTs, { recursive: true });
  await writeFile(path.join(mainRepo, ".git", "HEAD"), "ref: refs/heads/main\n", "utf8");
  await writeFile(path.join(wtGitMeta, "commondir"), "../..\n", "utf8");
  await writeFile(path.join(wtDir, ".git"), `gitdir: ${wtGitMeta}\n`, "utf8");

  assert.equal(stripExtendedPathPrefix("\\\\?\\C:\\Users\\demo\\repo"), "C:\\Users\\demo\\repo");
  assert.equal(isNoiseProjectPath("C:\\"), true);
  assert.equal(isNoiseProjectPath("/"), true);
  assert.equal(isNoiseProjectPath(noiseUuid), true);
  assert.equal(isNoiseProjectPath(noiseTs), true);
  assert.equal(isNoiseProjectPath(mainRepo, { isGitRepo: true }), false);

  const liveWt = resolveCanonicalGitProject(`\\\\?\\${wtDir}`);
  assert.equal(liveWt.isWorktree, true);
  assert.equal(liveWt.worktreeName, "v2");
  assert.equal(liveWt.canonicalName, "up_amz");
  assert.equal(path.resolve(liveWt.canonicalPath).toLowerCase(), path.resolve(mainRepo).toLowerCase());

  const deletedWt = resolveCanonicalGitProject(path.join(mainRepo, ".worktrees", "old-branch"));
  assert.equal(deletedWt.isWorktree, true);
  assert.equal(deletedWt.worktreeName, "old-branch");
  assert.equal(deletedWt.canonicalName, "up_amz");

  const deletedSibling = resolveCanonicalGitProject(path.join(root, "up_amz-wt-hotfix"));
  assert.equal(deletedSibling.isWorktree, true);
  assert.equal(deletedSibling.worktreeName, "hotfix");
  assert.equal(deletedSibling.canonicalName, "up_amz");

  const forkCanon = resolveCanonicalGitProject(forkDir);
  assert.equal(forkCanon.isWorktree, true);
  assert.equal(forkCanon.canonicalName, "up_amz");

  const discovered = discoverAgentProjects({
    homeDir: root,
    allowedRoots: [root],
    sessions: [
      { cwd: wtDir, engine: "codex", updatedAt: new Date().toISOString() },
      { cwd: noiseUuid, engine: "dsh", updatedAt: new Date().toISOString() },
      { cwd: noiseTs, engine: "workbuddy", updatedAt: new Date().toISOString() },
      { cwd: "C:\\", engine: "codex", updatedAt: new Date().toISOString() },
    ],
  });

  const upAmz = discovered.find((p) => p.name === "up_amz");
  assert.ok(upAmz, "canonical main repo should be discovered");
  assert.equal(upAmz.sessionCount, 1);
  assert.ok(Array.isArray(upAmz.worktrees) && upAmz.worktrees.some((w) => w.name === "v2"));
  assert.equal(discovered.some((p) => p.name === "v2"), false, "worktree should fold into parent repo");
  assert.equal(discovered.some((p) => p.path.includes("93a77681")), false, "UUID sandbox dir should be filtered");
  assert.equal(discovered.some((p) => p.name === "2026-11-02-15-40-53"), false, "timestamp dir should be filtered");
  assert.equal(discovered.some((p) => /^c:\\?$/i.test(p.path)), false, "drive root should be filtered");
});

test("tool-normalizer classifies camelCase/built-in shell/ask/todo tools, unwraps structured shell output, and converts Codex SQLite & DSH events", () => {
  assert.equal(classifyToolVariant("AskUserQuestion"), "ask");
  assert.equal(classifyToolVariant("request_user_input"), "ask");
  assert.equal(classifyToolVariant("TodoWrite"), "todo");
  assert.equal(classifyToolVariant("WebSearch"), "web");
  assert.equal(classifyToolVariant("MultiEdit"), "edit");
  assert.equal(classifyToolVariant("ListProjects"), "read");
  assert.equal(classifyToolVariant("exec"), "bash");
  assert.equal(classifyToolVariant("shell_command"), "bash");
  assert.equal(classifyToolVariant("commandExecution"), "bash");
  assert.equal(classifyToolVariant("mcp_win.run_powershell"), "bash");

  const askStep = normalizeToolStep({
    id: "ask-1",
    name: "AskUserQuestion",
    arguments: {
      questions: [
        {
          header: "Mode",
          question: "Which mode should we enable?",
          options: [
            { label: "Fast", description: "Cached index" },
            { label: "Full", description: "Deep scan" },
          ],
        },
      ],
    },
  });
  assert.equal(askStep.variant, "ask");
  assert.ok(askStep.summary.includes("[Mode] Which mode should we enable?"));
  assert.ok(askStep.inputPreview.includes("- Fast: Cached index"));

  const execStep = normalizeToolStep({
    id: "exec-1",
    name: "exec",
    arguments: 'const r = await tools.mcp__codex_apps__mcp_win_run_powershell({script: "git status"});',
    output: JSON.stringify({ output: "On branch main\n", metadata: { exit_code: 0, duration_seconds: 0.42 } }),
  });
  assert.equal(execStep.variant, "bash");
  assert.ok(execStep.summary.includes("mcp_win_run_powershell"));
  assert.equal(execStep.exitCode, 0);
  assert.equal(execStep.durationMs, 420);
  assert.equal(execStep.outputPreview, "On branch main");

  const unwrapped = unwrapStructuredToolOutput('{"output":"boom","metadata":{"exit_code":2,"duration_seconds":1.5}}');
  assert.equal(unwrapped.exitCode, 2);
  assert.equal(unwrapped.durationMs, 1500);

  const planStep = normalizeToolStep({
    id: "plan-1",
    name: "update_plan",
    arguments: { plan: [{ step: "Index SQLite", status: "completed" }, { step: "Wire UI", status: "in_progress" }] },
  });
  assert.equal(planStep.variant, "todo");
  assert.equal(planStep.summary, "Wire UI");
  assert.equal(planStep.suffix, "1/2");

  const codexHistory = convertCodexHistoryItems(
    [
      {
        item_type: "userMessage",
        created_at_ms: 1700000001000,
        item_json: JSON.stringify({ type: "userMessage", content: [{ type: "text", text: "Fix build" }] }),
      },
      {
        item_type: "commandExecution",
        created_at_ms: 1700000002000,
        started_at_ms: 1700000002000,
        completed_at_ms: 1700000002500,
        item_json: JSON.stringify({
          type: "commandExecution",
          id: "c1",
          command: "npm test",
          aggregatedOutput: "ok 1",
          exitCode: 0,
        }),
      },
      {
        item_type: "fileChange",
        created_at_ms: 1700000003000,
        item_json: JSON.stringify({
          type: "fileChange",
          id: "f1",
          changes: [{ path: "/repo/src/a.js", diff: "@@ -1 +1 @@\n-old\n+new" }],
        }),
      },
      {
        item_type: "agentMessage",
        created_at_ms: 1700000004000,
        item_json: JSON.stringify({ type: "agentMessage", text: "Done!" }),
      },
    ],
    "/repo"
  );
  assert.equal(codexHistory.length, 4);
  assert.equal(codexHistory[1].variant, "bash");
  assert.equal(codexHistory[1].durationMs, 500);
  assert.equal(codexHistory[2].variant, "edit");
  assert.equal(codexHistory[2].diffAdded, 1);
  assert.equal(codexHistory[2].diffRemoved, 1);

  const toolMap = new Map();
  const dshCmd = convertDshExtraEvent(
    { type: "command/run", seq: 1, time: 1700000005000, data: { commandId: "cmd-1", name: "permission", args: "full" } },
    { cwd: "/repo", toolMap }
  );
  assert.equal(dshCmd.variant, "bash");
  assert.equal(dshCmd.summary, "/permission full");
  convertDshExtraEvent(
    { type: "command/done", seq: 2, time: 1700000006000, data: { commandId: "cmd-1", output: "updated", ok: true } },
    { cwd: "/repo", toolMap }
  );
  assert.equal(toolMap.get("cmd-1").outputPreview, "updated");

  const dshAppr = convertDshExtraEvent(
    { type: "approval/asked", seq: 3, time: 1700000007000, data: { id: "a-1", toolName: "pwsh", reason: "Need git push" } },
    { cwd: "/repo", toolMap }
  );
  assert.equal(dshAppr.variant, "ask");
  assert.ok(dshAppr.summary.includes("pwsh: Need git push"));
});

test("session-index sorts Codex rollout files strictly by mtime (not YYYY/MM/DD folder) and reads SQLite threads + history + DSH projcache", async (t) => {
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
  const home = await realpath(await temporary(t));
  const oldDay = path.join(home, ".codex", "sessions", "2026", "11", "14");
  const newDay = path.join(home, ".codex", "sessions", "2026", "12", "09");
  await mkdir(oldDay, { recursive: true });
  await mkdir(newDay, { recursive: true });

  const resumedOldFile = path.join(oldDay, "rollout-2026-11-14-01a1d8af-7a1d-7a13-98c8-c40bccb1a094.jsonl");
  await writeFile(resumedOldFile, '{"type":"session_meta"}\n', "utf8");
  for (let i = 0; i < 30; i += 1) {
    const f = path.join(newDay, `rollout-2026-12-09-${String(i).padStart(2, "0")}.jsonl`);
    await writeFile(f, '{"type":"session_meta"}\n', "utf8");
    const past = new Date(Date.now() - (i + 10) * 60_000);
    await utimes(f, past, past);
  }
  const nowDate = new Date();
  await utimes(resumedOldFile, nowDate, nowDate);

  const allFiles = listAllCodexRolloutFiles(path.join(home, ".codex", "sessions"));
  assert.equal(allFiles.length, 31);
  assert.equal(allFiles[0].full, resumedOldFile, "recently modified old-folder rollout must be #1");

  // Seed Codex state_5.sqlite + thread_history_1.sqlite
  const repoDir = path.join(home, "projA");
  await mkdir(repoDir, { recursive: true });
  const sdb = new DatabaseSync(path.join(home, ".codex", "state_5.sqlite"));
  sdb.exec(`
    CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT, metadata TEXT, position INTEGER, created_at_ms INTEGER, updated_at_ms INTEGER);
    CREATE TABLE project_roots (project_id TEXT, position INTEGER, path TEXT);
    CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT, cwd TEXT, title TEXT, first_user_message TEXT, preview TEXT, updated_at INTEGER, updated_at_ms INTEGER, created_at INTEGER, git_branch TEXT, archived INTEGER);
  `);
  sdb.prepare("INSERT INTO projects VALUES ('p1', 'projA', '{}', 0, 1000, 2000)").run();
  sdb.prepare("INSERT INTO project_roots VALUES ('p1', 0, ?)").run(`\\\\?\\${repoDir}`);
  sdb
    .prepare("INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)")
    .run("sid-sqlite-1", "", `\\\\?\\${repoDir}`, "Migrated SQLite Thread", "Hello", "Latest preview", 1796900000, 1796900000000, 1796800000, "main");
  sdb.close();

  const codexProjs = readCodexSqliteProjects(home);
  assert.equal(codexProjs.length, 1);
  assert.equal(codexProjs[0].path, repoDir);

  const sqliteThreads = readCodexSqliteThreads(home);
  assert.equal(sqliteThreads.length, 1);
  assert.equal(sqliteThreads[0].cwd, repoDir);
  assert.equal(sqliteThreads[0].title, "Migrated SQLite Thread");

  const thDb = new DatabaseSync(path.join(home, ".codex", "thread_history_1.sqlite"));
  thDb.exec(
    "CREATE TABLE thread_items (thread_id TEXT, rollout_ordinal INTEGER, item_type TEXT, item_json TEXT, created_at_ms INTEGER, started_at_ms INTEGER, completed_at_ms INTEGER)"
  );
  thDb
    .prepare("INSERT INTO thread_items VALUES (?, 1, 'userMessage', ?, 1700000001000, 0, 0)")
    .run("sid-sqlite-1", JSON.stringify({ type: "userMessage", content: [{ type: "text", text: "Check sqlite" }] }));
  thDb.close();

  const hist = loadCodexThreadHistoryItems(home, "sid-sqlite-1", repoDir);
  assert.equal(hist.length, 1);
  assert.equal(hist[0].kind, "user");
  assert.equal(hist[0].text, "Check sqlite");

  // Seed DSH session with projcache (invalid zstd bytes proves zero zstd decompression on list scan!)
  const dshSessDir = path.join(home, ".dsh", "sessions", "ws1", "session-abc12345");
  const dshCacheDir = path.join(home, ".dsh", "storages", "session_projcache", "sessions");
  await mkdir(dshSessDir, { recursive: true });
  await mkdir(dshCacheDir, { recursive: true });
  await writeFile(path.join(dshSessDir, "session.v4.jsonl.zstd"), Buffer.from("not-valid-zstd-bytes"));
  await writeFile(
    path.join(dshCacheDir, "session-abc12345.json"),
    JSON.stringify({
      record: {
        identity: { cwd: repoDir },
        rows: {
          title: { val: { title: "Fast DSH Summary" } },
          turnOutline: { val: { turns: [{ assistantSummary: "Finished cleanly" }] } },
          turnBoundary: { val: { openTurnStartSeq: null } },
        },
      },
    }),
    "utf8"
  );

  const dshEntries = buildFastDshIndexEntries(home);
  assert.equal(dshEntries.length, 1);
  assert.equal(dshEntries[0].title, "Fast DSH Summary");
  assert.equal(dshEntries[0].preview, "Finished cleanly");
  assert.equal(dshEntries[0].cwd, repoDir);
});

test("paginateSessionsIndex enforces 7-day / 5-per-project + 20-ungrouped window, preserves usage fields, and supports load-more & full-index search", async (t) => {
  const root = await realpath(await temporary(t));
  const projA = path.join(root, "projA");
  const projB = path.join(root, "projB");
  await mkdir(path.join(projA, ".git"), { recursive: true });
  await mkdir(path.join(projB, ".git"), { recursive: true });

  const now = Date.now();
  const DAY = 86_400_000;
  const sessions = [];

  // projA: 8 recent sessions (within 7d) + 4 old sessions (> 7d)
  for (let i = 0; i < 8; i += 1) {
    sessions.push({
      id: `codex:a-recent-${i}`,
      sessionId: `a-recent-${i}`,
      engine: "codex",
      title: `ProjA Recent ${i}`,
      cwd: projA,
      status: "ready",
      mtimeMs: now - (i + 1) * 3600_000,
      updatedAt: new Date(now - (i + 1) * 3600_000).toISOString(),
      usage: { inputTokens: 100 + i },
    });
  }
  for (let i = 0; i < 4; i += 1) {
    sessions.push({
      id: `codex:a-old-${i}`,
      sessionId: `a-old-${i}`,
      engine: "codex",
      title: `ProjA Old ${i} special-needle`,
      cwd: projA,
      status: "ready",
      mtimeMs: now - (10 + i) * DAY,
      updatedAt: new Date(now - (10 + i) * DAY).toISOString(),
    });
  }

  // projB: only 3 old sessions (> 7d)
  for (let i = 0; i < 3; i += 1) {
    sessions.push({
      id: `dsh:b-old-${i}`,
      sessionId: `b-old-${i}`,
      engine: "dsh",
      title: `ProjB Old ${i}`,
      cwd: projB,
      status: "ready",
      mtimeMs: now - (14 + i) * DAY,
      updatedAt: new Date(now - (14 + i) * DAY).toISOString(),
    });
  }

  // Ungrouped: 25 sessions (no cwd)
  for (let i = 0; i < 25; i += 1) {
    sessions.push({
      id: `antigravity:u-${i}`,
      sessionId: `u-${i}`,
      engine: "antigravity",
      title: `Ungrouped ${i}`,
      cwd: "",
      status: "ready",
      mtimeMs: now - (i + 1) * 60_000,
      updatedAt: new Date(now - (i + 1) * 60_000).toISOString(),
    });
  }

  const projects = [
    { name: "projA", path: projA, inAllowedRoots: true },
    { name: "projB", path: projB, inAllowedRoots: true },
  ];

  // 1. Project-partitioned initial window
  const page = paginateSessionsIndex(sessions, projects, {
    view: "projects",
    perProject: 5,
    recentDays: 7,
    ungroupedLimit: 20,
    nowMs: now,
  });

  assert.equal(page.stats.totalCount, 40);
  assert.equal(page.stats.engineCounts.codex, 12);
  assert.equal(page.stats.engineCounts.dsh, 3);
  assert.equal(page.stats.engineCounts.antigravity, 25);

  const gA = page.stats.projectGroups.find((g) => g.name === "projA");
  const gB = page.stats.projectGroups.find((g) => g.name === "projB");
  const gU = page.stats.projectGroups.find((g) => g.isUngrouped);
  assert.equal(gA.totalCount, 12);
  assert.equal(gA.loadedCount, 5, "named project initially loads 5 recent sessions");
  assert.equal(gA.hasMore, true);
  assert.equal(gB.totalCount, 3);
  assert.equal(gB.loadedCount, 0, "project with only >7d sessions starts collapsed with 0 loaded until expanded");
  assert.equal(gB.hasMore, true);
  assert.equal(gU.totalCount, 25);
  assert.equal(gU.loadedCount, 20, "ungrouped defaults to 20");
  assert.equal(gU.hasMore, true);
  assert.equal(page.sessions[0].usage.inputTokens, 100, "extra fields like usage must pass through intact");

  // 2. Load more inside projA
  const moreA = paginateSessionsIndex(sessions, projects, {
    view: "projects",
    projectFilter: projA,
    offset: 5,
    limit: 10,
    nowMs: now,
  });
  assert.equal(moreA.sessions.length, 7);
  assert.equal(moreA.hasMore, false);

  // 3. Search spans the FULL index including >7d old sessions
  const searchRes = paginateSessionsIndex(sessions, projects, {
    view: "projects",
    q: "special-needle",
    nowMs: now,
  });
  assert.equal(searchRes.sessions.length, 4);

  // 4. Flat recent mode paging
  const recentPage1 = paginateSessionsIndex(sessions, projects, { view: "recent", offset: 0, limit: 20, nowMs: now });
  assert.equal(recentPage1.sessions.length, 20);
  assert.equal(recentPage1.hasMore, true);
  assert.equal(recentPage1.nextOffset, 20);
});

test("createSessionController supports >24 Codex sessions, direct SQLite detail loading, usage telemetry pass-through, and project pagination", async (t) => {
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
  const { createSessionController } = await import("../src/ui/sessions.js");

  const home = await realpath(await temporary(t));
  const repoA = path.join(home, "repoA");
  const repoB = path.join(home, "repoB");
  await mkdir(path.join(repoA, ".git"), { recursive: true });
  await mkdir(path.join(repoB, ".git"), { recursive: true });
  await mkdir(path.join(home, ".codex", "sessions", "2026", "12", "10"), { recursive: true });

  // Seed 35 Codex SQLite threads (> 24 old cap!) + 1 live rollout JSONL with usage telemetry
  const nowSec = Math.floor(Date.now() / 1000);
  const sdb = new DatabaseSync(path.join(home, ".codex", "state_5.sqlite"));
  sdb.exec(`
    CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT, metadata TEXT, position INTEGER, created_at_ms INTEGER, updated_at_ms INTEGER);
    CREATE TABLE project_roots (project_id TEXT, position INTEGER, path TEXT);
    CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT, cwd TEXT, title TEXT, first_user_message TEXT, preview TEXT, updated_at INTEGER, updated_at_ms INTEGER, created_at INTEGER, git_branch TEXT, archived INTEGER);
  `);
  sdb.prepare("INSERT INTO projects VALUES ('pa', 'repoA', '{}', 0, 1000, 2000)").run();
  sdb.prepare("INSERT INTO project_roots VALUES ('pa', 0, ?)").run(repoA);
  sdb.prepare("INSERT INTO projects VALUES ('pb', 'repoB', '{}', 1, 1000, 2000)").run();
  sdb.prepare("INSERT INTO project_roots VALUES ('pb', 0, ?)").run(repoB);

  const insertThread = sdb.prepare(
    "INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)"
  );
  for (let i = 0; i < 35; i += 1) {
    const sid = `01a20000-0000-7000-8000-${String(i).padStart(12, "0")}`;
    const cwd = i < 20 ? repoA : repoB;
    const ts = nowSec - (i + 1) * 120;
    insertThread.run(sid, "", `\\\\?\\${cwd}`, `Codex Thread #${i}`, `Prompt ${i}`, `Preview ${i}`, ts, ts * 1000, ts - 60, "main");
  }
  sdb.close();

  // Seed thread_history_1.sqlite for thread #30 (no rollout file on disk)
  const targetMigratedSid = `01a20000-0000-7000-8000-${String(30).padStart(12, "0")}`;
  const thDb = new DatabaseSync(path.join(home, ".codex", "thread_history_1.sqlite"));
  thDb.exec(
    "CREATE TABLE thread_items (thread_id TEXT, rollout_ordinal INTEGER, item_type TEXT, item_json TEXT, created_at_ms INTEGER, started_at_ms INTEGER, completed_at_ms INTEGER)"
  );
  thDb
    .prepare("INSERT INTO thread_items VALUES (?, 1, 'userMessage', ?, 1700000001000, 0, 0)")
    .run(targetMigratedSid, JSON.stringify({ type: "userMessage", content: [{ type: "text", text: "Run checks" }] }));
  thDb
    .prepare("INSERT INTO thread_items VALUES (?, 2, 'commandExecution', ?, 1700000002000, 1700000002000, 1700000002300)")
    .run(targetMigratedSid, JSON.stringify({ type: "commandExecution", id: "cmd1", command: "npm run check", aggregatedOutput: "OK", exitCode: 0 }));
  thDb
    .prepare("INSERT INTO thread_items VALUES (?, 3, 'agentMessage', ?, 1700000003000, 0, 0)")
    .run(targetMigratedSid, JSON.stringify({ type: "agentMessage", text: "All checks passed." }));
  thDb.close();

  // Seed 1 rollout JSONL with usage telemetry (12610fd compatibility!)
  const liveSid = "01a2ffff-0000-7000-8000-000000000001";
  const rolloutFile = path.join(home, ".codex", "sessions", "2026", "12", "10", `rollout-2026-12-10T01-00-00-${liveSid}.jsonl`);
  await writeFile(
    rolloutFile,
    [
      JSON.stringify({ type: "session_meta", payload: { id: liveSid, cwd: repoA } }),
      JSON.stringify({ type: "event_msg", payload: { type: "user_message", message: "Check usage telemetry" } }),
      JSON.stringify({ type: "turn_context", payload: { model: "gpt-5-codex" } }),
      JSON.stringify({
        type: "event_msg",
        payload: {
          type: "token_count",
          info: { last_token_usage: { total_tokens: 12345 }, model_context_window: 200000 },
          rate_limits: { primary: { used_percent: 18 } },
        },
      }),
      JSON.stringify({ type: "event_msg", payload: { type: "task_complete", last_agent_message: "Telemetry ok" } }),
    ].join("\n") + "\n",
    "utf8"
  );

  const fakeHub = {
    events: { on() {}, off() {} },
    probeEngines: () => [{ engine: "codex", installed: true, available: true, supportsPush: true }],
    store: { listRegistered: () => [], listTasks: () => [], baseDir: path.join(home, "hub") },
  };
  const ctl = createSessionController({
    config: { state: { allowAgents: true, allowedRoots: [home], disabledSessionEngines: [] } },
    agentHub: fakeHub,
    homeDir: home,
  });
  t.after(() => ctl.close());

  const projView = ctl.listSessions({ view: "projects", perProject: 5, recentDays: 7 });
  assert.equal(projView.stats.totalCount, 36, "all 35 sqlite + 1 rollout codex sessions must be counted (>24)");
  assert.equal(projView.stats.engineCounts.codex, 36);
  const gA = projView.stats.projectGroups.find((g) => g.name === "repoA");
  const gB = projView.stats.projectGroups.find((g) => g.name === "repoB");
  assert.equal(gA.totalCount, 21);
  assert.equal(gA.loadedCount, 5);
  assert.equal(gB.totalCount, 15);
  assert.equal(gB.loadedCount, 5);

  const liveSession = projView.sessions.find((s) => s.sessionId === liveSid);
  assert.ok(liveSession?.usage, "12610fd usage telemetry must pass through intact");
  assert.equal(liveSession.usage.model, "gpt-5-codex");
  assert.equal(liveSession.usage.contextTokens, 12345);
  assert.equal(liveSession.usage.quotaPct, 18);

  // Direct detail loading for migrated SQLite thread (no .jsonl on disk!)
  const detail = ctl.getSessionDetail(`codex:${targetMigratedSid}`);
  assert.ok(detail.session, "migrated sqlite session detail must load directly");
  assert.equal(detail.session.timeline.length, 3);
  assert.equal(detail.session.timeline[1].kind, "process_group");
  assert.equal(detail.session.timeline[1].steps[0].variant, "bash");
});
