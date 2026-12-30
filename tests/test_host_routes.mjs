// Host route/settings/monitor tests using a fake Cordis context and HTTP req/res.
// Run with the DSH bundled Node: node tests/test_host_routes.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_DIR = path.resolve(HERE, "..");
const hostModule = await import(new URL("../index.js", import.meta.url).href);
const { apply } = hostModule;
assert.ok(hostModule.inject.includes("tools"), "tools dependency is declared");
assert.ok(hostModule.inject.includes("webServer"), "host waits for webServer before registering API routes");
const pluginPackage = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, "package.json"), "utf8"));
assert.ok(pluginPackage.files.includes("python/site-packages/**"), "bundled Python dependencies stay in the pnpm files whitelist");
assert.equal(pluginPackage.engines.dsh, "^0.4.0-rc.1", "plugin declares compatibility with the DSH 0.4 line");

// Local integration test: reads the current Windows user's own WeChat data and writes only to a temp directory.
// Set TEST_PYTHON to the DSH bundled Python (or another Python that has the plugin's python/site-packages on PYTHONPATH).
const PYTHON = process.env.TEST_PYTHON || "python";
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-wechat-archive-host-test-"));
const outputDir = path.join(tempRoot, "archive");
const cacheDir = path.join(tempRoot, "cache");

const routes = new Map();
const tools = [];
const disposers = [];
const webServer = {
  register(route) {
    routes.set(route.path, route);
    return () => routes.delete(route.path);
  },
};
const ctx = {
  tools: { register(tool) { tools.push(tool); return () => {}; } },
  effect(fn) {
    const disposer = fn();
    if (typeof disposer === "function") disposers.push(disposer);
    return disposer;
  },
  get(name) {
    return name === "webServer" ? webServer : undefined;
  },
};

function makeResponse() {
  return {
    statusCode: 0,
    headers: {},
    body: "",
    setHeader(key, value) { this.headers[key.toLowerCase()] = value; },
    end(body) { this.body = body == null ? "" : String(body); },
  };
}

async function call(routePath, method, body, peer = { principal: { kind: "owner" } }, urlPath = routePath) {
  const route = routes.get(routePath);
  assert.ok(route, `route not registered: ${routePath}`);
  const req = new PassThrough();
  req.method = method;
  req.url = urlPath;
  req.headers = body === undefined ? {} : { "content-type": "application/json" };
  const res = makeResponse();
  const pending = Promise.resolve(route.handler(req, res, peer));
  if (body !== undefined) req.end(JSON.stringify(body));
  else req.end();
  await pending;
  return { status: res.statusCode, json: res.body ? JSON.parse(res.body) : null, headers: res.headers };
}

async function wait(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

let failed = false;
try {
  apply(ctx, {
    outputDir,
    cacheDir,
    pythonExe: PYTHON,
    targets: [],
    includeOwnMessages: true,
    includeSystemMessages: false,
    extractImages: true,
    extractFiles: true,
  });
  assert.equal(tools.length, 6, "six tools registered");
  assert.ok(routes.has("/api/wechat-archive/state"));
  assert.ok(routes.has("/api/wechat-archive/accounts"));
  assert.ok(routes.has("/api/wechat-archive/catalog"));
  assert.ok(routes.has("/api/wechat-archive/settings"));
  assert.ok(routes.has("/api/wechat-archive/run"));
  assert.ok(routes.has("/api/wechat-archive/search"));
  assert.ok(routes.has("/api/wechat-archive/open"));
  assert.ok(routes.has("/api/wechat-archive/alerts"));
  assert.ok(routes.has("/api/wechat-archive/alerts/read"));
  assert.ok(routes.has("/api/wechat-archive/alerts/rescan"));
  assert.ok(routes.has("/api/wechat-archive/alerts/archive"));
  assert.ok(routes.has("/api/wechat-archive/alerts/restore"));
  assert.ok(routes.has("/api/wechat-archive/alerts/delete"));
  assert.ok(routes.has("/api/wechat-archive/alerts/archive/delete"));
  assert.ok(routes.has("/api/wechat-archive/todo-rules/preview"));
  assert.ok(routes.has("/api/wechat-archive/task"));
  assert.ok(routes.has("/api/wechat-archive/dashboard"));
  assert.ok(routes.has("/api/wechat-archive/task/create"));
  assert.ok(routes.has("/api/wechat-archive/task/update"));
  assert.ok(routes.has("/api/wechat-archive/task/delete"));
  assert.ok(routes.has("/api/wechat-archive/task/archive"));
  assert.ok(routes.has("/api/wechat-archive/task/restore"));
  assert.ok(routes.has("/api/wechat-archive/task/archive/delete"));
  assert.ok(routes.has("/api/wechat-archive/report"));
  assert.ok(routes.has("/api/wechat-archive/digest"));
  assert.ok(routes.has("/api/wechat-archive/push"));
  assert.ok(routes.has("/api/wechat-archive/attachments"));
  assert.ok(routes.has("/api/wechat-archive/attachments/ocr"));
  assert.ok(routes.has("/api/wechat-archive/attachments/export"));
  assert.ok(routes.has("/api/wechat-archive/attachment-file"));
  assert.ok(routes.has("/api/wechat-archive/alerts/preview"));
  assert.ok(routes.has("/api/wechat-archive/report/bundle"));
  assert.ok(routes.has("/api/wechat-archive/excel"));
  assert.ok(routes.has("/api/wechat-archive/ai/polish"));
  assert.ok(routes.has("/api/wechat-archive/backup"));
  assert.ok(routes.has("/api/wechat-archive/restore"));
  assert.ok(routes.has("/api/wechat-archive/reindex"));
  assert.ok(routes.has("/api/wechat-archive/archive-health"));
  assert.ok(routes.has("/api/wechat-archive/backfill"));

  const state = await call("/api/wechat-archive/state", "GET");
  assert.equal(state.status, 200);
  assert.equal(state.json.ok, true);
  assert.ok(state.json.settings, "settings returned");
  console.log("PASS state GET");

  const forbidden = await call("/api/wechat-archive/state", "GET", undefined, { principal: { kind: "other" } });
  assert.equal(forbidden.status, 403);
  console.log("PASS owner check");

  const baseSettings = {
    account: "",
    targets: [{ username: "filehelper", name: "文件传输助手", type: "friend" }],
    since: "2026-12-20",
    until: "2026-12-21",
    mode: "daily",
    outputDir,
    extractImages: true,
    extractFiles: true,
    ocrImages: true,
    generateSummaries: true,
    alertsEnabled: true,
    alertKeywords: ["验收", "付款"],
    alertExcludeKeywords: ["测试排除词"],
    alertExcludeSenders: ["测试发送人"],
    includeOwnMessages: true,
    includeSystemMessages: false,
    monitorEnabled: false,
    monitorIntervalSeconds: 5,
  };
  const saved = await call("/api/wechat-archive/settings", "POST", baseSettings);
  assert.equal(saved.status, 200);
  assert.equal(saved.json.ok, true);
  assert.equal(saved.json.settings.targets[0].username, "filehelper");
  assert.equal(saved.json.settings.ocrImages, true);
  assert.equal(saved.json.settings.generateSummaries, true);
  assert.equal(saved.json.settings.alertsEnabled, true);
  assert.deepEqual(saved.json.settings.alertKeywords, ["验收", "付款"]);
  assert.deepEqual(saved.json.settings.alertExcludeKeywords, ["测试排除词"]);
  assert.deepEqual(saved.json.settings.alertExcludeSenders, ["测试发送人"]);
  assert.deepEqual(saved.json.settings.alertRules[0].keywords, ["验收", "付款"]);
  assert.deepEqual(saved.json.settings.alertRules[0].excludeSenders, ["测试发送人"]);
  assert.equal(saved.json.settings.todoRulesEnabled, true);
  assert.ok(saved.json.settings.todoActionWords.includes("请登记"));
  assert.deepEqual(saved.json.settings.todoExcludeWords, []);
  assert.equal(saved.json.settings.dingDueRemindersEnabled, true);
  assert.equal(saved.json.settings.autoBackupIntervalDays, 7);
  assert.equal(saved.json.settings.alertArchiveDays, 90);
  assert.ok(fs.existsSync(path.join(cacheDir, "settings.json")));
  console.log("PASS settings POST");

  const invalidArchiveDays = await call("/api/wechat-archive/settings", "POST", { ...baseSettings, alertArchiveDays: -1 });
  assert.equal(invalidArchiveDays.status, 400);
  const customArchiveDays = await call("/api/wechat-archive/settings", "POST", { ...baseSettings, alertArchiveDays: 30 });
  assert.equal(customArchiveDays.status, 200);
  assert.equal(customArchiveDays.json.settings.alertArchiveDays, 30);
  console.log("PASS alert retention days persisted and validated");

  const clearedDates = await call("/api/wechat-archive/settings", "POST", { ...baseSettings, since: "", until: "" });
  assert.equal(clearedDates.status, 200);
  assert.equal(clearedDates.json.settings.since, "");
  assert.equal(clearedDates.json.settings.until, "");
  console.log("PASS empty dates preserved");
  const restoredDates = await call("/api/wechat-archive/settings", "POST", baseSettings);
  assert.equal(restoredDates.status, 200);
  assert.equal(restoredDates.json.settings.since, "2026-12-20");

  const todoSaved = await call("/api/wechat-archive/settings", "POST", {
    ...baseSettings,
    todoRulesEnabled: true,
    todoActionWords: ["验收", "复核"],
    todoExcludeWords: ["已安排"],
    todoExcludeSenders: ["张三"],
    todoExcludeTargets: ["测试群"],
  });
  assert.equal(todoSaved.status, 200);
  assert.deepEqual(todoSaved.json.settings.todoActionWords, ["验收", "复核"]);
  assert.deepEqual(todoSaved.json.settings.todoExcludeWords, ["已安排"]);
  assert.deepEqual(todoSaved.json.settings.todoExcludeSenders, ["张三"]);
  assert.deepEqual(todoSaved.json.settings.todoExcludeTargets, ["测试群"]);
  const emptyTodoWords = await call("/api/wechat-archive/settings", "POST", {
    ...baseSettings, todoRulesEnabled: true, todoActionWords: [],
  });
  assert.equal(emptyTodoWords.status, 400);
  const disabledTodo = await call("/api/wechat-archive/settings", "POST", {
    ...baseSettings, todoRulesEnabled: false, todoActionWords: [],
  });
  assert.equal(disabledTodo.status, 200);
  assert.equal(disabledTodo.json.settings.todoRulesEnabled, false);
  console.log("PASS todo rules persisted and validated");

  const hoursInterval = await call("/api/wechat-archive/settings", "POST", { ...baseSettings, monitorIntervalSeconds: 7200 });
  assert.equal(hoursInterval.status, 200);
  assert.equal(hoursInterval.json.settings.monitorIntervalSeconds, 7200);
  console.log("PASS multi-hour interval accepted");

  const badInterval = await call("/api/wechat-archive/settings", "POST", { ...baseSettings, monitorIntervalSeconds: 0 });
  assert.equal(badInterval.status, 400);
  console.log("PASS zero interval rejected");

  const restoredBase = await call("/api/wechat-archive/settings", "POST", baseSettings);
  assert.equal(restoredBase.status, 200);

  const invalid = await call("/api/wechat-archive/settings", "POST", { ...baseSettings, since: "2026-12-22", until: "2026-12-21" });
  assert.equal(invalid.status, 400);
  console.log("PASS invalid date rejected");

  const accounts = await call("/api/wechat-archive/accounts", "GET");
  assert.equal(accounts.json.ok, true);
  assert.ok(Array.isArray(accounts.json.accounts));
  console.log(`PASS accounts GET (${accounts.json.accounts.length})`);

  const catalog = await call(
    "/api/wechat-archive/catalog",
    "GET",
    undefined,
    { principal: { kind: "owner" } },
    "/api/wechat-archive/catalog?account=&type=group&limit=5",
  );
  assert.equal(catalog.json.ok, true);
  assert.ok(Array.isArray(catalog.json.items));
  console.log(`PASS catalog search (${catalog.json.total_matched} matched)`);

  const run = await call("/api/wechat-archive/run", "POST", {});
  assert.equal(run.status, 200);
  assert.equal(run.json.ok, true, JSON.stringify(run.json));
  assert.equal(run.json.results.length, 1);
  assert.equal(run.json.results[0].target, "文件传输助手");
  assert.ok(run.json.results[0].message_count >= 1);
  assert.ok(run.json.results[0].media.files_extracted >= 1);
  assert.ok(run.json.results[0].summaries.daily >= 1, "daily summary generated");
  assert.ok(run.json.results[0].summaries.weekly >= 1, "weekly summary generated");
  const fileDir = path.join(outputDir, "文件传输助手", "files");
  assert.ok(fs.readdirSync(fileDir).length >= 1);
  const summaryDir = path.join(outputDir, "summaries", "文件传输助手");
  assert.ok(fs.readdirSync(path.join(summaryDir, "daily")).some((name) => name.endsWith(".md")));
  assert.ok(fs.readdirSync(path.join(summaryDir, "weekly")).some((name) => name.endsWith(".md")));
  console.log("PASS manual run with media extraction");

  const search = await call(
    "/api/wechat-archive/search",
    "GET",
    undefined,
    { principal: { kind: "owner" } },
    "/api/wechat-archive/search?query=%E6%96%87%E4%BB%B6%E4%BC%A0%E8%BE%93%E5%8A%A9%E6%89%8B&limit=10",
  );
  assert.equal(search.status, 200);
  assert.equal(search.json.ok, true, JSON.stringify(search.json));
  assert.ok(search.json.total >= 1, "search finds the collected message");
  assert.ok(search.json.results[0].archive_file.endsWith(".md"));
  console.log("PASS full-text search after collection");

  const alerts = await call(
    "/api/wechat-archive/alerts",
    "GET",
    undefined,
    { principal: { kind: "owner" } },
    "/api/wechat-archive/alerts?limit=10",
  );
  assert.equal(alerts.status, 200);
  assert.equal(alerts.json.ok, true, JSON.stringify(alerts.json));
  const rescan = await call("/api/wechat-archive/alerts/rescan", "POST", {});
  assert.equal(rescan.status, 200);
  assert.equal(rescan.json.ok, true, JSON.stringify(rescan.json));
  const dashboard = await call(
    "/api/wechat-archive/dashboard",
    "GET",
    undefined,
    { principal: { kind: "owner" } },
    "/api/wechat-archive/dashboard?days=30",
  );
  assert.equal(dashboard.status, 200);
  assert.equal(dashboard.json.ok, true, JSON.stringify(dashboard.json));
  assert.ok(dashboard.json.summary.total_messages >= 1);
  assert.ok(Array.isArray(dashboard.json.todos));
  console.log("PASS alerts and dashboard routes");

  const seededAlertSettings = await call("/api/wechat-archive/settings", "POST", {
    ...baseSettings,
    alertKeywords: ["github"],
    alertRules: [
      { id: "archive-r1", name: "归档规则1", keywords: ["github"], excludeKeywords: [], excludeSenders: [], targets: [], enabled: true, color: "blue", level: "normal" },
      { id: "archive-r2", name: "归档规则2", keywords: ["github"], excludeKeywords: [], excludeSenders: [], targets: [], enabled: true, color: "green", level: "normal" },
      { id: "archive-r3", name: "归档规则3", keywords: ["github"], excludeKeywords: [], excludeSenders: [], targets: [], enabled: true, color: "orange", level: "normal" },
    ],
  });
  assert.equal(seededAlertSettings.status, 200);
  const seededRescan = await call("/api/wechat-archive/alerts/rescan", "POST", {});
  assert.ok(seededRescan.json.alerts >= 3, JSON.stringify(seededRescan.json));
  const seededAlerts = await call("/api/wechat-archive/alerts", "GET", undefined, { principal: { kind: "owner" } }, "/api/wechat-archive/alerts?limit=100");
  assert.ok(seededAlerts.json.total >= 3, JSON.stringify(seededAlerts.json));
  const seededTotal = seededAlerts.json.total;
  const seededFirst = seededAlerts.json.results[0];

  const archivedAlert = await call("/api/wechat-archive/alerts/archive", "POST", { ids: [seededFirst.id] });
  assert.equal(archivedAlert.json.archived, 1, JSON.stringify(archivedAlert.json));
  const archivedAlerts = await call("/api/wechat-archive/alerts", "GET", undefined, { principal: { kind: "owner" } }, "/api/wechat-archive/alerts?limit=100&archived_only=1");
  assert.equal(archivedAlerts.json.total, 1, JSON.stringify(archivedAlerts.json));
  const archivedFirst = archivedAlerts.json.results[0];
  assert.equal(archivedFirst.message_key, seededFirst.message_key);
  const restoredAlert = await call("/api/wechat-archive/alerts/restore", "POST", { ids: [archivedFirst.id] });
  assert.equal(restoredAlert.json.restored, 1, JSON.stringify(restoredAlert.json));
  const afterRestoreAlerts = await call("/api/wechat-archive/alerts", "GET", undefined, { principal: { kind: "owner" } }, "/api/wechat-archive/alerts?limit=100");
  assert.equal(afterRestoreAlerts.json.total, seededTotal, "restored alert returns to active alerts");

  const deleteTarget = afterRestoreAlerts.json.results[0];
  const deletedAlert = await call("/api/wechat-archive/alerts/delete", "POST", { ids: [deleteTarget.id] });
  assert.equal(deletedAlert.json.deleted, 1, JSON.stringify(deletedAlert.json));
  const afterDeleteAlerts = await call("/api/wechat-archive/alerts", "GET", undefined, { principal: { kind: "owner" } }, "/api/wechat-archive/alerts?limit=100");
  assert.equal(afterDeleteAlerts.json.total, seededTotal - 1);
  const deleteRescan = await call("/api/wechat-archive/alerts/rescan", "POST", {});
  assert.ok(deleteRescan.json.alerts < seededRescan.json.alerts, "permanently deleted alert is not regenerated");
  const afterDeleteRescanAlerts = await call("/api/wechat-archive/alerts", "GET", undefined, { principal: { kind: "owner" } }, "/api/wechat-archive/alerts?limit=100");

  const archiveAgainTarget = afterDeleteRescanAlerts.json.results[0];
  const archiveAgain = await call("/api/wechat-archive/alerts/archive", "POST", { ids: [archiveAgainTarget.id] });
  assert.equal(archiveAgain.json.archived, 1, JSON.stringify(archiveAgain.json));
  const archiveAgainList = await call("/api/wechat-archive/alerts", "GET", undefined, { principal: { kind: "owner" } }, "/api/wechat-archive/alerts?limit=100&archived_only=1");
  const purgeAlertId = archiveAgainList.json.results[0].id;
  const purgedAlert = await call("/api/wechat-archive/alerts/archive/delete", "POST", { ids: [purgeAlertId] });
  assert.equal(purgedAlert.json.deleted, 1, JSON.stringify(purgedAlert.json));
  const emptyAlertArchive = await call("/api/wechat-archive/alerts", "GET", undefined, { principal: { kind: "owner" } }, "/api/wechat-archive/alerts?limit=100&archived_only=1");
  assert.equal(emptyAlertArchive.json.total, 0);
  const purgeRescan = await call("/api/wechat-archive/alerts/rescan", "POST", {});
  assert.ok(purgeRescan.json.alerts < seededRescan.json.alerts, "purged archived alert is not regenerated");
  console.log("PASS alert archive, restore, delete, purge and archived list routes");

  const todoPreview = await call("/api/wechat-archive/todo-rules/preview", "POST", {
    enabled: true, actionWords: ["验收", "复核"], excludeWords: [],
    excludeSenders: [], excludeTargets: [], days: 30,
  });
  assert.equal(todoPreview.status, 200);
  assert.equal(todoPreview.json.ok, true, JSON.stringify(todoPreview.json));
  assert.ok(todoPreview.json.preview);
  assert.ok(Number.isInteger(todoPreview.json.preview.total));
  assert.ok(Array.isArray(todoPreview.json.preview.samples));
  const emptyTodoPreview = await call("/api/wechat-archive/todo-rules/preview", "POST", {
    enabled: true, actionWords: [], excludeWords: [], excludeSenders: [], excludeTargets: [], days: 30,
  });
  assert.equal(emptyTodoPreview.status, 400);
  console.log("PASS todo rules preview and validation");

  const rulesPreview = await call("/api/wechat-archive/alerts/preview", "POST", {
    rules: [
      { id: "r1", name: "验收", keywords: ["验收"], enabled: true, targets: [], color: "green", level: "important" },
      { id: "r2", name: "其他群", keywords: ["验收"], enabled: true, targets: ["不存在的群"], color: "red", level: "normal" },
    ],
  });
  assert.equal(rulesPreview.status, 200);
  assert.equal(rulesPreview.json.ok, true, JSON.stringify(rulesPreview.json));
  assert.ok(rulesPreview.json.total >= 0);
  assert.equal(rulesPreview.json.rules.find((item) => item.id === "r1").count, rulesPreview.json.total);
  assert.equal(rulesPreview.json.rules.find((item) => item.id === "r2").count, 0);
  console.log("PASS alerts preview route");

  const createdTask = await call("/api/wechat-archive/task/create", "POST", {
    title: "跟进验收资料", owner: "王五", deadline_date: "2026-12-22", priority: "high", note: "集成测试",
  });
  assert.equal(createdTask.json.ok, true, JSON.stringify(createdTask.json));
  assert.ok(createdTask.json.key.startsWith("custom:"));
  const updatedTask = await call("/api/wechat-archive/task/update", "POST", {
    key: createdTask.json.key, title: "跟进验收资料（修订）", priority: "low",
  });
  assert.equal(updatedTask.json.ok, true, JSON.stringify(updatedTask.json));
  const dashboard2 = await call("/api/wechat-archive/dashboard", "GET", undefined, { principal: { kind: "owner" } }, "/api/wechat-archive/dashboard?days=30");
  const manualTask = dashboard2.json.todos.find((item) => item.key === createdTask.json.key);
  assert.ok(manualTask, "manual task appears on dashboard");
  assert.equal(manualTask.title, "跟进验收资料（修订）");
  assert.equal(manualTask.source, "manual");
  console.log("PASS editable manual tasks");

  const secondTask = await call("/api/wechat-archive/task/create", "POST", {
    title: "分页验证待办二", owner: "赵六", priority: "normal",
  });
  assert.equal(secondTask.json.ok, true, JSON.stringify(secondTask.json));
  const firstPage = await call("/api/wechat-archive/dashboard", "GET", undefined, { principal: { kind: "owner" } }, "/api/wechat-archive/dashboard?days=30&todo_limit=1&todo_offset=0");
  assert.equal(firstPage.json.todos.length, 1, JSON.stringify(firstPage.json.todos));
  assert.ok(firstPage.json.todos_all_total >= 2);
  assert.equal(firstPage.json.todos_limit, 1);
  assert.equal(firstPage.json.todos_offset, 0);
  const secondPage = await call("/api/wechat-archive/dashboard", "GET", undefined, { principal: { kind: "owner" } }, "/api/wechat-archive/dashboard?days=30&todo_limit=1&todo_offset=1");
  assert.equal(secondPage.json.todos.length, 1, JSON.stringify(secondPage.json.todos));
  assert.notEqual(firstPage.json.todos[0].key, secondPage.json.todos[0].key);
  console.log("PASS dashboard todo pagination parameters");

  const archivedManualTask = await call("/api/wechat-archive/task/archive", "POST", { keys: [createdTask.json.key], days: 30 });
  assert.equal(archivedManualTask.json.archived, 1, JSON.stringify(archivedManualTask.json));
  const archiveQuery = await call(
    "/api/wechat-archive/task/archive", "GET", undefined, { principal: { kind: "owner" } },
    `/api/wechat-archive/task/archive?limit=100&query=${encodeURIComponent("验收")}`,
  );
  assert.ok(archiveQuery.json.total >= 1, JSON.stringify(archiveQuery.json));
  const archivedTaskRow = archiveQuery.json.results.find((item) => item.key === createdTask.json.key);
  assert.ok(archivedTaskRow, "archived manual task is searchable");
  const afterArchiveDashboard = await call("/api/wechat-archive/dashboard", "GET", undefined, { principal: { kind: "owner" } }, "/api/wechat-archive/dashboard?days=30");
  assert.ok(!afterArchiveDashboard.json.todos.some((item) => item.key === createdTask.json.key), "archived task is hidden from dashboard");
  const restoredTask = await call("/api/wechat-archive/task/restore", "POST", { ids: [archivedTaskRow.archive_id] });
  assert.equal(restoredTask.json.restored, 1, JSON.stringify(restoredTask.json));
  const afterRestoreDashboard = await call("/api/wechat-archive/dashboard", "GET", undefined, { principal: { kind: "owner" } }, "/api/wechat-archive/dashboard?days=30");
  const restoredManualTask = afterRestoreDashboard.json.todos.find((item) => item.title === "跟进验收资料（修订）");
  assert.ok(restoredManualTask, "restored manual task returns to dashboard");
  assert.equal(restoredManualTask.source, "manual");
  const archiveManualAgain = await call("/api/wechat-archive/task/archive", "POST", { keys: [restoredManualTask.key], days: 30 });
  assert.equal(archiveManualAgain.json.archived, 1, JSON.stringify(archiveManualAgain.json));
  const archiveManualAgainList = await call("/api/wechat-archive/task/archive", "GET", undefined, { principal: { kind: "owner" } }, "/api/wechat-archive/task/archive?limit=100");
  const purgeTaskRow = archiveManualAgainList.json.results.find((item) => item.key === restoredManualTask.key);
  assert.ok(purgeTaskRow, "re-archived task appears in archive list");
  const purgedTask = await call("/api/wechat-archive/task/archive/delete", "POST", { ids: [purgeTaskRow.archive_id] });
  assert.equal(purgedTask.json.deleted, 1, JSON.stringify(purgedTask.json));
  const afterPurgeDashboard = await call("/api/wechat-archive/dashboard", "GET", undefined, { principal: { kind: "owner" } }, "/api/wechat-archive/dashboard?days=30");
  assert.ok(!afterPurgeDashboard.json.todos.some((item) => item.title === "跟进验收资料（修订）"), "purged archived task stays gone");
  console.log("PASS todo archive, query, restore and purge routes");

  const report = await call("/api/wechat-archive/report", "POST", { kind: "daily", date: "2026-12-21" });
  assert.equal(report.json.ok, true, JSON.stringify(report.json));
  assert.ok(fs.existsSync(report.json.files.markdown));
  assert.ok(fs.existsSync(report.json.files.docx));
  assert.ok(fs.existsSync(report.json.files.pdf));
  const digest = await call("/api/wechat-archive/digest", "GET");
  assert.equal(digest.json.ok, true, JSON.stringify(digest.json));
  assert.ok(digest.json.markdown.includes("待办与到期提醒"));
  const pushWithoutWebhook = await call("/api/wechat-archive/push", "POST", {});
  assert.equal(pushWithoutWebhook.status, 400);
  assert.equal(pushWithoutWebhook.json.ok, false);
  assert.equal(pushWithoutWebhook.json.error.code, "no_webhook");
  console.log("PASS report export and digest");

  const bundle = await call("/api/wechat-archive/report/bundle", "POST", { kind: "daily", date: "2026-12-21" });
  assert.equal(bundle.status, 200);
  assert.equal(bundle.json.ok, true, JSON.stringify(bundle.json));
  assert.ok(fs.existsSync(bundle.json.path));
  const excel = await call("/api/wechat-archive/excel", "POST", { since: "2026-12-21", until: "2026-12-21" });
  assert.equal(excel.status, 200);
  assert.equal(excel.json.ok, true, JSON.stringify(excel.json));
  assert.ok(fs.existsSync(excel.json.path));
  const reindexed = await call("/api/wechat-archive/reindex", "POST", {});
  assert.equal(reindexed.json.ok, true, JSON.stringify(reindexed.json));
  const health = await call("/api/wechat-archive/archive-health", "GET");
  assert.equal(health.json.ok, true, JSON.stringify(health.json));
  console.log("PASS bundle, excel, reindex and health routes");

  const attachments = await call("/api/wechat-archive/attachments", "GET");
  assert.equal(attachments.json.ok, true, JSON.stringify(attachments.json));
  assert.ok(attachments.json.total >= 1, "file attachment listed");
  assert.ok(attachments.json.items.some((item) => item.kind === "file"));
  const exportedAttachments = await call("/api/wechat-archive/attachments/export", "POST", {});
  assert.equal(exportedAttachments.json.ok, true, JSON.stringify(exportedAttachments.json));
  assert.ok(fs.existsSync(exportedAttachments.json.zip_path));
  console.log("PASS attachment center and export");

  const backup = await call("/api/wechat-archive/backup", "POST", {});
  assert.equal(backup.status, 200);
  assert.equal(backup.json.ok, true, JSON.stringify(backup.json));
  assert.ok(fs.existsSync(backup.json.path));
  const restoreGuard = await call("/api/wechat-archive/restore", "POST", { backupPath: backup.json.path });
  assert.equal(restoreGuard.status, 400);
  assert.equal(restoreGuard.json.error.code, "confirm_required");
  console.log("PASS backup route and restore confirmation guard");

  const openForbidden = await call("/api/wechat-archive/open", "POST", { path: "C:\\Windows\\win.ini" });
  assert.equal(openForbidden.status, 403);
  console.log("PASS open-location path guard");

  const watchSettings = { ...baseSettings, since: "2026-12-21", until: "2026-12-21", monitorEnabled: true, monitorIntervalSeconds: 3 };
  const started = await call("/api/wechat-archive/settings", "POST", watchSettings);
  assert.equal(started.json.ok, true);
  await wait(2500);
  const runningState = await call("/api/wechat-archive/state", "GET");
  assert.equal(runningState.json.watcher.running, true, JSON.stringify(runningState.json.watcher));
  const firstPid = runningState.json.watcher.pid;
  console.log(`PASS monitor starts (pid=${firstPid})`);

  const sameSettings = await call("/api/wechat-archive/settings", "POST", watchSettings);
  assert.equal(sameSettings.json.ok, true);
  assert.equal(sameSettings.json.monitor_restarted, false);
  assert.equal(sameSettings.json.watcher.pid, firstPid);
  console.log("PASS unchanged settings keep monitor running");

  const runWhileWatching = await call("/api/wechat-archive/run", "POST", {});
  assert.equal(runWhileWatching.status, 200);
  assert.equal(runWhileWatching.json.ok, true, JSON.stringify(runWhileWatching.json));
  await wait(1500);
  const afterRunState = await call("/api/wechat-archive/state", "GET");
  assert.equal(afterRunState.json.watcher.running, true, JSON.stringify(afterRunState.json.watcher));
  console.log("PASS manual run pauses and resumes monitor");

  const stopped = await call("/api/wechat-archive/settings", "POST", { ...watchSettings, monitorEnabled: false });
  assert.equal(stopped.json.ok, true);
  assert.equal(stopped.json.watcher.running, false);
  await wait(500);
  const finalState = await call("/api/wechat-archive/state", "GET");
  assert.equal(finalState.json.watcher.running, false);
  console.log("PASS monitor stops");
} catch (error) {
  failed = true;
  console.error("FAIL", error);
} finally {
  for (const dispose of disposers.reverse()) {
    try { dispose(); } catch { /* ignore */ }
  }
  await wait(500);
  try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch { /* ignore */ }
}
process.exit(failed ? 1 : 0);
