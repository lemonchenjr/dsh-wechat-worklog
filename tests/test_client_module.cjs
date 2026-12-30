// Static module/registration check for client.js without a browser.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

let loaded = null;
global.window = { __ModuleLoader__: { load(def) { loaded = def; } } };
const clientPath = path.join(__dirname, "..", "client.js");
vm.runInThisContext(fs.readFileSync(clientPath, "utf8"), { filename: clientPath });
assert.ok(loaded, "module loaded");
assert.equal(loaded.id, "@local/dsh-wechat-archive");

const ReactStub = {
  createElement(type, props, ...children) { return { type, props, children }; },
  useState(initial) { return [typeof initial === "function" ? initial() : initial, () => {}]; },
  useEffect() {},
  useCallback(fn) { return fn; },
};
const face = loaded.factory((name) => {
  if (name === "react") return ReactStub;
  throw new Error(`unexpected require: ${name}`);
});
const registrations = [];
const ctx = {
  slots: {
    inject(slot, callback) {
      assert.ok(slot );
      return callback();
    },
    register(options, component) {
      registrations.push({ slot: options.name, options, component });
      return () => {};
    },
  },
};
face.apply(ctx);
const rowConfig = registrations.find((r) => r.options.name === "plugins.row.config");
const main = registrations.find((r) => r.options.name === "main");
const sidebar = registrations.find((r) => r.options.name === "sidebar.panellist");
assert.ok(rowConfig, "row config registered");
assert.equal(rowConfig.options.key, "@local/dsh-wechat-archive#wechat-archive");
assert.equal(typeof rowConfig.component, "function");
assert.ok(main, "main panel registered");
assert.equal(main.options.key, "wechat-archive");
assert.ok(sidebar, "sidebar panel entry registered");
assert.equal(sidebar.options.id, "wechat-archive");
assert.equal(sidebar.options.order, 5);
assert.equal(sidebar.options.label, "微信工作助理");
assert.equal(typeof sidebar.component, "function");
const source = fs.readFileSync(clientPath, "utf8");
for (const marker of ["预览命中", "保存并应用规则", "备份维护", "一键备份整个工作助理", "AI 润色报告", "生成汇报包", "导出 Excel 台账", "同时推送到期提醒", "使用说明 · 快速开始", "提醒已按新规则重建", "alertConfigSignature", "提醒信息 · 关键词命中", "查看全部提醒", "标为未读", "wxa-dash-layout", "提醒信息设置", "待办规则设置", "保存并应用待办规则", "恢复默认行动词", "todo-rules/preview", "全部待办与跟进", "全部提醒（共", "settingsView", "采集设置", "采集设置二级分类", "alertArchiveDays", "归档已读", "归档所选", "归档提醒（${total} 条）", "归档待办（", "加载更多待办", "todo_limit=${todoLimit}", "archived_only=1", "清理全部归档", "wxa-collapse-toggle", "collapsible: true", "todoArchiveOpen", "alertArchiveOpen", "aria-expanded"]) {
  assert.ok(source.includes(marker), `client includes ${marker}`);
}
const navOrder = ["id: 'dashboard', label: '工作看板'", "id: 'search', label: '搜索摘要'", "id: 'attachments', label: '附件中心'", "id: 'settings', label: '采集设置'", "id: 'alerts', label: '提醒与待办'", "id: 'reports', label: '报告推送'", "id: 'maintenance', label: '备份维护'", "id: 'help', label: '使用说明'"];
const navPositions = navOrder.map((marker) => source.indexOf(marker));
assert.ok(navPositions.every((pos) => pos >= 0), "all nav order markers exist");
assert.deepEqual(navPositions, [...navPositions].sort((a, b) => a - b), "navigation tabs are in the requested order");
console.log("PASS client module loads and registers row config, main panel, and sidebar entry");
