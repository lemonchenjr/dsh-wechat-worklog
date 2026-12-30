/**
 * dsh-wechat-archive (微信工作助理): read-only personal WeChat archive plugin for DeepSeek Harness.
 *
 * Host half:
 *  - registers four model tools (doctor / find / collect / status)
 *  - owns settings.json (written by the Client settings page)
 *  - exposes owner-only HTTP endpoints under /api/wechat-archive/* for the panel
 *  - runs an optional long-lived Python monitor for near-real-time archiving
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url));
const SIDECAR = path.join(PLUGIN_DIR, "python", "wechat_archive.py");
const DEFAULT_OUTPUT_DIR = path.resolve(PLUGIN_DIR, "..", "wechat-archive");
const DEFAULT_CACHE_DIR = path.join(PLUGIN_DIR, "runtime");
const SIDECAR_TIMEOUT_MS = 280000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// Routes must be registered only after the host HTTP service is available.
// Without this dependency, startup can run before webServer exists and all
// /api/wechat-archive/* routes would be silently skipped (HTTP 404).
export const inject = ["tools", "webServer"];

function resolvePython(config) {
  const explicit = typeof config?.pythonExe === "string" ? config.pythonExe.trim() : "";
  const candidates = [];
  if (explicit) candidates.push(explicit);
  if (process.env.DSH_PYTHON) candidates.push(process.env.DSH_PYTHON);
  const dshHome = process.env.DSH_HOME || path.join(os.homedir(), ".dsh");
  candidates.push(path.join(dshHome, "dsh-runtimes", "dsh-primary-runtime", "dependencies", "python", "python.exe"));
  candidates.push(path.join(dshHome, "dsh-runtimes", "dsh-primary-runtime", "dependencies", "python", "python"));
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  return "python";
}

function normalizeTargetList(input) {
  if (!Array.isArray(input)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of input) {
    let item;
    if (typeof raw === "string") {
      const name = raw.trim();
      if (!name) continue;
      item = { username: "", name, type: "" };
    } else if (raw && typeof raw === "object") {
      const username = typeof raw.username === "string" ? raw.username.trim() : "";
      const name = typeof raw.name === "string" && raw.name.trim()
        ? raw.name.trim()
        : (typeof raw.display_name === "string" ? raw.display_name.trim() : "");
      if (!username && !name) continue;
      item = {
        username,
        name: name || username,
        type: raw.type === "group" || raw.type === "friend" ? raw.type : "",
      };
    } else {
      continue;
    }
    const key = item.username || `name:${item.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

const DEFAULT_ALERT_KEYWORDS = ["截止", "报审", "验收", "付款", "请确认", "风险"];
const DEFAULT_TODO_ACTION_WORDS = [
  "请确认", "请回复", "请登记", "请跟进", "请整改", "请处理", "请安排",
  "请提交", "请上报", "请报送", "请审核", "请审批", "请准备", "请提供",
  "请落实", "请协助", "请对接", "请参加", "请查收", "请汇总", "请统计",
  "请尽快", "请及时", "请于", "麻烦", "务必", "必须", "尽快", "催办",
  "催促", "催一下", "催下", "申请采购", "采购申请", "申请", "提交", "上报",
  "报送", "报审", "复核", "跟进", "对接", "落实", "整改", "走流程",
  "要做过来", "要做", "带上", "拍个照片", "拍照", "提供", "前完成", "之前完成",
  "截止", "马上安排", "尽快安排", "安排一下", "安排人", "安排处理",
  "尽快处理", "及时处理", "抓紧处理", "处理一下", "需要你", "需要请",
  "需要把", "需要提交", "需要提供", "需要处理", "需要准备",
];
const ALERT_COLORS = new Set(["blue", "green", "orange", "red", "purple"]);
const ALERT_LEVELS = new Set(["normal", "important", "urgent"]);

function normalizeKeywordList(input, fallback = []) {
  let parts;
  if (input === undefined || input === null) parts = fallback;
  else if (typeof input === "string") parts = input.split(/[,，;；\n]+/);
  else if (Array.isArray(input)) parts = input;
  else parts = fallback;
  const seen = new Set();
  const out = [];
  for (const raw of parts) {
    const text = typeof raw === "string" ? raw.trim() : String(raw ?? "").trim();
    if (!text) continue;
    const key = text.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(text);
  }
  return out;
}

function normalizeAlertRules(input, legacy = {}) {
  if (!Array.isArray(input)) {
    return [{
      id: "default", name: "关键词提醒",
      keywords: normalizeKeywordList(legacy.keywords, DEFAULT_ALERT_KEYWORDS),
      excludeKeywords: normalizeKeywordList(legacy.excludeKeywords, []),
      excludeSenders: normalizeKeywordList(legacy.excludeSenders, []),
      targets: [], enabled: legacy.enabled !== false, color: "blue", level: "normal",
    }];
  }
  const out = [];
  const seen = new Set();
  input.forEach((raw, index) => {
    if (!raw || typeof raw !== "object") return;
    let id = String(raw.id || `rule_${index + 1}`).trim().slice(0, 80) || `rule_${index + 1}`;
    let suffix = 2;
    while (seen.has(id)) id = `${raw.id || `rule_${index + 1}`}_${suffix++}`;
    seen.add(id);
    const keywords = normalizeKeywordList(raw.keywords, []);
    if (!keywords.length) return;
    const color = String(raw.color || "blue").trim().toLowerCase();
    const level = String(raw.level || "normal").trim().toLowerCase();
    out.push({
      id,
      name: String(raw.name || `规则${index + 1}`).trim().slice(0, 80) || `规则${index + 1}`,
      keywords,
      excludeKeywords: normalizeKeywordList(raw.excludeKeywords ?? raw.exclude_keywords, []),
      excludeSenders: normalizeKeywordList(raw.excludeSenders ?? raw.exclude_senders, []),
      targets: normalizeKeywordList(raw.targets, []),
      enabled: raw.enabled !== false,
      color: ALERT_COLORS.has(color) ? color : "blue",
      level: ALERT_LEVELS.has(level) ? level : "normal",
    });
  });
  return out;
}

function normalizeReportTemplates(input) {
  if (!Array.isArray(input)) return [];
  const out = [];
  for (const raw of input.slice(0, 50)) {
    if (!raw || typeof raw !== "object") continue;
    const name = String(raw.name || "").trim().slice(0, 80);
    if (!name) continue;
    out.push({
      id: String(raw.id || `tpl_${out.length + 1}`).trim().slice(0, 80) || `tpl_${out.length + 1}`,
      name,
      projectName: String(raw.projectName || "").trim().slice(0, 200),
      unitName: String(raw.unitName || "").trim().slice(0, 200),
      preparer: String(raw.preparer || "").trim().slice(0, 80),
    });
  }
  return out;
}

function normalizeConfig(config) {
  const src = config && typeof config === "object" ? config : {};
  const legacyAlertKeywords = normalizeKeywordList(src.alertKeywords, DEFAULT_ALERT_KEYWORDS);
  const legacyAlertExclude = normalizeKeywordList(src.alertExcludeKeywords, []);
  const legacyAlertSenders = normalizeKeywordList(src.alertExcludeSenders, []);
  return {
    outputDir: typeof src.outputDir === "string" && src.outputDir.trim() ? path.resolve(src.outputDir.trim()) : DEFAULT_OUTPUT_DIR,
    cacheDir: typeof src.cacheDir === "string" && src.cacheDir.trim() ? path.resolve(src.cacheDir.trim()) : DEFAULT_CACHE_DIR,
    targets: normalizeTargetList(src.targets),
    includeOwnMessages: src.includeOwnMessages !== false,
    includeSystemMessages: src.includeSystemMessages === true,
    extractImages: src.extractImages !== false,
    extractFiles: src.extractFiles !== false,
    ocrImages: src.ocrImages !== false,
    generateSummaries: src.generateSummaries !== false,
    alertsEnabled: src.alertsEnabled !== false,
    alertKeywords: legacyAlertKeywords,
    alertExcludeKeywords: legacyAlertExclude,
    alertExcludeSenders: legacyAlertSenders,
    alertRules: normalizeAlertRules(src.alertRules, {
      enabled: src.alertsEnabled !== false, keywords: legacyAlertKeywords,
      excludeKeywords: legacyAlertExclude, excludeSenders: legacyAlertSenders,
    }),
    alertArchiveDays: Number.isFinite(Number(src.alertArchiveDays))
      ? Math.max(0, Math.min(3650, Math.round(Number(src.alertArchiveDays))))
      : 90,
    todoRulesEnabled: src.todoRulesEnabled !== false,
    todoActionWords: normalizeKeywordList(src.todoActionWords, DEFAULT_TODO_ACTION_WORDS),
    todoExcludeWords: normalizeKeywordList(src.todoExcludeWords, []),
    todoExcludeSenders: normalizeKeywordList(src.todoExcludeSenders, []),
    todoExcludeTargets: normalizeKeywordList(src.todoExcludeTargets, []),
    wechatDataDir: typeof src.wechatDataDir === "string" ? src.wechatDataDir : "",
    account: typeof src.account === "string" ? src.account : "",
    mediaRetrySeconds: Number.isFinite(Number(src.mediaRetrySeconds)) ? Math.max(0, Math.round(Number(src.mediaRetrySeconds))) : 300,
  };
}

function todayYmd() {
  // Asia/Shanghai has no DST, so a fixed +08:00 offset is exact.
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

function normalizeSettings(raw, baseConfig, fillDates = false) {
  const src = raw && typeof raw === "object" ? raw : {};
  const sinceRaw = typeof src.since === "string" ? src.since.trim() : "";
  const untilRaw = typeof src.until === "string" ? src.until.trim() : "";
  const outputDirRaw = typeof src.outputDir === "string" ? src.outputDir.trim() : "";
  let interval = Number(src.monitorIntervalSeconds);
  if (!Number.isFinite(interval)) interval = 10;
  interval = Math.max(1, Math.min(604800, Math.round(interval)));
  const pushTimeRaw = typeof src.dingPushTime === "string" ? src.dingPushTime.trim() : "";
  const alertEnabled = src.alertsEnabled !== undefined ? src.alertsEnabled !== false : baseConfig.alertsEnabled !== false;
  const alertKeywords = src.alertKeywords !== undefined ? normalizeKeywordList(src.alertKeywords, DEFAULT_ALERT_KEYWORDS) : normalizeKeywordList(baseConfig.alertKeywords, DEFAULT_ALERT_KEYWORDS);
  const alertExcludeKeywords = src.alertExcludeKeywords !== undefined ? normalizeKeywordList(src.alertExcludeKeywords, []) : normalizeKeywordList(baseConfig.alertExcludeKeywords, []);
  const alertExcludeSenders = src.alertExcludeSenders !== undefined ? normalizeKeywordList(src.alertExcludeSenders, []) : normalizeKeywordList(baseConfig.alertExcludeSenders, []);
  const alertRules = normalizeAlertRules(src.alertRules !== undefined ? src.alertRules : undefined, {
    enabled: alertEnabled, keywords: alertKeywords, excludeKeywords: alertExcludeKeywords, excludeSenders: alertExcludeSenders,
  });
  const todoRulesEnabled = src.todoRulesEnabled !== undefined ? src.todoRulesEnabled !== false : baseConfig.todoRulesEnabled !== false;
  const todoActionWords = src.todoActionWords !== undefined
    ? normalizeKeywordList(src.todoActionWords, DEFAULT_TODO_ACTION_WORDS)
    : normalizeKeywordList(baseConfig.todoActionWords, DEFAULT_TODO_ACTION_WORDS);
  const todoExcludeWords = src.todoExcludeWords !== undefined
    ? normalizeKeywordList(src.todoExcludeWords, [])
    : normalizeKeywordList(baseConfig.todoExcludeWords, []);
  const todoExcludeSenders = src.todoExcludeSenders !== undefined
    ? normalizeKeywordList(src.todoExcludeSenders, [])
    : normalizeKeywordList(baseConfig.todoExcludeSenders, []);
  const todoExcludeTargets = src.todoExcludeTargets !== undefined
    ? normalizeKeywordList(src.todoExcludeTargets, [])
    : normalizeKeywordList(baseConfig.todoExcludeTargets, []);
  const archiveDaysRaw = Number(src.alertArchiveDays);
  const baseArchiveDaysRaw = Number(baseConfig.alertArchiveDays);
  const alertArchiveDays = Number.isFinite(archiveDaysRaw)
    ? Math.max(0, Math.min(3650, Math.round(archiveDaysRaw)))
    : (Number.isFinite(baseArchiveDaysRaw) ? Math.max(0, Math.min(3650, Math.round(baseArchiveDaysRaw))) : 90);
  const backupInterval = Number(src.autoBackupIntervalDays);
  const backupKeep = Number(src.autoBackupKeep);
  return {
    account: typeof src.account === "string" ? src.account : "",
    targets: src.targets !== undefined ? normalizeTargetList(src.targets) : normalizeTargetList(baseConfig.targets),
    since: DATE_RE.test(sinceRaw) ? sinceRaw : (fillDates ? todayYmd() : ""),
    until: DATE_RE.test(untilRaw) ? untilRaw : (fillDates ? todayYmd() : ""),
    mode: src.mode === "range" ? "range" : "daily",
    outputDir: outputDirRaw ? path.resolve(outputDirRaw) : baseConfig.outputDir,
    extractImages: src.extractImages !== false,
    extractFiles: src.extractFiles !== false,
    ocrImages: src.ocrImages !== false,
    generateSummaries: src.generateSummaries !== false,
    alertsEnabled: alertEnabled,
    alertKeywords,
    alertExcludeKeywords,
    alertExcludeSenders,
    alertRules,
    alertArchiveDays,
    todoRulesEnabled,
    todoActionWords,
    todoExcludeWords,
    todoExcludeSenders,
    todoExcludeTargets,
    includeOwnMessages: src.includeOwnMessages !== false,
    includeSystemMessages: src.includeSystemMessages === true,
    monitorEnabled: src.monitorEnabled === true,
    monitorIntervalSeconds: interval,
    dingPushEnabled: src.dingPushEnabled === true,
    dingPushTime: /^([01]\d|2[0-3]):[0-5]\d$/.test(pushTimeRaw) ? pushTimeRaw : "08:30",
    dingPushWebhook: typeof src.dingPushWebhook === "string" ? src.dingPushWebhook.trim() : "",
    dingPushSecret: typeof src.dingPushSecret === "string" ? src.dingPushSecret.trim() : "",
    dingDueRemindersEnabled: src.dingDueRemindersEnabled !== false,
    aiProvider: typeof src.aiProvider === "string" ? src.aiProvider.trim() : "",
    aiModel: typeof src.aiModel === "string" ? src.aiModel.trim() : "",
    reportProjectName: typeof src.reportProjectName === "string" ? src.reportProjectName.trim().slice(0, 200) : "",
    reportUnitName: typeof src.reportUnitName === "string" ? src.reportUnitName.trim().slice(0, 200) : "",
    reportPreparer: typeof src.reportPreparer === "string" ? src.reportPreparer.trim().slice(0, 80) : "",
    reportTemplates: normalizeReportTemplates(src.reportTemplates),
    autoBackupEnabled: src.autoBackupEnabled === true,
    autoBackupDir: typeof src.autoBackupDir === "string" ? src.autoBackupDir.trim() : "",
    autoBackupIntervalDays: Number.isFinite(backupInterval) ? Math.max(1, Math.min(365, Math.round(backupInterval))) : 7,
    autoBackupKeep: Number.isFinite(backupKeep) ? Math.max(1, Math.min(100, Math.round(backupKeep))) : 10,
  };
}

function effectiveConfig(baseConfig, settings) {
  return {
    outputDir: settings.outputDir,
    cacheDir: baseConfig.cacheDir,
    targets: settings.targets,
    includeOwnMessages: settings.includeOwnMessages,
    includeSystemMessages: settings.includeSystemMessages,
    extractImages: settings.extractImages,
    extractFiles: settings.extractFiles,
    ocrImages: settings.ocrImages,
    generateSummaries: settings.generateSummaries,
    alertsEnabled: settings.alertsEnabled,
    alertKeywords: settings.alertKeywords,
    alertExcludeKeywords: settings.alertExcludeKeywords,
    alertExcludeSenders: settings.alertExcludeSenders,
    alertRules: settings.alertRules,
    alertArchiveDays: settings.alertArchiveDays,
    todoRulesEnabled: settings.todoRulesEnabled,
    todoActionWords: settings.todoActionWords,
    todoExcludeWords: settings.todoExcludeWords,
    todoExcludeSenders: settings.todoExcludeSenders,
    todoExcludeTargets: settings.todoExcludeTargets,
    reportProjectName: settings.reportProjectName,
    reportUnitName: settings.reportUnitName,
    reportPreparer: settings.reportPreparer,
    autoBackupDir: settings.autoBackupDir,
    autoBackupKeep: settings.autoBackupKeep,
    wechatDataDir: baseConfig.wechatDataDir,
    account: settings.account,
    mediaRetrySeconds: baseConfig.mediaRetrySeconds,
  };
}

function readJsonFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function writeTextAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, text, "utf8");
  fs.renameSync(tmp, file);
}

function writeSettingsFile(file, settings) {
  writeTextAtomic(file, `${JSON.stringify(settings, null, 2)}\n`);
}

function loadSettings(file, baseConfig) {
  if (fs.existsSync(file)) {
    const raw = readJsonFile(file);
    if (raw && typeof raw === "object") return normalizeSettings(raw, baseConfig, false);
  }
  return normalizeSettings({}, baseConfig, true);
}

function tailText(file, maxBytes = 4000) {
  try {
    const stat = fs.statSync(file);
    const start = Math.max(0, stat.size - maxBytes);
    const fd = fs.openSync(file, "r");
    try {
      const bytes = Buffer.alloc(stat.size - start);
      fs.readSync(fd, bytes, 0, bytes.length, start);
      return bytes.toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return "";
  }
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

function validateSettingsPayload(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("设置必须是 JSON 对象");
  for (const key of ["since", "until"]) {
    if (raw[key] !== undefined && raw[key] !== null) {
      if (typeof raw[key] !== "string" || (raw[key].trim() !== "" && !DATE_RE.test(raw[key].trim()))) {
        throw new Error("日期格式必须是 YYYY-MM-DD 或留空");
      }
    }
  }
  const since = typeof raw.since === "string" ? raw.since.trim() : "";
  const until = typeof raw.until === "string" ? raw.until.trim() : "";
  if (since && until && since > until) throw new Error("起始日期不能晚于结束日期");
  if (raw.targets !== undefined && !Array.isArray(raw.targets)) throw new Error("targets 必须是数组");
  if (Array.isArray(raw.targets) && raw.targets.length > 500) throw new Error("一次最多选择 500 个目标");
  if (raw.outputDir !== undefined && (typeof raw.outputDir !== "string" || raw.outputDir.trim() === "")) {
    throw new Error("归档目录不能为空");
  }
  if (raw.mode !== undefined && raw.mode !== "daily" && raw.mode !== "range") throw new Error("mode 只能是 daily 或 range");
  if (raw.monitorIntervalSeconds !== undefined) {
    const value = Number(raw.monitorIntervalSeconds);
    if (!Number.isFinite(value) || !Number.isInteger(value) || value < 1 || value > 604800) {
      throw new Error("采集间隔必须是 1 到 604800 秒之间的整数（1 秒到 7 天）");
    }
  }
  if (raw.alertsEnabled !== undefined && typeof raw.alertsEnabled !== "boolean") throw new Error("alertsEnabled 必须是布尔值");
  if (raw.alertArchiveDays !== undefined) {
    const value = Number(raw.alertArchiveDays);
    if (!Number.isFinite(value) || !Number.isInteger(value) || value < 0 || value > 3650) {
      throw new Error("提醒自动归档天数必须是 0 到 3650 之间的整数（0=不自动归档）");
    }
  }
  if (raw.dingPushEnabled !== undefined && typeof raw.dingPushEnabled !== "boolean") throw new Error("dingPushEnabled 必须是布尔值");
  if (raw.dingPushTime !== undefined && (typeof raw.dingPushTime !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(raw.dingPushTime.trim()))) {
    throw new Error("定时推送时间格式必须是 HH:MM（例如 08:30）");
  }
  for (const key of ["dingPushWebhook", "dingPushSecret"]) {
    if (raw[key] !== undefined && typeof raw[key] !== "string") throw new Error(`${key} 必须是字符串`);
  }
  if (typeof raw.dingPushWebhook === "string" && raw.dingPushWebhook.trim()) {
    let parsed = null;
    try { parsed = new URL(raw.dingPushWebhook.trim()); } catch { parsed = null; }
    if (!parsed || parsed.protocol !== "https:" || parsed.hostname !== "oapi.dingtalk.com" || parsed.pathname !== "/robot/send") {
      throw new Error("钉钉 Webhook 必须是 https://oapi.dingtalk.com/robot/send?access_token=...");
    }
  }
  for (const key of ["alertKeywords", "alertExcludeKeywords", "alertExcludeSenders"]) {
    if (raw[key] === undefined) continue;
    if (!Array.isArray(raw[key])) throw new Error(`${key} 必须是字符串数组`);
    if (raw[key].length > 100) throw new Error(`${key} 最多 100 个关键词`);
    for (const item of raw[key]) {
      if (typeof item !== "string" || !item.trim() || item.trim().length > 80) throw new Error(`${key} 中的每个关键词必须是 1–80 个字符的非空字符串`);
    }
  }
  if (raw.dingDueRemindersEnabled !== undefined && typeof raw.dingDueRemindersEnabled !== "boolean") throw new Error("dingDueRemindersEnabled 必须是布尔值");
  if (raw.alertRules !== undefined) {
    if (!Array.isArray(raw.alertRules)) throw new Error("alertRules 必须是数组");
    if (raw.alertRules.length > 50) throw new Error("提醒规则最多 50 条");
    for (const rule of raw.alertRules) {
      if (!rule || typeof rule !== "object" || Array.isArray(rule)) throw new Error("每条提醒规则必须是对象");
      if (!Array.isArray(rule.keywords) || rule.keywords.length === 0) throw new Error("每条提醒规则至少需要一个关键词");
      if (rule.keywords.length > 100) throw new Error("每条提醒规则最多 100 个关键词");
      for (const word of rule.keywords) {
        if (typeof word !== "string" || !word.trim() || word.trim().length > 80) throw new Error("提醒关键词必须是 1–80 个字符的非空字符串");
      }
      for (const key of ["excludeKeywords", "excludeSenders", "targets"]) {
        if (rule[key] !== undefined && !Array.isArray(rule[key])) throw new Error(`提醒规则 ${key} 必须是字符串数组`);
      }
    }
  }
  if (raw.todoRulesEnabled !== undefined && typeof raw.todoRulesEnabled !== "boolean") throw new Error("todoRulesEnabled 必须是布尔值");
  for (const key of ["todoActionWords", "todoExcludeWords", "todoExcludeSenders", "todoExcludeTargets"]) {
    if (raw[key] === undefined) continue;
    if (!Array.isArray(raw[key])) throw new Error(`${key} 必须是字符串数组`);
    if (raw[key].length > 200) throw new Error(`${key} 最多 200 项`);
    for (const item of raw[key]) {
      if (typeof item !== "string" || !item.trim() || item.trim().length > 80) throw new Error(`${key} 中的每一项必须是 1–80 个字符的非空字符串`);
    }
  }
  if (raw.todoRulesEnabled !== false && raw.todoActionWords !== undefined && raw.todoActionWords.length === 0) {
    throw new Error("启用待办规则时至少需要一个行动词");
  }
  if (raw.reportTemplates !== undefined && !Array.isArray(raw.reportTemplates)) throw new Error("reportTemplates 必须是数组");
  if (Array.isArray(raw.reportTemplates) && raw.reportTemplates.length > 50) throw new Error("报告模板最多 50 个");
  for (const key of ["aiProvider", "aiModel", "reportProjectName", "reportUnitName", "reportPreparer", "autoBackupDir"]) {
    if (raw[key] !== undefined && typeof raw[key] !== "string") throw new Error(`${key} 必须是字符串`);
  }
  if (raw.autoBackupEnabled !== undefined && typeof raw.autoBackupEnabled !== "boolean") throw new Error("autoBackupEnabled 必须是布尔值");
  for (const [key, min, max] of [["autoBackupIntervalDays", 1, 365], ["autoBackupKeep", 1, 100]]) {
    if (raw[key] !== undefined) {
      const value = Number(raw[key]);
      if (!Number.isFinite(value) || !Number.isInteger(value) || value < min || value > max) throw new Error(`${key} 必须是 ${min} 到 ${max} 之间的整数`);
    }
  }
}

function runSidecar(pythonExe, command, args, config, signal, timeoutMs = SIDECAR_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify({ command, args: args || {}, config });
    let child;
    try {
      child = spawn(pythonExe, ["-X", "utf8", SIDECAR], {
        cwd: PLUGIN_DIR,
        env: {
          ...process.env,
          PYTHONIOENCODING: "utf-8",
          PYTHONUTF8: "1",
        },
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (error) {
      reject(new Error(`无法启动 Python 侧车：${error?.message || error}`));
      return;
    }
    const stdout = [];
    const stderr = [];
    let settled = false;
    let timedOut = false;
    let timer;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        if (signal) signal.removeEventListener("abort", onAbort);
      } catch {
        // Ignore signal cleanup failures.
      }
      fn(value);
    };
    const onAbort = () => {
      try {
        child.kill();
      } catch {
        // Ignore kill failures.
      }
      finish(reject, new Error("采集被取消"));
    };
    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }
    timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill();
      } catch {
        // Ignore kill failures.
      }
    }, timeoutMs);
    child.on("error", (error) => {
      finish(reject, new Error(`无法启动 Python 侧车：${error?.message || error}`));
    });
    child.stdout.on("data", (chunk) => stdout.push(Buffer.from(chunk)));
    child.stderr.on("data", (chunk) => {
      if (stderr.reduce((n, b) => n + b.length, 0) < 200000) stderr.push(Buffer.from(chunk));
    });
    child.stdin.on("error", () => {});
    child.on("close", (code) => {
      const out = Buffer.concat(stdout).toString("utf8").trim();
      const err = Buffer.concat(stderr).toString("utf8").trim();
      if (timedOut) {
        finish(reject, new Error(`微信工作助理侧车超时（${timeoutMs}ms）`));
        return;
      }
      if (!out) {
        const tail = err.length > 600 ? err.slice(-600) : err;
        finish(reject, new Error(`微信工作助理侧车没有返回结果（exit=${code}）${tail ? `\n${tail}` : ""}`));
        return;
      }
      let parsed;
      try {
        parsed = JSON.parse(out);
      } catch {
        const tail = err.length > 600 ? err.slice(-600) : err;
        finish(reject, new Error(`微信工作助理侧车返回了无法解析的输出（exit=${code}）：${out.slice(0, 300)}${tail ? `\n${tail}` : ""}`));
        return;
      }
      finish(resolve, parsed);
    });
    try {
      child.stdin.end(payload, "utf8");
    } catch (error) {
      finish(reject, new Error(`写入侧车请求失败：${error?.message || error}`));
    }
  });
}

function errorText(value) {
  const err = value?.error;
  if (err && typeof err === "object") return `${err.code || "error"}: ${err.message || "未知错误"}`;
  return "未知错误";
}

function mediaSummaryText(media) {
  if (!media || typeof media !== "object") return "";
  const parts = [];
  const imgNew = Number(media.images_extracted || 0);
  const imgCached = Number(media.images_cached || 0);
  const imgMiss = Number(media.images_unavailable || 0);
  const imgOcr = Number(media.images_ocr || 0);
  const imgConv = Number(media.images_wxgf_converted || 0);
  if (imgNew || imgCached || imgMiss || imgOcr || imgConv) {
    let line = `图片：新增 ${imgNew} / 复用 ${imgCached} / 未取到 ${imgMiss}`;
    if (imgOcr) line += ` / OCR ${imgOcr}`;
    if (imgConv) line += ` / wxgf转JPG ${imgConv}`;
    parts.push(line);
  }
  const fileNew = Number(media.files_extracted || 0);
  const fileCached = Number(media.files_cached || 0);
  const fileMiss = Number(media.files_unavailable || 0);
  if (fileNew || fileCached || fileMiss) parts.push(`文件：新增 ${fileNew} / 复用 ${fileCached} / 未取到 ${fileMiss}`);
  if (Array.isArray(media.errors) && media.errors.length) parts.push(`附件异常 ${media.errors.length} 条`);
  return parts.join("；");
}

function renderDoctor(value) {
  if (value?.ok === false && value?.error) return `微信工作助理体检失败 — ${errorText(value)}`;
  const lines = [];
  lines.push(`微信工作助理体检：${value.ok ? "通过" : "未通过"}`);
  lines.push(`微信：${value.wechat_running ? "运行中" : "未运行"}${value.wechat_version ? `（${value.wechat_version}）` : ""}`);
  lines.push(`采集库：wechatauto-replica ${value.package_version} / Python ${value.python_version}（${value.python_bits} 位）`);
  if (typeof value.db_files === "number") lines.push(`数据库：${value.decryptable_dbs ?? "?"}/${value.db_files} 可解密`);
  if (value.output_dir) lines.push(`归档目录：${value.output_dir}`);
  if (Array.isArray(value.warnings) && value.warnings.length) lines.push(`警告：${value.warnings.join("；")}`);
  if (Array.isArray(value.issues) && value.issues.length) lines.push(`问题：${value.issues.join("；")}`);
  return lines.join("\n");
}

function renderFind(value) {
  if (value?.ok === false) return `查找目标失败 — ${errorText(value)}`;
  const rows = Array.isArray(value.candidates) ? value.candidates : [];
  if (rows.length === 0) return `没有找到包含「${value.query}」的目标。`;
  const lines = [`「${value.query}」匹配 ${value.total_matched} 个，显示前 ${rows.length} 个：`];
  for (const row of rows) {
    const id = row.username ? row.username : row.username_masked;
    lines.push(`- ${row.display_name} · ${row.type === "group" ? "群" : "好友"} · ${id}`);
  }
  return lines.join("\n");
}

function renderCollect(value) {
  if (value?.ok === false) {
    const partial = Array.isArray(value.partial) && value.partial.length ? "\n已完成的目标：" + value.partial.map((r) => r.target).join("、") : "";
    return `采集失败 — ${errorText(value)}${partial}`;
  }
  const lines = [`采集完成：共 ${value.total_messages} 条消息，写入/更新 ${value.total_files_written} 个文件（模式：${value.mode}）`];
  for (const result of value.results || []) {
    const typeLabel = result.type === "group" ? "群" : "好友";
    lines.push(`- ${result.target}（${typeLabel}）${result.since} ~ ${result.until}：${result.message_count} 条`);
    const files = Array.isArray(result.files) ? result.files : [];
    const shown = files.slice(0, 20);
    for (const f of shown) lines.push(`  · ${f.date}.md [${f.status}]：${f.file}`);
    if (files.length > shown.length) lines.push(`  · 其余 ${files.length - shown.length} 个日文件略`);
    if (result.range_file) lines.push(`  · 区间导出 [${result.range_status || "created"}]：${result.range_file}`);
    const mediaLine = mediaSummaryText(result.media);
    if (mediaLine) lines.push(`  · ${mediaLine}`);
    if (result.summaries && (result.summaries.daily || result.summaries.weekly)) {
      lines.push(`  · 工作摘要：日报 ${result.summaries.daily || 0} 份 / 周报 ${result.summaries.weekly || 0} 份（${result.summaries.directory || ""}）`);
    }
    if (result.alerts && result.alerts.enabled) {
      lines.push(`  · 关键词提醒：新增 ${result.alerts.new || 0} 条`);
    }
    if (Array.isArray(result.warnings) && result.warnings.length) lines.push(`  · 警告：${result.warnings.join("；")}`);
  }
  return lines.join("\n");
}

function renderStatus(value) {
  if (value?.ok === false) return `读取归档状态失败 — ${errorText(value)}`;
  const rows = Array.isArray(value.targets) ? value.targets : [];
  if (!rows.length) return `还没有归档记录。归档目录：${value.output_dir}`;
  const lines = [`已归档 ${rows.length} 个目标（${value.output_dir}）`];
  for (const row of rows) {
    const typeLabel = row.type === "group" ? "群" : "好友";
    lines.push(`- ${row.target}（${typeLabel}）：${row.archived_days} 天 / ${row.message_count} 条；最后同步到 ${row.last_until || "—"}；最近运行 ${row.last_run || "—"}`);
    const media = row.media;
    if (media && (media.images_extracted || media.files_extracted)) {
      lines.push(`  · 图片 ${media.images_extracted || 0} 个 / 文件 ${media.files_extracted || 0} 个已提取`);
    }
  }
  return lines.join("\n");
}

function renderSearch(value) {
  if (value?.ok === false) return `搜索失败 — ${errorText(value)}`;
  const rows = Array.isArray(value.results) ? value.results : [];
  if (!rows.length) return `没有找到包含「${value.query}」的归档消息。`;
  const lines = [`搜索「${value.query}」：匹配 ${value.total ?? rows.length} 条，显示 ${rows.length} 条（${value.used_fts ? "FTS 索引" : "LIKE 兜底"}）`];
  for (const row of rows) {
    const kind = row.chat_type === "group" ? "群" : "好友";
    const markers = [row.has_ocr ? "含OCR" : "", row.type ? row.type : ""].filter(Boolean).join("·");
    lines.push(`- ${row.date || ""} ${row.time || ""} ${row.sender || "未知"}（${kind} ${row.chat || ""}${markers ? `，${markers}` : ""}）：${row.snippet || ""}`);
    if (row.archive_file) lines.push(`  · 原文：${row.archive_file}`);
    if (row.media_file) lines.push(`  · 附件：${row.media_file}`);
  }
  if (value.total > rows.length) lines.push(`（还有 ${value.total - rows.length} 条未显示，可增大 limit 或使用 offset 继续查看）`);
  return lines.join("\n");
}

function renderSummarize(value) {
  if (value?.ok === false) return `生成摘要失败 — ${errorText(value)}`;
  const rows = Array.isArray(value.results) ? value.results : [];
  const lines = [`摘要目录：${value.summaries_root || ""}`];
  for (const row of rows) {
    lines.push(`- ${row.target}（${row.type === "group" ? "群" : "好友"}）${row.since || ""} ~ ${row.until || ""}：日报 ${row.daily || 0} 份 / 周报 ${row.weekly || 0} 份${row.directory ? ` → ${row.directory}` : ""}`);
  }
  return lines.join("\n");
}

const OUTPUT_SCHEMA = { type: "object", additionalProperties: true };

function registerTools(ctx, pythonExe, getConfig, hooks = {}) {
  const run = (command, args, signal) => runSidecar(pythonExe, command, args, getConfig(), signal);

  ctx.tools.register({
    name: "wechat_archive_doctor",
    description: "检查本机个人微信工作助理环境（微信是否运行、数据库是否可解密、依赖版本、归档目录）。只做只读诊断，不返回消息内容或密钥。",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    output: { schema: OUTPUT_SCHEMA, render: (_args, value) => [{ type: "text", text: renderDoctor(value) }] },
    timeoutMs: 180000,
    async execute(_args, exec) {
      return run("doctor", {}, exec?.signal);
    },
  });

  ctx.tools.register({
    name: "wechat_archive_find_targets",
    description: "按名称关键词查找个人微信中的群或好友，返回显示名、类型和掩码后的稳定 ID，用于确认精确的采集目标。不会返回聊天内容。",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "群名、好友备注/昵称或 username 的子串" },
        type: { type: "string", enum: ["all", "group", "friend"], description: "限定群、好友或全部，默认 all" },
        limit: { type: "integer", description: "最多返回多少条，默认 20，范围 1-50" },
        revealUsername: { type: "boolean", description: "为 true 时返回完整 username（仅在需要区分同名目标时使用）" },
      },
      required: ["query"],
      additionalProperties: false,
    },
    output: { schema: OUTPUT_SCHEMA, render: (_args, value) => [{ type: "text", text: renderFind(value) }] },
    timeoutMs: 120000,
    async execute(args, exec) {
      return run("find", args, exec?.signal);
    },
  });

  ctx.tools.register({
    name: "wechat_archive_collect",
    description: "只读采集个人微信指定群/好友在日期范围内的消息，按天写入 Markdown 原始归档，并按设置提取图片和文件（只取本机微信已有缓存的附件）。必须显式指定 targets 或使用设置面板保存的目标；since/until 为闭区间（Asia/Shanghai 本地日期，YYYY-MM-DD）。since 省略时按上次水位增量；首次使用某目标必须显式传 since。mode=daily 只写按天文件，mode=range 额外合并导出一个区间 Markdown。工具返回值不包含消息正文。",
    parameters: {
      type: "object",
      properties: {
        targets: {
          type: "array",
          items: { type: "string" },
          description: "目标列表：显示名（精确匹配）或 username；省略时使用设置面板保存的 targets",
        },
        since: { type: "string", description: "起始日期 YYYY-MM-DD（含当天）；省略则从各目标上次同步日期继续" },
        until: { type: "string", description: "结束日期 YYYY-MM-DD（含当天）；省略为今天" },
        mode: { type: "string", enum: ["daily", "range"], description: "daily=按天文件（默认）；range=同时生成区间合并导出" },
      },
      additionalProperties: false,
    },
    output: { schema: OUTPUT_SCHEMA, render: (_args, value) => [{ type: "text", text: renderCollect(value) }] },
    timeoutMs: 300000,
    async execute(args, exec) {
      const resume = hooks?.pauseWatch ? await hooks.pauseWatch("tool collect") : null;
      try {
        return await run("collect", args, exec?.signal);
      } finally {
        if (resume) resume();
      }
    },
  });

  ctx.tools.register({
    name: "wechat_archive_status",
    description: "查看微信工作助理状态：已绑定的目标、最后同步日期、归档天数、消息条数、已提取的图片/文件数和最近运行时间。不读取聊天正文。",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    output: { schema: OUTPUT_SCHEMA, render: (_args, value) => [{ type: "text", text: renderStatus(value) }] },
    timeoutMs: 60000,
    async execute(_args, exec) {
      return run("status", {}, exec?.signal);
    },
  });

  ctx.tools.register({
    name: "wechat_archive_search",
    description: "搜索本地已归档的微信工作助理记录（包含消息正文与图片 OCR 文本），返回匹配片段、发送人、日期以及对应原文/附件路径。支持按目标、发送人、起止日期过滤；只查询本机归档索引，不访问网络。",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "搜索关键词，支持多个词（用空格分隔）" },
        targets: { type: "array", items: { type: "string" }, description: "可选：限制在指定群/好友名称或 username 中搜索" },
        sender: { type: "string", description: "可选：只匹配发送人名中包含该文本的消息" },
        since: { type: "string", description: "可选：起始日期 YYYY-MM-DD（含当天）" },
        until: { type: "string", description: "可选：结束日期 YYYY-MM-DD（含当天）" },
        limit: { type: "integer", description: "返回条数，默认 20，范围 1-100" },
      },
      required: ["query"],
      additionalProperties: false,
    },
    output: { schema: OUTPUT_SCHEMA, render: (_args, value) => [{ type: "text", text: renderSearch(value) }] },
    timeoutMs: 60000,
    async execute(args, exec) {
      return run("search", args, exec?.signal);
    },
  });

  ctx.tools.register({
    name: "wechat_archive_summarize",
    description: "根据已归档的消息和图片 OCR 文本生成/刷新规则式工作摘要（日报与周报），归类待办跟进、风险问题、进展结果。摘要单独保存在 summaries/<目标>/daily 与 weekly 下，不修改原始 Markdown。",
    parameters: {
      type: "object",
      properties: {
        targets: { type: "array", items: { type: "string" }, description: "可选：目标名称或 username；省略则使用设置面板保存的目标或所有已归档目标" },
        since: { type: "string", description: "可选：起始日期 YYYY-MM-DD（含当天）" },
        until: { type: "string", description: "可选：结束日期 YYYY-MM-DD（含当天），默认今天" },
      },
      additionalProperties: false,
    },
    output: { schema: OUTPUT_SCHEMA, render: (_args, value) => [{ type: "text", text: renderSummarize(value) }] },
    timeoutMs: 120000,
    async execute(args, exec) {
      return run("summarize", args, exec?.signal);
    },
  });
}

function sendJson(res, status, value) {
  const body = JSON.stringify(value);
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("cache-control", "no-store");
  res.setHeader("content-length", String(Buffer.byteLength(body)));
  res.end(body);
}

function readJsonBody(req, limit = 512 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error("request body too large"));
        req.destroy();
        return;
      }
      chunks.push(Buffer.from(chunk));
    });
    req.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8").trim();
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(new Error("invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function setRoute(webServer, ctx, { path: routePath, methods, handler, label }) {
  ctx.effect(() => webServer.register({
    kind: "exact",
    auth: "required",
    path: routePath,
    handler: async (req, res, peer) => {
      if (peer?.principal?.kind !== "owner") {
        sendJson(res, 403, { ok: false, error: { code: "forbidden", message: "owner access required" } });
        return;
      }
      const method = String(req.method || "GET").toUpperCase();
      if (!methods.includes(method)) {
        res.setHeader("allow", methods.join(", "));
        sendJson(res, 405, { ok: false, error: { code: "method_not_allowed", message: `allowed: ${methods.join(", ")}` } });
        return;
      }
      try {
        await handler(req, res, peer);
      } catch (error) {
        sendJson(res, 500, { ok: false, error: { code: "internal_error", message: String(error?.message || error).slice(0, 300) } });
      }
    },
  }), `wechat-archive: ${label}`);
}

export function apply(ctx, config) {
  const baseConfig = normalizeConfig(config);
  const pythonExe = resolvePython(config);
  const settingsFile = path.join(baseConfig.cacheDir, "settings.json");
  const watcherStatusFile = path.join(baseConfig.cacheDir, "watcher-status.json");
  const watcherLogFile = path.join(baseConfig.cacheDir, "watcher.log");
  const pushStatusFile = path.join(baseConfig.cacheDir, "push-status.json");
  const backupStatusFile = path.join(baseConfig.cacheDir, "backup-status.json");
  let settings = loadSettings(settingsFile, baseConfig);
  let watchChild = null;
  let watchManagerError = null;
  let pushTimer = null;
  let pushInFlight = false;
  let backupTimer = null;
  let backupInitialTimer = null;
  let backupInFlight = false;

  const getEffective = () => effectiveConfig(baseConfig, settings);

  const appendWatchLog = (line) => {
    try {
      fs.mkdirSync(baseConfig.cacheDir, { recursive: true });
      fs.appendFileSync(watcherLogFile, `${new Date().toISOString()} ${line}\n`, "utf8");
    } catch {
      // Logging must never break the plugin.
    }
  };

  const getWatcherStatus = () => {
    const file = readJsonFile(watcherStatusFile) || {};
    const childRunning = Boolean(watchChild && watchChild.exitCode === null);
    const filePid = Number(file.pid);
    const fileRunning = file.running === true && isPidAlive(filePid);
    // A just-spawned monitor has not written its status file yet; do not show the
    // previous process's interval/cycle/error as if it belonged to this one.
    const stats = childRunning && Number(file.pid) !== watchChild.pid ? {} : file;
    return {
      running: childRunning || fileRunning,
      pid: childRunning ? watchChild.pid : (Number.isInteger(filePid) ? filePid : null),
      interval_seconds: childRunning ? settings.monitorIntervalSeconds : (stats.interval_seconds ?? settings.monitorIntervalSeconds),
      started_at: stats.started_at ?? null,
      stopped_at: stats.stopped_at ?? null,
      cycle_count: stats.cycle_count ?? 0,
      last_cycle_at: stats.last_cycle_at ?? null,
      next_cycle_at: stats.next_cycle_at ?? null,
      last_cycle_ok: stats.last_cycle_ok ?? null,
      last_error: watchManagerError || stats.last_error || null,
      last_message_count: stats.last_message_count ?? 0,
      last_files_written: stats.last_files_written ?? 0,
      last_media: stats.last_media ?? {},
      last_results: Array.isArray(stats.last_results) ? stats.last_results : [],
      log_tail: tailText(watcherLogFile, 3000),
    };
  };

  const stopWatch = (reason) => {
    const child = watchChild;
    watchChild = null;
    if (child) {
      try {
        child.kill();
      } catch {
        // Already gone.
      }
      appendWatchLog(`[host] watcher stopped (${reason})`);
    }
    try {
      const file = readJsonFile(watcherStatusFile);
      if (file && typeof file === "object" && file.running) {
        file.running = false;
        file.stopped_at = new Date().toISOString();
        file.stopped_reason = reason;
        writeTextAtomic(watcherStatusFile, `${JSON.stringify(file, null, 2)}\n`);
      }
    } catch {
      // Best effort only.
    }
    return child;
  };

  const spawnWatch = () => {
    watchManagerError = null;
    if (!settings.monitorEnabled) return;
    if (!settings.targets.length) {
      watchManagerError = "请选择至少一个微信群或微信好友后再开启监控";
      return;
    }
    try {
      fs.mkdirSync(baseConfig.cacheDir, { recursive: true });
      const payload = JSON.stringify({
        command: "monitor",
        args: {
          intervalSeconds: settings.monitorIntervalSeconds,
          parentPid: process.pid,
          initialSince: settings.since || "",
        },
        config: getEffective(),
      });
      const child = spawn(pythonExe, ["-X", "utf8", SIDECAR], {
        cwd: PLUGIN_DIR,
        env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1" },
        windowsHide: true,
        stdio: ["pipe", "ignore", "pipe"],
      });
      watchChild = child;
      child.stderr.on("data", () => {});
      child.on("error", (error) => {
        if (watchChild === child) watchChild = null;
        watchManagerError = `监控进程启动失败：${error?.message || error}`;
        appendWatchLog(`[host] spawn error: ${error?.message || error}`);
      });
      child.on("exit", (code, signal) => {
        if (watchChild === child) watchChild = null;
        appendWatchLog(`[host] watcher exited code=${code} signal=${signal}`);
      });
      child.stdin.on("error", () => {});
      child.stdin.end(payload, "utf8");
      appendWatchLog(`[host] watcher started pid=${child.pid} interval=${settings.monitorIntervalSeconds}s`);
    } catch (error) {
      watchChild = null;
      watchManagerError = `监控进程启动失败：${error?.message || error}`;
      appendWatchLog(`[host] spawn failed: ${error?.message || error}`);
    }
  };

  const restartWatch = async (reason) => {
    watchManagerError = null;
    const child = stopWatch(reason);
    await waitForChildExit(child);
    if (settings.monitorEnabled) spawnWatch();
  };

  const waitForChildExit = (child) => {
    if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
    return Promise.race([
      new Promise((resolve) => child.once("exit", resolve)),
      new Promise((resolve) => setTimeout(resolve, 5000)),
    ]);
  };

  const pauseWatch = async (reason) => {
    if (!watchChild) return null;
    const child = stopWatch(reason);
    await waitForChildExit(child);
    return () => {
      if (settings.monitorEnabled && !watchChild) spawnWatch();
    };
  };

  const monitorSnapshot = (value) => JSON.stringify({
    account: value.account,
    targets: value.targets,
    since: value.since,
    monitorEnabled: value.monitorEnabled,
    monitorIntervalSeconds: value.monitorIntervalSeconds,
    outputDir: value.outputDir,
    extractImages: value.extractImages,
    extractFiles: value.extractFiles,
    ocrImages: value.ocrImages,
    generateSummaries: value.generateSummaries,
    alertsEnabled: value.alertsEnabled,
    alertKeywords: value.alertKeywords,
    alertExcludeKeywords: value.alertExcludeKeywords,
    alertExcludeSenders: value.alertExcludeSenders,
    alertRules: value.alertRules,
    includeOwnMessages: value.includeOwnMessages,
    includeSystemMessages: value.includeSystemMessages,
  });

  const shanghaiClock = () => {
    const local = new Date(Date.now() + 8 * 3600 * 1000);
    return { ymd: local.toISOString().slice(0, 10), hm: local.toISOString().slice(11, 16) };
  };

  const getPushStatus = () => {
    const stored = readJsonFile(pushStatusFile);
    const src = stored && typeof stored === "object" ? stored : {};
    return {
      last_success_date: typeof src.last_success_date === "string" ? src.last_success_date : null,
      last_success_at: typeof src.last_success_at === "string" ? src.last_success_at : null,
      last_attempt_at: typeof src.last_attempt_at === "string" ? src.last_attempt_at : null,
      last_error: typeof src.last_error === "string" ? src.last_error : null,
      last_title: typeof src.last_title === "string" ? src.last_title : null,
      enabled: settings.dingPushEnabled === true,
      time: settings.dingPushTime,
      configured: Boolean(settings.dingPushWebhook),
    };
  };

  const sendDingDigest = async (manual = false) => {
    if (pushInFlight) return { ok: false, error: { code: "busy", message: "推送正在进行中，请稍候" } };
    pushInFlight = true;
    let result;
    try {
      if (!settings.dingPushWebhook) {
        result = { ok: false, error: { code: "no_webhook", message: "请先填写并保存钉钉机器人 Webhook 地址" } };
      } else {
        const digest = await runSidecar(pythonExe, "digest", {}, getEffective(), undefined, 60000);
        if (!digest || digest.ok === false) {
          result = digest && digest.ok === false ? digest : { ok: false, error: { code: "digest_failed", message: "生成工作简报失败" } };
        } else {
          const sent = await runSidecar(pythonExe, "ding_push", {
            webhook: settings.dingPushWebhook,
            secret: settings.dingPushSecret,
            title: digest.title,
            markdown: digest.markdown,
          }, getEffective(), undefined, 60000);
          result = sent && sent.ok === false ? sent : { ok: true, title: digest.title, date: digest.date, markdown: digest.markdown };
        }
      }
    } catch (error) {
      result = { ok: false, error: { code: "push_failed", message: String(error?.message || error).slice(0, 300) } };
    } finally {
      pushInFlight = false;
    }
    const clock = shanghaiClock();
    const now = new Date().toISOString();
    const previous = getPushStatus();
    const next = {
      last_success_date: result.ok ? clock.ymd : previous.last_success_date,
      last_success_at: result.ok ? now : previous.last_success_at,
      last_attempt_at: now,
      last_error: result.ok ? null : String(result?.error?.message || "推送失败").slice(0, 300),
      last_title: result.ok ? String(result.title || "") : previous.last_title,
    };
    try {
      writeTextAtomic(pushStatusFile, `${JSON.stringify(next, null, 2)}\n`);
    } catch {
      // Status persistence must never break a push.
    }
    appendWatchLog(`[host] ding push ${result.ok ? "ok" : "failed"}${manual ? " (manual)" : " (scheduled)"}`);
    return result;
  };

  const checkPushDue = async () => {
    if (pushInFlight || !settings.dingPushEnabled || !settings.dingPushWebhook) return;
    const clock = shanghaiClock();
    const status = getPushStatus();
    if (status.last_success_date === clock.ymd) return;
    if (clock.hm < settings.dingPushTime) return;
    if (status.last_attempt_at) {
      const elapsed = Date.now() - Date.parse(status.last_attempt_at);
      if (Number.isFinite(elapsed) && elapsed >= 0 && elapsed < 10 * 60 * 1000) return;
    }
    await sendDingDigest(false);
  };

  const checkDueTaskReminders = async () => {
    if (pushInFlight || !settings.dingPushEnabled || !settings.dingPushWebhook || settings.dingDueRemindersEnabled === false) return;
    let due;
    try {
      due = await runSidecar(pythonExe, "due_reminders", {}, getEffective(), undefined, 60000);
    } catch {
      return;
    }
    if (!due || due.ok === false || !Array.isArray(due.reminders)) return;
    const priorityLabels = { high: "高", normal: "中", low: "低" };
    for (const reminder of due.reminders) {
      if (!settings.dingPushEnabled || !settings.dingPushWebhook) break;
      const title = `待办到期提醒 · ${reminder.label}`;
      const lines = [
        `### ${title}`,
        "",
        `**${reminder.title || "待办"}**`,
        `- 负责人：${reminder.owner || "未指定"}`,
        `- 截止：${reminder.deadline_date}${reminder.deadline_time ? ` ${reminder.deadline_time}` : ""}（${reminder.label}）`,
        `- 优先级：${priorityLabels[reminder.priority] || "中"}`,
      ];
      if (reminder.note) lines.push(`- 备注：${reminder.note}`);
      if (reminder.chat) lines.push(`- 来源：${reminder.chat}`);
      lines.push("", "> 由本地微信工作助理自动提醒");
      const sent = await runSidecar(pythonExe, "ding_push", {
        webhook: settings.dingPushWebhook, secret: settings.dingPushSecret, title, markdown: lines.join("\n"),
      }, getEffective(), undefined, 60000);
      if (sent && sent.ok !== false) {
        await runSidecar(pythonExe, "reminder_mark", {
          message_key: reminder.message_key, kind: reminder.kind,
          deadline_date: reminder.deadline_date, deadline_time: reminder.deadline_time || "",
        }, getEffective(), undefined, 60000).catch(() => {});
      }
    }
  };

  const runPushChecks = async () => {
    await checkPushDue();
    await checkDueTaskReminders();
  };

  const startPushScheduler = () => {
    if (pushTimer) return;
    pushTimer = setInterval(() => { runPushChecks().catch(() => {}); }, 30000);
    setTimeout(() => { runPushChecks().catch(() => {}); }, 4000);
  };

  const getBackupStatus = () => {
    const stored = readJsonFile(backupStatusFile);
    const src = stored && typeof stored === "object" ? stored : {};
    return {
      last_backup_at: typeof src.last_backup_at === "string" ? src.last_backup_at : null,
      last_backup_path: typeof src.last_backup_path === "string" ? src.last_backup_path : null,
      last_backup_ok: src.last_backup_ok === true,
      last_error: typeof src.last_error === "string" ? src.last_error : null,
      auto_backup_enabled: settings.autoBackupEnabled === true,
      auto_backup_interval_days: settings.autoBackupIntervalDays,
      auto_backup_dir: settings.autoBackupDir || "",
    };
  };

  const runBackupNow = async (auto = false) => {
    if (backupInFlight) return { ok: false, error: { code: "busy", message: "备份正在进行中" } };
    backupInFlight = true;
    let result;
    let resume = null;
    try {
      resume = await pauseWatch("backup");
      result = await runSidecar(pythonExe, "backup", { targetDir: settings.autoBackupDir || "" }, getEffective(), undefined, 300000);
    } catch (error) {
      result = { ok: false, error: { code: "backup_failed", message: String(error?.message || error).slice(0, 300) } };
    } finally {
      try { if (resume) resume(); } catch {}
      backupInFlight = false;
    }
    const now = new Date().toISOString();
    const previous = getBackupStatus();
    const next = {
      last_backup_at: result.ok ? now : previous.last_backup_at,
      last_backup_path: result.ok ? result.path : previous.last_backup_path,
      last_backup_ok: Boolean(result.ok),
      last_error: result.ok ? null : String(result?.error?.message || "备份失败").slice(0, 300),
    };
    try { writeTextAtomic(backupStatusFile, `${JSON.stringify(next, null, 2)}\n`); } catch {}
    appendWatchLog(`[host] backup ${result.ok ? "ok" : "failed"}${auto ? " (auto)" : " (manual)"}`);
    return result;
  };

  const checkBackupDue = async () => {
    if (backupInFlight || settings.autoBackupEnabled !== true) return;
    const status = getBackupStatus();
    const intervalMs = Math.max(1, Number(settings.autoBackupIntervalDays) || 7) * 24 * 60 * 60 * 1000;
    const last = status.last_backup_at ? Date.parse(status.last_backup_at) : NaN;
    if (Number.isFinite(last) && Date.now() - last < intervalMs) return;
    await runBackupNow(true);
  };

  const startBackupScheduler = () => {
    if (backupTimer) return;
    backupTimer = setInterval(() => { checkBackupDue().catch(() => {}); }, 10 * 60 * 1000);
    backupInitialTimer = setTimeout(() => { checkBackupDue().catch(() => {}); }, 12000);
  };

  const polishReportWithAi = async (kind, date) => {
    const report = await runSidecar(pythonExe, "report", { kind, date }, getEffective(), undefined, 120000);
    if (!report || report.ok === false) return report || { ok: false, error: { code: "report_failed", message: "无法生成规则版报告" } };
    const llm = ctx.get("llm");
    if (!llm || typeof llm.stream !== "function") return { ok: false, error: { code: "llm_unavailable", message: "当前 DSH 没有可用的模型服务" } };
    let provider = String(settings.aiProvider || "").trim();
    let model = String(settings.aiModel || "").trim();
    try {
      if (!provider) {
        const providers = await llm.listProviders();
        const list = Array.isArray(providers) ? providers : [];
        if (!list.length) return { ok: false, error: { code: "llm_unavailable", message: "没有已注册的模型提供方" } };
        provider = (list.find((item) => item.id === "deepseek-account") || list[0]).id;
      }
      if (!model) {
        const models = await llm.listModels(provider);
        const list = Array.isArray(models) ? models : [];
        if (!list.length) return { ok: false, error: { code: "llm_unavailable", message: "该模型提供方没有可用模型" } };
        model = (list.find((item) => item.id === "deepseek-flash" || /flash/i.test(String(item.id || ""))) || list[0]).id;
      }
    } catch (error) {
      return { ok: false, error: { code: "llm_unavailable", message: `读取模型列表失败：${String(error?.message || error).slice(0, 180)}` } };
    }
    const system = [
      "你是严谨的中文工作周报/日报编辑。只依据用户提供的规则版报告改写，不得编造新事实、数字、负责人、截止日期或待办。",
      "必须保留原文中的每条待办及其负责人、截止日期、优先级和状态，不得删除或改写数据含义。",
      "输出 Markdown：保留标题层级、概览数字、进展、风险、待办分组、目标工作量和签字栏；语言更通顺、正式、便于直接汇报。",
      "必须实际改写句式与措辞，不要逐字复制规则版；可以合并重复表达、调整详略，但不得改变任何事实、数字或待办信息。",
      "如果原文没有某个事实，就不要新增；不确定时保留原句。",
      "正文开头加一行引用说明：> AI 润色版：数字、待办与带时间/发送人的条目来自归档原文；标题与概括性措辞为 AI 归纳，请人工核对。",
    ].join("\n");
    const prompt = `请在保持全部事实、数字、待办和日期不变的前提下，重写下面的规则版报告，使表达更正式、简洁、连贯，适合作为工作汇报；不要逐字照抄，也不要解释你的修改过程，只输出最终 Markdown。\n\n${report.markdown}`;
    let answer = "";
    try {
      const stream = llm.stream({
        provider, model, system, temperature: 0.3, maxTokens: 2400,
        messages: [{ role: "user", content: [{ type: "text", text: prompt }] }],
      });
      for await (const chunk of stream) {
        if (chunk?.type === "text-delta" && typeof chunk.text === "string") answer += chunk.text;
        if (chunk?.type === "finish" && chunk.reason?.kind === "error") {
          return { ok: false, error: { code: "llm_failed", message: String(chunk.reason.failure?.message || "模型调用失败").slice(0, 300) } };
        }
      }
    } catch (error) {
      return { ok: false, error: { code: "llm_failed", message: `AI 润色失败：${String(error?.message || error).slice(0, 300)}` } };
    }
    const markdown = answer.trim();
    if (!markdown) return { ok: false, error: { code: "llm_empty", message: "模型没有返回内容" } };
    if (!markdown.includes("AI 润色版")) {
      // Keep the provenance note even if the model omitted it.
      const firstBreak = markdown.indexOf("\n");
      const note = "> AI 润色版：数字、待办与带时间/发送人的条目来自归档原文；标题与概括性措辞为 AI 归纳，请人工核对。\n\n";
      if (firstBreak > 0 && markdown.startsWith("#")) answer = markdown.slice(0, firstBreak + 1) + "\n" + note + markdown.slice(firstBreak + 1);
      else answer = note + markdown;
    } else {
      answer = markdown;
    }
    const title = `${report.title || "工作报告"}（AI 润色版）`;
    const saved = await runSidecar(pythonExe, "save_ai_report", {
      kind: report.kind, period_id: report.period_id, title, markdown: answer,
    }, getEffective(), undefined, 120000);
    if (!saved || saved.ok === false) return saved || { ok: false, error: { code: "save_failed", message: "AI 报告保存失败" } };
    return {
      ok: true, kind: report.kind, period_id: report.period_id, provider, model,
      title, ruleTitle: report.title, ruleMarkdown: report.markdown || "", markdown: answer,
      files: saved.files || {}, directory: saved.directory || report.directory || "",
      export_errors: saved.export_errors || [],
    };
  };

  // Tools read the live settings snapshot on every call.
  registerTools(ctx, pythonExe, getEffective, { pauseWatch });

  // Cleanup the background monitor when this plugin unloads.
  ctx.effect(() => () => stopWatch("plugin unloaded"));
  ctx.effect(() => () => {
    if (pushTimer) {
      clearInterval(pushTimer);
      pushTimer = null;
    }
  });
  ctx.effect(() => () => {
    if (backupTimer) { clearInterval(backupTimer); backupTimer = null; }
    if (backupInitialTimer) { clearTimeout(backupInitialTimer); backupInitialTimer = null; }
  });
  startPushScheduler();
  startBackupScheduler();

  const webServer = ctx.get("webServer");
  if (webServer) {
    setRoute(webServer, ctx, {
      path: "/api/wechat-archive/state",
      methods: ["GET"],
      label: "GET state",
      handler: async (_req, res) => {
        sendJson(res, 200, {
          ok: true,
          settings,
          defaults: { outputDir: baseConfig.outputDir, today: todayYmd() },
          watcher: getWatcherStatus(),
          push: getPushStatus(),
          backup: getBackupStatus(),
        });
      },
    });
    setRoute(webServer, ctx, {
      path: "/api/wechat-archive/accounts",
      methods: ["GET"],
      label: "GET accounts",
      handler: async (_req, res) => {
        const result = await runSidecar(pythonExe, "accounts", {}, { ...getEffective(), account: "" }, undefined, 60000);
        sendJson(res, 200, result);
      },
    });
    setRoute(webServer, ctx, {
      path: "/api/wechat-archive/catalog",
      methods: ["GET"],
      label: "GET catalog",
      handler: async (req, res) => {
        const url = new URL(String(req.url || ""), "http://localhost");
        const account = url.searchParams.has("account") ? (url.searchParams.get("account") || "") : settings.account;
        const type = url.searchParams.get("type") || "all";
        const query = url.searchParams.get("query") || "";
        const limit = Number(url.searchParams.get("limit") || 100);
        const offset = Number(url.searchParams.get("offset") || 0);
        const configForCatalog = { ...getEffective(), account };
        const result = await runSidecar(
          pythonExe,
          "catalog",
          {
            account,
            type,
            query,
            limit: Number.isFinite(limit) ? limit : 100,
            offset: Number.isFinite(offset) ? offset : 0,
          },
          configForCatalog,
          undefined,
          180000,
        );
        sendJson(res, 200, result);
      },
    });
    setRoute(webServer, ctx, {
      path: "/api/wechat-archive/settings",
      methods: ["POST"],
      label: "POST settings",
      handler: async (req, res) => {
        let body;
        try {
          body = await readJsonBody(req);
        } catch (error) {
          sendJson(res, 400, { ok: false, error: { code: "bad_request", message: String(error?.message || error) } });
          return;
        }
        try {
          validateSettingsPayload(body);
        } catch (error) {
          sendJson(res, 400, { ok: false, error: { code: "invalid_settings", message: String(error?.message || error) } });
          return;
        }
        const previousSnapshot = monitorSnapshot(settings);
        settings = normalizeSettings(body, baseConfig, false);
        writeSettingsFile(settingsFile, settings);
        const changed = monitorSnapshot(settings) !== previousSnapshot;
        if (changed) await restartWatch("settings updated");
        sendJson(res, 200, { ok: true, settings, watcher: getWatcherStatus(), monitor_restarted: changed });
      },
    });
    setRoute(webServer, ctx, {
      path: "/api/wechat-archive/run",
      methods: ["POST"],
      label: "POST run",
      handler: async (_req, res) => {
        if (!settings.targets.length) {
          sendJson(res, 200, { ok: false, error: { code: "no_targets", message: "请先选择至少一个微信群或微信好友" } });
          return;
        }
        const args = { mode: settings.mode, targets: settings.targets };
        if (settings.since) args.since = settings.since;
        if (settings.until) args.until = settings.until;
        const configForRun = { ...getEffective(), forceMediaRetry: true };
        const resume = await pauseWatch("manual run");
        let statusCode = 200;
        let result;
        try {
          result = await runSidecar(pythonExe, "collect", args, configForRun, undefined, 600000);
        } catch (error) {
          result = { ok: false, error: { code: "run_failed", message: String(error?.message || error).slice(0, 300) } };
        } finally {
          if (resume) resume();
        }
        sendJson(res, statusCode, result);
      },
    });
    setRoute(webServer, ctx, {
      path: "/api/wechat-archive/search",
      methods: ["GET"],
      label: "GET search",
      handler: async (req, res) => {
        const url = new URL(String(req.url || ""), "http://localhost");
        const args = {
          query: url.searchParams.get("query") || "",
          limit: Number(url.searchParams.get("limit") || 20),
          offset: Number(url.searchParams.get("offset") || 0),
        };
        for (const key of ["sender", "since", "until"]) {
          const value = url.searchParams.get(key);
          if (value) args[key] = value;
        }
        const targetsParam = url.searchParams.get("targets");
        if (targetsParam) {
          try {
            const parsed = JSON.parse(targetsParam);
            if (Array.isArray(parsed)) args.targets = parsed;
          } catch {
            // Ignore malformed optional filters.
          }
        }
        const result = await runSidecar(pythonExe, "search", args, getEffective(), undefined, 60000);
        sendJson(res, 200, result);
      },
    });
    setRoute(webServer, ctx, {
      path: "/api/wechat-archive/open",
      methods: ["POST"],
      label: "POST open location",
      handler: async (req, res) => {
        let body;
        try {
          body = await readJsonBody(req);
        } catch (error) {
          sendJson(res, 400, { ok: false, error: { code: "bad_request", message: String(error?.message || error) } });
          return;
        }
        const base = path.resolve(settings.outputDir);
        const candidate = path.resolve(String(body?.path || ""));
        if (!candidate || (candidate !== base && !candidate.startsWith(base + path.sep))) {
          sendJson(res, 403, { ok: false, error: { code: "forbidden", message: "只能打开归档目录内的文件或文件夹" } });
          return;
        }
        if (!fs.existsSync(candidate)) {
          sendJson(res, 404, { ok: false, error: { code: "not_found", message: "路径不存在" } });
          return;
        }
        if (process.platform !== "win32") {
          sendJson(res, 200, { ok: false, error: { code: "unsupported", message: "仅支持 Windows" } });
          return;
        }
        const stat = fs.statSync(candidate);
        const args = stat.isDirectory() ? [candidate] : ["/select,", candidate];
        const child = spawn("explorer.exe", args, { detached: true, stdio: "ignore" });
        child.unref();
        sendJson(res, 200, { ok: true });
      },
    });
    setRoute(webServer, ctx, {
      path: "/api/wechat-archive/alerts",
      methods: ["GET"],
      label: "GET alerts",
      handler: async (req, res) => {
        const url = new URL(String(req.url || ""), "http://localhost");
        const args = {
          limit: Number(url.searchParams.get("limit") || 20),
          offset: Number(url.searchParams.get("offset") || 0),
          unread_only: url.searchParams.get("unread_only") === "1" || url.searchParams.get("unread_only") === "true",
          archived_only: url.searchParams.get("archived_only") === "1" || url.searchParams.get("archived_only") === "true",
        };
        const query = url.searchParams.get("query");
        if (query) args.query = query;
        const result = await runSidecar(pythonExe, "alerts", args, getEffective(), undefined, 60000);
        sendJson(res, 200, result);
      },
    });
    setRoute(webServer, ctx, {
      path: "/api/wechat-archive/alerts/read",
      methods: ["POST"],
      label: "POST alerts read",
      handler: async (req, res) => {
        let body;
        try {
          body = await readJsonBody(req);
        } catch (error) {
          sendJson(res, 400, { ok: false, error: { code: "bad_request", message: String(error?.message || error) } });
          return;
        }
        const args = {};
        if (Array.isArray(body?.ids)) args.ids = body.ids;
        if (typeof body?.read === "boolean") args.read = body.read;
        const result = await runSidecar(pythonExe, "alerts_read", args, getEffective(), undefined, 60000);
        sendJson(res, 200, result);
      },
    });
    setRoute(webServer, ctx, {
      path: "/api/wechat-archive/alerts/rescan",
      methods: ["POST"],
      label: "POST alerts rescan",
      handler: async (_req, res) => {
        const result = await runSidecar(pythonExe, "alerts_rescan", {}, getEffective(), undefined, 120000);
        sendJson(res, 200, result);
      },
    });
    for (const [path, command, label] of [
      ["/api/wechat-archive/alerts/archive", "alerts_archive", "POST alerts archive"],
      ["/api/wechat-archive/alerts/restore", "alerts_restore", "POST alerts restore"],
      ["/api/wechat-archive/alerts/delete", "alerts_delete", "POST alerts delete"],
      ["/api/wechat-archive/alerts/archive/delete", "alerts_archive_delete", "POST alert archive delete"],
    ]) {
      setRoute(webServer, ctx, {
        path,
        methods: ["POST"],
        label,
        handler: async (req, res) => {
          let body;
          try { body = await readJsonBody(req); } catch (error) {
            sendJson(res, 400, { ok: false, error: { code: "bad_request", message: String(error?.message || error) } });
            return;
          }
          const args = {};
          if (Array.isArray(body?.ids)) args.ids = body.ids;
          if (typeof body?.mode === "string") args.mode = body.mode;
          const result = await runSidecar(pythonExe, command, args, getEffective(), undefined, 60000);
          sendJson(res, 200, result);
        },
      });
    }
    setRoute(webServer, ctx, {
      path: "/api/wechat-archive/task",
      methods: ["POST"],
      label: "POST task set",
      handler: async (req, res) => {
        let body;
        try {
          body = await readJsonBody(req);
        } catch (error) {
          sendJson(res, 400, { ok: false, error: { code: "bad_request", message: String(error?.message || error) } });
          return;
        }
        const result = await runSidecar(pythonExe, "task_set", { key: body?.key, done: Boolean(body?.done) }, getEffective(), undefined, 60000);
        sendJson(res, 200, result);
      },
    });
    setRoute(webServer, ctx, {
      path: "/api/wechat-archive/dashboard",
      methods: ["GET"],
      label: "GET dashboard",
      handler: async (req, res) => {
        const url = new URL(String(req.url || ""), "http://localhost");
        const args = { days: Number(url.searchParams.get("days") || 30) };
        for (const key of ["todo_limit", "todo_offset"]) {
          const value = url.searchParams.get(key);
          if (value !== null && value !== "" && Number.isFinite(Number(value))) args[key] = Number(value);
        }
        const target = url.searchParams.get("target");
        if (target) args.target = target;
        const result = await runSidecar(pythonExe, "dashboard", args, getEffective(), undefined, 60000);
        sendJson(res, 200, result);
      },
    });
    setRoute(webServer, ctx, {
      path: "/api/wechat-archive/todo-rules/preview",
      methods: ["POST"],
      label: "POST todo rules preview",
      handler: async (req, res) => {
        let body;
        try { body = await readJsonBody(req); } catch (error) {
          sendJson(res, 400, { ok: false, error: { code: "bad_request", message: String(error?.message || error) } });
          return;
        }
        const draft = {
          todoRulesEnabled: body?.enabled !== false,
          todoActionWords: normalizeKeywordList(body?.actionWords, []),
          todoExcludeWords: normalizeKeywordList(body?.excludeWords, []),
          todoExcludeSenders: normalizeKeywordList(body?.excludeSenders, []),
          todoExcludeTargets: normalizeKeywordList(body?.excludeTargets, []),
        };
        try {
          validateSettingsPayload(draft);
        } catch (error) {
          sendJson(res, 400, { ok: false, error: { code: "invalid_settings", message: String(error?.message || error) } });
          return;
        }
        const requestedDays = Number(body?.days);
        const days = Number.isFinite(requestedDays) ? Math.max(0, Math.min(3650, Math.round(requestedDays))) : 30;
        const result = await runSidecar(
          pythonExe, "dashboard", { days }, { ...getEffective(), ...draft }, undefined, 60000,
        );
        if (!result || result.ok === false) {
          sendJson(res, 200, result || { ok: false, error: { code: "preview_failed", message: "待办规则预览失败" } });
          return;
        }
        const samples = (Array.isArray(result.todos) ? result.todos : [])
          .filter((item) => item.source === "rule" && !item.hidden)
          .slice(0, 8)
          .map((item) => ({
            date: item.date || "", time: item.time || "", chat: item.chat || "", sender: item.sender || "",
            title: item.title || item.snippet || "", actions: Array.isArray(item.actions) ? item.actions : [],
            deadline_date: item.deadline_date || "",
          }));
        sendJson(res, 200, {
          ok: true,
          preview: {
            total: Number(result.summary?.rule_todo_total) || 0,
            open: Number(result.summary?.rule_todo_open) || 0,
            enabled: draft.todoRulesEnabled,
            days,
            label: result.range?.label || (days > 0 ? `最近 ${days} 天` : "全部归档"),
            samples,
          },
        });
      },
    });
    setRoute(webServer, ctx, {
      path: "/api/wechat-archive/task/create",
      methods: ["POST"],
      label: "POST task create",
      handler: async (req, res) => {
        let body;
        try { body = await readJsonBody(req); } catch (error) {
          sendJson(res, 400, { ok: false, error: { code: "bad_request", message: String(error?.message || error) } });
          return;
        }
        const result = await runSidecar(pythonExe, "task_create", body || {}, getEffective(), undefined, 60000);
        sendJson(res, 200, result);
      },
    });
    setRoute(webServer, ctx, {
      path: "/api/wechat-archive/task/update",
      methods: ["POST"],
      label: "POST task update",
      handler: async (req, res) => {
        let body;
        try { body = await readJsonBody(req); } catch (error) {
          sendJson(res, 400, { ok: false, error: { code: "bad_request", message: String(error?.message || error) } });
          return;
        }
        const result = await runSidecar(pythonExe, "task_update", body || {}, getEffective(), undefined, 60000);
        sendJson(res, 200, result);
      },
    });
    setRoute(webServer, ctx, {
      path: "/api/wechat-archive/task/delete",
      methods: ["POST"],
      label: "POST task delete",
      handler: async (req, res) => {
        let body;
        try { body = await readJsonBody(req); } catch (error) {
          sendJson(res, 400, { ok: false, error: { code: "bad_request", message: String(error?.message || error) } });
          return;
        }
        const result = await runSidecar(pythonExe, "task_delete", { key: body?.key }, getEffective(), undefined, 60000);
        sendJson(res, 200, result);
      },
    });
    setRoute(webServer, ctx, {
      path: "/api/wechat-archive/task/archive",
      methods: ["GET", "POST"],
      label: "GET todo archive list / POST todo archive",
      handler: async (req, res) => {
        if (req.method === "GET") {
          const url = new URL(String(req.url || ""), "http://localhost");
          const args = {
            limit: Number(url.searchParams.get("limit") || 1000),
            offset: Number(url.searchParams.get("offset") || 0),
          };
          const query = url.searchParams.get("query");
          if (query) args.query = query;
          const result = await runSidecar(pythonExe, "task_archive_list", args, getEffective(), undefined, 60000);
          sendJson(res, 200, result);
          return;
        }
        let body;
        try { body = await readJsonBody(req); } catch (error) {
          sendJson(res, 400, { ok: false, error: { code: "bad_request", message: String(error?.message || error) } });
          return;
        }
        const args = {};
        if (Array.isArray(body?.keys)) args.keys = body.keys;
        if (typeof body?.mode === "string") args.mode = body.mode;
        if (body?.days !== undefined && Number.isFinite(Number(body.days))) args.days = Number(body.days);
        const result = await runSidecar(pythonExe, "task_archive", args, getEffective(), undefined, 120000);
        sendJson(res, 200, result);
      },
    });
    for (const [path, command, label] of [
      ["/api/wechat-archive/task/restore", "task_restore", "POST todo restore"],
      ["/api/wechat-archive/task/archive/delete", "task_archive_delete", "POST todo archive delete"],
    ]) {
      setRoute(webServer, ctx, {
        path,
        methods: ["POST"],
        label,
        handler: async (req, res) => {
          let body;
          try { body = await readJsonBody(req); } catch (error) {
            sendJson(res, 400, { ok: false, error: { code: "bad_request", message: String(error?.message || error) } });
            return;
          }
          const args = {};
          if (Array.isArray(body?.ids)) args.ids = body.ids;
          if (typeof body?.mode === "string") args.mode = body.mode;
          const result = await runSidecar(pythonExe, command, args, getEffective(), undefined, 60000);
          sendJson(res, 200, result);
        },
      });
    }
    setRoute(webServer, ctx, {
      path: "/api/wechat-archive/report",
      methods: ["POST"],
      label: "POST report",
      handler: async (req, res) => {
        let body;
        try { body = await readJsonBody(req); } catch (error) {
          sendJson(res, 400, { ok: false, error: { code: "bad_request", message: String(error?.message || error) } });
          return;
        }
        const result = await runSidecar(pythonExe, "report", { kind: body?.kind || "daily", date: body?.date || "" }, getEffective(), undefined, 120000);
        sendJson(res, 200, result);
      },
    });
    setRoute(webServer, ctx, {
      path: "/api/wechat-archive/digest",
      methods: ["GET"],
      label: "GET digest",
      handler: async (req, res) => {
        const url = new URL(String(req.url || ""), "http://localhost");
        const args = {};
        const date = url.searchParams.get("date");
        if (date) args.date = date;
        const result = await runSidecar(pythonExe, "digest", args, getEffective(), undefined, 60000);
        sendJson(res, 200, result);
      },
    });
    setRoute(webServer, ctx, {
      path: "/api/wechat-archive/push",
      methods: ["POST"],
      label: "POST ding push",
      handler: async (_req, res) => {
        const result = await sendDingDigest(true);
        sendJson(res, result?.ok === false ? 400 : 200, result);
      },
    });
    setRoute(webServer, ctx, {
      path: "/api/wechat-archive/attachments",
      methods: ["GET"],
      label: "GET attachments",
      handler: async (req, res) => {
        const url = new URL(String(req.url || ""), "http://localhost");
        const args = {};
        for (const key of ["target", "kind", "status", "since", "until"]) {
          const value = url.searchParams.get(key);
          if (value) args[key] = value;
        }
        const result = await runSidecar(pythonExe, "attachments", args, getEffective(), undefined, 60000);
        sendJson(res, 200, result);
      },
    });
    setRoute(webServer, ctx, {
      path: "/api/wechat-archive/attachments/ocr",
      methods: ["POST"],
      label: "POST attachment OCR",
      handler: async (req, res) => {
        let body;
        try { body = await readJsonBody(req); } catch (error) {
          sendJson(res, 400, { ok: false, error: { code: "bad_request", message: String(error?.message || error) } });
          return;
        }
        const result = await runSidecar(pythonExe, "attachment_ocr", { target: body?.target, media_key: body?.media_key }, getEffective(), undefined, 120000);
        sendJson(res, 200, result);
      },
    });
    setRoute(webServer, ctx, {
      path: "/api/wechat-archive/attachments/export",
      methods: ["POST"],
      label: "POST attachments export",
      handler: async (req, res) => {
        let body;
        try { body = await readJsonBody(req); } catch (error) {
          sendJson(res, 400, { ok: false, error: { code: "bad_request", message: String(error?.message || error) } });
          return;
        }
        const result = await runSidecar(pythonExe, "attachment_export", body || {}, getEffective(), undefined, 120000);
        sendJson(res, 200, result);
      },
    });
    setRoute(webServer, ctx, {
      path: "/api/wechat-archive/attachment-file",
      methods: ["GET"],
      label: "GET attachment file",
      handler: async (req, res) => {
        const url = new URL(String(req.url || ""), "http://localhost");
        const base = path.resolve(settings.outputDir);
        const candidate = path.resolve(url.searchParams.get("path") || "");
        if (!candidate || (candidate !== base && !candidate.startsWith(base + path.sep))) {
          sendJson(res, 403, { ok: false, error: { code: "forbidden", message: "只能读取归档目录内的附件" } });
          return;
        }
        if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) {
          sendJson(res, 404, { ok: false, error: { code: "not_found", message: "附件不存在" } });
          return;
        }
        const ext = path.extname(candidate).toLowerCase();
        const mime = {
          ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".gif": "image/gif",
          ".webp": "image/webp", ".bmp": "image/bmp", ".pdf": "application/pdf",
          ".txt": "text/plain; charset=utf-8", ".md": "text/markdown; charset=utf-8",
        }[ext] || "application/octet-stream";
        try {
          const data = fs.readFileSync(candidate);
          res.statusCode = 200;
          res.setHeader("content-type", mime);
          res.setHeader("cache-control", "private, max-age=60");
          res.setHeader("content-length", String(data.length));
          res.end(data);
        } catch (error) {
          sendJson(res, 500, { ok: false, error: { code: "read_failed", message: String(error?.message || error).slice(0, 200) } });
        }
      },
    });
    setRoute(webServer, ctx, {
      path: "/api/wechat-archive/alerts/preview",
      methods: ["POST"],
      label: "POST alerts preview",
      handler: async (req, res) => {
        let body;
        try { body = await readJsonBody(req); } catch (error) {
          sendJson(res, 400, { ok: false, error: { code: "bad_request", message: String(error?.message || error) } });
          return;
        }
        const configForPreview = Array.isArray(body?.rules)
          ? { ...getEffective(), alertRules: body.rules }
          : getEffective();
        const result = await runSidecar(pythonExe, "alerts_preview", {}, configForPreview, undefined, 60000);
        sendJson(res, 200, result);
      },
    });
    setRoute(webServer, ctx, {
      path: "/api/wechat-archive/report/bundle",
      methods: ["POST"],
      label: "POST report bundle",
      handler: async (req, res) => {
        let body;
        try { body = await readJsonBody(req); } catch (error) {
          sendJson(res, 400, { ok: false, error: { code: "bad_request", message: String(error?.message || error) } });
          return;
        }
        const result = await runSidecar(pythonExe, "report_bundle", { kind: body?.kind || "daily", date: body?.date || "" }, getEffective(), undefined, 180000);
        sendJson(res, 200, result);
      },
    });
    setRoute(webServer, ctx, {
      path: "/api/wechat-archive/excel",
      methods: ["POST"],
      label: "POST excel export",
      handler: async (req, res) => {
        let body;
        try { body = await readJsonBody(req); } catch (error) {
          sendJson(res, 400, { ok: false, error: { code: "bad_request", message: String(error?.message || error) } });
          return;
        }
        const result = await runSidecar(pythonExe, "excel_export", { since: body?.since || "", until: body?.until || "" }, getEffective(), undefined, 120000);
        sendJson(res, 200, result);
      },
    });
    setRoute(webServer, ctx, {
      path: "/api/wechat-archive/ai/polish",
      methods: ["POST"],
      label: "POST AI report polish",
      handler: async (req, res) => {
        let body;
        try { body = await readJsonBody(req); } catch (error) {
          sendJson(res, 400, { ok: false, error: { code: "bad_request", message: String(error?.message || error) } });
          return;
        }
        const result = await polishReportWithAi(body?.kind || "daily", body?.date || "");
        sendJson(res, result?.ok === false ? 400 : 200, result);
      },
    });
    setRoute(webServer, ctx, {
      path: "/api/wechat-archive/backup",
      methods: ["POST"],
      label: "POST backup",
      handler: async (_req, res) => {
        const result = await runBackupNow(false);
        sendJson(res, result?.ok === false ? 400 : 200, result);
      },
    });
    setRoute(webServer, ctx, {
      path: "/api/wechat-archive/restore",
      methods: ["POST"],
      label: "POST restore",
      handler: async (req, res) => {
        let body;
        try { body = await readJsonBody(req); } catch (error) {
          sendJson(res, 400, { ok: false, error: { code: "bad_request", message: String(error?.message || error) } });
          return;
        }
        if (body?.confirm !== "restore") {
          sendJson(res, 400, { ok: false, error: { code: "confirm_required", message: "恢复会覆盖当前归档，需要 confirm=restore" } });
          return;
        }
        const resume = await pauseWatch("restore");
        let result;
        let restarted = false;
        try {
          result = await runSidecar(pythonExe, "restore", { backupPath: body?.backupPath || "" }, getEffective(), undefined, 300000);
          if (result?.ok && result.settings_restored) {
            settings = loadSettings(settingsFile, baseConfig);
            await restartWatch("settings restored");
            restarted = true;
          }
        } finally {
          if (!restarted && resume) resume();
        }
        sendJson(res, result?.ok === false ? 400 : 200, result || { ok: false, error: { code: "restore_failed", message: "恢复失败" } });
      },
    });
    setRoute(webServer, ctx, {
      path: "/api/wechat-archive/reindex",
      methods: ["POST"],
      label: "POST reindex",
      handler: async (_req, res) => {
        const result = await runSidecar(pythonExe, "reindex", {}, getEffective(), undefined, 120000);
        sendJson(res, 200, result);
      },
    });
    setRoute(webServer, ctx, {
      path: "/api/wechat-archive/archive-health",
      methods: ["GET"],
      label: "GET archive health",
      handler: async (_req, res) => {
        const result = await runSidecar(pythonExe, "archive_health", {}, getEffective(), undefined, 60000);
        sendJson(res, 200, result);
      },
    });
    setRoute(webServer, ctx, {
      path: "/api/wechat-archive/backfill",
      methods: ["POST"],
      label: "POST backfill",
      handler: async (_req, res) => {
        const resume = await pauseWatch("backfill");
        let result;
        try {
          result = await runSidecar(pythonExe, "backfill", {}, getEffective(), undefined, 600000);
        } catch (error) {
          result = { ok: false, error: { code: "backfill_failed", message: String(error?.message || error).slice(0, 300) } };
        } finally {
          if (resume) resume();
        }
        sendJson(res, result?.ok === false ? 400 : 200, result);
      },
    });
  }

  // Resume monitoring when the profile re-applies while a monitor was enabled.
  if (settings.monitorEnabled) spawnWatch();
}

export { normalizeConfig, normalizeSettings, resolvePython, renderCollect };
