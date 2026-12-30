/**
 * Client half of dsh-wechat-archive.
 * Registers the dedicated settings panel in the Plugins page row-config slot.
 * Data comes from owner-only Host routes under /api/wechat-archive/*.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-wechat-archive',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useCallback } = React;
    const API = '/api/wechat-archive';
    const UNIT_SECONDS = { seconds: 1, minutes: 60, hours: 3600 };
    const MAX_INTERVAL_SECONDS = 604800;
    const DEFAULT_TODO_ACTION_WORDS = [
      '请确认', '请回复', '请登记', '请跟进', '请整改', '请处理', '请安排',
      '请提交', '请上报', '请报送', '请审核', '请审批', '请准备', '请提供',
      '请落实', '请协助', '请对接', '请参加', '请查收', '请汇总', '请统计',
      '请尽快', '请及时', '请于', '麻烦', '务必', '必须', '尽快', '催办',
      '催促', '催一下', '催下', '申请采购', '采购申请', '申请', '提交', '上报',
      '报送', '报审', '复核', '跟进', '对接', '落实', '整改', '走流程',
      '要做过来', '要做', '带上', '拍个照片', '拍照', '提供', '前完成', '之前完成',
      '截止', '马上安排', '尽快安排', '安排一下', '安排人', '安排处理',
      '尽快处理', '及时处理', '抓紧处理', '处理一下', '需要你', '需要请',
      '需要把', '需要提交', '需要提供', '需要处理', '需要准备',
    ];

    function splitInterval(seconds) {
      let value = Math.round(Number(seconds) || 10);
      if (value < 1) value = 1;
      if (value > MAX_INTERVAL_SECONDS) value = MAX_INTERVAL_SECONDS;
      if (value % 3600 === 0) return { value: String(value / 3600), unit: 'hours' };
      if (value % 60 === 0) return { value: String(value / 60), unit: 'minutes' };
      return { value: String(value), unit: 'seconds' };
    }

    function unitLabel(unit) {
      return unit === 'hours' ? '小时' : unit === 'minutes' ? '分钟' : '秒';
    }

    function formatInterval(seconds) {
      const value = Number(seconds);
      if (!Number.isFinite(value)) return String(seconds);
      if (value % 3600 === 0) return `${value / 3600} 小时（${value} 秒）`;
      if (value % 60 === 0) return `${value / 60} 分钟（${value} 秒）`;
      return `${value} 秒`;
    }

    function parseKeywordText(text) {
      const seen = new Set();
      const out = [];
      for (const raw of String(text || '').split(/[,，;；\n]+/)) {
        const value = raw.trim();
        if (!value) continue;
        const key = value.toLocaleLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(value);
      }
      return out;
    }

    function keywordsToText(list) {
      return Array.isArray(list) ? list.join('，') : '';
    }

    function alertConfigSignature(value) {
      const source = value || {};
      return JSON.stringify({
        enabled: source.alertsEnabled !== false,
        rules: (Array.isArray(source.alertRules) ? source.alertRules : []).map((rule) => ({
          id: rule.id, name: rule.name, keywords: rule.keywords, excludeKeywords: rule.excludeKeywords,
          excludeSenders: rule.excludeSenders, targets: rule.targets, enabled: rule.enabled !== false,
          color: rule.color, level: rule.level,
        })),
      });
    }

    function alertColorClass(color) {
      return ({ blue: 'primary', green: 'c-green', orange: 'c-orange', red: 'danger', purple: 'c-purple' })[color] || 'primary';
    }

    function alertLevelLabel(level) {
      return ({ normal: '普通', important: '重要', urgent: '紧急' })[level] || '普通';
    }

    const css = `
      .wxa-main { height:100%; overflow:auto; box-sizing:border-box; padding:calc(var(--dsh-frame-top-clearance, 0px) + 12px) clamp(12px, 2.5vw, 28px) 24px; }
      .wxa-page { width:100%; max-width:1320px; margin:0 auto; display:flex; flex-direction:column; gap:12px; color:var(--dsw-alias-label-primary); font-size:13px; line-height:1.55; }
      .wxa-layout { display:grid; grid-template-columns:minmax(0, 1.15fr) minmax(0, 0.85fr); gap:12px; align-items:start; }
      .wxa-col { display:flex; flex-direction:column; gap:12px; min-width:0; }
      .wxa-catalogs { display:grid; grid-template-columns:minmax(0, 1fr) minmax(0, 1fr); gap:8px; align-items:start; }
      .wxa-checks { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:4px 10px; }
      .wxa-titlebar { display:flex; justify-content:space-between; align-items:flex-end; gap:16px; flex-wrap:wrap; }
      .wxa-titlebar h1 { margin:0; font-size:20px; line-height:1.25; font-weight:650; letter-spacing:-0.01em; }
      .wxa-title-row { display:flex; align-items:center; gap:10px; flex-wrap:wrap; }
      .wxa-badge { display:inline-flex; align-items:center; padding:3px 9px; border-radius:999px; border:1px solid var(--dsw-alias-border-l2); background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-secondary); font-size:11px; font-weight:500; }
      .wxa-subtitle { margin:4px 0 0; color:var(--dsw-alias-label-secondary); font-size:12px; }
      .wxa-card { background:var(--dsw-alias-bg-layer-1); border:1px solid var(--dsw-alias-border-l2); border-radius:14px; overflow:hidden; display:flex; flex-direction:column; }
      .wxa-card-plain { padding:14px; }
      .wxa-card-head { display:flex; align-items:flex-start; gap:8px; padding:8px 12px; background:var(--dsw-alias-bg-layer-2); border-bottom:1px solid var(--dsw-alias-border-l1); }
      .wxa-card-titles { display:flex; flex-direction:column; gap:3px; min-width:0; }
      .wxa-card h3 { margin:0; font-size:13px; font-weight:650; color:var(--dsw-alias-label-primary); letter-spacing:.01em; }
      .wxa-card h4 { margin:0; font-size:13px; font-weight:600; color:var(--dsw-alias-label-primary); }
      .wxa-step { flex:none; width:22px; height:22px; border-radius:999px; display:inline-flex; align-items:center; justify-content:center; background:var(--dsw-alias-brand-primary); color:var(--dsw-alias-bg-base); font-size:11px; font-weight:700; line-height:1; margin-top:1px; }
      .wxa-card-body { padding:10px 12px 12px; display:flex; flex-direction:column; gap:8px; }
      .wxa-hint { color:var(--dsw-alias-label-secondary); font-size:12px; line-height:1.5; margin:0; }
      .wxa-row { display:flex; gap:6px 8px; flex-wrap:wrap; align-items:flex-end; }
      .wxa-field { display:flex; flex-direction:column; gap:4px; min-width:0; flex:none; color:var(--dsw-alias-label-secondary); font-size:12px; font-weight:600; }
      .wxa-row .wxa-field { flex:1 1 120px; }
      .wxa-input, .wxa-select { width:100%; box-sizing:border-box; height:32px; padding:0 9px; border-radius:8px; border:1px solid var(--dsw-alias-border-l2); background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-primary); font-size:13px; }
      .wxa-input:focus, .wxa-select:focus { outline:2px solid var(--dsw-alias-brand-primary); outline-offset:1px; border-color:var(--dsw-alias-brand-primary); }
      .wxa-check { display:inline-flex; align-items:center; gap:6px; cursor:pointer; color:var(--dsw-alias-label-primary); font-size:12.5px; padding:1px 0; }
      .wxa-check input { accent-color:var(--dsw-alias-brand-primary); }
      .wxa-list { border:1px solid var(--dsw-alias-border-l1); border-radius:10px; background:var(--dsw-alias-bg-base); max-height:180px; overflow:auto; }
      .wxa-item { display:flex; align-items:center; gap:8px; padding:6px 9px; cursor:pointer; border-bottom:1px solid var(--dsw-alias-border-l1); }
      .wxa-item:last-child { border-bottom:none; }
      .wxa-item:hover { background:var(--dsw-alias-bg-layer-2); }
      .wxa-item-name { flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .wxa-selected { display:flex; flex-wrap:wrap; gap:6px; }
      .wxa-chip { display:inline-flex; align-items:center; gap:6px; padding:4px 10px; border-radius:999px; background:var(--dsw-alias-bg-layer-2); border:1px solid var(--dsw-alias-border-l2); font-size:12px; }
      .wxa-chip button { border:none; background:transparent; color:var(--dsw-alias-label-secondary); cursor:pointer; padding:0; font-size:14px; line-height:1; }
      .wxa-actions { display:flex; gap:8px; flex-wrap:wrap; align-items:center; }
      .wxa-btn { height:32px; padding:0 12px; border-radius:8px; border:1px solid var(--dsw-alias-border-l2); background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-primary); cursor:pointer; font-size:12.5px; font-weight:500; }
      .wxa-btn:hover:not(:disabled) { border-color:var(--dsw-alias-brand-primary); color:var(--dsw-alias-brand-primary); }
      .wxa-btn.primary { background:var(--dsw-alias-brand-primary); color:var(--dsw-alias-bg-base); border-color:transparent; }
      .wxa-btn.primary:hover:not(:disabled) { color:var(--dsw-alias-bg-base); }
      .wxa-btn.selected { border-color:var(--dsw-alias-brand-primary); color:var(--dsw-alias-brand-primary); }
      .wxa-btn:disabled { opacity:0.55; cursor:not-allowed; }
      .wxa-status { border:1px solid var(--dsw-alias-border-l1); border-radius:9px; padding:8px 10px; background:var(--dsw-alias-bg-base); font-size:12px; color:var(--dsw-alias-label-secondary); white-space:pre-wrap; word-break:break-word; }
      .wxa-success { color:var(--dsw-alias-state-success-primary); }
      .wxa-error { color:var(--dsw-alias-state-error-primary); }
      .wxa-warn { color:var(--dsw-alias-state-warn-primary); }
      .wxa-grid2 { display:grid; grid-template-columns:repeat(auto-fit, minmax(160px, 1fr)); gap:10px; }
      .wxa-catalog { display:flex; flex-direction:column; gap:5px; padding:8px; border:1px solid var(--dsw-alias-border-l1); border-radius:10px; background:var(--dsw-alias-bg-base); }
      .wxa-search-results { display:flex; flex-direction:column; gap:8px; }
      .wxa-search-item { display:flex; flex-direction:column; gap:5px; padding:9px 10px; border:1px solid var(--dsw-alias-border-l1); border-radius:9px; background:var(--dsw-alias-bg-base); }
      .wxa-search-meta { font-size:12px; color:var(--dsw-alias-label-secondary); }
      .wxa-search-meta strong { color:var(--dsw-alias-label-primary); font-weight:600; }
      .wxa-search-snippet { font-size:12.5px; color:var(--dsw-alias-label-primary); line-height:1.5; white-space:pre-wrap; }
      .wxa-section-title { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; }
      .wxa-header { display:flex; align-items:flex-start; justify-content:space-between; gap:12px; flex-wrap:wrap; }
      .wxa-muted { color:var(--dsw-alias-label-secondary); font-size:12px; }
      .wxa-page, .wxa-chip, .wxa-hint, .wxa-status, .wxa-item-name { overflow-wrap:anywhere; }
      @media (max-width:1080px){ .wxa-layout { grid-template-columns:1fr; } }
      @media (max-width:760px){ .wxa-catalogs { grid-template-columns:1fr; } }
      @media (max-width:560px){ .wxa-titlebar h1{font-size:19px;} }
      @media (max-width:420px){ .wxa-checks { grid-template-columns:1fr; } }
      /* 2026 refresh: hero, tabs, dashboard and alerts */
      .wxa-page { max-width:1380px; gap:14px; }
      .wxa-hero { position:relative; overflow:hidden; display:flex; align-items:center; justify-content:space-between; gap:18px; flex-wrap:wrap; padding:20px 22px; border:1px solid var(--dsw-alias-border-l2); border-radius:22px; background:linear-gradient(135deg, color-mix(in srgb, var(--dsw-alias-brand-primary) 15%, var(--dsw-alias-bg-layer-1)) 0%, var(--dsw-alias-bg-layer-1) 52%, color-mix(in srgb, var(--dsw-alias-brand-primary) 8%, var(--dsw-alias-bg-layer-1)) 100%); }
      .wxa-hero::after { content:""; position:absolute; right:-42px; top:-112px; width:300px; height:300px; border-radius:50%; background:color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent); pointer-events:none; }
      .wxa-hero-main { display:flex; align-items:center; gap:14px; min-width:0; position:relative; z-index:1; }
      .wxa-logo { flex:none; width:50px; height:50px; border-radius:16px; display:flex; align-items:center; justify-content:center; background:var(--dsw-alias-brand-primary); color:var(--dsw-alias-bg-base); box-shadow:0 8px 20px color-mix(in srgb, var(--dsw-alias-brand-primary) 32%, transparent); }
      .wxa-eyebrow { font-size:10px; line-height:1.2; letter-spacing:.13em; font-weight:750; color:var(--dsw-alias-brand-primary); text-transform:uppercase; }
      .wxa-hero h1 { margin:2px 0 0; font-size:24px; line-height:1.2; font-weight:680; letter-spacing:-.02em; }
      .wxa-hero-desc { margin:5px 0 0; color:var(--dsw-alias-label-secondary); font-size:12.5px; line-height:1.5; max-width:620px; }
      .wxa-hero-actions { display:flex; align-items:center; gap:8px; flex-wrap:wrap; position:relative; z-index:1; }
      .wxa-live-pill { display:inline-flex; align-items:center; gap:6px; padding:5px 10px; border-radius:999px; border:1px solid var(--dsw-alias-border-l2); background:color-mix(in srgb, var(--dsw-alias-bg-layer-1) 78%, transparent); color:var(--dsw-alias-label-secondary); font-size:11.5px; font-weight:600; white-space:nowrap; }
      .wxa-live-dot { width:7px; height:7px; border-radius:50%; background:var(--dsw-alias-label-secondary); opacity:.65; }
      .wxa-live-pill.live { color:var(--dsw-alias-state-success-primary); border-color:color-mix(in srgb, var(--dsw-alias-state-success-primary) 32%, var(--dsw-alias-border-l2)); background:color-mix(in srgb, var(--dsw-alias-state-success-primary) 9%, var(--dsw-alias-bg-layer-1)); }
      .wxa-live-pill.live .wxa-live-dot { background:var(--dsw-alias-state-success-primary); opacity:1; box-shadow:0 0 0 3px color-mix(in srgb, var(--dsw-alias-state-success-primary) 18%, transparent); }
      .wxa-btn { height:34px; border-radius:10px; padding:0 13px; font-weight:550; transition:border-color .15s ease, color .15s ease, background .15s ease, transform .15s ease; }
      .wxa-btn:active:not(:disabled) { transform:translateY(1px); }
      .wxa-btn.primary { box-shadow:0 5px 14px color-mix(in srgb, var(--dsw-alias-brand-primary) 24%, transparent); }
      .wxa-btn-soft { background:color-mix(in srgb, var(--dsw-alias-bg-layer-1) 74%, transparent); }
      .wxa-tabs { display:flex; align-items:center; gap:4px; padding:4px; border:1px solid var(--dsw-alias-border-l1); border-radius:14px; background:var(--dsw-alias-bg-layer-2); width:fit-content; max-width:100%; overflow-x:auto; box-sizing:border-box; }
      .wxa-tab { border:none; background:transparent; color:var(--dsw-alias-label-secondary); height:34px; padding:0 15px; border-radius:10px; font-size:12.5px; font-weight:600; cursor:pointer; white-space:nowrap; display:inline-flex; align-items:center; gap:6px; transition:color .15s ease, background .15s ease; }
      .wxa-tab:hover { color:var(--dsw-alias-label-primary); }
      .wxa-tab.active { color:var(--dsw-alias-brand-primary); background:var(--dsw-alias-bg-layer-1); box-shadow:0 1px 4px rgba(0,0,0,.08); }
      .wxa-tab-count { display:inline-flex; align-items:center; justify-content:center; min-width:17px; height:17px; padding:0 5px; border-radius:999px; background:var(--dsw-alias-state-error-primary); color:#fff; font-size:10px; font-weight:700; box-sizing:border-box; }
      .wxa-card { border-radius:16px; box-shadow:0 1px 2px rgba(0,0,0,.03); }
      .wxa-card-head { padding:11px 14px; align-items:center; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 68%, var(--dsw-alias-bg-layer-1)); }
      .wxa-card-body { padding:12px 14px 14px; gap:10px; }
      .wxa-step { width:24px; height:24px; border-radius:8px; background:color-mix(in srgb, var(--dsw-alias-brand-primary) 13%, var(--dsw-alias-bg-layer-1)); color:var(--dsw-alias-brand-primary); font-size:11px; }
      .wxa-stack { display:flex; flex-direction:column; gap:14px; min-width:0; }
      .wxa-dash { display:flex; flex-direction:column; gap:12px; }
      .wxa-dash-toolbar { display:flex; align-items:flex-end; justify-content:space-between; gap:10px; flex-wrap:wrap; }
      .wxa-dash-title { margin:0; font-size:16px; line-height:1.3; font-weight:670; letter-spacing:-.01em; }
      .wxa-dash-intro .wxa-hint { margin-top:3px; }
      .wxa-dash-controls { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
      .wxa-seg { display:inline-flex; align-items:center; gap:2px; padding:3px; border:1px solid var(--dsw-alias-border-l1); border-radius:10px; background:var(--dsw-alias-bg-layer-2); }
      .wxa-seg button { border:none; background:transparent; color:var(--dsw-alias-label-secondary); border-radius:7px; padding:4px 9px; font-size:11.5px; font-weight:600; cursor:pointer; white-space:nowrap; }
      .wxa-seg button:hover { color:var(--dsw-alias-label-primary); }
      .wxa-seg button.active { background:var(--dsw-alias-bg-base); color:var(--dsw-alias-brand-primary); box-shadow:0 1px 3px rgba(0,0,0,.08); }
      .wxa-kpis { display:grid; grid-template-columns:repeat(5, minmax(0, 1fr)); gap:10px; }
      .wxa-kpi { position:relative; overflow:hidden; display:flex; flex-direction:column; gap:2px; padding:14px 15px 13px; min-width:0; border:1px solid var(--dsw-alias-border-l2); border-radius:16px; background:var(--dsw-alias-bg-layer-1); }
      .wxa-kpi::before { content:""; position:absolute; left:0; top:0; bottom:0; width:3px; background:var(--dsw-alias-border-l2); }
      .wxa-kpi.primary::before { background:var(--dsw-alias-brand-primary); }
      .wxa-kpi.warn::before { background:var(--dsw-alias-state-warn-primary); }
      .wxa-kpi.danger::before { background:var(--dsw-alias-state-error-primary); }
      .wxa-kpi.success::before { background:var(--dsw-alias-state-success-primary); }
      .wxa-kpi.accent { border-color:color-mix(in srgb, var(--dsw-alias-brand-primary) 32%, var(--dsw-alias-border-l2)); }
      .wxa-kpi-label { color:var(--dsw-alias-label-secondary); font-size:11.5px; font-weight:600; }
      .wxa-kpi-value { font-size:28px; line-height:1.2; font-weight:680; letter-spacing:-.02em; font-variant-numeric:tabular-nums; color:var(--dsw-alias-label-primary); }
      .wxa-kpi.primary .wxa-kpi-value { color:var(--dsw-alias-brand-primary); }
      .wxa-kpi.warn .wxa-kpi-value { color:var(--dsw-alias-state-warn-primary); }
      .wxa-kpi.danger .wxa-kpi-value { color:var(--dsw-alias-state-error-primary); }
      .wxa-kpi.success .wxa-kpi-value { color:var(--dsw-alias-state-success-primary); }
      .wxa-kpi.accent .wxa-kpi-value { color:var(--dsw-alias-brand-primary); }
      .wxa-kpi-hint { color:var(--dsw-alias-label-secondary); font-size:10.5px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
      .wxa-dash-layout { display:grid; grid-template-columns:minmax(0, 1fr) minmax(0, 1fr); grid-template-areas:"kpis kpis" "tasks reminders" "more more"; gap:12px; align-items:stretch; }
      .wxa-dash-layout > .wxa-kpis { grid-area:kpis; }
      .wxa-dash-grid { display:contents; }
      .wxa-dash-tasks { grid-area:tasks; min-width:0; align-self:stretch; }
      .wxa-dash-reminders { grid-area:reminders; min-width:0; align-self:stretch; }
      .wxa-dash-side { grid-area:more; display:grid; grid-template-columns:minmax(0, 1fr) minmax(0, 1fr); gap:12px; align-items:start; min-width:0; }
      .wxa-panel { display:flex; flex-direction:column; gap:10px; min-width:0; padding:14px; border:1px solid var(--dsw-alias-border-l2); border-radius:16px; background:var(--dsw-alias-bg-layer-1); }
      .wxa-panel-title { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; }
      .wxa-panel-title h4 { margin:0; font-size:13.5px; font-weight:650; }
      .wxa-task-list { display:flex; flex-direction:column; }
      .wxa-task { display:flex; align-items:flex-start; gap:10px; padding:10px 0; border-top:1px solid var(--dsw-alias-border-l1); }
      .wxa-task:first-child { border-top:none; padding-top:2px; }
      .wxa-task:last-child { padding-bottom:2px; }
      .wxa-task-check { flex:none; width:17px; height:17px; margin:2px 0 0; accent-color:var(--dsw-alias-brand-primary); cursor:pointer; border-radius:5px; }
      .wxa-task-main { flex:1; min-width:0; display:flex; flex-direction:column; gap:4px; }
      .wxa-task-text { color:var(--dsw-alias-label-primary); font-size:12.5px; line-height:1.55; overflow-wrap:anywhere; }
      .wxa-task.done .wxa-task-text { color:var(--dsw-alias-label-secondary); text-decoration:line-through; opacity:.72; }
      .wxa-task-meta { display:flex; align-items:center; flex-wrap:wrap; gap:5px 7px; color:var(--dsw-alias-label-secondary); font-size:11px; }
      .wxa-tag { display:inline-flex; align-items:center; padding:1px 7px; border-radius:999px; border:1px solid var(--dsw-alias-border-l1); background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-secondary); font-size:10.5px; font-weight:600; white-space:nowrap; }
      .wxa-tag.primary { color:var(--dsw-alias-brand-primary); border-color:color-mix(in srgb, var(--dsw-alias-brand-primary) 26%, var(--dsw-alias-border-l1)); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 9%, var(--dsw-alias-bg-base)); }
      .wxa-tag.danger { color:var(--dsw-alias-state-error-primary); border-color:color-mix(in srgb, var(--dsw-alias-state-error-primary) 28%, var(--dsw-alias-border-l1)); background:color-mix(in srgb, var(--dsw-alias-state-error-primary) 8%, var(--dsw-alias-bg-base)); }
      .wxa-tag.warn { color:var(--dsw-alias-state-warn-primary); border-color:color-mix(in srgb, var(--dsw-alias-state-warn-primary) 28%, var(--dsw-alias-border-l1)); background:color-mix(in srgb, var(--dsw-alias-state-warn-primary) 8%, var(--dsw-alias-bg-base)); }
      .wxa-link-btn { border:none; background:transparent; padding:0; color:var(--dsw-alias-brand-primary); font-size:11px; font-weight:600; cursor:pointer; }
      .wxa-link-btn:hover:not(:disabled) { text-decoration:underline; }
      .wxa-link-btn:disabled { opacity:.5; cursor:not-allowed; }
      .wxa-link-danger { color:var(--dsw-alias-state-error-primary); }
      .wxa-collapse-toggle { width:100%; box-sizing:border-box; border:0; border-bottom:1px solid var(--dsw-alias-border-l1); color:inherit; font:inherit; text-align:left; cursor:pointer; }
      .wxa-collapse-toggle:hover { background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 72%, var(--dsw-alias-bg-layer-1)); }
      .wxa-collapse-toggle:focus-visible { outline:2px solid var(--dsw-alias-brand-primary); outline-offset:-2px; }
      .wxa-collapse-title { font-size:13px; font-weight:650; color:var(--dsw-alias-label-primary); letter-spacing:.01em; }
      .wxa-collapse-caret { margin-left:auto; flex:none; color:var(--dsw-alias-label-secondary); font-size:12px; }
      .wxa-card.is-collapsed .wxa-collapse-toggle { border-bottom:none; }
      .wxa-workload { display:flex; flex-direction:column; gap:11px; }
      .wxa-work-row { display:flex; flex-direction:column; gap:5px; min-width:0; }
      .wxa-work-head { display:flex; align-items:center; justify-content:space-between; gap:8px; font-size:12px; }
      .wxa-work-name { font-weight:600; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .wxa-work-num { color:var(--dsw-alias-label-secondary); font-size:11px; white-space:nowrap; font-variant-numeric:tabular-nums; }
      .wxa-bar { height:6px; overflow:hidden; border-radius:999px; background:var(--dsw-alias-bg-layer-2); }
      .wxa-bar > span { display:block; height:100%; min-width:4px; border-radius:inherit; background:var(--dsw-alias-brand-primary); opacity:.82; }
      .wxa-work-sub { color:var(--dsw-alias-label-secondary); font-size:10.5px; }
      .wxa-month-bars { display:flex; align-items:flex-end; gap:8px; min-height:92px; padding:8px 2px 0; }
      .wxa-month { flex:1; min-width:0; display:flex; flex-direction:column; align-items:center; justify-content:flex-end; gap:4px; }
      .wxa-month-num { color:var(--dsw-alias-label-secondary); font-size:10px; font-weight:600; font-variant-numeric:tabular-nums; }
      .wxa-month-bar { width:100%; max-width:30px; min-height:6px; border-radius:6px 6px 3px 3px; background:color-mix(in srgb, var(--dsw-alias-brand-primary) 66%, transparent); }
      .wxa-month small { color:var(--dsw-alias-label-secondary); font-size:10px; white-space:nowrap; }
      .wxa-empty { display:flex; align-items:center; justify-content:center; min-height:60px; padding:18px 14px; border:1px dashed var(--dsw-alias-border-l2); border-radius:12px; background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-secondary); font-size:12px; text-align:center; }
      .wxa-alert-rule-grid { display:grid; grid-template-columns:minmax(0,1.15fr) minmax(0,1fr) minmax(0,.9fr); gap:12px; align-items:start; }
      .wxa-field-note { color:var(--dsw-alias-label-secondary); font-size:10.5px; font-weight:400; line-height:1.45; }
      .wxa-switch { display:inline-flex; align-items:center; gap:7px; color:var(--dsw-alias-label-primary); font-size:12.5px; font-weight:550; cursor:pointer; }
      .wxa-switch input { accent-color:var(--dsw-alias-brand-primary); width:15px; height:15px; }
      .wxa-alert-list { display:flex; flex-direction:column; gap:0; }
      .wxa-alert-item { display:flex; align-items:flex-start; gap:9px; padding:11px 0; border-top:1px solid var(--dsw-alias-border-l1); }
      .wxa-alert-item:first-child { border-top:none; padding-top:2px; }
      .wxa-alert-dot { flex:none; width:7px; height:7px; margin-top:7px; border-radius:50%; background:var(--dsw-alias-brand-primary); box-shadow:0 0 0 3px color-mix(in srgb, var(--dsw-alias-brand-primary) 14%, transparent); }
      .wxa-alert-item.read { opacity:.76; }
      .wxa-alert-item.read .wxa-alert-dot { background:transparent; border:1px solid var(--dsw-alias-border-l2); box-shadow:none; }
      .wxa-alert-top { display:flex; align-items:center; gap:6px; flex-wrap:wrap; }
      .wxa-alert-top .wxa-hint { font-size:11px; }
      .wxa-tabs + .wxa-status { margin-top:0; }
      @media (max-width:1120px){ .wxa-kpis { grid-template-columns:repeat(3, minmax(0, 1fr)); } }
      @media (max-width:980px){ .wxa-dash-layout { grid-template-columns:1fr; grid-template-areas:"kpis" "tasks" "reminders" "more"; } .wxa-dash-side { grid-template-columns:1fr; } .wxa-alert-rule-grid { grid-template-columns:1fr; } }
      @media (max-width:760px){ .wxa-kpis { grid-template-columns:repeat(2, minmax(0, 1fr)); } .wxa-hero { padding:16px; } .wxa-hero h1 { font-size:21px; } }
      @media (max-width:480px){ .wxa-kpis { grid-template-columns:1fr; } .wxa-hero-actions { width:100%; } }
      .wxa-task-note { color:var(--dsw-alias-label-secondary); font-size:11.5px; line-height:1.5; white-space:pre-wrap; overflow-wrap:anywhere; }
      .wxa-task.hidden-task { opacity:.62; }
      .wxa-btn-danger { color:var(--dsw-alias-state-error-primary); border-color:color-mix(in srgb, var(--dsw-alias-state-error-primary) 34%, var(--dsw-alias-border-l2)); background:var(--dsw-alias-bg-base); }
      .wxa-btn-danger:hover:not(:disabled) { color:var(--dsw-alias-state-error-primary); border-color:var(--dsw-alias-state-error-primary); }
      .wxa-icon-btn { border:none; background:transparent; color:var(--dsw-alias-label-secondary); font-size:23px; line-height:1; cursor:pointer; padding:2px 7px; border-radius:8px; }
      .wxa-icon-btn:hover { background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-primary); }
      .wxa-modal-backdrop { position:fixed; inset:0; z-index:1000; display:flex; align-items:center; justify-content:center; padding:24px; background:rgba(8,15,25,.44); backdrop-filter:blur(2px); }
      .wxa-modal { width:min(680px,100%); max-height:min(88vh,780px); overflow:auto; border:1px solid var(--dsw-alias-border-l2); border-radius:18px; background:var(--dsw-alias-bg-layer-1); box-shadow:0 24px 70px rgba(0,0,0,.28); }
      .wxa-modal-head { position:sticky; top:0; z-index:1; display:flex; align-items:center; justify-content:space-between; gap:10px; padding:14px 18px; border-bottom:1px solid var(--dsw-alias-border-l1); background:var(--dsw-alias-bg-layer-1); }
      .wxa-modal-head h3 { margin:0; font-size:15px; font-weight:670; }
      .wxa-modal-body { display:flex; flex-direction:column; gap:12px; padding:16px 18px; }
      .wxa-form-grid { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1fr) 130px; gap:10px; align-items:start; }
      .wxa-textarea { width:100%; box-sizing:border-box; min-height:72px; resize:vertical; padding:8px 9px; border-radius:8px; border:1px solid var(--dsw-alias-border-l2); background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-primary); font:inherit; font-size:13px; line-height:1.5; }
      .wxa-textarea:focus { outline:2px solid var(--dsw-alias-brand-primary); outline-offset:1px; border-color:var(--dsw-alias-brand-primary); }
      .wxa-modal-foot { position:sticky; bottom:0; display:flex; align-items:center; gap:8px; flex-wrap:wrap; padding:12px 18px; border-top:1px solid var(--dsw-alias-border-l1); background:var(--dsw-alias-bg-layer-1); }
      .wxa-report-preview { margin:0; padding:12px 14px; max-height:420px; overflow:auto; border:1px solid var(--dsw-alias-border-l1); border-radius:12px; background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-primary); font-size:12px; line-height:1.65; white-space:pre-wrap; word-break:break-word; font-family:inherit; }
      .wxa-attach-toolbar { display:grid; grid-template-columns:1.2fr .65fr .75fr .85fr .85fr auto; gap:8px; align-items:end; }
      .wxa-attach-toolbar .wxa-field { min-width:0; }
      .wxa-attach-toolbar .wxa-actions { justify-content:flex-end; }
      .wxa-attach-grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(230px,1fr)); gap:12px; }
      .wxa-attach-card { display:flex; flex-direction:column; min-width:0; overflow:hidden; border:1px solid var(--dsw-alias-border-l2); border-radius:14px; background:var(--dsw-alias-bg-layer-1); }
      .wxa-attach-card.missing { border-color:color-mix(in srgb, var(--dsw-alias-state-error-primary) 30%, var(--dsw-alias-border-l2)); }
      .wxa-attach-thumb { display:flex; align-items:center; justify-content:center; height:132px; overflow:hidden; background:var(--dsw-alias-bg-layer-2); text-decoration:none; border-bottom:1px solid var(--dsw-alias-border-l1); }
      .wxa-attach-thumb img { width:100%; height:100%; object-fit:cover; transition:transform .2s ease; }
      .wxa-attach-thumb:hover img { transform:scale(1.03); }
      .wxa-attach-file-thumb { height:132px; display:flex; align-items:center; justify-content:center; background:color-mix(in srgb, var(--dsw-alias-brand-primary) 8%, var(--dsw-alias-bg-layer-2)); color:var(--dsw-alias-brand-primary); font-size:17px; font-weight:700; letter-spacing:.05em; border-bottom:1px solid var(--dsw-alias-border-l1); }
      .wxa-attach-card.missing .wxa-attach-file-thumb { color:var(--dsw-alias-state-error-primary); background:color-mix(in srgb, var(--dsw-alias-state-error-primary) 7%, var(--dsw-alias-bg-layer-2)); }
      .wxa-attach-body { display:flex; flex-direction:column; gap:5px; padding:10px 11px 11px; min-width:0; }
      .wxa-attach-title { font-size:12.5px; font-weight:600; line-height:1.45; word-break:break-all; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; }
      .wxa-attach-meta { font-size:10.5px; color:var(--dsw-alias-label-secondary); line-height:1.45; word-break:break-word; }
      .wxa-attach-ocr { font-size:11px; color:var(--dsw-alias-label-secondary); line-height:1.45; background:var(--dsw-alias-bg-base); border:1px solid var(--dsw-alias-border-l1); border-radius:8px; padding:5px 7px; word-break:break-word; max-height:72px; overflow:auto; white-space:pre-wrap; }
      .wxa-attach-card .wxa-actions { margin-top:2px; }
      @media (max-width:1100px){ .wxa-attach-toolbar { grid-template-columns:repeat(3, minmax(0, 1fr)); } .wxa-attach-toolbar .wxa-actions { grid-column:1 / -1; justify-content:flex-start; } }
      @media (max-width:640px){ .wxa-attach-toolbar { grid-template-columns:1fr 1fr; } .wxa-form-grid { grid-template-columns:1fr; } }
      .wxa-tag.c-green { color:#16794a; border-color:color-mix(in srgb, #22a06b 30%, var(--dsw-alias-border-l1)); background:color-mix(in srgb, #22a06b 9%, var(--dsw-alias-bg-base)); }
      .wxa-tag.c-orange { color:#a95b08; border-color:color-mix(in srgb, #e08a1e 32%, var(--dsw-alias-border-l1)); background:color-mix(in srgb, #e08a1e 10%, var(--dsw-alias-bg-base)); }
      .wxa-tag.c-purple { color:#7642c4; border-color:color-mix(in srgb, #8b5cf6 30%, var(--dsw-alias-border-l1)); background:color-mix(in srgb, #8b5cf6 9%, var(--dsw-alias-bg-base)); }
      .wxa-rule-list { display:flex; flex-direction:column; gap:10px; }
      .wxa-rule-card { --rule-color:#3b82f6; border:1px solid var(--dsw-alias-border-l2); border-left:3px solid var(--rule-color); border-radius:13px; padding:11px 12px 12px; background:var(--dsw-alias-bg-layer-1); display:flex; flex-direction:column; gap:9px; }
      .wxa-rule-card.c-green { --rule-color:#22a06b; }
      .wxa-rule-card.c-orange { --rule-color:#e08a1e; }
      .wxa-rule-card.c-red { --rule-color:#e05252; }
      .wxa-rule-card.c-purple { --rule-color:#8b5cf6; }
      .wxa-rule-head { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
      .wxa-rule-name { flex:1 1 180px; min-width:130px; font-weight:600; }
      .wxa-inline-field { display:inline-flex; align-items:center; gap:5px; color:var(--dsw-alias-label-secondary); font-size:11.5px; font-weight:550; white-space:nowrap; }
      .wxa-inline-field .wxa-select { height:32px; min-width:76px; padding:0 7px; font-size:12px; }
      .wxa-rule-targets { display:flex; align-items:center; flex-wrap:wrap; gap:5px 10px; padding-top:2px; }
      .wxa-target-check { display:inline-flex; align-items:center; gap:4px; font-size:11.5px; color:var(--dsw-alias-label-primary); cursor:pointer; }
      .wxa-target-check input { accent-color:var(--dsw-alias-brand-primary); width:13px; height:13px; }
      .wxa-rule-preview-inline { display:flex; flex-direction:column; gap:5px; padding:8px 9px; border-radius:9px; background:var(--dsw-alias-bg-base); border:1px dashed var(--dsw-alias-border-l2); }
      .wxa-rule-samples { display:flex; flex-direction:column; gap:3px; }
      .wxa-rule-sample { font-size:11px; color:var(--dsw-alias-label-secondary); line-height:1.55; overflow-wrap:anywhere; }
      .wxa-rule-preview-list { display:flex; flex-direction:column; gap:10px; }
      .wxa-rule-preview { border-left:3px solid var(--dsw-alias-brand-primary); padding:8px 11px; border-radius:0 10px 10px 0; background:var(--dsw-alias-bg-base); display:flex; flex-direction:column; gap:5px; }
      .wxa-rule-preview.c-green { border-left-color:#22a06b; }
      .wxa-rule-preview.c-orange { border-left-color:#e08a1e; }
      .wxa-rule-preview.c-red { border-left-color:#e05252; }
      .wxa-rule-preview.c-purple { border-left-color:#8b5cf6; }
      .wxa-report-heading { display:flex; align-items:center; gap:8px; flex-wrap:wrap; min-width:0; }
      .wxa-health-list { display:flex; flex-direction:column; gap:9px; }
      .wxa-health-row { border:1px solid var(--dsw-alias-border-l1); border-radius:11px; padding:9px 11px; background:var(--dsw-alias-bg-base); display:flex; flex-direction:column; gap:5px; }
      .wxa-health-head { display:flex; align-items:center; justify-content:space-between; gap:8px; }
      .wxa-health-head strong { font-size:12.5px; }
      .wxa-health-missing { font-size:11.5px; color:var(--dsw-alias-state-warn-primary); line-height:1.55; overflow-wrap:anywhere; }
      .wxa-rule-card .wxa-alert-rule-grid { grid-template-columns:repeat(3, minmax(0, 1fr)); }
      @media (max-width:980px){ .wxa-rule-card .wxa-alert-rule-grid { grid-template-columns:1fr; } }
      .wxa-help-cards { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:10px; }
      .wxa-help-card { padding:12px 14px; border:1px solid var(--dsw-alias-border-l1); border-radius:12px; background:var(--dsw-alias-bg-base); }
      .wxa-help-card h4 { margin:0 0 7px; font-size:13px; color:var(--dsw-alias-label-primary); }
      .wxa-help-list { margin:0; padding-left:19px; display:flex; flex-direction:column; gap:4px; color:var(--dsw-alias-label-secondary); font-size:12px; line-height:1.75; }
      .wxa-help-list li::marker { color:var(--dsw-alias-brand-primary); font-weight:600; }
      @media (max-width:900px){ .wxa-help-cards { grid-template-columns:1fr; } }

      /* 2026-12 color refinement: per-area accents, tinted surfaces and clearer hierarchy */
      .wxa-page {
        --wxa-blue:#2f6ff2; --wxa-teal:#0f9b8d; --wxa-amber:#dd8820; --wxa-violet:#7b5ce3;
        --wxa-cyan:#159fbe; --wxa-rose:#d05a76; --wxa-indigo:#5667dc; --wxa-green:#2c9b68;
        gap:16px;
      }
      .wxa-main {
        background:
          radial-gradient(920px 420px at 90% -12%, color-mix(in srgb, #7564e8 6%, transparent), transparent 74%),
          radial-gradient(760px 360px at 4% 2%, color-mix(in srgb, #14a5be 4%, transparent), transparent 74%);
      }
      .wxa-hero {
        border-color:color-mix(in srgb, var(--wxa-blue) 24%, var(--dsw-alias-border-l2));
        background:
          radial-gradient(380px 240px at 94% -26%, color-mix(in srgb, var(--wxa-violet) 22%, transparent), transparent 72%),
          radial-gradient(330px 220px at 0% 128%, color-mix(in srgb, var(--wxa-cyan) 15%, transparent), transparent 74%),
          linear-gradient(128deg, color-mix(in srgb, var(--wxa-blue) 11%, var(--dsw-alias-bg-layer-1)) 0%, var(--dsw-alias-bg-layer-1) 48%, color-mix(in srgb, var(--wxa-violet) 8%, var(--dsw-alias-bg-layer-1)) 100%);
        box-shadow:0 10px 28px color-mix(in srgb, var(--wxa-blue) 8%, transparent);
      }
      .wxa-hero::before { content:""; position:absolute; left:0; right:0; top:0; height:3px; background:linear-gradient(90deg, var(--wxa-blue) 0%, var(--wxa-violet) 46%, var(--wxa-cyan) 100%); opacity:.9; pointer-events:none; }
      .wxa-hero::after { right:-72px; top:-108px; width:370px; height:370px; background:radial-gradient(circle at 35% 35%, color-mix(in srgb, var(--wxa-violet) 17%, transparent), transparent 68%); }
      .wxa-logo { background:linear-gradient(145deg, var(--wxa-blue), #7b5ce3); box-shadow:0 10px 24px color-mix(in srgb, var(--wxa-violet) 28%, transparent); }
      .wxa-eyebrow { color:color-mix(in srgb, var(--wxa-blue) 68%, var(--dsw-alias-label-primary)); }
      .wxa-btn { background:color-mix(in srgb, var(--dsw-alias-bg-layer-1) 66%, var(--dsw-alias-bg-base)); }
      .wxa-btn:hover:not(:disabled) { background:color-mix(in srgb, var(--wxa-blue) 7%, var(--dsw-alias-bg-base)); }
      .wxa-btn.primary {
        background:linear-gradient(135deg, var(--wxa-blue) 0%, color-mix(in srgb, var(--wxa-violet) 48%, var(--wxa-blue)) 100%);
        box-shadow:0 7px 17px color-mix(in srgb, var(--wxa-blue) 26%, transparent);
      }
      .wxa-btn.primary:hover:not(:disabled) { background:linear-gradient(135deg, color-mix(in srgb, var(--wxa-blue) 88%, #000) 0%, color-mix(in srgb, var(--wxa-violet) 70%, var(--wxa-blue)) 100%); color:var(--dsw-alias-bg-base); }
      .wxa-btn-soft { background:color-mix(in srgb, var(--wxa-blue) 6%, var(--dsw-alias-bg-layer-1)); border-color:color-mix(in srgb, var(--wxa-blue) 22%, var(--dsw-alias-border-l2)); color:color-mix(in srgb, var(--wxa-blue) 66%, var(--dsw-alias-label-primary)); }
      .wxa-btn-tint { background:color-mix(in srgb, var(--wxa-teal) 8%, var(--dsw-alias-bg-base)); border-color:color-mix(in srgb, var(--wxa-teal) 30%, var(--dsw-alias-border-l2)); color:color-mix(in srgb, var(--wxa-teal) 68%, var(--dsw-alias-label-primary)); font-weight:600; }
      .wxa-btn-tint:hover:not(:disabled) { background:color-mix(in srgb, var(--wxa-teal) 13%, var(--dsw-alias-bg-base)); border-color:var(--wxa-teal); color:color-mix(in srgb, var(--wxa-teal) 72%, var(--dsw-alias-label-primary)); }
      .wxa-tabs { gap:5px; border-color:color-mix(in srgb, var(--wxa-blue) 15%, var(--dsw-alias-border-l1)); background:color-mix(in srgb, var(--wxa-blue) 4%, var(--dsw-alias-bg-layer-2)); }
      .wxa-tab { --tab-accent:var(--wxa-blue); gap:7px; padding:0 13px; }
      .wxa-tab.tone-blue { --tab-accent:var(--wxa-blue); }
      .wxa-tab.tone-teal { --tab-accent:var(--wxa-teal); }
      .wxa-tab.tone-amber { --tab-accent:var(--wxa-amber); }
      .wxa-tab.tone-violet { --tab-accent:var(--wxa-violet); }
      .wxa-tab.tone-cyan { --tab-accent:var(--wxa-cyan); }
      .wxa-tab.tone-rose { --tab-accent:var(--wxa-rose); }
      .wxa-tab.tone-indigo { --tab-accent:var(--wxa-indigo); }
      .wxa-tab.tone-green { --tab-accent:var(--wxa-green); }
      .wxa-tab::before { content:""; flex:none; width:8px; height:8px; border-radius:3px; background:color-mix(in srgb, var(--tab-accent) 56%, var(--dsw-alias-label-secondary)); opacity:.8; transition:background .15s ease, box-shadow .15s ease, transform .15s ease; }
      .wxa-tab:hover::before { opacity:1; transform:rotate(12deg); }
      .wxa-tab.active { color:color-mix(in srgb, var(--tab-accent) 68%, var(--dsw-alias-label-primary)); background:linear-gradient(135deg, color-mix(in srgb, var(--tab-accent) 12%, var(--dsw-alias-bg-layer-1)), var(--dsw-alias-bg-layer-1)); box-shadow:inset 0 0 0 1px color-mix(in srgb, var(--tab-accent) 23%, transparent), 0 2px 7px rgba(15,23,42,.08); }
      .wxa-tab.active::before { background:var(--tab-accent); opacity:1; box-shadow:0 0 0 3px color-mix(in srgb, var(--tab-accent) 16%, transparent); transform:none; }
      .wxa-card { --card-accent:var(--wxa-blue); border-color:color-mix(in srgb, var(--card-accent) 15%, var(--dsw-alias-border-l2)); box-shadow:0 2px 10px rgba(15,23,42,.035); transition:border-color .16s ease, box-shadow .16s ease; }
      .wxa-card:hover { border-color:color-mix(in srgb, var(--card-accent) 28%, var(--dsw-alias-border-l2)); box-shadow:0 5px 16px rgba(15,23,42,.06); }
      .wxa-card.tone-blue { --card-accent:var(--wxa-blue); }
      .wxa-card.tone-teal { --card-accent:var(--wxa-teal); }
      .wxa-card.tone-amber { --card-accent:var(--wxa-amber); }
      .wxa-card.tone-violet { --card-accent:var(--wxa-violet); }
      .wxa-card.tone-cyan { --card-accent:var(--wxa-cyan); }
      .wxa-card.tone-rose { --card-accent:var(--wxa-rose); }
      .wxa-card.tone-indigo { --card-accent:var(--wxa-indigo); }
      .wxa-card.tone-green { --card-accent:var(--wxa-green); }
      .wxa-card-head { background:linear-gradient(90deg, color-mix(in srgb, var(--card-accent) 10%, var(--dsw-alias-bg-layer-1)) 0%, var(--dsw-alias-bg-layer-1) 72%); border-bottom-color:color-mix(in srgb, var(--card-accent) 13%, var(--dsw-alias-border-l1)); }
      .wxa-step { background:color-mix(in srgb, var(--card-accent) 14%, var(--dsw-alias-bg-layer-1)); color:color-mix(in srgb, var(--card-accent) 74%, var(--dsw-alias-label-primary)); box-shadow:inset 0 0 0 1px color-mix(in srgb, var(--card-accent) 20%, transparent); }
      .wxa-card h3 { letter-spacing:.015em; }
      .wxa-panel { border-color:color-mix(in srgb, var(--card-accent, var(--wxa-blue)) 11%, var(--dsw-alias-border-l2)); background:color-mix(in srgb, var(--dsw-alias-bg-layer-1) 88%, var(--dsw-alias-bg-base)); }
      .wxa-panel-title h4::before { content:""; display:inline-block; width:6px; height:6px; margin-right:6px; border-radius:50%; vertical-align:1px; background:var(--card-accent, var(--wxa-blue)); box-shadow:0 0 0 3px color-mix(in srgb, var(--card-accent, var(--wxa-blue)) 12%, transparent); }
      .wxa-kpi { --kpi-accent:var(--wxa-blue); background:linear-gradient(155deg, color-mix(in srgb, var(--kpi-accent) 6%, var(--dsw-alias-bg-layer-1)), var(--dsw-alias-bg-layer-1) 58%); transition:transform .16s ease, box-shadow .16s ease, border-color .16s ease; }
      .wxa-kpi::before { width:4px; background:var(--kpi-accent); }
      .wxa-kpi::after { content:""; position:absolute; right:-30px; top:-38px; width:112px; height:112px; border-radius:50%; background:color-mix(in srgb, var(--kpi-accent) 10%, transparent); pointer-events:none; }
      .wxa-kpi > * { position:relative; z-index:1; }
      .wxa-kpi:hover { transform:translateY(-2px); border-color:color-mix(in srgb, var(--kpi-accent) 28%, var(--dsw-alias-border-l2)); box-shadow:0 8px 20px color-mix(in srgb, var(--kpi-accent) 10%, transparent); }
      .wxa-kpi.primary { --kpi-accent:var(--wxa-blue); }
      .wxa-kpi.warn { --kpi-accent:var(--wxa-amber); }
      .wxa-kpi.danger { --kpi-accent:var(--wxa-rose); }
      .wxa-kpi.success { --kpi-accent:var(--wxa-green); }
      .wxa-kpi.accent { --kpi-accent:var(--wxa-violet); }
      .wxa-status.wxa-success { border-color:color-mix(in srgb, var(--wxa-green) 28%, var(--dsw-alias-border-l1)); background:color-mix(in srgb, var(--wxa-green) 7%, var(--dsw-alias-bg-base)); color:color-mix(in srgb, var(--wxa-green) 68%, var(--dsw-alias-label-primary)); }
      .wxa-status.wxa-error { border-color:color-mix(in srgb, var(--wxa-rose) 28%, var(--dsw-alias-border-l1)); background:color-mix(in srgb, var(--wxa-rose) 7%, var(--dsw-alias-bg-base)); color:color-mix(in srgb, var(--wxa-rose) 70%, var(--dsw-alias-label-primary)); }
      .wxa-status.wxa-warn { border-color:color-mix(in srgb, var(--wxa-amber) 28%, var(--dsw-alias-border-l1)); background:color-mix(in srgb, var(--wxa-amber) 7%, var(--dsw-alias-bg-base)); color:color-mix(in srgb, var(--wxa-amber) 68%, var(--dsw-alias-label-primary)); }
      .wxa-search-item { border-left:3px solid color-mix(in srgb, var(--wxa-indigo) 60%, var(--dsw-alias-border-l1)); background:linear-gradient(90deg, color-mix(in srgb, var(--wxa-indigo) 4%, var(--dsw-alias-bg-base)), var(--dsw-alias-bg-base) 56%); }
      .wxa-search-meta strong { color:color-mix(in srgb, var(--wxa-indigo) 55%, var(--dsw-alias-label-primary)); }
      .wxa-attach-card { --attach-accent:var(--wxa-cyan); border-top:3px solid color-mix(in srgb, var(--attach-accent) 52%, transparent); }
      .wxa-attach-card.kind-file { --attach-accent:var(--wxa-violet); }
      .wxa-attach-card.missing { --attach-accent:var(--dsw-alias-state-error-primary); }
      .wxa-attach-card.kind-file .wxa-attach-file-thumb { background:color-mix(in srgb, var(--wxa-violet) 8%, var(--dsw-alias-bg-layer-2)); color:color-mix(in srgb, var(--wxa-violet) 74%, var(--dsw-alias-label-primary)); }
      .wxa-attach-card.missing.kind-file .wxa-attach-file-thumb { color:var(--dsw-alias-state-error-primary); background:color-mix(in srgb, var(--dsw-alias-state-error-primary) 7%, var(--dsw-alias-bg-layer-2)); }
      .wxa-attach-thumb { background:color-mix(in srgb, var(--wxa-cyan) 5%, var(--dsw-alias-bg-layer-2)); }
      .wxa-help-card { --help-accent:var(--wxa-blue); border-left:3px solid var(--help-accent); background:linear-gradient(135deg, color-mix(in srgb, var(--help-accent) 5%, var(--dsw-alias-bg-base)), var(--dsw-alias-bg-base) 58%); }
      .wxa-help-card.tone-blue { --help-accent:var(--wxa-blue); }
      .wxa-help-card.tone-teal { --help-accent:var(--wxa-teal); }
      .wxa-help-card.tone-amber { --help-accent:var(--wxa-amber); }
      .wxa-help-card.tone-violet { --help-accent:var(--wxa-violet); }
      .wxa-help-card.tone-cyan { --help-accent:var(--wxa-cyan); }
      .wxa-help-card.tone-rose { --help-accent:var(--wxa-rose); }
      .wxa-help-card.tone-indigo { --help-accent:var(--wxa-indigo); }
      .wxa-help-card h4 { color:color-mix(in srgb, var(--help-accent) 66%, var(--dsw-alias-label-primary)); }
      .wxa-help-card .wxa-panel-title h4::before, .wxa-help-card h4::before { background:var(--help-accent); box-shadow:none; }
      .wxa-rule-card { background:linear-gradient(140deg, color-mix(in srgb, var(--rule-color) 5%, var(--dsw-alias-bg-layer-1)), var(--dsw-alias-bg-layer-1) 58%); }
      .wxa-report-preview { border-left:3px solid color-mix(in srgb, var(--wxa-violet) 55%, var(--dsw-alias-border-l1)); background:linear-gradient(90deg, color-mix(in srgb, var(--wxa-violet) 3%, var(--dsw-alias-bg-base)), var(--dsw-alias-bg-base) 45%); }
      .wxa-modal { border-color:color-mix(in srgb, var(--wxa-blue) 22%, var(--dsw-alias-border-l2)); }
      .wxa-modal-head { background:linear-gradient(90deg, color-mix(in srgb, var(--wxa-blue) 8%, var(--dsw-alias-bg-layer-1)), var(--dsw-alias-bg-layer-1) 70%); }
      .wxa-dash-reminders { border-left:3px solid color-mix(in srgb, var(--wxa-amber) 58%, var(--dsw-alias-border-l1)); }
      .wxa-dash-alert-list { display:grid; grid-template-columns:repeat(auto-fit, minmax(260px, 1fr)); gap:8px; align-items:stretch; }
      .wxa-dash-alert-list .wxa-alert-item { box-sizing:border-box; padding:10px 11px; border:1px solid var(--dsw-alias-border-l1); border-radius:12px; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 48%, var(--dsw-alias-bg-layer-1)); opacity:1; }
      .wxa-dash-alert-list .wxa-alert-item:first-child { padding-top:10px; border-top:1px solid var(--dsw-alias-border-l1); }
      .wxa-dash-alert-list .wxa-alert-item.read { opacity:.86; background:color-mix(in srgb, var(--dsw-alias-bg-layer-2) 28%, var(--dsw-alias-bg-layer-1)); }
      .wxa-dash-alert-list .wxa-alert-dot { margin-top:5px; }
      .wxa-dash-alert-list .wxa-task-text { display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; font-size:12.3px; line-height:1.55; }
      .wxa-dash-alert-meta { color:var(--dsw-alias-label-secondary); font-size:10.8px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .wxa-dash-alert-list .wxa-actions { gap:6px; flex-wrap:wrap; }
      .wxa-dash-alert-list .wxa-link-btn { padding:3px 9px; border:1px solid var(--dsw-alias-border-l1); border-radius:7px; background:var(--dsw-alias-bg-base); font-size:10.5px; line-height:1.45; }
      .wxa-dash-alert-list .wxa-link-btn:hover:not(:disabled) { text-decoration:none; border-color:color-mix(in srgb, var(--dsw-alias-brand-primary) 36%, var(--dsw-alias-border-l1)); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 6%, var(--dsw-alias-bg-base)); }
      .wxa-dash-tasks .wxa-empty { flex:1; min-height:120px; }
      .wxa-dash-reminders > .wxa-empty { flex:1; }
      .wxa-rules-subtabs { display:flex; align-items:center; gap:10px; flex-wrap:wrap; align-self:flex-start; width:100%; padding:0; border:none; border-radius:0; background:transparent; }
      .wxa-rules-subtabs button { display:inline-flex; align-items:center; justify-content:center; min-height:44px; padding:0 22px; border:1px solid color-mix(in srgb, var(--wxa-amber) 38%, var(--dsw-alias-border-l2)); border-radius:12px; background:linear-gradient(135deg, color-mix(in srgb, var(--wxa-amber) 13%, var(--dsw-alias-bg-layer-1)), var(--dsw-alias-bg-layer-1)); color:var(--dsw-alias-label-primary); font-size:14px; font-weight:680; letter-spacing:.01em; box-shadow:0 2px 8px color-mix(in srgb, var(--wxa-amber) 11%, transparent); transition:transform .15s ease, box-shadow .15s ease, border-color .15s ease, background .15s ease; }
      .wxa-rules-subtabs button:hover:not(:disabled) { color:var(--dsw-alias-label-primary); border-color:color-mix(in srgb, var(--wxa-amber) 62%, var(--dsw-alias-border-l2)); background:linear-gradient(135deg, color-mix(in srgb, var(--wxa-amber) 20%, var(--dsw-alias-bg-layer-1)), var(--dsw-alias-bg-layer-1)); transform:translateY(-1px); }
      .wxa-rules-subtabs button.active { color:#fff; border-color:transparent; background:linear-gradient(135deg, var(--wxa-amber) 0%, color-mix(in srgb, var(--wxa-amber) 62%, var(--wxa-violet)) 100%); box-shadow:0 8px 18px color-mix(in srgb, var(--wxa-amber) 32%, transparent); }
      .wxa-rules-subtabs button.active:hover:not(:disabled) { color:#fff; border-color:transparent; background:linear-gradient(135deg, var(--wxa-amber) 0%, color-mix(in srgb, var(--wxa-amber) 62%, var(--wxa-violet)) 100%); }
      @media (prefers-reduced-motion: reduce) {
        .wxa-kpi, .wxa-card, .wxa-tab::before, .wxa-btn, .wxa-attach-thumb img { transition:none !important; }
        .wxa-kpi:hover { transform:none; }
      }
    `;

    async function apiGet(path, signal) {
      const res = await fetch(API + path, {
        credentials: 'same-origin',
        headers: { accept: 'application/json' },
        signal,
      });
      let data = null;
      try { data = await res.json(); } catch { data = null; }
      if (!res.ok) throw new Error((data && data.error && data.error.message) || `HTTP ${res.status}`);
      return data || { ok: false, error: { code: 'bad_response', message: '响应为空' } };
    }

    async function apiPost(path, body) {
      const res = await fetch(API + path, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body || {}),
      });
      let data = null;
      try { data = await res.json(); } catch { data = null; }
      if (!res.ok) throw new Error((data && data.error && data.error.message) || `HTTP ${res.status}`);
      return data || { ok: false, error: { code: 'bad_response', message: '响应为空' } };
    }

    function targetKey(t) {
      return t && t.username ? `u:${t.username}` : `n:${t && t.name}`;
    }

    function sameTarget(a, b) {
      return targetKey(a) === targetKey(b);
    }

    function maskUsername(username) {
      const text = String(username || '');
      if (text.length <= 6) return '***';
      return `${text.slice(0, 4)}…${text.slice(-4)}`;
    }

    function mediaLine(media) {
      if (!media || typeof media !== 'object') return '';
      const parts = [];
      const imgNew = Number(media.images_extracted || 0);
      const imgCached = Number(media.images_cached || 0);
      const imgMiss = Number(media.images_unavailable || 0);
      if (imgNew || imgCached || imgMiss) parts.push(`图片 新增 ${imgNew} / 复用 ${imgCached} / 未取到 ${imgMiss}`);
      const fileNew = Number(media.files_extracted || 0);
      const fileCached = Number(media.files_cached || 0);
      const fileMiss = Number(media.files_unavailable || 0);
      if (fileNew || fileCached || fileMiss) parts.push(`文件 新增 ${fileNew} / 复用 ${fileCached} / 未取到 ${fileMiss}`);
      const errCount = Array.isArray(media.errors) ? media.errors.length : Number(media.errors || 0);
      if (errCount) parts.push(`附件异常 ${errCount} 条`);
      return parts.join('；');
    }

    function formatRunResult(result) {
      if (!result || result.ok === false) {
        const err = result && result.error;
        return (err && (err.code ? `${err.code}: ${err.message}` : err.message)) || '提取失败';
      }
      const lines = [`提取完成：共 ${result.total_messages || 0} 条消息，写入/更新 ${result.total_files_written || 0} 个文件`];
      for (const item of result.results || []) {
        const kind = item.type === 'group' ? '群' : '好友';
        lines.push(`- ${item.target}（${kind}）${item.since} ~ ${item.until}：${item.message_count} 条`);
        const media = mediaLine(item.media);
        if (media) lines.push(`  · ${media}`);
        for (const f of (item.files || []).slice(0, 5)) lines.push(`  · ${f.date}.md [${f.status}]`);
        if ((item.files || []).length > 5) lines.push(`  · 其余 ${item.files.length - 5} 个日文件略`);
        if (item.range_file) lines.push(`  · 区间导出 [${item.range_status || 'created'}]：${item.range_file}`);
        if (Array.isArray(item.warnings) && item.warnings.length) lines.push(`  · 警告：${item.warnings.join('；')}`);
      }
      return lines.join('\n');
    }

    function CatalogList({ title, hint, query, onQuery, data, isSelected, onToggle, disabled, emptyHint, totalCount, onMore, loadingMore }) {
      const items = (data && data.items) || [];
      const total = data ? (data.total_matched ?? 0) : 0;
      const loading = data && data.loading;
      const error = data && data.error;
      const statusText = loading
        ? '加载中…'
        : (error ? `加载失败：${error}` : (items.length === 0 ? (emptyHint || '没有匹配结果') : `匹配 ${total} 个，显示前 ${items.length} 个`));
      return h('div', { className: 'wxa-catalog' },
        h('div', { className: 'wxa-section-title' },
          h('h4', null, title),
          h('span', { className: 'wxa-muted' }, totalCount != null ? `共 ${totalCount} 个` : '')
        ),
        h('input', {
          className: 'wxa-input',
          type: 'search',
          value: query,
          placeholder: hint,
          'aria-label': hint,
          disabled: disabled,
          onChange: (e) => onQuery(e.target.value),
        }),
        h('p', { className: 'wxa-hint' }, statusText),
        items.length > 0 ? h('div', { className: 'wxa-list' },
          items.map((item) => {
            const checked = isSelected(item);
            return h('label', { key: item.username, className: 'wxa-item' },
              h('input', {
                type: 'checkbox',
                checked,
                disabled: disabled,
                onChange: () => onToggle(item),
              }),
              h('span', { className: 'wxa-item-name', title: `${item.name}（${maskUsername(item.username)}）` }, item.name),
              h('span', { className: 'wxa-muted' }, maskUsername(item.username))
            );
          })
        ) : null,
        items.length > 0 && total > items.length && onMore
          ? h('button', {
              type: 'button',
              className: 'wxa-btn',
              onClick: onMore,
              disabled: Boolean(disabled) || Boolean(loadingMore),
            }, loadingMore ? '加载中…' : `加载更多（已显示 ${items.length} / 共 ${total}）`)
          : null
      );
    }

    function accentTone(title) {
      const text = String(title || '');
      if (/提醒|到期/.test(text)) return 'amber';
      if (/报告|周报|日报|推送|AI/.test(text)) return 'violet';
      if (/附件/.test(text)) return 'cyan';
      if (/备份|健康|索引|维护/.test(text)) return 'rose';
      if (/搜索|摘要/.test(text)) return 'indigo';
      if (/使用说明|快速开始|安全边界|常见问题/.test(text)) return 'green';
      if (/看板|概览/.test(text)) return 'blue';
      if (/归档|设置|目标|账号|监控|日期|执行记录/.test(text)) return 'teal';
      return 'blue';
    }

    function Section({ step, title, hint, children, collapsible = false, open = true, onToggle }) {
      if (collapsible) {
        return h('section', { className: `wxa-card tone-${accentTone(title)} ${open ? 'is-open' : 'is-collapsed'}` },
          h('button', {
            type: 'button', className: 'wxa-card-head wxa-collapse-toggle',
            'aria-expanded': open, 'aria-label': `${open ? '收起' : '展开'}${title}`,
            title: open ? '点击收起' : '点击展开',
            onClick: onToggle,
          },
            step ? h('span', { className: 'wxa-step', 'aria-hidden': true }, step) : null,
            h('span', { className: 'wxa-collapse-title' }, title),
            h('span', { className: 'wxa-collapse-caret', 'aria-hidden': true }, open ? '▴' : '▾')
          ),
          open
            ? h('div', { className: 'wxa-card-body' },
                hint ? h('p', { className: 'wxa-hint' }, hint) : null,
                children
              )
            : null
        );
      }
      return h('section', { className: `wxa-card tone-${accentTone(title)}` },
        h('div', { className: 'wxa-card-head' },
          step ? h('span', { className: 'wxa-step', 'aria-hidden': true }, step) : null,
          h('div', { className: 'wxa-card-titles' },
            h('h3', null, title),
            hint ? h('p', { className: 'wxa-hint' }, hint) : null
          )
        ),
        h('div', { className: 'wxa-card-body' }, children)
      );
    }

    function WechatArchivePanelImpl(props) {
      const [settings, setSettings] = useState(null);
      const [accounts, setAccounts] = useState([]);
      const [watcher, setWatcher] = useState(null);
      const [notice, setNotice] = useState(null);
      const [runText, setRunText] = useState('');
      const [busy, setBusy] = useState('');
      const [groupQuery, setGroupQuery] = useState('');
      const [friendQuery, setFriendQuery] = useState('');
      const [groupData, setGroupData] = useState({ items: [], total_matched: 0, loading: false, error: '', counts: {} });
      const [friendData, setFriendData] = useState({ items: [], total_matched: 0, loading: false, error: '', counts: {} });
      const [groupLoadingMore, setGroupLoadingMore] = useState(false);
      const [friendLoadingMore, setFriendLoadingMore] = useState(false);
      const [catalogAccount, setCatalogAccount] = useState(null);
      const [intervalValue, setIntervalValue] = useState('10');
      const [intervalUnit, setIntervalUnit] = useState('seconds');
      const [searchQuery, setSearchQuery] = useState('');
      const [searchResults, setSearchResults] = useState(null);
      const [searchLoading, setSearchLoading] = useState(false);
      const [searchError, setSearchError] = useState('');
      const [activeTab, setActiveTab] = useState('dashboard');
      const [dashboard, setDashboard] = useState(null);
      const [dashboardDays, setDashboardDays] = useState(30);
      const [dashboardLoading, setDashboardLoading] = useState(false);
      const [dashboardError, setDashboardError] = useState('');
      const [dashboardTick, setDashboardTick] = useState(0);
      const [taskFilter, setTaskFilter] = useState('all');
      const [alerts, setAlerts] = useState(null);
      const [alertsLoading, setAlertsLoading] = useState(false);
      const [alertsError, setAlertsError] = useState('');
      const [alertsTick, setAlertsTick] = useState(0);
      const [alertKeywordsText, setAlertKeywordsText] = useState('');
      const [alertExcludeText, setAlertExcludeText] = useState('');
      const [alertExcludeSendersText, setAlertExcludeSendersText] = useState('');
      const [alertBusy, setAlertBusy] = useState('');
      const [taskEditor, setTaskEditor] = useState(null);
      const [taskBusy, setTaskBusy] = useState(false);
      const [pushStatus, setPushStatus] = useState(null);
      const [reportKind, setReportKind] = useState('daily');
      const [reportDate, setReportDate] = useState(() => new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10));
      const [reportLoading, setReportLoading] = useState(false);
      const [reportError, setReportError] = useState('');
      const [reportResult, setReportResult] = useState(null);
      const [pushPreview, setPushPreview] = useState(null);
      const [pushLoading, setPushLoading] = useState(false);
      const [attachmentFilters, setAttachmentFilters] = useState({ target: '', kind: 'all', status: 'all', since: '', until: '' });
      const [attachments, setAttachments] = useState(null);
      const [attachmentTargets, setAttachmentTargets] = useState([]);
      const [attachmentsLoading, setAttachmentsLoading] = useState(false);
      const [attachmentsError, setAttachmentsError] = useState('');
      const [attachmentBusyKey, setAttachmentBusyKey] = useState('');
      const [attachmentExportBusy, setAttachmentExportBusy] = useState(false);
      const [attachmentExportPath, setAttachmentExportPath] = useState('');
      const [attachmentTick, setAttachmentTick] = useState(0);
      const [alertRulesDraft, setAlertRulesDraft] = useState([]);
      const [alertPreview, setAlertPreview] = useState(null);
      const [alertPreviewLoading, setAlertPreviewLoading] = useState(false);
      const [rulesView, setRulesView] = useState('alerts');
      const [settingsView, setSettingsView] = useState('targets');
      const [todoActionWordsText, setTodoActionWordsText] = useState('');
      const [todoExcludeWordsText, setTodoExcludeWordsText] = useState('');
      const [todoExcludeSendersText, setTodoExcludeSendersText] = useState('');
      const [todoPreview, setTodoPreview] = useState(null);
      const [todoPreviewLoading, setTodoPreviewLoading] = useState(false);
      const [todoLimit, setTodoLimit] = useState(300);
      const [todoArchive, setTodoArchive] = useState({ results: [], total: 0 });
      const [todoArchiveLoading, setTodoArchiveLoading] = useState(false);
      const [todoArchiveError, setTodoArchiveError] = useState('');
      const [todoArchiveQuery, setTodoArchiveQuery] = useState('');
      const [todoArchiveTick, setTodoArchiveTick] = useState(0);
      const [todoArchiveBusy, setTodoArchiveBusy] = useState('');
      const [todoArchiveOpen, setTodoArchiveOpen] = useState(false);
      const [alertArchive, setAlertArchive] = useState({ results: [], total: 0 });
      const [alertArchiveQuery, setAlertArchiveQuery] = useState('');
      const [alertArchiveOpen, setAlertArchiveOpen] = useState(false);
      const [selectedAlertIds, setSelectedAlertIds] = useState([]);
      const [backupStatus, setBackupStatus] = useState(null);
      const [backupInfo, setBackupInfo] = useState(null);
      const [backupLoading, setBackupLoading] = useState(false);
      const [restorePath, setRestorePath] = useState('');
      const [restoreConfirmed, setRestoreConfirmed] = useState(false);
      const [restoreLoading, setRestoreLoading] = useState(false);
      const [health, setHealth] = useState(null);
      const [healthLoading, setHealthLoading] = useState(false);
      const [healthError, setHealthError] = useState('');
      const [maintenanceBusy, setMaintenanceBusy] = useState('');
      const [reportView, setReportView] = useState('rule');
      const [aiLoading, setAiLoading] = useState(false);
      const [aiResult, setAiResult] = useState(null);
      const [aiError, setAiError] = useState('');
      const [excelLoading, setExcelLoading] = useState(false);
      const [excelResult, setExcelResult] = useState(null);
      const [bundleLoading, setBundleLoading] = useState(false);
      const [bundleResult, setBundleResult] = useState(null);
      const [templateName, setTemplateName] = useState('');

      const setField = useCallback((patch) => {
        setSettings((prev) => (prev ? { ...prev, ...patch } : prev));
      }, []);

      const syncIntervalFromSettings = useCallback((nextSettings) => {
        const split = splitInterval(nextSettings && nextSettings.monitorIntervalSeconds);
        setIntervalValue(split.value);
        setIntervalUnit(split.unit);
      }, []);

      const syncAlertTexts = useCallback((nextSettings) => {
        setAlertKeywordsText(keywordsToText(nextSettings && nextSettings.alertKeywords));
        setAlertExcludeText(keywordsToText(nextSettings && nextSettings.alertExcludeKeywords));
        setAlertExcludeSendersText(keywordsToText(nextSettings && nextSettings.alertExcludeSenders));
        const rules = nextSettings && Array.isArray(nextSettings.alertRules) ? nextSettings.alertRules : [];
        setAlertRulesDraft(rules.map((rule) => ({
          id: rule.id || `rule_${Date.now()}`,
          name: rule.name || '提醒规则',
          keywordsText: keywordsToText(rule.keywords),
          excludeKeywordsText: keywordsToText(rule.excludeKeywords),
          excludeSendersText: keywordsToText(rule.excludeSenders),
          targets: Array.isArray(rule.targets) ? rule.targets.slice() : [],
          enabled: rule.enabled !== false,
          color: rule.color || 'blue',
          level: rule.level || 'normal',
        })));
        setAlertPreview(null);
      }, []);

      const syncTodoRuleTexts = useCallback((nextSettings) => {
        const source = nextSettings || {};
        setTodoActionWordsText(keywordsToText(Array.isArray(source.todoActionWords) ? source.todoActionWords : DEFAULT_TODO_ACTION_WORDS));
        setTodoExcludeWordsText(keywordsToText(source.todoExcludeWords));
        setTodoExcludeSendersText(keywordsToText(source.todoExcludeSenders));
        setTodoPreview(null);
      }, []);

      const loadStateAndAccounts = useCallback(async (showError) => {
        try {
          const [stateData, accountsData] = await Promise.all([
            apiGet('/state'),
            apiGet('/accounts'),
          ]);
          if (stateData.ok === false) throw new Error((stateData.error && stateData.error.message) || '加载设置失败');
          setSettings(stateData.settings);
          syncIntervalFromSettings(stateData.settings);
          syncAlertTexts(stateData.settings);
          syncTodoRuleTexts(stateData.settings);
          setWatcher(stateData.watcher || null);
          if (stateData.push) setPushStatus(stateData.push);
          if (accountsData.ok === false) {
            if (showError) setNotice({ kind: 'error', text: `读取微信账号失败：${accountsData.error?.message || ''}` });
            setAccounts([]);
          } else {
            setAccounts(accountsData.accounts || []);
          }
        } catch (error) {
          if (showError) setNotice({ kind: 'error', text: `加载失败：${error.message}` });
        }
      }, [syncIntervalFromSettings, syncAlertTexts, syncTodoRuleTexts]);

      useEffect(() => {
        let alive = true;
        (async () => {
          try {
            const stateData = await apiGet('/state');
            if (!alive) return;
            if (stateData.ok === false) throw new Error((stateData.error && stateData.error.message) || '加载设置失败');
            setSettings(stateData.settings);
            syncIntervalFromSettings(stateData.settings);
            syncAlertTexts(stateData.settings);
            syncTodoRuleTexts(stateData.settings);
            setWatcher(stateData.watcher || null);
            if (stateData.push) setPushStatus(stateData.push);
            try {
              const accountsData = await apiGet('/accounts');
              if (!alive) return;
              if (accountsData.ok === false) setNotice({ kind: 'error', text: `读取微信账号失败：${accountsData.error?.message || ''}` });
              else setAccounts(accountsData.accounts || []);
            } catch (error) {
              if (alive) setNotice({ kind: 'error', text: `读取微信账号失败：${error.message}` });
            }
          } catch (error) {
            if (alive) setNotice({ kind: 'error', text: `加载设置失败：${error.message}` });
          }
        })();
        return () => { alive = false; };
      }, [syncIntervalFromSettings, syncAlertTexts, syncTodoRuleTexts]);

      // Keep watcher status fresh while the panel is open (does not touch the form draft).
      useEffect(() => {
        const timer = setInterval(async () => {
          try {
            const stateData = await apiGet('/state');
            if (stateData && stateData.ok && stateData.watcher) setWatcher(stateData.watcher);
            if (stateData && stateData.ok && stateData.push) setPushStatus(stateData.push);
          } catch {
            // A transient status poll failure must not disturb the form.
          }
        }, 2500);
        return () => clearInterval(timer);
      }, []);

      const hasSettings = Boolean(settings);

      useEffect(() => {
        if (!hasSettings) return undefined;
        let alive = true;
        setDashboardLoading(true);
        setDashboardError('');
        apiGet(`/dashboard?days=${dashboardDays}&todo_limit=${todoLimit}`)
          .then((data) => {
            if (!alive) return;
            if (data.ok === false) throw new Error((data.error && data.error.message) || '加载看板失败');
            setDashboard(data);
          })
          .catch((error) => {
            if (alive) setDashboardError(error.message);
          })
          .finally(() => {
            if (alive) setDashboardLoading(false);
          });
        return () => { alive = false; };
      }, [hasSettings, dashboardDays, dashboardTick, todoLimit]);

      useEffect(() => {
        if (!hasSettings) return undefined;
        let alive = true;
        setAlertsLoading(true);
        setAlertsError('');
        (async () => {
          try {
            const loadAll = async (suffix) => {
              const collected = [];
              let page = null;
              let offset = 0;
              for (let index = 0; index < 1000; index += 1) {
                const data = await apiGet(`/alerts?limit=100&offset=${offset}${suffix}`);
                if (data.ok === false) throw new Error((data.error && data.error.message) || '加载提醒失败');
                page = data;
                const rows = Array.isArray(data.results) ? data.results : [];
                collected.push(...rows);
                offset += rows.length;
                if (!rows.length || offset >= (Number(data.total) || 0)) break;
              }
              return {
                ...(page || {}),
                results: collected, limit: collected.length, offset: 0,
                total: page && page.total !== undefined ? page.total : collected.length,
              };
            };
            const [activeData, archiveData] = await Promise.all([loadAll(''), loadAll('&archived_only=1')]);
            if (!alive) return;
            setAlerts(activeData);
            setAlertArchive({ results: archiveData.results || [], total: Number(archiveData.total) || 0 });
            setSelectedAlertIds((previous) => previous.filter((id) => (activeData.results || []).some((row) => row.id === id)));
          } catch (error) {
            if (alive) setAlertsError(error.message);
          } finally {
            if (alive) setAlertsLoading(false);
          }
        })();
        return () => { alive = false; };
      }, [hasSettings, alertsTick]);

      useEffect(() => {
        if (!hasSettings) return undefined;
        let alive = true;
        setTodoArchiveLoading(true);
        setTodoArchiveError('');
        (async () => {
          try {
            const collected = [];
            let page = null;
            let offset = 0;
            for (let index = 0; index < 1000; index += 1) {
              const params = new URLSearchParams({ limit: '500', offset: String(offset) });
              const data = await apiGet(`/task/archive?${params.toString()}`);
              if (data.ok === false) throw new Error((data.error && data.error.message) || '加载归档待办失败');
              page = data;
              const rows = Array.isArray(data.results) ? data.results : [];
              collected.push(...rows);
              offset += rows.length;
              if (!rows.length || offset >= (Number(data.total) || 0)) break;
            }
            if (!alive) return;
            setTodoArchive({
              results: collected,
              total: page && page.total !== undefined ? Number(page.total) || 0 : collected.length,
            });
          } catch (error) {
            if (alive) setTodoArchiveError(error.message);
          } finally {
            if (alive) setTodoArchiveLoading(false);
          }
        })();
        return () => { alive = false; };
      }, [hasSettings, todoArchiveTick]);

      useEffect(() => {
        if (!hasSettings || activeTab !== 'attachments') return undefined;
        let alive = true;
        setAttachmentsLoading(true);
        setAttachmentsError('');
        const params = new URLSearchParams();
        for (const key of ['target', 'kind', 'status', 'since', 'until']) {
          const value = attachmentFilters[key];
          if (value && value !== 'all') params.set(key, value);
        }
        apiGet(`/attachments?${params.toString()}`)
          .then((data) => {
            if (!alive) return;
            if (data.ok === false) throw new Error((data.error && data.error.message) || '加载附件失败');
            setAttachments(data);
            setAttachmentTargets(data.targets || []);
            setAttachmentExportPath('');
          })
          .catch((error) => { if (alive) setAttachmentsError(error.message); })
          .finally(() => { if (alive) setAttachmentsLoading(false); });
        return () => { alive = false; };
      }, [hasSettings, activeTab, attachmentFilters.target, attachmentFilters.kind, attachmentFilters.status, attachmentFilters.since, attachmentFilters.until, attachmentTick]);

      useEffect(() => {
        if (!hasSettings || activeTab !== 'maintenance') return undefined;
        let alive = true;
        apiGet('/state').then((data) => {
          if (!alive) return;
          if (data.ok && data.backup) setBackupStatus(data.backup);
          if (data.ok && data.push) setPushStatus(data.push);
        }).catch(() => {});
        setHealthLoading(true);
        setHealthError('');
        apiGet('/archive-health').then((data) => {
          if (!alive) return;
          if (data.ok === false) throw new Error((data.error && data.error.message) || '检查失败');
          setHealth(data);
        }).catch((error) => { if (alive) setHealthError(error.message); })
          .finally(() => { if (alive) setHealthLoading(false); });
        return () => { alive = false; };
      }, [hasSettings, activeTab]);

      const account = settings ? settings.account : undefined;

      useEffect(() => {
        if (!settings) return undefined;
        const controller = new AbortController();
        setGroupData((prev) => ({ items: [], total_matched: 0, loading: true, error: '', counts: prev.counts || {} }));
        const timer = setTimeout(async () => {
          try {
            const params = new URLSearchParams({
              account: settings.account || '',
              type: 'group',
              query: groupQuery,
              limit: '100',
            });
            const data = await apiGet(`/catalog?${params.toString()}`, controller.signal);
            if (controller.signal.aborted) return;
            if (data.ok === false) {
              setGroupData((prev) => ({ items: [], total_matched: 0, loading: false, error: (data.error && data.error.message) || '加载失败', counts: prev.counts || {} }));
              setCatalogAccount(null);
            } else {
              setGroupData({
                items: data.items || [],
                total_matched: data.total_matched || 0,
                loading: false,
                error: '',
                counts: data.counts || {},
              });
              setCatalogAccount(data.account || null);
            }
          } catch (error) {
            if (!controller.signal.aborted && error.name !== 'AbortError') {
              setGroupData((prev) => ({ items: [], total_matched: 0, loading: false, error: error.message, counts: prev.counts || {} }));
            }
          }
        }, 300);
        return () => {
          clearTimeout(timer);
          controller.abort();
        };
      }, [account, groupQuery]);

      useEffect(() => {
        if (!settings) return undefined;
        if (!friendQuery.trim()) {
          setFriendData({ items: [], total_matched: 0, loading: false, error: '', counts: {} });
          return undefined;
        }
        const controller = new AbortController();
        setFriendData((prev) => ({ items: [], total_matched: 0, loading: true, error: '', counts: prev.counts || {} }));
        const timer = setTimeout(async () => {
          try {
            const params = new URLSearchParams({
              account: settings.account || '',
              type: 'friend',
              query: friendQuery,
              limit: '100',
            });
            const data = await apiGet(`/catalog?${params.toString()}`, controller.signal);
            if (controller.signal.aborted) return;
            if (data.ok === false) {
              setFriendData((prev) => ({ items: [], total_matched: 0, loading: false, error: (data.error && data.error.message) || '加载失败', counts: prev.counts || {} }));
            } else {
              setFriendData({
                items: data.items || [],
                total_matched: data.total_matched || 0,
                loading: false,
                error: '',
                counts: data.counts || {},
              });
              setCatalogAccount(data.account || null);
            }
          } catch (error) {
            if (!controller.signal.aborted && error.name !== 'AbortError') {
              setFriendData((prev) => ({ items: [], total_matched: 0, loading: false, error: error.message, counts: prev.counts || {} }));
            }
          }
        }, 300);
        return () => {
          clearTimeout(timer);
          controller.abort();
        };
      }, [account, friendQuery]);

      if (!settings) {
        return h('div', { className: 'wxa-page' },
          h('style', null, css),
          h('div', { className: 'wxa-card wxa-card-plain' },
            h('p', { className: 'wxa-hint' }, notice ? '加载微信工作助理设置失败' : '正在加载微信工作助理设置…'),
            notice ? h('div', { className: 'wxa-status wxa-error', role: 'alert' }, notice.text) : null,
            notice ? h('div', { className: 'wxa-actions' },
              h('button', {
                type: 'button',
                className: 'wxa-btn primary',
                onClick: async () => { setNotice(null); await loadStateAndAccounts(true); },
              }, '重试加载')
            ) : null
          )
        );
      }

      const selected = Array.isArray(settings.targets) ? settings.targets : [];
      const isSelected = (item) => selected.some((t) => sameTarget(t, item));
      const toggleTarget = (item) => {
        setSettings((prev) => {
          if (!prev) return prev;
          const exists = (prev.targets || []).some((t) => sameTarget(t, item));
          const targets = exists
            ? (prev.targets || []).filter((t) => !sameTarget(t, item))
            : [...(prev.targets || []), { username: item.username, name: item.name, type: item.type }];
          return { ...prev, targets };
        });
      };
      const removeTarget = (target) => {
        setSettings((prev) => (prev ? { ...prev, targets: (prev.targets || []).filter((t) => !sameTarget(t, target)) } : prev));
      };

      const onAccountChange = (value) => {
        setSettings((prev) => (prev ? { ...prev, account: value, targets: [] } : prev));
        setGroupQuery('');
        setFriendQuery('');
        setGroupData({ items: [], total_matched: 0, loading: false, error: '', counts: {} });
        setFriendData({ items: [], total_matched: 0, loading: false, error: '', counts: {} });
        setGroupLoadingMore(false);
        setFriendLoadingMore(false);
        setCatalogAccount(null);
        setNotice(null);
        setRunText('');
      };

      const intervalMultiplier = UNIT_SECONDS[intervalUnit] || 1;
      const intervalNumeric = Number(intervalValue);
      const intervalSeconds = intervalNumeric * intervalMultiplier;
      const intervalValid = intervalValue !== ''
        && Number.isInteger(intervalNumeric)
        && intervalNumeric >= 1
        && Number.isFinite(intervalSeconds)
        && intervalSeconds >= 1
        && intervalSeconds <= MAX_INTERVAL_SECONDS;

      const validateForSave = () => {
        if (!settings.outputDir || !settings.outputDir.trim()) return '请填写归档目录';
        if (settings.since && settings.until && settings.since > settings.until) return '起始日期不能晚于结束日期';
        if (!intervalValid) return '采集间隔必须是正整数，并选择秒、分钟或小时；范围 1 秒到 7 天';
        if (settings.monitorEnabled && (!settings.targets || !settings.targets.length)) return '开启监控前请先选择至少一个微信群或微信好友';
        if (alertRulesDraft.some((rule) => parseKeywordText(rule.keywordsText).length === 0)) return '每条提醒规则至少需要一个关键词';
        if (settings.todoRulesEnabled !== false && parseKeywordText(todoActionWordsText).length === 0) return '启用规则待办时至少需要一个行动词';
        if (Number(settings.autoBackupIntervalDays || 7) < 1 || Number(settings.autoBackupIntervalDays || 7) > 365) return '自动备份间隔必须是 1–365 天';
        const archiveDays = Number(settings.alertArchiveDays);
        if (!Number.isInteger(archiveDays) || archiveDays < 0 || archiveDays > 3650) return '提醒自动归档天数必须是 0–3650 之间的整数（0=不自动归档）';
        return '';
      };

      const serializeAlertRules = () => alertRulesDraft.map((rule) => ({
        id: rule.id, name: String(rule.name || '').trim() || '提醒规则',
        keywords: parseKeywordText(rule.keywordsText),
        excludeKeywords: parseKeywordText(rule.excludeKeywordsText),
        excludeSenders: parseKeywordText(rule.excludeSendersText),
        targets: Array.isArray(rule.targets) ? rule.targets : [],
        enabled: rule.enabled !== false, color: rule.color || 'blue', level: rule.level || 'normal',
      })).filter((rule) => rule.keywords.length > 0);

      const buildSettingsPayload = () => ({
        ...settings,
        monitorIntervalSeconds: intervalSeconds,
        alertKeywords: parseKeywordText(alertKeywordsText),
        alertExcludeKeywords: parseKeywordText(alertExcludeText),
        alertExcludeSenders: parseKeywordText(alertExcludeSendersText),
        alertRules: serializeAlertRules(),
        alertArchiveDays: Number(settings.alertArchiveDays),
        todoRulesEnabled: settings.todoRulesEnabled !== false,
        todoActionWords: parseKeywordText(todoActionWordsText),
        todoExcludeWords: parseKeywordText(todoExcludeWordsText),
        todoExcludeSenders: parseKeywordText(todoExcludeSendersText),
        todoExcludeTargets: Array.isArray(settings.todoExcludeTargets) ? settings.todoExcludeTargets : [],
      });

      const saveOnly = async (options) => {
        const problem = validateForSave();
        if (problem) {
          setNotice({ kind: 'error', text: problem });
          return false;
        }
        const alertSignatureBefore = settings ? alertConfigSignature(settings) : '';
        setBusy('saving');
        setNotice(null);
        try {
          const payload = buildSettingsPayload();
          const data = await apiPost('/settings', payload);
          if (data.ok === false) {
            setNotice({ kind: 'error', text: (data.error && data.error.message) || '保存失败' });
            return false;
          }
          setSettings(data.settings);
          syncIntervalFromSettings(data.settings);
          syncAlertTexts(data.settings);
          syncTodoRuleTexts(data.settings);
          setWatcher(data.watcher || null);
          setDashboardTick((value) => value + 1);
          setAlertsTick((value) => value + 1);
          let noticeText = options && options.successText
            ? options.successText
            : (data.settings.monitorEnabled ? '设置已保存，后台监控已应用' : '设置已保存');
          const alertRulesChanged = Boolean(alertSignatureBefore) && alertSignatureBefore !== alertConfigSignature(data.settings);
          if (alertRulesChanged && !(options && options.skipAlertRescan === true)) {
            try {
              const rescan = await apiPost('/alerts/rescan', {});
              if (rescan.ok === false) throw new Error((rescan.error && rescan.error.message) || '扫描失败');
              noticeText += `；提醒已按新规则重建（命中 ${rescan.alerts || 0} 条）`;
              setAlertsTick((value) => value + 1);
              setDashboardTick((value) => value + 1);
            } catch (error) {
              setNotice({ kind: 'error', text: `设置已保存，但按新规则重建提醒失败：${error.message}` });
              return true;
            }
          }
          setNotice({ kind: 'ok', text: noticeText });
          return true;
        } catch (error) {
          setNotice({ kind: 'error', text: `保存失败：${error.message}` });
          return false;
        } finally {
          setBusy('');
        }
      };

      const runNow = async () => {
        if (!settings.targets || !settings.targets.length) {
          setNotice({ kind: 'error', text: '请先选择至少一个微信群或微信好友' });
          return;
        }
        const problem = validateForSave();
        if (problem) {
          setNotice({ kind: 'error', text: problem });
          return;
        }
        const alertSignatureBefore = settings ? alertConfigSignature(settings) : '';
        setBusy('running');
        setNotice(null);
        setRunText('');
        try {
          const payload = buildSettingsPayload();
          const saved = await apiPost('/settings', payload);
          if (saved.ok === false) throw new Error((saved.error && saved.error.message) || '保存设置失败');
          setSettings(saved.settings);
          syncIntervalFromSettings(saved.settings);
          syncAlertTexts(saved.settings);
          syncTodoRuleTexts(saved.settings);
          setWatcher(saved.watcher || null);
          const result = await apiPost('/run', {});
          setRunText(formatRunResult(result));
          if (result.ok === false) setNotice({ kind: 'error', text: (result.error && result.error.message) || '提取失败' });
          else {
            setNotice({ kind: 'ok', text: '提取完成' });
            setDashboardTick((value) => value + 1);
            setAlertsTick((value) => value + 1);
            const alertRulesChanged = Boolean(alertSignatureBefore) && alertSignatureBefore !== alertConfigSignature(saved.settings);
            if (alertRulesChanged) {
              try {
                const rescan = await apiPost('/alerts/rescan', {});
                if (rescan.ok === false) throw new Error((rescan.error && rescan.error.message) || '扫描失败');
                setNotice({ kind: 'ok', text: `提取完成；提醒已按新规则重建（命中 ${rescan.alerts || 0} 条）` });
              } catch (error) {
                setNotice({ kind: 'error', text: `提取完成，但按新规则重建提醒失败：${error.message}` });
              }
            }
          }
          try {
            const stateData = await apiGet('/state');
            if (stateData.ok) {
              setWatcher(stateData.watcher || null);
              if (stateData.push) setPushStatus(stateData.push);
            }
          } catch {
            // Refresh failure is non-fatal; the extraction result is already shown.
          }
        } catch (error) {
          setNotice({ kind: 'error', text: `提取失败：${error.message}` });
        } finally {
          setBusy('');
        }
      };

      const refresh = async () => {
        setBusy('refreshing');
        setNotice(null);
        try {
          const stateData = await apiGet('/state');
          if (stateData.ok === false) throw new Error((stateData.error && stateData.error.message) || '刷新失败');
          setWatcher(stateData.watcher || null);
          if (stateData.push) setPushStatus(stateData.push);
          setNotice({ kind: 'ok', text: '状态已刷新（不会覆盖未保存的表单修改）' });
        } catch (error) {
          setNotice({ kind: 'error', text: `刷新状态失败：${error.message}` });
        } finally {
          setBusy('');
        }
      };

      const loadMore = async (kind) => {
        if (busy || !settings) return;
        const isGroup = kind === 'group';
        const data = isGroup ? groupData : friendData;
        const query = isGroup ? groupQuery : friendQuery;
        const setter = isGroup ? setGroupData : setFriendData;
        const setLoading = isGroup ? setGroupLoadingMore : setFriendLoadingMore;
        if (data.loading) return;
        setLoading(true);
        try {
          const params = new URLSearchParams({
            account: settings.account || '',
            type: kind,
            query,
            limit: '100',
            offset: String(data.items.length),
          });
          const res = await apiGet(`/catalog?${params.toString()}`);
          if (res.ok === false) throw new Error((res.error && res.error.message) || '加载失败');
          setter((prev) => {
            const existing = new Set(prev.items.map((item) => item.username));
            const merged = [...prev.items, ...(res.items || []).filter((item) => !existing.has(item.username))];
            return {
              ...prev,
              items: merged,
              total_matched: res.total_matched || prev.total_matched,
              loading: false,
              error: '',
              counts: res.counts || prev.counts,
            };
          });
          setCatalogAccount(res.account || null);
        } catch (error) {
          setNotice({ kind: 'error', text: `加载更多失败：${error.message}` });
        } finally {
          setLoading(false);
        }
      };

      const doSearch = async () => {
        const query = searchQuery.trim();
        if (!query) {
          setSearchError('请输入搜索关键词');
          setSearchResults(null);
          return;
        }
        setSearchLoading(true);
        setSearchError('');
        try {
          const data = await apiGet(`/search?query=${encodeURIComponent(query)}&limit=20`);
          if (data.ok === false) throw new Error((data.error && data.error.message) || '搜索失败');
          setSearchResults(data);
        } catch (error) {
          setSearchError(`搜索失败：${error.message}`);
          setSearchResults(null);
        } finally {
          setSearchLoading(false);
        }
      };

      const openLocation = async (filePath) => {
        try {
          const data = await apiPost('/open', { path: filePath });
          if (data.ok === false) setNotice({ kind: 'error', text: (data.error && data.error.message) || '打开位置失败' });
        } catch (error) {
          setNotice({ kind: 'error', text: `打开位置失败：${error.message}` });
        }
      };

      const markAlertsRead = async (ids, read = true) => {
        setAlertBusy('read');
        try {
          const data = await apiPost('/alerts/read', ids && ids.length ? { ids, read } : { read });
          if (data.ok === false) throw new Error((data.error && data.error.message) || '更新已读状态失败');
          setNotice({ kind: 'ok', text: data.updated ? `已标记 ${data.updated} 条提醒为${read ? '已读' : '未读'}` : read ? '没有未读提醒' : '没有已读提醒' });
          setAlertsTick((value) => value + 1);
          setDashboardTick((value) => value + 1);
        } catch (error) {
          setNotice({ kind: 'error', text: `更新已读状态失败：${error.message}` });
        } finally {
          setAlertBusy('');
        }
      };

      const rescanAlerts = async () => {
        setAlertBusy('scan');
        try {
          const data = await apiPost('/alerts/rescan', {});
          if (data.ok === false) throw new Error((data.error && data.error.message) || '扫描失败');
          setNotice({ kind: 'ok', text: `已按当前规则扫描 ${data.messages || 0} 条消息，命中 ${data.alerts || 0} 条提醒` });
          setAlertsTick((value) => value + 1);
          setDashboardTick((value) => value + 1);
        } catch (error) {
          setNotice({ kind: 'error', text: `扫描提醒失败：${error.message}` });
        } finally {
          setAlertBusy('');
        }
      };

      const saveRulesAndScan = async () => {
        setAlertBusy('save');
        try {
          const ok = await saveOnly({ skipAlertRescan: true });
          if (!ok) return;
          const data = await apiPost('/alerts/rescan', {});
          if (data.ok === false) throw new Error((data.error && data.error.message) || '扫描失败');
          setNotice({ kind: 'ok', text: `提醒规则已保存，已扫描 ${data.messages || 0} 条消息，命中 ${data.alerts || 0} 条提醒` });
          setAlertsTick((value) => value + 1);
          setDashboardTick((value) => value + 1);
        } catch (error) {
          setNotice({ kind: 'error', text: `保存提醒规则失败：${error.message}` });
        } finally {
          setAlertBusy('');
        }
      };

      const updateAlertRule = (id, patch) => {
        setAlertPreview(null);
        setAlertRulesDraft((prev) => prev.map((rule) => rule.id === id ? { ...rule, ...patch } : rule));
      };

      const addAlertRule = () => {
        setAlertPreview(null);
        const colors = ['blue', 'green', 'orange', 'red', 'purple'];
        setAlertRulesDraft((prev) => [
          ...prev,
          {
            id: `rule_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
            name: `规则 ${prev.length + 1}`, keywordsText: '请确认', excludeKeywordsText: '',
            excludeSendersText: '', targets: [], enabled: true,
            color: colors[prev.length % colors.length], level: 'normal',
          },
        ]);
      };

      const removeAlertRule = (id) => {
        if (alertRulesDraft.length <= 1) {
          setNotice({ kind: 'error', text: '至少保留一条提醒规则' });
          return;
        }
        setAlertPreview(null);
        setAlertRulesDraft((prev) => prev.filter((rule) => rule.id !== id));
      };

      const toggleAlertRuleTarget = (id, targetName) => {
        setAlertPreview(null);
        setAlertRulesDraft((prev) => prev.map((rule) => {
          if (rule.id !== id) return rule;
          const targets = Array.isArray(rule.targets) ? rule.targets : [];
          return { ...rule, targets: targets.includes(targetName) ? targets.filter((item) => item !== targetName) : [...targets, targetName] };
        }));
      };

      const previewAlertRules = async () => {
        if (alertRulesDraft.some((rule) => parseKeywordText(rule.keywordsText).length === 0)) {
          setNotice({ kind: 'error', text: '每条提醒规则至少需要一个关键词' });
          return;
        }
        setAlertPreviewLoading(true);
        try {
          const data = await apiPost('/alerts/preview', { rules: serializeAlertRules() });
          if (data.ok === false) throw new Error((data.error && data.error.message) || '预览失败');
          setAlertPreview(data);
          setNotice({ kind: 'ok', text: `预览完成：当前规则共命中 ${data.total || 0} 条（未写入提醒列表）` });
        } catch (error) {
          setNotice({ kind: 'error', text: `预览提醒失败：${error.message}` });
        } finally {
          setAlertPreviewLoading(false);
        }
      };

      const resetTodoActionWords = () => {
        setTodoActionWordsText(keywordsToText(DEFAULT_TODO_ACTION_WORDS));
        setTodoPreview(null);
      };

      const toggleTodoExcludeTarget = (targetName) => {
        setTodoPreview(null);
        setSettings((prev) => {
          if (!prev) return prev;
          const current = Array.isArray(prev.todoExcludeTargets) ? prev.todoExcludeTargets : [];
          return {
            ...prev,
            todoExcludeTargets: current.includes(targetName)
              ? current.filter((item) => item !== targetName)
              : [...current, targetName],
          };
        });
      };

      const previewTodoRules = async () => {
        if (settings.todoRulesEnabled !== false && parseKeywordText(todoActionWordsText).length === 0) {
          setNotice({ kind: 'error', text: '启用规则待办时至少需要一个行动词' });
          return;
        }
        setTodoPreviewLoading(true);
        try {
          const data = await apiPost('/todo-rules/preview', {
            enabled: settings.todoRulesEnabled !== false,
            actionWords: parseKeywordText(todoActionWordsText),
            excludeWords: parseKeywordText(todoExcludeWordsText),
            excludeSenders: parseKeywordText(todoExcludeSendersText),
            excludeTargets: Array.isArray(settings.todoExcludeTargets) ? settings.todoExcludeTargets : [],
            days: dashboardDays,
          });
          if (data.ok === false) throw new Error((data.error && data.error.message) || '预览失败');
          setTodoPreview(data.preview || { total: 0, open: 0, samples: [] });
          setNotice({ kind: 'ok', text: `预览完成：按当前草稿规则命中 ${data.preview?.total || 0} 条规则待办（未保存）` });
        } catch (error) {
          setNotice({ kind: 'error', text: `预览待办规则失败：${error.message}` });
        } finally {
          setTodoPreviewLoading(false);
        }
      };

      const saveTodoRules = async () => {
        const ok = await saveOnly({ successText: '待办规则已保存并应用；工作看板已重新计算' });
        if (ok) setTodoPreview(null);
      };

      const confirmAction = (message) => typeof window === 'undefined' || typeof window.confirm !== 'function' || window.confirm(message);

      const runAlertArchiveAction = async (path, payload, successText) => {
        setAlertBusy('manage');
        try {
          const data = await apiPost(path, payload);
          if (data.ok === false) throw new Error((data.error && data.error.message) || '操作失败');
          const changed = data.archived ?? data.deleted ?? data.restored ?? 0;
          setNotice({ kind: 'ok', text: `${successText}：${changed} 条` });
          setSelectedAlertIds([]);
          setAlertsTick((value) => value + 1);
          setDashboardTick((value) => value + 1);
        } catch (error) {
          setNotice({ kind: 'error', text: `${successText}失败：${error.message}` });
        } finally {
          setAlertBusy('');
        }
      };

      const archiveAlertsByIds = (ids) => runAlertArchiveAction('/alerts/archive', { ids }, '已归档提醒');
      const archiveReadAlerts = () => runAlertArchiveAction('/alerts/archive', { mode: 'read' }, '已归档已读提醒');
      const restoreArchivedAlerts = (ids) => runAlertArchiveAction('/alerts/restore', { ids }, '已恢复提醒');
      const deleteAlertsByIds = (ids) => {
        if (!confirmAction(`确定永久删除选中的 ${ids.length} 条提醒？彻底删除后重新扫描规则也不会再生成这些提醒。`)) return undefined;
        return runAlertArchiveAction('/alerts/delete', { ids }, '已彻底删除提醒');
      };
      const deleteReadAlerts = () => {
        if (!confirmAction('确定永久删除全部已读提醒？彻底删除后重新扫描规则也不会再生成这些提醒。')) return undefined;
        return runAlertArchiveAction('/alerts/delete', { mode: 'read' }, '已彻底删除已读提醒');
      };
      const purgeArchivedAlerts = (ids) => {
        const message = ids ? `确定彻底清理选中的 ${ids.length} 条归档提醒？` : '确定彻底清理全部归档提醒？清理后无法恢复。';
        if (!confirmAction(message)) return undefined;
        return runAlertArchiveAction('/alerts/archive/delete', ids ? { ids } : { mode: 'all' }, '已清理归档提醒');
      };
      const toggleAlertSelection = (id) => {
        setSelectedAlertIds((previous) => previous.includes(id) ? previous.filter((item) => item !== id) : [...previous, id]);
      };

      const runTodoArchiveAction = async (path, payload, successText) => {
        setTodoArchiveBusy('manage');
        try {
          const data = await apiPost(path, payload);
          if (data.ok === false) throw new Error((data.error && data.error.message) || '操作失败');
          const changed = data.archived ?? data.restored ?? data.deleted ?? 0;
          setNotice({ kind: 'ok', text: `${successText}：${changed} 条` });
          setTodoArchiveTick((value) => value + 1);
          setDashboardTick((value) => value + 1);
        } catch (error) {
          setNotice({ kind: 'error', text: `${successText}失败：${error.message}` });
        } finally {
          setTodoArchiveBusy('');
        }
      };

      const archiveCompletedTodos = () => runTodoArchiveAction('/task/archive', { mode: 'done', days: dashboardDays }, '已归档已完成待办');
      const archiveOneTodo = (key) => runTodoArchiveAction('/task/archive', { keys: [key], days: dashboardDays }, '已归档待办');
      const restoreArchivedTodos = (ids) => runTodoArchiveAction('/task/restore', { ids }, '已恢复待办');
      const purgeArchivedTodos = (ids) => {
        const message = ids ? `确定彻底清理选中的 ${ids.length} 条归档待办？` : '确定彻底清理全部归档待办？清理后不可恢复。';
        if (!confirmAction(message)) return undefined;
        return runTodoArchiveAction('/task/archive/delete', ids ? { ids } : { mode: 'all' }, '已清理归档待办');
      };

      const toggleTask = async (item) => {
        const nextDone = !item.done;
        try {
          const data = await apiPost('/task', { key: item.key, done: nextDone });
          if (data.ok === false) throw new Error((data.error && data.error.message) || '更新待办失败');
          setDashboard((prev) => prev ? {
            ...prev,
            todos: prev.todos.map((todo) => todo.key === item.key ? { ...todo, done: nextDone, overdue: nextDone ? false : todo.overdue } : todo),
          } : prev);
          setDashboardTick((value) => value + 1);
        } catch (error) {
          setNotice({ kind: 'error', text: `更新待办失败：${error.message}` });
        }
      };

      const changeDashboardDays = (days) => {
        setDashboardDays(days);
        setTaskFilter('all');
        setTodoLimit(300);
      };

      const openNewTask = () => {
        setTaskEditor({
          key: null, source: 'manual', title: '', owner: '', deadline_date: '', deadline_time: '',
          priority: 'normal', note: '', hidden: false, pinned: false, remind_after: '', mute_reminders: false,
        });
      };

      const openEditTask = (item) => {
        setTaskEditor({
          key: item.key, source: item.source || 'rule', title: item.title || item.snippet || '',
          owner: item.owner || '', deadline_date: item.deadline_date || '', priority: item.priority || 'normal',
          note: item.note || '', hidden: Boolean(item.hidden), deadline_time: item.deadline_time || '',
          pinned: Boolean(item.pinned), remind_after: item.remind_after || '', mute_reminders: Boolean(item.mute_reminders),
        });
      };

      const saveTaskEditor = async () => {
        if (!taskEditor) return;
        const title = String(taskEditor.title || '').trim();
        if (!title) {
          setNotice({ kind: 'error', text: '待办标题不能为空' });
          return;
        }
        setTaskBusy(true);
        try {
          let data;
          if (taskEditor.key) {
            const payload = {
              key: taskEditor.key, title, owner: taskEditor.owner || '', deadline_date: taskEditor.deadline_date || '',
              deadline_time: taskEditor.deadline_time || '', priority: taskEditor.priority || 'normal',
              note: taskEditor.note || '', pinned: Boolean(taskEditor.pinned),
              remind_after: taskEditor.remind_after || '', mute_reminders: Boolean(taskEditor.mute_reminders),
            };
            if (taskEditor.source === 'rule') payload.hidden = Boolean(taskEditor.hidden);
            data = await apiPost('/task/update', payload);
          } else {
            data = await apiPost('/task/create', {
              title, owner: taskEditor.owner || '', deadline_date: taskEditor.deadline_date || '',
              deadline_time: taskEditor.deadline_time || '', priority: taskEditor.priority || 'normal',
              note: taskEditor.note || '', pinned: Boolean(taskEditor.pinned),
              remind_after: taskEditor.remind_after || '', mute_reminders: Boolean(taskEditor.mute_reminders),
            });
          }
          if (data.ok === false) throw new Error((data.error && data.error.message) || '保存待办失败');
          setTaskEditor(null);
          setNotice({ kind: 'ok', text: taskEditor.key ? '待办已更新' : '已新增待办' });
          setDashboardTick((value) => value + 1);
        } catch (error) {
          setNotice({ kind: 'error', text: `保存待办失败：${error.message}` });
        } finally {
          setTaskBusy(false);
        }
      };

      const deleteTaskEditor = async () => {
        if (!taskEditor || !taskEditor.key || taskEditor.source !== 'manual') return;
        setTaskBusy(true);
        try {
          const data = await apiPost('/task/delete', { key: taskEditor.key });
          if (data.ok === false) throw new Error((data.error && data.error.message) || '删除待办失败');
          setTaskEditor(null);
          setNotice({ kind: 'ok', text: '手动待办已删除' });
          setDashboardTick((value) => value + 1);
        } catch (error) {
          setNotice({ kind: 'error', text: `删除待办失败：${error.message}` });
        } finally {
          setTaskBusy(false);
        }
      };

      const generateReport = async () => {
        setReportLoading(true);
        setReportError('');
        try {
          const data = await apiPost('/report', { kind: reportKind, date: reportDate });
          if (data.ok === false) throw new Error((data.error && data.error.message) || '生成报告失败');
          setReportResult(data);
          setReportView('rule');
          setAiResult(null);
          setAiError('');
          setExcelResult(null);
          setBundleResult(null);
          setNotice({ kind: 'ok', text: '报告已生成，可复制 Markdown 或打开 Word / PDF 文件' });
        } catch (error) {
          setReportError(error.message);
          setReportResult(null);
        } finally {
          setReportLoading(false);
        }
      };

      const copyReport = async () => {
        const markdown = reportView === 'ai' && aiResult ? aiResult.markdown : (reportResult && reportResult.markdown);
        if (!markdown) return;
        try {
          await navigator.clipboard.writeText(markdown);
          setNotice({ kind: 'ok', text: '报告 Markdown 已复制到剪贴板' });
        } catch (error) {
          setNotice({ kind: 'error', text: `复制失败：${error.message}` });
        }
      };

      const refreshPushStatus = async () => {
        try {
          const stateData = await apiGet('/state');
          if (stateData.ok && stateData.push) setPushStatus(stateData.push);
        } catch {
          // Status refresh is best-effort.
        }
      };

      const loadDigestPreview = async () => {
        setPushLoading(true);
        try {
          const data = await apiGet('/digest');
          if (data.ok === false) throw new Error((data.error && data.error.message) || '生成简报预览失败');
          setPushPreview({ title: data.title, markdown: data.markdown });
        } catch (error) {
          setNotice({ kind: 'error', text: `简报预览失败：${error.message}` });
        } finally {
          setPushLoading(false);
        }
      };

      const pushNow = async () => {
        setPushLoading(true);
        try {
          const data = await apiPost('/push', {});
          setPushPreview({ title: data.title || '工作简报', markdown: data.markdown || '' });
          setNotice({ kind: 'ok', text: '工作简报已推送到钉钉' });
          await refreshPushStatus();
        } catch (error) {
          setNotice({ kind: 'error', text: `钉钉推送失败：${error.message}` });
          await refreshPushStatus();
        } finally {
          setPushLoading(false);
        }
      };

      const runAiPolish = async () => {
        setAiLoading(true);
        setAiError('');
        try {
          const data = await apiPost('/ai/polish', { kind: reportKind, date: reportDate });
          if (data.ok === false) throw new Error((data.error && data.error.message) || 'AI 润色失败');
          setAiResult(data);
          setReportView('ai');
          if (!reportResult) {
            setReportResult({ title: data.ruleTitle || '规则版报告', markdown: data.ruleMarkdown || '', files: {}, directory: data.directory || '', since: '', until: '' });
          }
          setNotice({ kind: 'ok', text: `AI 润色完成（${data.provider || ''} / ${data.model || ''}），已另存为 ai_ 文件，未覆盖规则版` });
        } catch (error) {
          setAiError(error.message);
        } finally {
          setAiLoading(false);
        }
      };

      const generateReportBundle = async () => {
        setBundleLoading(true);
        try {
          const data = await apiPost('/report/bundle', { kind: reportKind, date: reportDate });
          if (data.ok === false) throw new Error((data.error && data.error.message) || '生成汇报包失败');
          setBundleResult(data);
          if (data.report) setReportResult(data.report);
          setNotice({ kind: 'ok', text: `汇报包已生成（${data.files ? data.files.length : 0} 个文件），可点击“打开汇报包位置”` });
        } catch (error) {
          setNotice({ kind: 'error', text: `生成汇报包失败：${error.message}` });
        } finally {
          setBundleLoading(false);
        }
      };

      const exportExcel = async () => {
        if (!reportResult) {
          setNotice({ kind: 'error', text: '请先生成日报或周报，再导出当前周期的 Excel 台账' });
          return;
        }
        setExcelLoading(true);
        try {
          const data = await apiPost('/excel', { since: reportResult.since || '', until: reportResult.until || '' });
          if (data.ok === false) throw new Error((data.error && data.error.message) || '导出 Excel 失败');
          setExcelResult(data);
          setNotice({ kind: 'ok', text: `Excel 台账已生成：${data.messages || 0} 条消息 / ${data.todos || 0} 条待办 / ${data.attachments || 0} 个附件` });
        } catch (error) {
          setNotice({ kind: 'error', text: `导出 Excel 失败：${error.message}` });
        } finally {
          setExcelLoading(false);
        }
      };

      const saveReportTemplate = () => {
        const existing = Array.isArray(settings.reportTemplates) ? settings.reportTemplates : [];
        const name = templateName.trim() || settings.reportProjectName.trim() || `模板 ${existing.length + 1}`;
        const template = {
          id: `tpl_${Date.now().toString(36)}`, name,
          projectName: settings.reportProjectName || '', unitName: settings.reportUnitName || '', preparer: settings.reportPreparer || '',
        };
        setField({ reportTemplates: [...existing.filter((item) => item.name !== name), template] });
        setTemplateName('');
        setNotice({ kind: 'ok', text: '报告模板已加入列表，点击顶部“保存设置”后生效' });
      };

      const applyReportTemplate = (id) => {
        const template = (settings.reportTemplates || []).find((item) => item.id === id);
        if (!template) return;
        setField({
          reportProjectName: template.projectName || '', reportUnitName: template.unitName || '', reportPreparer: template.preparer || '',
        });
        setNotice({ kind: 'ok', text: `已套用模板“${template.name}”，点击顶部“保存设置”保存为默认` });
      };

      const deleteReportTemplate = (id) => {
        setField({ reportTemplates: (settings.reportTemplates || []).filter((item) => item.id !== id) });
      };

      const refreshBackupStatus = async () => {
        try {
          const stateData = await apiGet('/state');
          if (stateData.ok && stateData.backup) setBackupStatus(stateData.backup);
          if (stateData.ok && stateData.push) setPushStatus(stateData.push);
        } catch {
          // Best-effort status refresh.
        }
      };

      const doBackup = async () => {
        setBackupLoading(true);
        try {
          const data = await apiPost('/backup', {});
          if (data.ok === false) throw new Error((data.error && data.error.message) || '备份失败');
          setBackupInfo(data);
          setRestorePath(data.path || '');
          setRestoreConfirmed(false);
          setNotice({ kind: 'ok', text: `备份完成：${data.path || ''}` });
          await refreshBackupStatus();
        } catch (error) {
          setNotice({ kind: 'error', text: `备份失败：${error.message}` });
        } finally {
          setBackupLoading(false);
        }
      };

      const doRestore = async () => {
        if (!restorePath.trim()) {
          setNotice({ kind: 'error', text: '请填写备份 ZIP 路径' });
          return;
        }
        if (!restoreConfirmed) {
          setNotice({ kind: 'error', text: '请先勾选确认：恢复会覆盖当前归档数据' });
          return;
        }
        setRestoreLoading(true);
        try {
          const data = await apiPost('/restore', { backupPath: restorePath.trim(), confirm: 'restore' });
          if (data.ok === false) throw new Error((data.error && data.error.message) || '恢复失败');
          setNotice({ kind: 'ok', text: `恢复完成：${data.restored_files || 0} 个归档文件${data.settings_restored ? '，设置已恢复' : ''}；恢复前已自动创建安全备份。` });
          await loadStateAndAccounts(false);
          setDashboardTick((value) => value + 1);
          setAlertsTick((value) => value + 1);
          setAttachmentTick((value) => value + 1);
          setRestoreConfirmed(false);
        } catch (error) {
          setNotice({ kind: 'error', text: `恢复失败：${error.message}` });
        } finally {
          setRestoreLoading(false);
        }
      };

      const checkHealth = async () => {
        setHealthLoading(true);
        setHealthError('');
        try {
          const data = await apiGet('/archive-health');
          if (data.ok === false) throw new Error((data.error && data.error.message) || '检查失败');
          setHealth(data);
        } catch (error) {
          setHealthError(error.message);
        } finally {
          setHealthLoading(false);
        }
      };

      const doBackfill = async () => {
        setMaintenanceBusy('backfill');
        try {
          const data = await apiPost('/backfill', {});
          if (data.ok === false) throw new Error((data.error && data.error.message) || '补采失败');
          setNotice({ kind: 'ok', text: `补采完成：${data.runs || 0} 个范围，补回 ${data.collected_messages || 0} 条消息${data.errors && data.errors.length ? `；${data.errors.join('；')}` : ''}` });
          setDashboardTick((value) => value + 1);
          setAlertsTick((value) => value + 1);
          setAttachmentTick((value) => value + 1);
          await checkHealth();
        } catch (error) {
          setNotice({ kind: 'error', text: `补采失败：${error.message}` });
        } finally {
          setMaintenanceBusy('');
        }
      };

      const doReindex = async () => {
        setMaintenanceBusy('reindex');
        try {
          const data = await apiPost('/reindex', {});
          if (data.ok === false) throw new Error((data.error && data.error.message) || '重建索引失败');
          setNotice({ kind: 'ok', text: `搜索索引已重建：${data.indexed || 0} 条消息` });
        } catch (error) {
          setNotice({ kind: 'error', text: `重建索引失败：${error.message}` });
        } finally {
          setMaintenanceBusy('');
        }
      };

      const setAttachmentFilter = (key, value) => {
        setAttachmentFilters((prev) => ({ ...prev, [key]: value }));
      };

      const reocrAttachment = async (item) => {
        setAttachmentBusyKey(item.id);
        try {
          const data = await apiPost('/attachments/ocr', { target: item.target_username, media_key: item.media_key });
          if (data.ok === false) throw new Error((data.error && data.error.message) || '重新识别失败');
          setNotice({ kind: 'ok', text: data.chars ? `OCR 完成，识别到 ${data.chars} 个字符` : 'OCR 完成，未识别到文字' });
          setAttachments((prev) => prev ? { ...prev, items: prev.items.map((row) => row.id === item.id ? { ...row, ocr_text: data.ocr_text || '', ocr_done: true } : row) } : prev);
          setDashboardTick((value) => value + 1);
        } catch (error) {
          setNotice({ kind: 'error', text: `重新 OCR 失败：${error.message}` });
        } finally {
          setAttachmentBusyKey('');
        }
      };

      const exportAttachments = async () => {
        setAttachmentExportBusy(true);
        try {
          const data = await apiPost('/attachments/export', attachmentFilters);
          if (data.ok === false) throw new Error((data.error && data.error.message) || '导出失败');
          setAttachmentExportPath(data.zip_path || '');
          setNotice({ kind: 'ok', text: `已导出 ${data.count} 个附件到 ZIP${data.missing ? `（另有 ${data.missing} 个缺失附件未包含）` : ''}` });
        } catch (error) {
          setNotice({ kind: 'error', text: `导出附件失败：${error.message}` });
        } finally {
          setAttachmentExportBusy(false);
        }
      };

      const watcherRunning = watcher && watcher.running;
      const watcherLines = [];
      if (watcherRunning) {
        watcherLines.push(`运行中 · PID ${watcher.pid} · 每 ${formatInterval(watcher.interval_seconds)}采集 · 第 ${watcher.cycle_count || 0} 轮`);
        if (!watcher.last_cycle_at) watcherLines.push('启动中，等待第一轮采集…');
        else watcherLines.push(`上次采集：${watcher.last_cycle_at}${watcher.last_cycle_ok === false ? '（失败）' : '（成功）'}`);
        if (watcher.last_message_count) watcherLines.push(`上次处理消息：${watcher.last_message_count} 条，写入文件：${watcher.last_files_written || 0} 个`);
        const media = watcher.last_media || {};
        const m = mediaLine(media);
        if (m) watcherLines.push(`附件：${m}`);
        if (watcher.next_cycle_at) watcherLines.push(`下次采集：${watcher.next_cycle_at}`);
        for (const r of (watcher.last_results || []).slice(0, 10)) {
          watcherLines.push(`  · ${r.target}：${r.message_count || 0} 条（${r.since} ~ ${r.until}）`);
        }
      } else {
        watcherLines.push('未运行');
      }
      if (watcher && watcher.last_error) watcherLines.push(`错误：${watcher.last_error}`);

      const totalGroups = (groupData.counts && groupData.counts.groups) || (catalogAccount && catalogAccount.counts && catalogAccount.counts.groups) || 0;
      const totalFriends = (catalogAccount && catalogAccount.counts && catalogAccount.counts.friends) || (groupData.counts && groupData.counts.friends) || 0;
      const friendEmptyHint = !friendQuery.trim()
        ? `共 ${totalFriends} 个好友，请输入姓名/备注关键词搜索`
        : '没有匹配的好友';

      const selectedSection = h('div', { className: 'wxa-catalog' },
        h('div', { className: 'wxa-section-title' },
          h('h4', null, `已选目标（${selected.length}）`),
          selected.length ? h('button', { type: 'button', className: 'wxa-btn', onClick: () => setField({ targets: [] }), disabled: Boolean(busy) }, '清空') : null
        ),
        selected.length === 0
          ? h('p', { className: 'wxa-hint' }, '还没有选择群或好友。请在下方勾选需要归档的微信群或微信好友。')
          : h('div', { className: 'wxa-selected' },
              selected.map((t) => h('span', { key: targetKey(t), className: 'wxa-chip' },
                h('span', null, `${t.type === 'group' ? '群' : t.type === 'friend' ? '好友' : '目标'} · ${t.name}${t.username ? `（${maskUsername(t.username)}）` : ''}`),
                h('button', { type: 'button', 'aria-label': `移除 ${t.name}`, onClick: () => removeTarget(t), disabled: Boolean(busy) }, '×')
              ))
            )
      );

      const renderHero = () => h('header', { className: 'wxa-hero' },
        h('div', { className: 'wxa-hero-main' },
          h('div', { className: 'wxa-logo', 'aria-hidden': true },
            h('svg', { width: 26, height: 26, viewBox: '0 0 24 24', fill: 'none' },
              h('path', { d: 'M4 5.5h16v10.2H10.2L6 19v-3.3H4z', stroke: 'currentColor', strokeWidth: 1.7, strokeLinejoin: 'round' }),
              h('path', { d: 'M8 9h8M8 12.2h5', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round' })
            )
          ),
          h('div', { style: { minWidth: 0 } },
            h('div', { className: 'wxa-eyebrow' }, 'WECHAT WORK ASSISTANT'),
            h('h1', null, '微信工作助理'),
            h('p', { className: 'wxa-hero-desc' }, '把群聊与工作沟通，沉淀成可搜索、可提醒、可执行的工作档案。')
          )
        ),
        h('div', { className: 'wxa-hero-actions' },
          h('span', { className: `wxa-live-pill ${watcherRunning ? 'live' : ''}`, title: watcherRunning ? '后台监控正在运行' : '后台监控未运行' },
            h('span', { className: 'wxa-live-dot', 'aria-hidden': true }),
            watcherRunning ? '监控运行中' : '监控未运行'
          ),
          h('button', { type: 'button', className: 'wxa-btn wxa-btn-soft', onClick: refresh, disabled: Boolean(busy) || Boolean(alertBusy) }, busy === 'refreshing' ? '刷新中…' : '刷新状态'),
          h('button', { type: 'button', className: 'wxa-btn wxa-btn-tint', onClick: saveOnly, disabled: Boolean(busy) || Boolean(alertBusy) }, busy === 'saving' ? '保存中…' : '保存设置'),
          h('button', { type: 'button', className: 'wxa-btn primary', onClick: runNow, disabled: Boolean(busy) || Boolean(alertBusy) }, busy === 'running' ? '正在提取…' : '立即提取')
        )
      );

      const renderTabs = () => {
        const tabs = [
          { id: 'dashboard', label: '工作看板', tone: 'blue' },
          { id: 'search', label: '搜索摘要', tone: 'indigo' },
          { id: 'attachments', label: '附件中心', tone: 'cyan' },
          { id: 'settings', label: '采集设置', tone: 'teal' },
          { id: 'alerts', label: '提醒与待办', badge: alerts && alerts.unread ? alerts.unread : 0, tone: 'amber' },
          { id: 'reports', label: '报告推送', tone: 'violet' },
          { id: 'maintenance', label: '备份维护', tone: 'rose' },
          { id: 'help', label: '使用说明', tone: 'green' },
        ];
        return h('nav', { className: 'wxa-tabs', 'aria-label': '微信工作助理分区' },
          tabs.map((tab) => h('button', {
            key: tab.id,
            type: 'button',
            className: `wxa-tab tone-${tab.tone || 'blue'} ${activeTab === tab.id ? 'active' : ''}`,
            'aria-pressed': activeTab === tab.id,
            onClick: () => setActiveTab(tab.id),
          }, tab.label, tab.badge ? h('span', { className: 'wxa-tab-count' }, tab.badge) : null))
        );
      };

      const renderTaskRow = (item) => h('div', { key: item.key, className: `wxa-task ${item.done ? 'done' : ''} ${item.hidden ? 'hidden-task' : ''}` },
        h('input', {
          type: 'checkbox', className: 'wxa-task-check', checked: Boolean(item.done),
          'aria-label': item.done ? '标记为未完成' : '标记为已完成',
          onChange: () => toggleTask(item),
        }),
        h('div', { className: 'wxa-task-main' },
          h('div', { className: 'wxa-task-text' }, item.title || item.snippet || ''),
          h('div', { className: 'wxa-task-meta' },
            h('span', null, `${item.date || ''} ${item.time || ''} · ${item.chat || (item.source === 'manual' ? '手动待办' : '未知')}`),
            item.source === 'rule' ? h('span', { className: 'wxa-tag' }, `负责人 ${item.owner || '未指定'}`) : null,
            h('span', { className: `wxa-tag ${item.priority === 'high' ? 'danger' : item.priority === 'low' ? '' : 'warn'}` }, `优先级 ${item.priority === 'high' ? '高' : item.priority === 'low' ? '低' : '中'}`),
            item.pinned ? h('span', { className: 'wxa-tag primary' }, '置顶') : null,
            item.due_soon ? h('span', { className: 'wxa-tag warn' }, '即将到期') : null,
            item.overdue ? h('span', { className: 'wxa-tag danger' }, '已逾期') : null,
            item.deadline_date || item.deadline_label ? h('span', { className: `wxa-tag ${item.overdue ? 'danger' : 'warn'}` }, `截止 ${item.deadline_date || item.deadline_label}${item.deadline_time ? ` ${item.deadline_time}` : ''}`) : null,
            item.mute_reminders ? h('span', { className: 'wxa-tag' }, '已忽略到期提醒') : null,
            item.risk ? h('span', { className: 'wxa-tag danger' }, '风险') : null,
            item.done ? h('span', { className: 'wxa-tag' }, '已完成') : null,
            item.hidden ? h('span', { className: 'wxa-tag' }, '已隐藏') : null,
            item.source === 'manual' ? h('span', { className: 'wxa-tag primary' }, '手动新增') : null,
            item.actions && item.actions.length ? h('span', { className: 'wxa-tag primary' }, item.actions.slice(0, 3).join(' / ')) : null,
            h('button', { type: 'button', className: 'wxa-link-btn', onClick: () => openEditTask(item) }, '编辑'),
            item.archive_file ? h('button', { type: 'button', className: 'wxa-link-btn', onClick: () => openLocation(item.archive_file) }, '查看原文') : null,
            item.done ? h('button', { type: 'button', className: 'wxa-link-btn', onClick: () => archiveOneTodo(item.key), disabled: Boolean(todoArchiveBusy) }, todoArchiveBusy ? '归档中…' : '归档') : null
          ),
          item.note ? h('div', { className: 'wxa-task-note' }, `备注：${item.note}`) : null
        )
      );

      const renderDashboard = () => {
        const summary = dashboard && dashboard.summary ? dashboard.summary : {};
        const todos = dashboard && Array.isArray(dashboard.todos) ? dashboard.todos : [];
        const targets = dashboard && Array.isArray(dashboard.targets) ? dashboard.targets : [];
        const monthly = dashboard && Array.isArray(dashboard.monthly) ? dashboard.monthly : [];
        const alertRows = alerts && Array.isArray(alerts.results) ? alerts.results : [];
        const alertUnread = (alerts && alerts.unread) || 0;
        const unreadAlertRows = alertRows.filter((item) => !item.read);
        const dashboardAlertRows = unreadAlertRows.slice(0, 10);
        const openTodos = todos.filter((item) => !item.hidden && !item.done);
        const dashboardTodos = openTodos.slice(0, 10);
        const maxTarget = Math.max(1, ...targets.map((item) => Number(item.message_count) || 0));
        const maxMonth = Math.max(1, ...monthly.map((item) => Number(item.message_count) || 0));
        const kpis = [
          { label: '归档消息', value: summary.total_messages || 0, hint: `${summary.active_targets || 0} 个目标`, tone: 'primary' },
          { label: '未完成待办', value: summary.todo_open || 0, hint: `即将到期 ${summary.due_soon || 0} · 已完成 ${summary.todo_done || 0}`, tone: 'warn' },
          { label: '已逾期', value: summary.overdue || 0, hint: summary.overdue ? '需要优先处理' : '暂无逾期', tone: summary.overdue ? 'danger' : 'success' },
          { label: '未读提醒', value: summary.alerts_unread || 0, hint: '关键词命中', tone: summary.alerts_unread ? 'accent' : 'neutral' },
          { label: '活跃成员', value: summary.active_senders || 0, hint: `风险问题 ${summary.risk_count || 0} 条`, tone: 'neutral' },
        ];
        const rangeLabel = dashboard && dashboard.range
          ? `${dashboard.range.label}（${dashboard.range.since || '最早'} ~ ${dashboard.range.until}）`
          : '汇总归档消息、待办、风险与提醒';
        return h('div', { className: 'wxa-dash' },
          h('div', { className: 'wxa-dash-toolbar' },
            h('div', { className: 'wxa-dash-intro' },
              h('h2', { className: 'wxa-dash-title' }, '工作看板'),
              h('p', { className: 'wxa-hint' }, `${rangeLabel} · 规则式待办仅从明确的请求/行动词提取，仅供快速浏览`)
            ),
            h('div', { className: 'wxa-dash-controls' },
              h('div', { className: 'wxa-seg', role: 'group', 'aria-label': '看板时间范围' },
                [[7, '近7天'], [30, '近30天'], [365, '近一年'], [0, '全部']].map(([days, label]) => h('button', {
                  key: days, type: 'button', className: dashboardDays === days ? 'active' : '', onClick: () => changeDashboardDays(days),
                }, label))
              ),
              h('button', { type: 'button', className: 'wxa-btn wxa-btn-soft', onClick: openNewTask, disabled: Boolean(busy) }, '＋ 新增待办'),
              h('button', { type: 'button', className: 'wxa-btn wxa-btn-soft', onClick: () => setDashboardTick((value) => value + 1), disabled: Boolean(dashboardLoading) || Boolean(alertBusy) }, dashboardLoading ? '加载中…' : '刷新看板')
            )
          ),
          dashboardError ? h('div', { className: 'wxa-status wxa-error', role: 'alert' }, dashboardError) : null,
          !dashboard
            ? h('div', { className: 'wxa-empty' }, dashboardError ? '看板暂时无法加载，请稍后重试。' : '正在加载工作看板…')
            : h('div', { className: 'wxa-dash-layout' },
                h('div', { className: 'wxa-kpis' },
                  kpis.map((item) => h('div', { key: item.label, className: `wxa-kpi ${item.tone || ''}` },
                    h('span', { className: 'wxa-kpi-label' }, item.label),
                    h('strong', { className: 'wxa-kpi-value' }, String(item.value)),
                    h('span', { className: 'wxa-kpi-hint' }, item.hint)
                  ))
                ),
                h('div', { className: 'wxa-panel wxa-dash-reminders' },
                  h('div', { className: 'wxa-panel-title' },
                    h('div', { className: 'wxa-actions' },
                      h('h4', null, `提醒信息 · 关键词命中${alertUnread ? `（未读 ${alertUnread}）` : ''}`),
                      h('button', { type: 'button', className: 'wxa-btn wxa-btn-soft', onClick: () => { setRulesView('alerts'); setActiveTab('alerts'); } }, '提醒信息设置')
                    ),
                    h('div', { className: 'wxa-actions' },
                      h('span', { className: 'wxa-hint' }, `未读 ${alertUnread} 条`),
                      h('button', { type: 'button', className: 'wxa-btn wxa-btn-soft', onClick: () => { setRulesView('alerts'); setActiveTab('alerts'); } }, '查看全部提醒')
                    )
                  ),
                  alertsError ? h('div', { className: 'wxa-status wxa-error', role: 'alert' }, alertsError) : null,
                  alertsLoading && !alerts
                    ? h('div', { className: 'wxa-empty' }, '正在加载关键词提醒…')
                    : dashboardAlertRows.length
                      ? h('div', { className: 'wxa-alert-list wxa-dash-alert-list' },
                          dashboardAlertRows.map((item) => h('div', { key: item.id, className: 'wxa-alert-item' },
                            h('span', { className: 'wxa-alert-dot', 'aria-hidden': true }),
                            h('div', { className: 'wxa-task-main' },
                              h('div', { className: 'wxa-alert-top' },
                                h('span', { className: `wxa-tag ${alertColorClass(item.rule_color)}` }, item.rule_name || '提醒规则'),
                                item.rule_level && item.rule_level !== 'normal' ? h('span', { className: 'wxa-tag' }, alertLevelLabel(item.rule_level)) : null,
                                h('span', { className: 'wxa-tag primary' }, item.keyword || '关键词'),
                                item.read ? h('span', { className: 'wxa-tag' }, '已读') : h('span', { className: 'wxa-tag danger' }, '未读')
                              ),
                              h('div', { className: 'wxa-task-text', title: item.snippet || '' }, item.snippet || ''),
                              h('div', { className: 'wxa-dash-alert-meta', title: `${item.sender || '未知'} · ${item.chat || ''}` }, `${item.date || ''} ${item.time || ''} · ${item.sender || '未知'} · ${item.chat || ''}`),
                              h('div', { className: 'wxa-actions' },
                                h('button', { type: 'button', className: 'wxa-link-btn', onClick: () => markAlertsRead([item.id], !item.read), disabled: Boolean(alertBusy) }, item.read ? '标为未读' : '标为已读'),
                                item.archive_file ? h('button', { type: 'button', className: 'wxa-link-btn', onClick: () => openLocation(item.archive_file) }, '打开原文位置') : null,
                                item.media_file ? h('button', { type: 'button', className: 'wxa-link-btn', onClick: () => openLocation(item.media_file) }, '打开附件位置') : null
                              )
                            )
                          ))
                        )
                      : h('div', { className: 'wxa-empty' }, '当前没有未读提醒。已读提醒和全部记录在“提醒信息设置”底部。'),
                  h('p', { className: 'wxa-hint' }, unreadAlertRows.length > 10
                    ? `仅显示最新 10 条未读，共 ${alertUnread} 条未读；已读提醒和全部记录在“提醒信息设置”底部。`
                    : '仅显示未读提醒；已读提醒和全部记录在“提醒信息设置”底部。')
                ),
                h('div', { className: 'wxa-dash-grid' },
                  h('div', { className: 'wxa-panel wxa-dash-tasks' },
                    h('div', { className: 'wxa-panel-title' },
                      h('div', { className: 'wxa-actions' },
                        h('h4', null, `待办与跟进（未完成 ${summary.todo_open || openTodos.length}）`),
                        h('button', { type: 'button', className: 'wxa-btn wxa-btn-soft', onClick: () => { setRulesView('todo'); setActiveTab('alerts'); } }, '待办规则设置')
                      )
                    ),
                    dashboardTodos.length
                      ? h('div', { className: 'wxa-task-list' }, dashboardTodos.map(renderTaskRow))
                      : h('div', { className: 'wxa-empty' }, '当前范围内没有未完成待办，保持得不错。'),
                    h('p', { className: 'wxa-hint' }, Number(summary.todo_open) > 10
                      ? `仅显示前 10 条未完成，共 ${summary.todo_open} 条；其余及已完成/已隐藏记录在“待办规则设置”底部。`
                      : '仅显示未完成待办；已完成、已隐藏记录在“待办规则设置”底部。')
                  ),
                  h('div', { className: 'wxa-dash-side' },
                    h('div', { className: 'wxa-panel' },
                      h('div', { className: 'wxa-panel-title' },
                        h('h4', null, '目标工作量'),
                        h('span', { className: 'wxa-hint' }, `${targets.length} 个目标`)
                      ),
                      targets.length
                        ? h('div', { className: 'wxa-workload' },
                            targets.map((item) => h('div', { key: item.target, className: 'wxa-work-row' },
                              h('div', { className: 'wxa-work-head' },
                                h('span', { className: 'wxa-work-name', title: item.target }, item.target),
                                h('span', { className: 'wxa-work-num' }, `${item.message_count} 条 · ${item.active_senders} 人`)
                              ),
                              h('div', { className: 'wxa-bar' }, h('span', { style: { width: `${Math.max(4, Math.round(((Number(item.message_count) || 0) / maxTarget) * 100))}%` } })),
                              h('div', { className: 'wxa-work-sub' }, `待办 ${item.todo_open}/${item.todo_total} · 风险 ${item.risk_count}`)
                            ))
                          )
                        : h('div', { className: 'wxa-empty' }, '还没有归档数据'),
                    ),
                    h('div', { className: 'wxa-panel' },
                      h('div', { className: 'wxa-panel-title' },
                        h('h4', null, '月度趋势'),
                        h('span', { className: 'wxa-hint' }, '消息量')
                      ),
                      monthly.length
                        ? h('div', { className: 'wxa-month-bars' },
                            monthly.slice(-8).map((item) => h('div', { key: item.month, className: 'wxa-month', title: `${item.month}：${item.message_count} 条 / ${item.active_senders} 位活跃成员` },
                              h('span', { className: 'wxa-month-num' }, item.message_count),
                              h('span', { className: 'wxa-month-bar', style: { height: `${Math.max(6, Math.round(((Number(item.message_count) || 0) / maxMonth) * 58))}px` } }),
                              h('small', null, item.month.slice(2).replace('-', '/'))
                            ))
                          )
                        : h('div', { className: 'wxa-hint' }, '暂无趋势数据')
                    )
                  )
                )
              )
        );
      };

      const renderTodoRules = () => {
        const targetNames = Array.from(new Set([
          ...((dashboard && Array.isArray(dashboard.targets)) ? dashboard.targets.map((item) => item.target) : []),
          ...((settings.targets || []).map((item) => item.name)),
          ...(Array.isArray(settings.todoExcludeTargets) ? settings.todoExcludeTargets : []),
        ].filter(Boolean)));
        const disabled = Boolean(busy) || Boolean(alertBusy) || todoPreviewLoading;
        const excludeTargets = Array.isArray(settings.todoExcludeTargets) ? settings.todoExcludeTargets : [];
        const enabled = settings.todoRulesEnabled !== false;
        const preview = todoPreview;
        const previewSamples = preview && Array.isArray(preview.samples) ? preview.samples : [];
        return h(Section, {
          step: '☑',
          title: '待办规则设置',
          hint: '控制工作看板“待办与跟进”的规则待办；与关键词提醒规则互相独立。只按行动词做字面匹配，不调用 AI。',
        }, [
          h('div', { className: `wxa-rule-card c-${enabled ? 'blue' : 'purple'}` },
            h('div', { className: 'wxa-rule-head' },
              h('label', { className: 'wxa-switch' },
                h('input', {
                  type: 'checkbox', checked: enabled, disabled,
                  onChange: (event) => { setField({ todoRulesEnabled: event.target.checked }); setTodoPreview(null); },
                }),
                h('span', null, '启用规则待办')
              ),
              h('span', { className: 'wxa-hint' }, enabled ? '关闭后不生成规则待办；手动待办不受影响' : '当前已关闭：不会生成新的规则待办')
            ),
            h('div', { className: 'wxa-alert-rule-grid' },
              h('label', { className: 'wxa-field' },
                h('span', null, '行动词（每行或逗号分隔）'),
                h('textarea', {
                  className: 'wxa-textarea', value: todoActionWordsText,
                  placeholder: '例如：请登记、请确认、复核、催一下', disabled,
                  onChange: (event) => { setTodoActionWordsText(event.target.value); setTodoPreview(null); },
                }),
                h('span', { className: 'wxa-field-note' }, '消息包含任意一个行动词即成为规则待办；可按自己的沟通习惯增删。')
              ),
              h('label', { className: 'wxa-field' },
                h('span', null, '排除词（可选）'),
                h('textarea', {
                  className: 'wxa-textarea', value: todoExcludeWordsText,
                  placeholder: '例如：已安排、已付款、处理完毕', disabled,
                  onChange: (event) => { setTodoExcludeWordsText(event.target.value); setTodoPreview(null); },
                }),
                h('span', { className: 'wxa-field-note' }, '消息包含任意排除词时，即使命中行动词也不生成待办。')
              ),
              h('label', { className: 'wxa-field' },
                h('span', null, '排除发送人（可选）'),
                h('textarea', {
                  className: 'wxa-textarea', value: todoExcludeSendersText,
                  placeholder: '例如：张三、李四', disabled,
                  onChange: (event) => { setTodoExcludeSendersText(event.target.value); setTodoPreview(null); },
                }),
                h('span', { className: 'wxa-field-note' }, '按发送人显示名或 username 精确匹配，用逗号或换行分隔。')
              )
            ),
            h('div', { className: 'wxa-rule-targets' },
              h('span', { className: 'wxa-hint' }, '排除目标（不选=不过滤目标）：'),
              targetNames.length
                ? targetNames.map((name) => h('label', { key: name, className: 'wxa-target-check' },
                    h('input', {
                      type: 'checkbox', checked: excludeTargets.includes(name), disabled,
                      onChange: () => toggleTodoExcludeTarget(name),
                    }),
                    h('span', null, name)
                  ))
                : h('span', { className: 'wxa-hint' }, '暂无归档目标')
            )
          ),
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' } },
            h('div', { className: 'wxa-actions' },
              h('button', { type: 'button', className: 'wxa-btn', onClick: resetTodoActionWords, disabled }, '恢复默认行动词'),
              h('button', { type: 'button', className: 'wxa-btn', onClick: previewTodoRules, disabled }, todoPreviewLoading ? '预览中…' : '预览命中'),
              h('button', { type: 'button', className: 'wxa-btn primary', onClick: saveTodoRules, disabled }, busy === 'saving' ? '保存中…' : '保存并应用待办规则')
            )
          ),
          h('p', { className: 'wxa-hint' }, '预览按当前看板时间范围试算，不写入待办。保存后立即重新计算规则待办，不重启采集监控；已有手动待办和编辑、完成、隐藏状态继续保留。关闭规则待办后，基于规则待办的到期提醒也不再生成。'),
          preview ? h('div', { className: 'wxa-rule-preview-inline' },
            h('div', { className: 'wxa-alert-top' },
              h('span', { className: 'wxa-tag primary' }, `按草稿规则命中 ${preview.total || 0} 条规则待办`),
              h('span', { className: 'wxa-tag warn' }, `其中未完成 ${preview.open || 0} 条`),
              h('span', { className: 'wxa-hint' }, `${preview.label || ''}${preview.enabled === false ? ' · 规则待办已关闭' : ''}`)
            ),
            previewSamples.length
              ? h('div', { className: 'wxa-rule-samples' }, previewSamples.map((sample, index) => h('div', { key: index, className: 'wxa-rule-sample' },
                  `${sample.date || ''} ${sample.time || ''} · ${sample.chat || ''} · ${sample.sender || '未知'} · ${sample.title || ''}${sample.actions && sample.actions.length ? `（命中：${sample.actions.join(' / ')}）` : ''}${sample.deadline_date ? ` · 截止 ${sample.deadline_date}` : ''}`
                )))
              : h('div', { className: 'wxa-hint' }, preview.enabled === false ? '规则待办已关闭，当前没有规则待办。' : '当前范围内没有命中行动词的消息。')
          ) : null
        ]);
      };

      const renderTodoHistory = () => {
        const todos = dashboard && Array.isArray(dashboard.todos) ? dashboard.todos : [];
        const filteredTodos = todos.filter((item) => {
          if (taskFilter === 'hidden') return Boolean(item.hidden);
          if (taskFilter === 'open') return !item.hidden && !item.done;
          if (taskFilter === 'overdue') return !item.hidden && !item.done && item.overdue;
          if (taskFilter === 'due') return !item.hidden && !item.done && item.due_soon;
          if (taskFilter === 'done') return !item.hidden && item.done;
          return true;
        });
        const rangeLabel = dashboard && dashboard.range
          ? `${dashboard.range.label}（${dashboard.range.since || '最早'} ~ ${dashboard.range.until || '今天'}）`
          : '当前看板范围';
        const allTotal = Number.isFinite(Number(dashboard && dashboard.todos_all_total))
          ? Number(dashboard.todos_all_total)
          : todos.length;
        const hasMore = todos.length < allTotal;
        const filterLabels = [['all', '全部'], ['open', '未完成'], ['done', '已完成'], ['hidden', '已隐藏'], ['due', '即将到期'], ['overdue', '已逾期']];
        return h(Section, {
          step: '☑',
          title: `全部待办与跟进（${filteredTodos.length}）`,
          hint: `当前看板范围 ${rangeLabel} 的全部待办信息；与工作看板共用数据。默认“全部”显示未完成、已完成及已隐藏记录。已加载 ${todos.length} / 共 ${allTotal} 条。`,
        }, [
          h('div', { className: 'wxa-actions' },
            h('div', { className: 'wxa-seg', role: 'group', 'aria-label': '全部待办筛选' },
              filterLabels.map(([id, label]) => h('button', {
                key: id, type: 'button', className: taskFilter === id ? 'active' : '', onClick: () => setTaskFilter(id),
              }, label))
            ),
            h('button', { type: 'button', className: 'wxa-btn', onClick: archiveCompletedTodos, disabled: Boolean(todoArchiveBusy) || !dashboard }, todoArchiveBusy ? '归档中…' : '归档已完成'),
            hasMore ? h('button', { type: 'button', className: 'wxa-btn primary', onClick: () => setTodoLimit((value) => Math.min(100000, value + 100)), disabled: dashboardLoading }, dashboardLoading ? '加载中…' : '加载更多待办') : null,
            h('span', { className: 'wxa-hint' }, `当前显示 ${filteredTodos.length} 条 / 已加载 ${todos.length} 条 / 共 ${allTotal} 条`)
          ),
          !dashboard
            ? h('div', { className: 'wxa-empty' }, '正在加载待办…')
            : filteredTodos.length
              ? h('div', { className: 'wxa-task-list' }, filteredTodos.map(renderTaskRow))
              : h('div', { className: 'wxa-empty' }, taskFilter === 'all' ? '当前范围内暂无待办。' : '没有符合筛选条件的待办。')
        ]);
      };

      const renderTodoArchive = () => {
        const archivedAll = Array.isArray(todoArchive && todoArchive.results) ? todoArchive.results : [];
        const total = Number(todoArchive && todoArchive.total) || 0;
        const needle = todoArchiveQuery.trim().toLowerCase();
        const archivedTodos = needle
          ? archivedAll.filter((item) => [
              item.title, item.owner, item.chat, item.sender, item.date, item.time, item.archived_at,
            ].join(' ').toLowerCase().includes(needle))
          : archivedAll;
        const busy = Boolean(todoArchiveBusy);
        const priorityLabel = (value) => value === 'high' ? '高' : value === 'low' ? '低' : '中';
        return h(Section, {
          title: `归档待办（${total} 条）`,
          hint: `归档待办不显示在工作看板和“全部待办与跟进”中；可按标题、负责人、聊天或日期查询，支持恢复和彻底清理；彻底清理规则待办后，重新扫描规则也不会再生成为待办。${needle ? ` 当前匹配 ${archivedTodos.length} 条。` : ''}`,
          collapsible: true,
          open: todoArchiveOpen,
          onToggle: () => {
            if (todoArchiveOpen) setTodoArchiveQuery('');
            setTodoArchiveOpen(!todoArchiveOpen);
          },
        }, [
          h('div', { className: 'wxa-actions', style: { alignItems: 'center' } },
            h('input', {
              className: 'wxa-input', type: 'search', style: { flex: '1 1 280px', maxWidth: '520px' },
              placeholder: '查询归档待办：标题、负责人、聊天、日期',
              value: todoArchiveQuery, disabled: busy,
              onChange: (event) => setTodoArchiveQuery(event.target.value),
            }),
            h('button', {
              type: 'button', className: 'wxa-btn wxa-btn-danger',
              onClick: () => purgeArchivedTodos(), disabled: busy || total === 0,
            }, busy ? '处理中…' : '彻底清理全部归档')
          ),
          todoArchiveError ? h('div', { className: 'wxa-status wxa-error', role: 'alert' }, todoArchiveError) : null,
          todoArchiveLoading && archivedTodos.length === 0
            ? h('div', { className: 'wxa-empty' }, '正在加载归档待办…')
            : archivedTodos.length
              ? h('div', { className: 'wxa-task-list' }, archivedTodos.map((item) => h('div', { key: item.archive_id, className: 'wxa-task' },
                  h('div', { className: 'wxa-task-main' },
                    h('div', { className: 'wxa-task-text' }, item.title || item.snippet || ''),
                    h('div', { className: 'wxa-task-meta' },
                      h('span', null, `${item.date || ''} ${item.time || ''} · ${item.chat || (item.source === 'manual' ? '手动待办' : '未知')}`),
                      h('span', { className: 'wxa-tag' }, item.source === 'manual' ? '手动待办' : '规则待办'),
                      item.done ? h('span', { className: 'wxa-tag' }, '已完成') : h('span', { className: 'wxa-tag' }, '未完成'),
                      h('span', { className: 'wxa-tag' }, `优先级 ${priorityLabel(item.priority)}`),
                      h('span', { className: 'wxa-tag' }, `归档 ${item.archived_at || ''}`),
                      h('button', { type: 'button', className: 'wxa-link-btn', onClick: () => restoreArchivedTodos([item.archive_id]), disabled: busy }, '恢复'),
                      h('button', { type: 'button', className: 'wxa-link-btn wxa-link-danger', onClick: () => purgeArchivedTodos([item.archive_id]), disabled: busy }, '彻底清理')
                    )
                  )
                )))
              : h('div', { className: 'wxa-empty' }, todoArchiveQuery.trim() ? '没有匹配的归档待办。' : '暂无归档待办。已完成的待办可点上方“归档已完成”归档。')
        ]);
      };

      const renderAlerts = () => {
        const rows = alerts && Array.isArray(alerts.results) ? alerts.results : [];
        const unread = (alerts && alerts.unread) || 0;
        const previews = new Map((alertPreview && Array.isArray(alertPreview.rules) ? alertPreview.rules : []).map((item) => [item.id, item]));
        const targetNames = Array.from(new Set([
          ...((dashboard && Array.isArray(dashboard.targets)) ? dashboard.targets.map((item) => item.target) : []),
          ...((settings.targets || []).map((item) => item.name)),
        ].filter(Boolean)));
        const colorOptions = [['blue', '蓝色'], ['green', '绿色'], ['orange', '橙色'], ['red', '红色'], ['purple', '紫色']];
        const rulesSwitch = h('div', { className: 'wxa-seg wxa-rules-subtabs', role: 'tablist', 'aria-label': '规则设置二级分类' },
          h('button', {
            type: 'button', className: rulesView === 'alerts' ? 'active' : '', 'aria-pressed': rulesView === 'alerts',
            onClick: () => setRulesView('alerts'),
          }, '提醒信息设置'),
          h('button', {
            type: 'button', className: rulesView === 'todo' ? 'active' : '', 'aria-pressed': rulesView === 'todo',
            onClick: () => setRulesView('todo'),
          }, '待办规则设置')
        );
        const activeTotal = Number(alerts && alerts.total) || rows.length;
        const readCount = Math.max(0, activeTotal - unread);
        const selectedCount = selectedAlertIds.length;
        const allSelected = rows.length > 0 && selectedCount === rows.length;
        const renderAlertArchive = () => {
          const archivedAll = Array.isArray(alertArchive && alertArchive.results) ? alertArchive.results : [];
          const total = Number(alertArchive && alertArchive.total) || 0;
          const needle = alertArchiveQuery.trim().toLowerCase();
          const archivedRows = needle
            ? archivedAll.filter((item) => [
                item.date, item.time, item.sender, item.chat, item.rule_name,
                item.keyword, item.snippet, item.archived_at,
              ].join(' ').toLowerCase().includes(needle))
            : archivedAll;
          const busy = Boolean(alertBusy);
          const restoreVisible = () => {
            const ids = archivedRows.map((item) => item.id);
            if (!ids.length) return;
            if (ids.length > 1 && !confirmAction(`确定恢复当前显示的 ${ids.length} 条归档提醒？`)) return;
            restoreArchivedAlerts(ids);
          };
          return h(Section, {
            title: `归档提醒（${total} 条）`,
            hint: `手动归档、超过自动归档天数的提醒都保存在这里；不会出现在工作看板。展开后可按内容、规则、关键词、发送人或日期查询，支持恢复和彻底清理；彻底清理后重新扫描规则也不会再生成这些提醒。${needle ? ` 当前匹配 ${archivedRows.length} 条。` : ''}`,
            collapsible: true,
            open: alertArchiveOpen,
            onToggle: () => {
              if (alertArchiveOpen) setAlertArchiveQuery('');
              setAlertArchiveOpen(!alertArchiveOpen);
            },
          }, [
            h('div', { className: 'wxa-actions', style: { alignItems: 'center' } },
              h('input', {
                className: 'wxa-input', type: 'search', style: { flex: '1 1 260px', maxWidth: '520px' },
                placeholder: '查询归档提醒：内容、规则、关键词、发送人、聊天、日期',
                value: alertArchiveQuery, disabled: busy,
                onChange: (event) => setAlertArchiveQuery(event.target.value),
              }),
              h('button', { type: 'button', className: 'wxa-btn', onClick: restoreVisible, disabled: busy || !archivedRows.length }, '恢复当前结果'),
              h('button', { type: 'button', className: 'wxa-btn wxa-btn-danger', onClick: () => purgeArchivedAlerts(archivedRows.map((item) => item.id)), disabled: busy || !archivedRows.length }, '清理当前结果'),
              h('button', { type: 'button', className: 'wxa-btn wxa-btn-danger', onClick: () => purgeArchivedAlerts(), disabled: busy || !total }, '清理全部归档')
            ),
            alertsLoading && archivedAll.length === 0
              ? h('div', { className: 'wxa-empty' }, '正在加载归档提醒…')
              : archivedRows.length
                ? h('div', { className: 'wxa-alert-list' },
                    archivedRows.map((item) => h('div', { key: item.id, className: 'wxa-alert-item' },
                      h('div', { className: 'wxa-task-main' },
                        h('div', { className: 'wxa-alert-top' },
                          h('span', { className: `wxa-tag ${alertColorClass(item.rule_color)}` }, item.rule_name || '提醒规则'),
                          h('span', { className: 'wxa-tag' }, alertLevelLabel(item.rule_level)),
                          h('span', { className: 'wxa-tag primary' }, item.keyword || '关键词'),
                          item.read ? h('span', { className: 'wxa-tag' }, '已读') : h('span', { className: 'wxa-tag danger' }, '未读'),
                          h('span', { className: 'wxa-hint' }, `${item.date || ''} ${item.time || ''} · ${item.sender || '未知'} · ${item.chat || ''}`)
                        ),
                        h('div', { className: 'wxa-task-text' }, item.snippet || ''),
                        h('div', { className: 'wxa-actions' },
                          h('span', { className: 'wxa-hint' }, `归档于 ${item.archived_at || '未知时间'}`),
                          h('button', { type: 'button', className: 'wxa-link-btn', onClick: () => restoreArchivedAlerts([item.id]), disabled: busy }, '恢复'),
                          h('button', { type: 'button', className: 'wxa-link-btn wxa-link-danger', onClick: () => purgeArchivedAlerts([item.id]), disabled: busy }, '彻底清理'),
                          item.archive_file ? h('button', { type: 'button', className: 'wxa-link-btn', onClick: () => openLocation(item.archive_file) }, '打开原文位置') : null,
                          item.media_file ? h('button', { type: 'button', className: 'wxa-link-btn', onClick: () => openLocation(item.media_file) }, '打开附件位置') : null
                        )
                      )
                    ))
                  )
                : h('div', { className: 'wxa-empty' }, needle ? '没有匹配的归档提醒。' : '暂无归档提醒。可在上方选择提醒归档，或等待超过自动归档天数。')
          ]);
        };
        if (rulesView === 'todo') return h('div', { className: 'wxa-stack' }, rulesSwitch, renderTodoRules(), renderTodoHistory(), renderTodoArchive());
        return h('div', { className: 'wxa-stack' }, rulesSwitch,
          h(Section, {
            step: '✦',
            title: '提醒信息设置',
            hint: '支持多条规则；每条规则可单独设置关键词、排除词、排除发送人、适用目标、颜色和级别。关键词必须完整出现（不会拆成单字，英文按整词边界匹配）。',
          }, [
            h('div', { className: 'wxa-rule-list' },
              alertRulesDraft.map((rule) => {
                const preview = previews.get(rule.id);
                return h('div', { key: rule.id, className: `wxa-rule-card c-${rule.color || 'blue'}` },
                  h('div', { className: 'wxa-rule-head' },
                    h('label', { className: 'wxa-switch' },
                      h('input', {
                        type: 'checkbox', checked: rule.enabled !== false,
                        disabled: Boolean(busy) || Boolean(alertBusy),
                        onChange: (event) => updateAlertRule(rule.id, { enabled: event.target.checked }),
                      }),
                      h('span', null, '启用')
                    ),
                    h('input', {
                      className: 'wxa-input wxa-rule-name', value: rule.name || '', placeholder: '规则名称',
                      disabled: Boolean(busy) || Boolean(alertBusy),
                      onChange: (event) => updateAlertRule(rule.id, { name: event.target.value }),
                    }),
                    h('label', { className: 'wxa-inline-field' },
                      h('span', null, '颜色'),
                      h('select', {
                        className: 'wxa-select', value: rule.color || 'blue', disabled: Boolean(busy) || Boolean(alertBusy),
                        onChange: (event) => updateAlertRule(rule.id, { color: event.target.value }),
                      }, colorOptions.map(([value, label]) => h('option', { key: value, value }, label)))
                    ),
                    h('label', { className: 'wxa-inline-field' },
                      h('span', null, '级别'),
                      h('select', {
                        className: 'wxa-select', value: rule.level || 'normal', disabled: Boolean(busy) || Boolean(alertBusy),
                        onChange: (event) => updateAlertRule(rule.id, { level: event.target.value }),
                      },
                        h('option', { value: 'normal' }, '普通'),
                        h('option', { value: 'important' }, '重要'),
                        h('option', { value: 'urgent' }, '紧急')
                      )
                    ),
                    h('button', {
                      type: 'button', className: 'wxa-icon-btn', 'aria-label': `删除规则 ${rule.name || ''}`,
                      disabled: Boolean(busy) || Boolean(alertBusy),
                      onClick: () => removeAlertRule(rule.id),
                    }, '×')
                  ),
                  h('div', { className: 'wxa-alert-rule-grid' },
                    h('label', { className: 'wxa-field' },
                      h('span', null, '提醒关键词'),
                      h('input', {
                        className: 'wxa-input', type: 'text', value: rule.keywordsText || '',
                        placeholder: '例如：截止、报审、请确认',
                        disabled: Boolean(busy) || Boolean(alertBusy),
                        onChange: (event) => updateAlertRule(rule.id, { keywordsText: event.target.value }),
                      }),
                      h('span', { className: 'wxa-field-note' }, '用逗号或换行分隔；按完整关键词连续匹配，不会因出现单个字而命中')
                    ),
                    h('label', { className: 'wxa-field' },
                      h('span', null, '排除词（可选）'),
                      h('input', {
                        className: 'wxa-input', type: 'text', value: rule.excludeKeywordsText || '',
                        placeholder: '命中这些词就不提醒',
                        disabled: Boolean(busy) || Boolean(alertBusy),
                        onChange: (event) => updateAlertRule(rule.id, { excludeKeywordsText: event.target.value }),
                      }),
                      h('span', { className: 'wxa-field-note' }, '排除词优先，按完整关键词匹配')
                    ),
                    h('label', { className: 'wxa-field' },
                      h('span', null, '排除发送人（可选）'),
                      h('input', {
                        className: 'wxa-input', type: 'text', value: rule.excludeSendersText || '',
                        placeholder: '例如：张三、李四',
                        disabled: Boolean(busy) || Boolean(alertBusy),
                        onChange: (event) => updateAlertRule(rule.id, { excludeSendersText: event.target.value }),
                      }),
                      h('span', { className: 'wxa-field-note' }, '按发送人显示名或 username 精确匹配')
                    )
                  ),
                  h('div', { className: 'wxa-rule-targets' },
                    h('span', { className: 'wxa-hint' }, '适用目标（不选=全部归档目标）：'),
                    targetNames.length
                      ? targetNames.map((name) => h('label', { key: name, className: 'wxa-target-check' },
                          h('input', {
                            type: 'checkbox', checked: (rule.targets || []).includes(name),
                            disabled: Boolean(busy) || Boolean(alertBusy),
                            onChange: () => toggleAlertRuleTarget(rule.id, name),
                          }),
                          h('span', null, name)
                        ))
                      : h('span', { className: 'wxa-hint' }, '暂无已归档目标；保存后默认全部')
                  ),
                  preview
                    ? h('div', { className: 'wxa-rule-preview-inline' },
                        h('span', { className: `wxa-tag ${alertColorClass(rule.color)}` }, `试跑命中 ${preview.count} 条`),
                        preview.samples && preview.samples.length
                          ? h('div', { className: 'wxa-rule-samples' },
                              preview.samples.map((sample, index) => h('div', { key: index, className: 'wxa-rule-sample' },
                                `${sample.date || ''} ${sample.time || ''} · ${sample.sender || '未知'} · ${sample.chat || ''} · ${sample.keyword || ''}：${sample.snippet || ''}`
                              ))
                            )
                          : null
                      )
                    : null
                );
              })
            ),
            h('div', { className: 'wxa-actions', style: { alignItems: 'center' } },
              h('label', { className: 'wxa-inline-field' },
                h('span', null, '提醒自动归档'),
                h('input', {
                  className: 'wxa-input', type: 'number', min: 0, max: 3650, step: 1,
                  style: { width: '104px' }, value: settings.alertArchiveDays ?? 90,
                  disabled: Boolean(busy) || Boolean(alertBusy),
                  onChange: (event) => setField({ alertArchiveDays: event.target.value === '' ? '' : Number(event.target.value) }),
                }),
                h('span', null, '天（0=不自动归档）')
              ),
              h('span', { className: 'wxa-hint' }, '保存后生效：超过保留天数的提醒（含未读）会自动移入下方“归档提醒”，归档后可恢复。')
            ),
            h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' } },
              h('label', { className: 'wxa-switch' },
                h('input', {
                  type: 'checkbox', checked: settings.alertsEnabled !== false,
                  disabled: Boolean(busy) || Boolean(alertBusy),
                  onChange: (event) => setField({ alertsEnabled: event.target.checked }),
                }),
                h('span', null, '总开关：启用关键词提醒')
              ),
              h('div', { className: 'wxa-actions' },
                h('button', { type: 'button', className: 'wxa-btn', onClick: addAlertRule, disabled: Boolean(busy) || Boolean(alertBusy) }, '＋ 新增规则'),
                h('button', { type: 'button', className: 'wxa-btn', onClick: previewAlertRules, disabled: Boolean(busy) || Boolean(alertBusy) || alertPreviewLoading }, alertPreviewLoading ? '试跑中…' : '预览命中'),
                h('button', { type: 'button', className: 'wxa-btn primary', onClick: saveRulesAndScan, disabled: Boolean(busy) || Boolean(alertBusy) }, alertBusy === 'save' ? '保存并扫描中…' : '保存并应用规则'),
                h('button', { type: 'button', className: 'wxa-btn', onClick: rescanAlerts, disabled: Boolean(busy) || Boolean(alertBusy) }, alertBusy === 'scan' ? '扫描中…' : '按已保存规则扫描'),
                h('button', { type: 'button', className: 'wxa-btn', onClick: () => markAlertsRead(), disabled: Boolean(busy) || Boolean(alertBusy) || !unread }, alertBusy === 'read' ? '处理中…' : `全部已读${unread ? `（${unread}）` : ''}`)
              )
            ),
            h('p', { className: 'wxa-hint' }, '建议先点“预览命中”查看当前规则会命中多少条消息（不会写入提醒）。确认后再点“保存并应用规则”：保存后会重启后台监控用于新采集消息，并重建提醒、重置已读状态。顶部的“保存设置”在关键词提醒规则发生变化时也会自动重建提醒；仅修改待办规则或其他设置不会重置提醒已读状态。')
          ]),
          alertPreview
            ? h(Section, {
                step: '◎',
                title: `规则预览（共命中 ${alertPreview.total || 0} 条）`,
                hint: `基于已归档 ${alertPreview.messages || 0} 条消息试算，未写入提醒列表；每条启用的规则显示命中和最多 5 个示例。`,
              }, [
                alertPreview.rules && alertPreview.rules.length
                  ? h('div', { className: 'wxa-rule-preview-list' },
                      alertPreview.rules.map((preview) => h('div', { key: preview.id, className: `wxa-rule-preview c-${preview.color || 'blue'}` },
                        h('div', { className: 'wxa-alert-top' },
                          h('span', { className: `wxa-tag ${alertColorClass(preview.color)}` }, preview.name || '规则'),
                          h('span', { className: 'wxa-tag' }, alertLevelLabel(preview.level)),
                          h('span', { className: 'wxa-hint' }, `命中 ${preview.count} 条`)
                        ),
                        preview.samples && preview.samples.length
                          ? h('div', { className: 'wxa-rule-samples' },
                              preview.samples.map((sample, index) => h('div', { key: index, className: 'wxa-rule-sample' },
                                `${sample.date || ''} ${sample.time || ''} · ${sample.sender || '未知'} · ${sample.chat || ''} · ${sample.keyword || ''}：${sample.snippet || ''}`
                              ))
                            )
                          : h('div', { className: 'wxa-hint' }, '没有命中消息')
                      ))
                    )
                  : h('div', { className: 'wxa-empty' }, '当前没有启用的规则，或规则没有关键词。')
              ])
            : null,
          h(Section, {
            step: '✦',
            title: `全部提醒（共 ${activeTotal} 条${unread ? `，未读 ${unread}` : ''}）`,
            hint: '显示当前活动提醒（含已读和未读），按时间倒序；可单条或批量归档、彻底删除，也可切换已读状态。归档提醒默认折叠在下方，点击“归档提醒（N 条）”标题后查询、恢复和清理。',
          }, [
            h('div', { className: 'wxa-actions' },
              h('label', { className: 'wxa-check' },
                h('input', {
                  type: 'checkbox', checked: allSelected, disabled: Boolean(alertBusy) || !rows.length,
                  onChange: () => setSelectedAlertIds(allSelected ? [] : rows.map((item) => item.id)),
                }),
                h('span', null, allSelected ? '取消全选' : '全选')
              ),
              h('button', { type: 'button', className: 'wxa-btn', onClick: archiveReadAlerts, disabled: Boolean(alertBusy) || !readCount }, alertBusy === 'manage' ? '处理中…' : `归档已读${readCount ? `（${readCount}）` : ''}`),
              h('button', { type: 'button', className: 'wxa-btn wxa-btn-danger', onClick: deleteReadAlerts, disabled: Boolean(alertBusy) || !readCount }, `删除已读${readCount ? `（${readCount}）` : ''}`),
              h('button', { type: 'button', className: 'wxa-btn', onClick: () => archiveAlertsByIds(selectedAlertIds), disabled: Boolean(alertBusy) || !selectedCount }, `归档所选${selectedCount ? `（${selectedCount}）` : ''}`),
              h('button', { type: 'button', className: 'wxa-btn wxa-btn-danger', onClick: () => deleteAlertsByIds(selectedAlertIds), disabled: Boolean(alertBusy) || !selectedCount }, `删除所选${selectedCount ? `（${selectedCount}）` : ''}`),
              h('span', { className: 'wxa-hint' }, `已读 ${readCount} 条 / 已选 ${selectedCount} 条`)
            ),
            alertsError ? h('div', { className: 'wxa-status wxa-error', role: 'alert' }, alertsError) : null,
            alertsLoading && !alerts
              ? h('div', { className: 'wxa-empty' }, '正在加载提醒…')
              : rows.length
                ? h('div', { className: 'wxa-alert-list' },
                    rows.map((item) => h('div', { key: item.id, className: `wxa-alert-item ${item.read ? 'read' : ''}` },
                      h('input', {
                        type: 'checkbox', checked: selectedAlertIds.includes(item.id), disabled: Boolean(alertBusy),
                        'aria-label': `选择提醒：${item.keyword || item.rule_name || item.id}`,
                        onChange: () => toggleAlertSelection(item.id),
                      }),
                      h('span', { className: 'wxa-alert-dot', 'aria-hidden': true }),
                      h('div', { className: 'wxa-task-main' },
                        h('div', { className: 'wxa-alert-top' },
                          h('span', { className: `wxa-tag ${alertColorClass(item.rule_color)}` }, item.rule_name || '提醒规则'),
                          h('span', { className: 'wxa-tag' }, alertLevelLabel(item.rule_level)),
                          h('span', { className: 'wxa-tag primary' }, item.keyword || '关键词'),
                          item.read ? h('span', { className: 'wxa-tag' }, '已读') : h('span', { className: 'wxa-tag danger' }, '未读'),
                          h('span', { className: 'wxa-hint' }, `${item.date || ''} ${item.time || ''} · ${item.sender || '未知'} · ${item.chat || ''}`)
                        ),
                        h('div', { className: 'wxa-task-text' }, item.snippet || ''),
                        h('div', { className: 'wxa-actions' },
                          h('button', { type: 'button', className: 'wxa-link-btn', onClick: () => markAlertsRead([item.id], !item.read), disabled: Boolean(alertBusy) }, item.read ? '标为未读' : '标为已读'),
                          h('button', { type: 'button', className: 'wxa-link-btn', onClick: () => archiveAlertsByIds([item.id]), disabled: Boolean(alertBusy) }, '归档'),
                          h('button', { type: 'button', className: 'wxa-link-btn wxa-link-danger', onClick: () => deleteAlertsByIds([item.id]), disabled: Boolean(alertBusy) }, '删除'),
                          item.archive_file ? h('button', { type: 'button', className: 'wxa-link-btn', onClick: () => openLocation(item.archive_file) }, '打开原文位置') : null,
                          item.media_file ? h('button', { type: 'button', className: 'wxa-link-btn', onClick: () => openLocation(item.media_file) }, '打开附件位置') : null
                        )
                      )
                    ))
                  )
                : h('div', { className: 'wxa-empty' }, settings.alertsEnabled === false ? '关键词提醒已关闭；开启并保存规则后即可收到提醒。' : '暂无命中关键词的提醒。可在上方调整关键词并重新扫描。')
          ]),
          renderAlertArchive()
        );
      };

      const renderTaskModal = () => {
        if (!taskEditor) return null;
        const editor = taskEditor;
        const setEditorField = (patch) => setTaskEditor((prev) => prev ? { ...prev, ...patch } : prev);
        return h('div', {
          className: 'wxa-modal-backdrop', role: 'dialog', 'aria-modal': true, 'aria-label': editor.key ? '编辑待办' : '新增待办',
          onClick: (event) => { if (event.target === event.currentTarget && !taskBusy) setTaskEditor(null); },
        },
          h('div', { className: 'wxa-modal' },
            h('div', { className: 'wxa-modal-head' },
              h('h3', null, editor.key ? '编辑待办' : '新增待办'),
              h('button', { type: 'button', className: 'wxa-icon-btn', 'aria-label': '关闭', onClick: () => { if (!taskBusy) setTaskEditor(null); } }, '×')
            ),
            h('div', { className: 'wxa-modal-body' },
              h('label', { className: 'wxa-field' },
                h('span', null, '待办内容'),
                h('input', { className: 'wxa-input', value: editor.title || '', disabled: taskBusy, placeholder: '请输入待办事项', onChange: (event) => setEditorField({ title: event.target.value }) })
              ),
              h('div', { className: 'wxa-form-grid' },
                h('label', { className: 'wxa-field' },
                  h('span', null, '负责人'),
                  h('input', { className: 'wxa-input', value: editor.owner || '', disabled: taskBusy, placeholder: '例如：张三', onChange: (event) => setEditorField({ owner: event.target.value }) })
                ),
                h('label', { className: 'wxa-field' },
                  h('span', null, '截止日期'),
                  h('input', { className: 'wxa-input', type: 'date', value: editor.deadline_date || '', disabled: taskBusy, onChange: (event) => setEditorField({ deadline_date: event.target.value }) })
                ),
                h('label', { className: 'wxa-field' },
                  h('span', null, '截止时间（可选）'),
                  h('input', { className: 'wxa-input', type: 'time', value: editor.deadline_time || '', disabled: taskBusy, onChange: (event) => setEditorField({ deadline_time: event.target.value }) })
                ),
                h('label', { className: 'wxa-field' },
                  h('span', null, '优先级'),
                  h('select', { className: 'wxa-select', value: editor.priority || 'normal', disabled: taskBusy, onChange: (event) => setEditorField({ priority: event.target.value }) },
                    h('option', { value: 'high' }, '高'),
                    h('option', { value: 'normal' }, '中'),
                    h('option', { value: 'low' }, '低')
                  )
                ),
                h('label', { className: 'wxa-check' },
                  h('input', { type: 'checkbox', checked: Boolean(editor.pinned), disabled: taskBusy, onChange: (event) => setEditorField({ pinned: event.target.checked }) }),
                  h('span', null, '置顶待办')
                ),
                h('label', { className: 'wxa-check' },
                  h('input', { type: 'checkbox', checked: Boolean(editor.mute_reminders), disabled: taskBusy, onChange: (event) => setEditorField({ mute_reminders: event.target.checked }) }),
                  h('span', null, '忽略此待办的到期提醒')
                )
              ),
              h('label', { className: 'wxa-field' },
                h('span', null, '稍后提醒（可选）'),
                h('input', { className: 'wxa-input', type: 'datetime-local', value: editor.remind_after || '', disabled: taskBusy, onChange: (event) => setEditorField({ remind_after: event.target.value }) }),
                h('span', { className: 'wxa-field-note' }, '设置后，这个时间之前不会推送到期提醒；留空表示正常提醒')
              ),
              h('label', { className: 'wxa-field' },
                h('span', null, '备注'),
                h('textarea', { className: 'wxa-textarea', rows: 3, value: editor.note || '', disabled: taskBusy, placeholder: '可选：进展、联系电话、材料要求等', onChange: (event) => setEditorField({ note: event.target.value }) })
              ),
              editor.source === 'rule'
                ? h('label', { className: 'wxa-check' },
                    h('input', { type: 'checkbox', checked: Boolean(editor.hidden), disabled: taskBusy, onChange: (event) => setEditorField({ hidden: event.target.checked }) }),
                    h('span', null, '隐藏这条规则待办（例如误报；可在“已隐藏”中恢复）')
                  )
                : null,
              editor.key && editor.source === 'manual' ? h('p', { className: 'wxa-hint' }, '手动待办可修改标题、负责人、截止日期、优先级和备注。') : null
            ),
            h('div', { className: 'wxa-modal-foot' },
              editor.key && editor.source === 'manual'
                ? h('button', { type: 'button', className: 'wxa-btn wxa-btn-danger', onClick: deleteTaskEditor, disabled: taskBusy }, '删除待办')
                : null,
              h('div', { style: { flex: 1 } }),
              h('button', { type: 'button', className: 'wxa-btn', onClick: () => { if (!taskBusy) setTaskEditor(null); }, disabled: taskBusy }, '取消'),
              h('button', { type: 'button', className: 'wxa-btn primary', onClick: saveTaskEditor, disabled: taskBusy }, taskBusy ? '保存中…' : '保存待办')
            )
          )
        );
      };

      const renderReports = () => {
        const files = reportResult && reportResult.files ? reportResult.files : {};
        const aiFiles = aiResult && aiResult.files ? aiResult.files : {};
        const showingAi = reportView === 'ai' && Boolean(aiResult);
        const displayMarkdown = showingAi ? (aiResult.markdown || '') : ((reportResult && reportResult.markdown) || '');
        const displayTitle = showingAi ? (aiResult.title || 'AI 润色版') : ((reportResult && reportResult.title) || '报告预览');
        const displayFiles = showingAi ? aiFiles : files;
        const displayDirectory = showingAi ? (aiResult.directory || '') : ((reportResult && reportResult.directory) || '');
        return h('div', { className: 'wxa-stack' },
          h(Section, {
            step: '▤',
            title: '日报 / 周报一键成稿',
            hint: '选择日期生成工作日报或周报，自动整理进展、风险、待办与下一步；保存到输出目录的 reports/，支持 Markdown、Word 和 PDF。',
          }, [
            h('div', { className: 'wxa-row', style: { alignItems: 'flex-end' } },
              h('label', { className: 'wxa-field', style: { flex: '0 1 160px' } },
                h('span', null, '报告类型'),
                h('select', { className: 'wxa-select', value: reportKind, disabled: reportLoading, onChange: (event) => setReportKind(event.target.value) },
                  h('option', { value: 'daily' }, '工作日报'),
                  h('option', { value: 'weekly' }, '工作周报')
                )
              ),
              h('label', { className: 'wxa-field', style: { flex: '0 1 190px' } },
                h('span', null, '参考日期'),
                h('input', { className: 'wxa-input', type: 'date', value: reportDate, disabled: reportLoading, onChange: (event) => setReportDate(event.target.value) })
              ),
              h('div', { className: 'wxa-actions' },
                h('button', { type: 'button', className: 'wxa-btn primary', onClick: generateReport, disabled: reportLoading || Boolean(busy) }, reportLoading ? '正在生成…' : '生成并导出报告'),
                h('button', { type: 'button', className: 'wxa-btn', onClick: runAiPolish, disabled: aiLoading || reportLoading || Boolean(busy) }, aiLoading ? 'AI 润色中…' : 'AI 润色报告'),
                h('button', { type: 'button', className: 'wxa-btn', onClick: generateReportBundle, disabled: bundleLoading || Boolean(busy) }, bundleLoading ? '打包中…' : '生成汇报包'),
                h('button', { type: 'button', className: 'wxa-btn', onClick: exportExcel, disabled: excelLoading || !reportResult || Boolean(busy) }, excelLoading ? '导出中…' : '导出 Excel 台账')
              )
            ),
            h('p', { className: 'wxa-hint' }, '日报按所选日期生成；周报按该日期所在的自然周（周一至周日）生成。待办会包含看板中的手动待办、编辑内容和隐藏状态。汇报包包含规则版 Markdown / Word / PDF 以及该周期附件 ZIP；Excel 台账包含消息、待办、附件三个工作表。'),
            h('div', { className: 'wxa-row' },
              h('label', { className: 'wxa-field', style: { flex: '1 1 240px' } },
                h('span', null, '报告项目名称 / 模板名称'),
                h('input', { className: 'wxa-input', value: settings.reportProjectName || '', placeholder: '例如：某某工程项目', disabled: Boolean(busy), onChange: (event) => setField({ reportProjectName: event.target.value }) })
              ),
              h('label', { className: 'wxa-field', style: { flex: '1 1 200px' } },
                h('span', null, '编制单位'),
                h('input', { className: 'wxa-input', value: settings.reportUnitName || '', placeholder: '例如：某某建设有限公司', disabled: Boolean(busy), onChange: (event) => setField({ reportUnitName: event.target.value }) })
              ),
              h('label', { className: 'wxa-field', style: { flex: '0 1 150px' } },
                h('span', null, '编制人'),
                h('input', { className: 'wxa-input', value: settings.reportPreparer || '', placeholder: '姓名', disabled: Boolean(busy), onChange: (event) => setField({ reportPreparer: event.target.value }) })
              ),
              h('label', { className: 'wxa-field', style: { flex: '1 1 180px' } },
                h('span', null, '报告模板'),
                h('select', { className: 'wxa-select', value: '', disabled: Boolean(busy) || !(settings.reportTemplates || []).length, onChange: (event) => applyReportTemplate(event.target.value) },
                  h('option', { value: '' }, (settings.reportTemplates || []).length ? '选择已保存模板…' : '暂无保存模板'),
                  (settings.reportTemplates || []).map((template) => h('option', { key: template.id, value: template.id }, template.name))
                )
              ),
              h('div', { className: 'wxa-actions' },
                h('input', { className: 'wxa-input', style: { width: '150px' }, value: templateName, placeholder: '模板名称', disabled: Boolean(busy), onChange: (event) => setTemplateName(event.target.value) }),
                h('button', { type: 'button', className: 'wxa-btn', onClick: saveReportTemplate, disabled: Boolean(busy) }, '保存为模板'),
                (settings.reportTemplates || []).length ? h('button', { type: 'button', className: 'wxa-btn', onClick: () => { const last = settings.reportTemplates[settings.reportTemplates.length - 1]; if (last) deleteReportTemplate(last.id); }, disabled: Boolean(busy) }, '删除末项') : null
              )
            ),
            h('details', null,
              h('summary', { className: 'wxa-hint' }, 'AI 模型设置（可选，留空自动选择当前 DSH 可用模型）'),
              h('div', { className: 'wxa-row', style: { marginTop: '8px' } },
                h('label', { className: 'wxa-field' },
                  h('span', null, 'Provider'),
                  h('input', { className: 'wxa-input', value: settings.aiProvider || '', placeholder: '留空自动选择，例如 deepseek-account', disabled: Boolean(busy), onChange: (event) => setField({ aiProvider: event.target.value }) })
                ),
                h('label', { className: 'wxa-field' },
                  h('span', null, 'Model'),
                  h('input', { className: 'wxa-input', value: settings.aiModel || '', placeholder: '留空自动选择，例如 deepseek-flash', disabled: Boolean(busy), onChange: (event) => setField({ aiModel: event.target.value }) })
                )
              )
            ),
            reportError ? h('div', { className: 'wxa-status wxa-error', role: 'alert' }, reportError) : null,
            aiError ? h('div', { className: 'wxa-status wxa-error', role: 'alert' }, `AI 润色失败：${aiError}`) : null,
            reportResult
              ? h('div', { className: 'wxa-panel wxa-report-result' },
                  h('div', { className: 'wxa-panel-title' },
                    h('div', { className: 'wxa-report-heading' },
                      h('h4', null, displayTitle),
                      aiResult ? h('div', { className: 'wxa-seg' },
                        h('button', { type: 'button', className: reportView === 'rule' ? 'active' : '', onClick: () => setReportView('rule') }, '规则版'),
                        h('button', { type: 'button', className: reportView === 'ai' ? 'active' : '', onClick: () => setReportView('ai') }, 'AI 润色版')
                      ) : null
                    ),
                    h('div', { className: 'wxa-actions' },
                      h('button', { type: 'button', className: 'wxa-btn', onClick: copyReport }, '复制 Markdown'),
                      displayFiles.docx ? h('button', { type: 'button', className: 'wxa-btn', onClick: () => openLocation(displayFiles.docx) }, '打开 Word 位置') : null,
                      displayFiles.pdf ? h('button', { type: 'button', className: 'wxa-btn', onClick: () => openLocation(displayFiles.pdf) }, '打开 PDF 位置') : null,
                      displayDirectory ? h('button', { type: 'button', className: 'wxa-btn', onClick: () => openLocation(displayDirectory) }, '打开报告目录') : null
                    )
                  ),
                  h('pre', { className: 'wxa-report-preview' }, displayMarkdown),
                  h('p', { className: 'wxa-hint' }, `已保存：${displayFiles.markdown || ''}${aiResult && aiResult.provider ? ` · AI：${aiResult.provider} / ${aiResult.model}` : ''}${(showingAi ? aiResult.export_errors : reportResult.export_errors) && (showingAi ? aiResult.export_errors : reportResult.export_errors).length ? ` · ${(showingAi ? aiResult.export_errors : reportResult.export_errors).join('；')}` : ''}`)
                )
              : h('div', { className: 'wxa-empty' }, '还没有生成报告。点击上方按钮生成日报或周报。')
            ,
            bundleResult ? h('div', { className: 'wxa-status wxa-success' }, `汇报包：${bundleResult.path} `, h('button', { type: 'button', className: 'wxa-link-btn', onClick: () => openLocation(bundleResult.path) }, '打开汇报包位置')) : null,
            excelResult ? h('div', { className: 'wxa-status wxa-success' }, `Excel 台账：${excelResult.path} `, h('button', { type: 'button', className: 'wxa-link-btn', onClick: () => openLocation(excelResult.path) }, '打开 Excel 位置')) : null
          ]),
          h(Section, {
            step: '➤',
            title: '钉钉定时推送',
            hint: '通过钉钉自定义机器人 Webhook，把“昨日工作简报 + 未完成待办 + 到期提醒”推送到钉钉；不发送微信消息。',
          }, [
            h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' } },
              h('label', { className: 'wxa-switch' },
                h('input', { type: 'checkbox', checked: settings.dingPushEnabled === true, disabled: Boolean(busy) || pushLoading, onChange: (event) => setField({ dingPushEnabled: event.target.checked }) }),
                h('span', null, '启用每日钉钉推送')
              ),
              h('span', { className: 'wxa-hint' }, settings.dingPushWebhook ? 'Webhook 已配置' : '尚未配置 Webhook')
            ),
            h('div', { className: 'wxa-row', style: { alignItems: 'flex-end' } },
              h('label', { className: 'wxa-field', style: { flex: '0 1 160px' } },
                h('span', null, '每日推送时间'),
                h('input', { className: 'wxa-input', type: 'time', value: settings.dingPushTime || '08:30', disabled: Boolean(busy), onChange: (event) => setField({ dingPushTime: event.target.value }) })
              ),
              h('label', { className: 'wxa-field', style: { flex: '1 1 420px' } },
                h('span', null, '钉钉机器人 Webhook'),
                h('input', { className: 'wxa-input', type: 'password', autoComplete: 'off', value: settings.dingPushWebhook || '', disabled: Boolean(busy), placeholder: 'https://oapi.dingtalk.com/robot/send?access_token=...', onChange: (event) => setField({ dingPushWebhook: event.target.value }) })
              ),
              h('label', { className: 'wxa-field', style: { flex: '0 1 230px' } },
                h('span', null, '加签密钥（可选）'),
                h('input', { className: 'wxa-input', type: 'password', autoComplete: 'off', value: settings.dingPushSecret || '', disabled: Boolean(busy), placeholder: 'SEC...', onChange: (event) => setField({ dingPushSecret: event.target.value }) })
              )
            ),
            h('div', { className: 'wxa-actions' },
              h('button', { type: 'button', className: 'wxa-btn', onClick: loadDigestPreview, disabled: pushLoading || Boolean(busy) }, pushLoading ? '加载中…' : '预览工作简报'),
              h('button', { type: 'button', className: 'wxa-btn primary', onClick: pushNow, disabled: pushLoading || Boolean(busy) }, pushLoading ? '推送中…' : '立即推送到钉钉')
            ),
            h('label', { className: 'wxa-switch' },
              h('input', { type: 'checkbox', checked: settings.dingDueRemindersEnabled !== false, disabled: Boolean(busy) || pushLoading, onChange: (event) => setField({ dingDueRemindersEnabled: event.target.checked }) }),
              h('span', null, '同时推送到期提醒（截止前 1 天 / 2 小时，需要有截止日期，2 小时提醒还需要截止时间）')
            ),
            h('p', { className: 'wxa-hint' }, '修改后请点击页面顶部“保存设置”。每天到点只推送一次；如果到点时 DSH 未运行，会在下次启动后补发当天这条。Webhook 与加签密钥只保存在本机插件设置文件，请勿分享。'),
            pushStatus
              ? h('p', { className: 'wxa-hint' }, `上次成功：${pushStatus.last_success_date || '无'}${pushStatus.last_attempt_at ? ` · 上次尝试：${pushStatus.last_attempt_at}` : ''}${pushStatus.last_error ? ` · 最近错误：${pushStatus.last_error}` : ''}`)
              : null,
            pushPreview
              ? h('div', { className: 'wxa-panel' },
                  h('div', { className: 'wxa-panel-title' }, h('h4', null, pushPreview.title || '工作简报预览')),
                  h('pre', { className: 'wxa-report-preview' }, pushPreview.markdown || '')
                )
              : null
          ])
        );
      };

      const renderMaintenance = () => {
        const status = backupStatus || {};
        const healthRows = health && Array.isArray(health.results) ? health.results : [];
        const missingTotal = health ? Number(health.total_missing || 0) : 0;
        return h('div', { className: 'wxa-stack' },
          h(Section, {
            step: '⛁',
            title: '一键备份与恢复',
            hint: '备份整个工作助理数据：设置、索引、提醒、待办编辑状态、摘要、报告和归档文件。换机、升级前建议先备份。',
          }, [
            h('div', { className: 'wxa-actions' },
              h('button', { type: 'button', className: 'wxa-btn primary', onClick: doBackup, disabled: backupLoading }, backupLoading ? '备份中…' : '一键备份整个工作助理'),
              backupInfo && backupInfo.path ? h('button', { type: 'button', className: 'wxa-btn', onClick: () => openLocation(backupInfo.path) }, '打开最近备份位置') : null
            ),
            backupInfo
              ? h('div', { className: 'wxa-status wxa-success' }, `备份完成：${backupInfo.path}（${backupInfo.files || 0} 个文件，${Math.round(Number(backupInfo.size || 0) / 1048576 * 10) / 10} MB）`)
              : null,
            status.last_backup_at
              ? h('p', { className: 'wxa-hint' }, `上次备份：${status.last_backup_at}${status.last_backup_path ? ` · ${status.last_backup_path}` : ''}${status.last_error ? ` · 最近错误：${status.last_error}` : ''}`)
              : null,
            h('div', { className: 'wxa-row', style: { alignItems: 'flex-end' } },
              h('label', { className: 'wxa-field', style: { flex: '1 1 480px' } },
                h('span', null, '恢复用备份 ZIP 路径'),
                h('input', { className: 'wxa-input', value: restorePath, placeholder: '留空可先点上方“一键备份”，或填入已有备份 zip 的完整路径', disabled: Boolean(busy) || restoreLoading, onChange: (event) => setRestorePath(event.target.value) })
              ),
              h('div', { className: 'wxa-actions' },
                h('button', { type: 'button', className: 'wxa-btn wxa-btn-danger', onClick: doRestore, disabled: restoreLoading || Boolean(busy) || !restorePath.trim() || !restoreConfirmed }, restoreLoading ? '恢复中…' : '从备份恢复')
              )
            ),
            h('label', { className: 'wxa-check' },
              h('input', { type: 'checkbox', checked: restoreConfirmed, disabled: Boolean(busy) || restoreLoading, onChange: (event) => setRestoreConfirmed(event.target.checked) }),
              h('span', null, '我确认：恢复会用备份覆盖当前归档数据（恢复前会自动创建当前数据的安全备份）')
            ),
            h('p', { className: 'wxa-hint' }, '恢复范围：当前输出目录内的 Markdown、图片/附件、摘要、报告、_state/index.sqlite；如备份包含 settings.json，也会恢复设置并重启监控。备份默认保存在输出目录/backups。')
          ]),
          h(Section, {
            step: '↻',
            title: '自动备份',
            hint: '定时把整套数据备份到指定目录（留空=输出目录/backups）；只保留最近 N 份备份。',
          }, [
            h('div', { className: 'wxa-row', style: { alignItems: 'flex-end' } },
              h('label', { className: 'wxa-switch', style: { marginBottom: '8px' } },
                h('input', { type: 'checkbox', checked: settings.autoBackupEnabled === true, disabled: Boolean(busy), onChange: (event) => setField({ autoBackupEnabled: event.target.checked }) }),
                h('span', null, '启用自动备份')
              ),
              h('label', { className: 'wxa-field', style: { flex: '0 1 150px' } },
                h('span', null, '备份间隔（天）'),
                h('input', { className: 'wxa-input', type: 'number', min: 1, max: 365, step: 1, value: settings.autoBackupIntervalDays ?? 7, disabled: Boolean(busy), onChange: (event) => setField({ autoBackupIntervalDays: Number(event.target.value) || 7 }) })
              ),
              h('label', { className: 'wxa-field', style: { flex: '0 1 140px' } },
                h('span', null, '保留份数'),
                h('input', { className: 'wxa-input', type: 'number', min: 1, max: 100, step: 1, value: settings.autoBackupKeep ?? 10, disabled: Boolean(busy), onChange: (event) => setField({ autoBackupKeep: Number(event.target.value) || 10 }) })
              ),
              h('label', { className: 'wxa-field', style: { flex: '1 1 360px' } },
                h('span', null, '备份目录（留空=输出目录/backups）'),
                h('input', { className: 'wxa-input', value: settings.autoBackupDir || '', placeholder: '例如：G:\\微信工作备份', disabled: Boolean(busy), onChange: (event) => setField({ autoBackupDir: event.target.value }) })
              )
            ),
            h('p', { className: 'wxa-hint' }, `自动备份由 DSH 在运行期间检查：到期后后台执行，无需手动点击。上次成功：${status.last_backup_at || '无'}${status.last_error ? ` · 最近错误：${status.last_error}` : ''}。修改后请点击顶部“保存设置”。`)
          ]),
          h(Section, {
            step: '✓',
            title: '归档健康检查与索引维护',
            hint: '检查每个已归档目标在首日到末次同步日期之间是否有缺失日期，可一键补采；索引重建只重建 SQLite FTS 搜索索引，不删除归档、提醒或待办编辑状态。',
          }, [
            h('div', { className: 'wxa-actions' },
              h('button', { type: 'button', className: 'wxa-btn', onClick: checkHealth, disabled: healthLoading }, healthLoading ? '检查中…' : '检查缺失日期'),
              h('button', { type: 'button', className: 'wxa-btn primary', onClick: doBackfill, disabled: Boolean(maintenanceBusy) || healthLoading || missingTotal === 0 }, maintenanceBusy === 'backfill' ? '补采中…' : `一键补采缺失日期${missingTotal ? `（${missingTotal} 天）` : ''}`),
              h('button', { type: 'button', className: 'wxa-btn', onClick: doReindex, disabled: Boolean(maintenanceBusy) }, maintenanceBusy === 'reindex' ? '重建中…' : '重建搜索索引')
            ),
            healthError ? h('div', { className: 'wxa-status wxa-error', role: 'alert' }, healthError) : null,
            health
              ? (healthRows.length
                  ? h('div', { className: 'wxa-health-list' },
                      healthRows.map((row) => h('div', { key: row.username, className: 'wxa-health-row' },
                        h('div', { className: 'wxa-health-head' },
                          h('strong', null, row.target),
                          h('span', { className: `wxa-tag ${row.count ? 'warn' : 'primary'}` }, row.count ? `缺失 ${row.count} 天` : '日期完整')
                        ),
                        h('div', { className: 'wxa-hint' }, `${row.since} ~ ${row.until} · 已归档 ${row.archived_days} 天`),
                        row.count ? h('div', { className: 'wxa-health-missing' }, row.missing.slice(0, 30).join('、') + (row.missing.length > 30 ? ` …（共 ${row.missing.length} 天）` : '')) : null
                      ))
                    )
                  : h('div', { className: 'wxa-empty' }, '还没有归档目标可检查。'))
              : h('div', { className: 'wxa-empty' }, '点击“检查缺失日期”查看归档完整性。')
          ])
        );
      };

      const renderHelp = () => {
        const quickSteps = [
          '打开“采集设置”，选择微信账号、要归档的群/好友、日期范围和输出目录；保存设置后点顶部“立即提取”执行第一次归档。',
          '在“工作看板”查看消息统计、待办和负责人汇总；点“编辑”可修改负责人、截止日期/时间、优先级、备注，并设置置顶、稍后提醒或忽略该条到期提醒。',
          '在“提醒与待办 → 提醒信息设置”编辑关键词规则后，先点“预览命中”试跑，确认命中数量后再点“保存并应用规则”；工作看板的“待办规则设置”可设置行动词、排除词和排除范围。',
          '在“报告推送”生成日报/周报，可导出 Word/PDF、Excel 台账、汇报包，也可手动点“AI 润色报告”；钉钉推送需要先填写自定义机器人 Webhook 并保存设置。',
          '定期到“备份维护”一键备份；换电脑或升级前先备份，恢复前请勾选确认。',
        ];
        const sections = [
          {
            title: '工作看板',
            lines: [
              '按 7 天 / 30 天 / 近一年 / 全部切换范围；看板只显示前 10 条未完成待办和前 10 条未读提醒，其他状态与全部记录在对应设置页底部。',
              '看板主区左右两栏各占 50%：左侧“待办与跟进”（仅未完成，最多 10 条），右侧“提醒信息 · 关键词命中”（仅未读，最多 10 条）；两块标题旁分别有“待办规则设置”和“提醒信息设置”按钮。下方“目标工作量”对齐左栏、“月度趋势”对齐右栏，宽度同样各占 50%。每条提醒都有独立的“标为已读/标为未读”按钮，也可打开原文/附件位置，或点“查看全部提醒”跳到“提醒与待办 → 提醒信息设置”。',
              '待办与提醒是两套独立规则；“待办与跟进”标题旁的“待办规则设置”可进入设置。规则待办只从行动词（如请登记、提交、复核、催一下、对接等）提取；可自定义行动词、排除词、排除发送人和排除目标，也可恢复默认并预览命中。普通聊天、单纯 @ 或“收到，登记”不再算待办。',
              '规则待办可编辑、标记完成、隐藏误报，也可新增手动待办；关闭规则待办后，手动待办仍保留，但基于规则待办的到期提醒不再生成。',
              '“待办规则设置”底部显示全部待办与跟进，可用未完成、即将到期、已逾期、已完成、已隐藏、全部筛选；“提醒信息设置”底部显示全部提醒（含已读和未读）。',
              '截止日期/时间为人工填写或规则推断，仅供参考；已逾期/今日到期/未来 3 天会在简报中分组，负责人汇总显示未完成数量。',
            ],
          },
          {
            title: '搜索摘要',
            lines: [
              '搜索本地归档的消息正文与图片 OCR 文本；结果可打开原文或附件所在位置。',
              '规则式日报/周报摘要在采集后生成到 summaries/ 下的 daily 与 weekly 目录，不修改原始 Markdown。',
            ],
          },
          {
            title: '附件中心',
            lines: [
              '按目标、类型、状态和日期筛选附件；图片显示缩略图，可查看 OCR 结果、重新 OCR、打开位置。',
              '缺失附件会单独标记；“导出当前附件 ZIP”只打包存在的文件，缺失项不包含在 ZIP 中。',
            ],
          },
          {
            title: '采集设置',
            lines: [
              '本页有四个子选项卡：“微信账号与采集目标”“日期范围、归档目录与提取内容”“后台自动监控 / 定时采集”“执行记录”。',
              '在“微信账号与采集目标”选择账号与目标；在“日期范围、归档目录与提取内容”设置日期、输出和媒体提取/OCR/摘要选项。',
              '在“后台自动监控 / 定时采集”设置监控开关和采集间隔（秒/分钟/小时，1 秒到 7 天）；“执行记录”保留本面板最近一次执行的输出。',
              '后台监控从上次同步位置持续归档新消息；“立即提取”按当前日期范围运行一次，运行期间会短暂暂停后台监控。提取图片/文件只读取本机微信已有缓存；取不到缓存时保留占位符。',
            ],
          },
          {
            title: '提醒与待办',
            lines: [
              '“提醒信息设置”和“待办规则设置”是二级标签：前者用于关键词提醒，后者控制工作看板“待办与跟进”；二者互不影响。',
              '支持多条命名规则，每条可单独设置启用、关键词、排除词、排除发送人、适用目标、颜色和级别（普通/重要/紧急）。',
              '关键词必须完整连续出现；英文/数字按整词边界匹配；排除词优先于命中；排除发送人按显示名或 username 精确匹配。',
              '“预览命中”只读试算，不写提醒；确认后“保存并应用规则”会保存设置、重建提醒并重置已读状态。',
              '“提醒自动归档”默认 90 天（0=关闭）：超过保留天数的提醒（含未读）会进入归档列表；恢复旧提醒后从恢复时重新计算保留期。',
              '“全部提醒”支持全选、单条/批量归档、归档已读、删除已读和彻底删除；归档列表默认折叠，仅显示“归档提醒（N 条）”标题，点开后查询、恢复与清理。彻底删除后重新扫描规则也不会再生。',
              '“待办规则设置”可填写行动词、排除词、排除发送人，勾选排除目标，恢复默认行动词并预览；保存后立即重新计算工作看板待办，不重启采集监控。',
              '“全部待办与跟进”默认加载 300 条，可“加载更多待办”；已完成事项可归档，归档待办默认折叠，仅显示“归档待办（N 条）”标题，点开后查询、恢复和彻底清理。',
            ],
          },
          {
            title: '报告推送',
            lines: [
              '填写项目名称、编制单位和编制人后生成报告；可保存多个项目模板，在“报告模板”下拉中切换并在顶部保存设置。',
              '日报按所选日期生成，周报按所选日期所在自然周（周一至周日）生成；报告含抬头、统计、进展、风险、待办、目标工作量和签字栏。',
              '“生成汇报包”输出规则版 Markdown+Word+PDF+附件 ZIP；“导出 Excel 台账”包含消息台账、待办清单、附件清单三个工作表。',
            ],
          },
          {
            title: '备份维护',
            lines: [
              '“一键备份整个工作助理”把设置、索引、提醒、待办编辑状态、摘要、报告和归档文件打成一个 ZIP（包含设置中的 Webhook/加签密钥，请妥善保管）。',
              '恢复会用备份覆盖当前归档，执行前会自动创建当前数据的安全备份；如备份含设置也会恢复设置并重启监控。',
              '可开启自动备份并设置间隔、目录和保留份数；“检查缺失日期”按目标列出缺失日期并可一键补采；“重建搜索索引”重建 SQLite FTS 搜索索引。',
            ],
          },
        ];
        return h('div', { className: 'wxa-stack' },
          h(Section, {
            step: '?',
            title: '使用说明 · 快速开始',
            hint: '本页是插件内置使用说明，内容随当前版本提供；所有归档、提醒和报告数据都在本机。',
          }, [
            h('ol', { className: 'wxa-help-list' }, quickSteps.map((text, index) => h('li', { key: index }, text))),
          ]),
          h(Section, {
            step: '?',
            title: '各分区怎么用',
            hint: '顶部“保存设置 / 立即提取 / 刷新状态”是全局按钮；修改表单后请点击保存设置。',
          }, [
            h('div', { className: 'wxa-help-cards' },
              sections.map((section, index) => h('div', { key: section.title, className: `wxa-panel wxa-help-card tone-${['blue', 'teal', 'amber', 'violet', 'cyan', 'rose', 'indigo'][index % 7]}` },
                h('h4', null, section.title),
                h('ul', { className: 'wxa-help-list' }, section.lines.map((text, index) => h('li', { key: index }, text)))
              ))
            ),
          ]),
          h(Section, {
            step: '?',
            title: '钉钉推送、到期提醒与 AI 润色',
            hint: '主动外发和 AI 调用都需要你手动配置并触发；不会发送微信消息。',
          }, [
            h('ul', { className: 'wxa-help-list' },
              h('li', null, '钉钉推送默认关闭。到“报告推送”填写自定义机器人 Webhook（可填加签密钥），设置每日推送时间并勾选“启用每日钉钉推送”，再保存设置。到点后只推送一次；DSH 当时未运行则下次启动后补发当天简报。'),
              h('li', null, '每日简报包含昨日概览、进展、风险，以及按已逾期 / 今日到期 / 未来 3 天 / 其他未完成分组的待办和负责人汇总。'),
              h('li', null, '勾选“同时推送到期提醒”后，在截止前 1 天提醒；填写了截止时间（HH:MM）的待办还会在截止前 2 小时提醒。未填时间时按当天 18:00 计算提前 1 天窗口；每个待办每种提醒只发送一次。'),
              h('li', null, '到期提醒依赖已启用每日钉钉推送并配置 Webhook。看板中可置顶、设置“稍后提醒”或“忽略此待办的到期提醒”；忽略只停提醒，待办仍保留在看板。'),
              h('li', null, 'AI 润色只在手动点击“AI 润色报告”时调用当前 DSH 已配置的模型（可留空自动选择，或在“AI 模型设置”中填写 Provider/Model）。结果另存 ai_ 文件，不覆盖规则版、不自动推送；用“规则版 / AI 润色版”切换对比。'),
              h('li', null, 'AI 输出可能改写不准或遗漏；其开头会注明数字、待办与带时间/发送人的条目来自归档原文，标题与概括性措辞为 AI 归纳，请人工核对。模型不可用时会显示错误，不影响规则版报告。'),
            ),
          ]),
          h(Section, {
            step: '?',
            title: '安全边界与常见问题',
            hint: '使用前请确认你了解本机个人微信读取方式及数据保护要求。',
          }, [
            h('ul', { className: 'wxa-help-list' },
              h('li', null, '本插件通过非官方方式只读解密本机个人微信数据库，不发送微信消息、不回复、不写微信原始数据库；需要微信正在运行并已登录，且微信版本/读取库兼容。'),
              h('li', null, '归档目录是本地明文 Markdown、图片和文件；备份 ZIP 还包含 runtime 设置（可能含 Webhook 和加签密钥），请勿公开分享归档、备份或设置截图。'),
              h('li', null, '只归档本机微信仍保留在数据库中的历史消息；已清理的消息无法找回。图片/文件只从本机已有缓存提取，OCR 依赖 Windows OCR 语言包。'),
              h('li', null, '关键词提醒、待办规则、摘要和报告都是规则式辅助，可能漏报或误报；最终以原始沟通内容为准。AI 润色同样需要人工核对。'),
              h('li', null, '如果后台监控未运行：先确认设置已保存、监控开关已开启、微信和 DSH 都保持运行；在“采集设置 → 后台自动监控 / 定时采集”查看监控状态与最近日志。搜索不到旧消息时可到“备份维护”尝试重建搜索索引；缺少某些日期的消息可先运行“检查缺失日期”再补采。'),
              h('li', null, '归档目录迁移或恢复后，如果界面数据没有立即更新，点顶部“刷新状态”；需要彻底重置后台监控时可修改并保存设置，或重新加载插件。'),
            ),
          ]),
          h('p', { className: 'wxa-hint' }, `当前归档目录：${settings.outputDir || ''}；当前已选目标：${(settings.targets || []).length} 个。更多说明也可查看交付文件中的《安装与使用说明.md》与 README.md。`)
        );
      };

      const renderAttachments = () => {
        const items = attachments && Array.isArray(attachments.items) ? attachments.items : [];
        const counts = attachments && attachments.counts ? attachments.counts : {};
        const fileUrl = (filePath) => `${API}/attachment-file?path=${encodeURIComponent(filePath || '')}`;
        return h('div', { className: 'wxa-stack' },
          h(Section, {
            step: '▣',
            title: '附件中心',
            hint: '浏览归档中的图片和文件；图片显示缩略图与 OCR 文本，可重新识别、打开所在位置，并按筛选条件打包导出 ZIP。缺失附件使用红色标签提示。',
          }, [
            h('div', { className: 'wxa-attach-toolbar' },
              h('label', { className: 'wxa-field' },
                h('span', null, '目标'),
                h('select', { className: 'wxa-select', value: attachmentFilters.target, disabled: attachmentsLoading, onChange: (event) => setAttachmentFilter('target', event.target.value) },
                  h('option', { value: '' }, '全部目标'),
                  (attachmentTargets || []).map((target) => h('option', { key: target.username, value: target.username }, target.target))
                )
              ),
              h('label', { className: 'wxa-field' },
                h('span', null, '类型'),
                h('select', { className: 'wxa-select', value: attachmentFilters.kind, disabled: attachmentsLoading, onChange: (event) => setAttachmentFilter('kind', event.target.value) },
                  h('option', { value: 'all' }, '全部类型'), h('option', { value: 'image' }, '图片'), h('option', { value: 'file' }, '文件')
                )
              ),
              h('label', { className: 'wxa-field' },
                h('span', null, '状态'),
                h('select', { className: 'wxa-select', value: attachmentFilters.status, disabled: attachmentsLoading, onChange: (event) => setAttachmentFilter('status', event.target.value) },
                  h('option', { value: 'all' }, '全部状态'), h('option', { value: 'extracted' }, '已提取'), h('option', { value: 'missing' }, '未取到 / 缺失')
                )
              ),
              h('label', { className: 'wxa-field' },
                h('span', null, '开始日期'),
                h('input', { className: 'wxa-input', type: 'date', value: attachmentFilters.since, disabled: attachmentsLoading, onChange: (event) => setAttachmentFilter('since', event.target.value) })
              ),
              h('label', { className: 'wxa-field' },
                h('span', null, '结束日期'),
                h('input', { className: 'wxa-input', type: 'date', value: attachmentFilters.until, disabled: attachmentsLoading, onChange: (event) => setAttachmentFilter('until', event.target.value) })
              ),
              h('div', { className: 'wxa-actions' },
                h('button', { type: 'button', className: 'wxa-btn primary', onClick: exportAttachments, disabled: attachmentExportBusy || !items.length }, attachmentExportBusy ? '打包中…' : '导出当前附件 ZIP'),
                h('button', { type: 'button', className: 'wxa-btn', onClick: () => setAttachmentTick((value) => value + 1), disabled: attachmentsLoading }, attachmentsLoading ? '加载中…' : '刷新附件')
              )
            ),
            attachmentsError ? h('div', { className: 'wxa-status wxa-error', role: 'alert' }, attachmentsError) : null,
            attachments
              ? h('p', { className: 'wxa-hint' }, `当前筛选 ${attachments.total} 项 · 全部 ${counts.total || 0} 项：已提取 ${counts.extracted || 0}，缺失 ${counts.missing || 0}，图片 ${counts.images || 0}，文件 ${counts.files || 0}`)
              : null,
            attachmentExportPath
              ? h('div', { className: 'wxa-status wxa-success' }, `已导出 ZIP：${attachmentExportPath} `,
                  h('button', { type: 'button', className: 'wxa-link-btn', onClick: () => openLocation(attachmentExportPath) }, '打开位置'))
              : null,
            attachmentsLoading && !attachments
              ? h('div', { className: 'wxa-empty' }, '正在加载附件…')
              : items.length
                ? h('div', { className: 'wxa-attach-grid' },
                    items.map((item) => h('div', { key: item.id, className: `wxa-attach-card ${item.missing ? 'missing' : ''} kind-${item.kind || 'file'}` },
                      item.kind === 'image' && !item.missing && item.exists
                        ? h('a', { className: 'wxa-attach-thumb', href: fileUrl(item.path), target: '_blank', rel: 'noopener noreferrer', title: '点击查看原图' },
                            h('img', { src: fileUrl(item.path), alt: item.title || item.relpath || '图片', loading: 'lazy' })
                          )
                        : h('div', { className: 'wxa-attach-file-thumb' }, h('span', null, item.missing ? '缺失' : item.kind === 'image' ? '图片' : (String(item.relpath || '').split('.').pop() || '文件').toUpperCase())),
                      h('div', { className: 'wxa-attach-body' },
                        h('div', { className: 'wxa-attach-title', title: item.relpath || item.title || '' }, item.title || String(item.relpath || '').split('/').pop() || '未命名附件'),
                        h('div', { className: 'wxa-attach-meta' }, `${item.date || ''} ${item.time || ''} · ${item.sender || '未知'} · ${item.target || ''}`),
                        item.missing
                          ? h('span', { className: 'wxa-tag danger' }, item.status === 'unavailable' ? '未取到' : item.status === 'error' ? '提取失败' : '文件缺失')
                          : h('span', { className: 'wxa-tag primary' }, item.converted_from === 'wxgf' ? 'wxgf 已转 JPG' : '已提取'),
                        item.converted_from === 'wxgf' ? h('span', { className: 'wxa-tag' }, '原 .wxgf 保留') : null,
                        item.ocr_text
                          ? h('div', { className: 'wxa-attach-ocr' }, `OCR：${item.ocr_text.slice(0, 180)}${item.ocr_text.length > 180 ? '…' : ''}`)
                          : (item.kind === 'image' && item.ocr_done ? h('div', { className: 'wxa-hint' }, 'OCR 未识别到文字') : null),
                        h('div', { className: 'wxa-actions' },
                          !item.missing && item.path ? h('button', { type: 'button', className: 'wxa-link-btn', onClick: () => openLocation(item.path) }, '打开位置') : null,
                          item.kind === 'image' && !item.missing && item.exists
                            ? h('button', { type: 'button', className: 'wxa-link-btn', onClick: () => reocrAttachment(item), disabled: attachmentBusyKey === item.id }, attachmentBusyKey === item.id ? '识别中…' : '重新 OCR')
                            : null
                        )
                      )
                    ))
                  )
                : h('div', { className: 'wxa-empty' }, '当前筛选没有附件。')
          ])
        );
      };

      return h('div', { className: 'wxa-page' },
        h('style', null, css),
        renderHero(),
        renderTabs(),
        notice ? h('div', { className: `wxa-status ${notice.kind === 'error' ? 'wxa-error' : 'wxa-success'}`, role: notice.kind === 'error' ? 'alert' : 'status', 'aria-live': 'polite' }, notice.text) : null,
        activeTab === 'dashboard' ? renderDashboard() : null,
        activeTab === 'alerts' ? renderAlerts() : null,
        activeTab === 'reports' ? renderReports() : null,
        activeTab === 'attachments' ? renderAttachments() : null,
        activeTab === 'maintenance' ? renderMaintenance() : null,
        activeTab === 'settings' ? h('div', { className: 'wxa-stack' },
          h('div', { className: 'wxa-seg wxa-rules-subtabs', role: 'tablist', 'aria-label': '采集设置二级分类' },
            [['targets', '微信账号与采集目标'], ['content', '日期范围、归档目录与提取内容'], ['monitor', '后台自动监控 / 定时采集'], ['execution', '执行记录']].map(([id, label]) => h('button', {
              key: id, type: 'button', className: settingsView === id ? 'active' : '', 'aria-pressed': settingsView === id, onClick: () => setSettingsView(id),
            }, label))
          ),
          settingsView === 'targets' ? h(Section, {
              step: '1',
              title: '微信账号与采集目标',
              hint: '选择要读取的微信账号，再勾选需要归档的微信群和微信好友。切换账号会清空已选目标；“最近活跃”按本机数据活跃度判断，不代表账号当前一定可解密。',
            }, [
          h('div', { className: 'wxa-row', style: { alignItems: 'flex-end' } },
            h('label', { className: 'wxa-field', style: { maxWidth: '360px', flex: '0 1 360px' } },
              h('span', null, '微信账号'),
              h('select', { className: 'wxa-select', value: settings.account || '', disabled: Boolean(busy), onChange: (e) => onAccountChange(e.target.value) },
                h('option', { value: '' }, '自动（最近活跃账号）'),
                accounts.map((a) => h('option', { key: a.account, value: a.account }, a.label || a.account))
              )
            ),
            catalogAccount ? h('p', { className: 'wxa-hint', style: { margin: '0 0 7px', flex: '1 1 180px' } }, `当前数据账号：${catalogAccount.label || catalogAccount.wxid_masked || ''} · 群 ${totalGroups} 个 · 好友 ${totalFriends} 个`) : null
          ),
          selectedSection,
          h('div', { className: 'wxa-catalogs' }, [
            h(CatalogList, {
            title: '微信群',
            hint: '输入群名关键词搜索',
            query: groupQuery,
            onQuery: setGroupQuery,
            data: groupData,
            isSelected,
            onToggle: toggleTarget,
            disabled: Boolean(busy),
            emptyHint: groupQuery.trim() ? '没有匹配的微信群' : (groupData.loading ? '' : '暂无微信群'),
            totalCount: totalGroups,
            onMore: () => loadMore('group'),
            loadingMore: groupLoadingMore,
          }),
          h(CatalogList, {
            title: '微信好友',
            hint: '输入好友备注或昵称搜索',
            query: friendQuery,
            onQuery: setFriendQuery,
            data: friendData,
            isSelected,
            onToggle: toggleTarget,
            disabled: Boolean(busy),
            emptyHint: friendEmptyHint,
            totalCount: totalFriends,
            onMore: () => loadMore('friend'),
            loadingMore: friendLoadingMore,
            }),
          ]),
            ]) : null,
          settingsView === 'content' ? h(Section, {
              step: '2',
          title: '日期范围、归档目录与提取内容',
          hint: '日期为 Asia/Shanghai 本地日期，起止当天都包含；起始日期留空表示从上次同步水位增量采集，结束日期留空表示到当天。',
        }, [
          h('div', { className: 'wxa-row' },
            h('label', { className: 'wxa-field' },
              h('span', null, '起始日期'),
              h('input', { className: 'wxa-input', type: 'date', value: settings.since || '', disabled: Boolean(busy), onChange: (e) => setField({ since: e.target.value }) })
            ),
            h('label', { className: 'wxa-field' },
              h('span', null, '结束日期'),
              h('input', { className: 'wxa-input', type: 'date', value: settings.until || '', disabled: Boolean(busy), onChange: (e) => setField({ until: e.target.value }) })
            ),
            h('label', { className: 'wxa-field' },
              h('span', null, '输出方式'),
              h('select', { className: 'wxa-select', value: settings.mode || 'daily', disabled: Boolean(busy), onChange: (e) => setField({ mode: e.target.value }) },
                h('option', { value: 'daily' }, '按天 Markdown'),
                h('option', { value: 'range' }, '按天 Markdown + 区间合并导出')
              )
            )
          ),
          h('label', { className: 'wxa-field' },
            h('span', null, '提取目录（每个群/好友一个独立子文件夹）'),
            h('input', { className: 'wxa-input', type: 'text', value: settings.outputDir || '', disabled: Boolean(busy), spellCheck: false, onChange: (e) => setField({ outputDir: e.target.value }) })
          ),
          h('div', { className: 'wxa-checks' },
            h('label', { className: 'wxa-check' },
              h('input', { type: 'checkbox', checked: settings.extractImages !== false, disabled: Boolean(busy), onChange: (e) => setField({ extractImages: e.target.checked }) }),
              h('span', null, '提取图片到 images/')
            ),
            h('label', { className: 'wxa-check' },
              h('input', { type: 'checkbox', checked: settings.extractFiles !== false, disabled: Boolean(busy), onChange: (e) => setField({ extractFiles: e.target.checked }) }),
              h('span', null, '提取文件到 files/')
            ),
            h('label', { className: 'wxa-check' },
              h('input', { type: 'checkbox', checked: settings.includeOwnMessages !== false, disabled: Boolean(busy), onChange: (e) => setField({ includeOwnMessages: e.target.checked }) }),
              h('span', null, '包含自己发送的消息')
            ),
            h('label', { className: 'wxa-check' },
              h('input', { type: 'checkbox', checked: settings.includeSystemMessages === true, disabled: Boolean(busy), onChange: (e) => setField({ includeSystemMessages: e.target.checked }) }),
              h('span', null, '包含系统消息')
            ),
            h('label', { className: 'wxa-check' },
              h('input', { type: 'checkbox', checked: settings.ocrImages !== false, disabled: Boolean(busy), onChange: (e) => setField({ ocrImages: e.target.checked }) }),
              h('span', null, '图片 OCR 写入搜索索引')
            ),
            h('label', { className: 'wxa-check' },
              h('input', { type: 'checkbox', checked: settings.generateSummaries !== false, disabled: Boolean(busy), onChange: (e) => setField({ generateSummaries: e.target.checked }) }),
              h('span', null, '自动生成日报/周报摘要')
            )
          ),
          h('p', { className: 'wxa-hint' }, '图片和文件只从本机微信已缓存的内容中提取；微信里没下载过的附件暂时会保留占位符。')
        ]) : null,

        settingsView === 'monitor' ? h(Section, {
          step: '3',
          title: '后台自动监控 / 定时采集',
          hint: '开启后由 DSH 在后台启动只读监控进程，按固定间隔轮询微信数据库（近实时，不是推送）。监控始终按每日 Markdown 归档新消息到当天：已同步目标从上次水位继续，新目标从本页起始日期（留空=今天）开始；结束日期和区间合并导出只对“立即提取”生效。需要 DSH 保持运行、微信保持登录。',
        }, [
          h('div', { className: 'wxa-row' },
            h('label', { className: 'wxa-check' },
              h('input', { type: 'checkbox', checked: settings.monitorEnabled === true, disabled: Boolean(busy), onChange: (e) => setField({ monitorEnabled: e.target.checked }) }),
              h('span', null, '启用后台监控 / 定时采集')
            ),
            h('label', { className: 'wxa-field', style: { maxWidth: '170px', minWidth: '120px', flex: '0 1 150px' } },
              h('span', null, '采集间隔'),
              h('input', {
                className: 'wxa-input', type: 'number', min: 1, step: 1,
                value: intervalValue,
                disabled: Boolean(busy),
                onChange: (e) => setIntervalValue(e.target.value)
              })
            ),
            h('label', { className: 'wxa-field', style: { maxWidth: '160px', minWidth: '110px', flex: '0 1 140px' } },
              h('span', null, '时间单位'),
              h('select', {
                className: 'wxa-select',
                value: intervalUnit,
                disabled: Boolean(busy),
                onChange: (e) => setIntervalUnit(e.target.value),
              },
                h('option', { value: 'seconds' }, '秒'),
                h('option', { value: 'minutes' }, '分钟'),
                h('option', { value: 'hours' }, '小时')
              )
            )
          ),
          h('p', { className: 'wxa-hint' },
            intervalValid
              ? `当前设置：每 ${intervalNumeric} ${unitLabel(intervalUnit)}采集一次${intervalUnit === 'seconds' ? '' : `（共 ${intervalSeconds} 秒）`}。支持秒、分钟、小时；范围 1 秒到 7 天。`
              : '请输入正整数，并选择秒、分钟或小时；范围 1 秒到 7 天。'
          ),
          h('div', { className: `wxa-status ${watcherRunning ? 'wxa-success' : ''}` }, watcherLines.join('\n')),
          watcher && watcher.log_tail ? h('details', null,
            h('summary', { className: 'wxa-hint' }, '监控日志（最近）'),
            h('pre', { className: 'wxa-status', style: { maxHeight: '160px', overflow: 'auto', margin: '8px 0 0' } }, watcher.log_tail)
          ) : null
        ]) : null,

        settingsView === 'execution' ? h(Section, {
          step: '4',
          title: '执行记录',
          hint: '顶部“保存设置 / 立即提取”可直接操作；这里保留本面板最近一次执行的输出。',
        }, [
          runText
            ? h('pre', { className: 'wxa-status', style: { margin: 0 } }, runText)
            : h('div', { className: 'wxa-empty' }, '尚未在本次面板会话中执行提取。')
        ]) : null
        ) : null,
        activeTab === 'search' ? h(Section, {
          step: '5',
          title: '全文搜索与工作摘要',
          hint: '搜索本地归档的消息正文和图片 OCR 文本；搜索结果显示对应原文和附件路径，可打开所在位置。日报和周报摘要会自动生成到输出目录的 summaries/<目标>/daily 与 weekly 中（不修改原始 Markdown）。',
        }, [
          h('div', { className: 'wxa-row', style: { alignItems: 'flex-end' } },
            h('label', { className: 'wxa-field', style: { flex: '1 1 360px' } },
              h('span', null, '搜索关键词'),
              h('input', {
                className: 'wxa-input',
                type: 'search',
                value: searchQuery,
                placeholder: '例如：图纸、材料、会议、承台配筋',
                disabled: searchLoading,
                onChange: (e) => setSearchQuery(e.target.value),
                onKeyDown: (e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    doSearch();
                  }
                },
              })
            ),
            h('div', { className: 'wxa-actions' },
              h('button', { type: 'button', className: 'wxa-btn primary', onClick: doSearch, disabled: searchLoading }, searchLoading ? '搜索中…' : '搜索')
            )
          ),
          h('p', { className: 'wxa-hint' }, `摘要目录：${settings.outputDir || ''}\\summaries`),
          searchError ? h('p', { className: 'wxa-hint wxa-error', role: 'alert' }, searchError) : null,
          searchResults
            ? (searchResults.results && searchResults.results.length
                ? h('div', { className: 'wxa-search-results' }, [
                    h('p', { className: 'wxa-hint' }, `匹配 ${searchResults.total} 条，显示 ${searchResults.results.length} 条（${searchResults.used_fts ? 'FTS 索引' : 'LIKE 兜底'}）`),
                    ...searchResults.results.map((row, index) => h('div', { key: row.key || index, className: 'wxa-search-item' },
                      h('div', { className: 'wxa-search-meta' },
                        h('strong', null, `${row.date || ''} ${row.time || ''}`),
                        ` · ${row.sender || '未知'} · ${row.chat || ''}${row.has_ocr ? ' · 含OCR' : ''}`
                      ),
                      h('div', { className: 'wxa-search-snippet' }, row.snippet || ''),
                      h('div', { className: 'wxa-actions' },
                        row.archive_file ? h('button', { type: 'button', className: 'wxa-btn', onClick: () => openLocation(row.archive_file) }, '打开原文位置') : null,
                        row.media_file ? h('button', { type: 'button', className: 'wxa-btn', onClick: () => openLocation(row.media_file) }, '打开附件位置') : null
                      )
                    ))
                  ])
                : h('p', { className: 'wxa-hint' }, `没有找到包含「${searchResults.query}」的归档消息。`))
            : null
          ]) : null,
        activeTab === 'help' ? renderHelp() : null,
        renderTaskModal()
      );
    }

    function WechatArchivePanel(props) {
      if (props && props.view === 'summary') {
        return h('span', { className: 'wxa-muted' }, '配置微信账号、群/好友、日期、图片与文件提取以及后台监控');
      }
      return h(WechatArchivePanelImpl, props);
    }

    function WechatArchiveMain() {
      return h('div', { className: 'wxa-main' }, h(WechatArchivePanelImpl, { standalone: true }));
    }

    function WechatArchiveIcon({ size = 16 }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        'aria-hidden': true,
        style: { display: 'block' },
      },
        h('path', {
          d: 'M4.5 5.5h15a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H11l-4.2 3.2a.6.6 0 0 1-.8-.5v-2.7H4.5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2Z',
          stroke: 'currentColor',
          strokeWidth: 1.6,
          strokeLinejoin: 'round',
        }),
        h('path', {
          d: 'M7.5 9.5h9M7.5 12.5h5.5',
          stroke: 'currentColor',
          strokeWidth: 1.6,
          strokeLinecap: 'round',
        })
      );
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
          name: 'plugins.row.config',
          key: '@local/dsh-wechat-archive#wechat-archive',
        }, WechatArchivePanel));
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: 'wechat-archive',
        }, WechatArchiveMain));
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: 'wechat-archive',
          order: 5,
          label: '微信工作助理',
        }, WechatArchiveIcon));
      },
    };
  },
});
