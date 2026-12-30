"""Sidecar entry point for the dsh-wechat-archive DSH plugin.

Protocol: one JSON request on stdin, one JSON response on the original stdout.
The WeChat library writes logs to stderr so stdout stays machine-readable.

Commands: doctor, find, collect, status
"""
from __future__ import annotations

import datetime as dt
import base64
import hashlib
import hmac
import json
import os
import re
import shutil
import site
import sqlite3
import subprocess
import sys
import tempfile
import time
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

SITE = HERE / "site-packages"
if not SITE.is_dir():
    print(f"missing dependency directory: {SITE}", file=sys.stderr)
else:
    sys.path.insert(0, str(SITE))
    # Process pywin32.pth (win32, pythonwin, pywin32_bootstrap) for --target installs.
    site.addsitedir(str(SITE))
    _pywin32_dir = SITE / "pywin32_system32"
    if _pywin32_dir.is_dir():
        os.environ["PATH"] = str(_pywin32_dir) + os.pathsep + os.environ.get("PATH", "")
        try:
            os.add_dll_directory(str(_pywin32_dir))
        except (AttributeError, OSError):
            pass

from archive_core import (  # noqa: E402
    CONFLICTS_DIRNAME,
    DATE_FMT,
    EXPORTS_DIRNAME,
    MANIFEST_FILENAME,
    STATE_DIRNAME,
    STATE_FILENAME,
    SUPPORTED_LIBRARY,
    SUPPORTED_WECHAT,
    SYSTEM_USERS,
    SYSTEM_TYPES,
    TZ,
    append_manifest,
    atomic_write_text,
    date_to_str,
    day_end_ts,
    day_start_ts,
    load_state,
    mask_username,
    now_iso,
    normalize_message,
    parse_date,
    render_daily,
    render_range,
    sanitize_filename,
    save_state,
    sha256_file,
    sha256_text,
    today_local,
    unique_snapshot_path,
)

# Keep wechatauto's logging off the JSON channel.
_REAL_STDOUT = sys.stdout
sys.stdout = sys.stderr

PLUGIN_DIR = HERE.parent


def _ok(**fields: Any) -> dict:
    result = {"ok": True}
    result.update(fields)
    return result


def _fail(code: str, message: str, **fields: Any) -> dict:
    result = {"ok": False, "error": {"code": code, "message": message}}
    result.update(fields)
    return result


DEFAULT_ALERT_KEYWORDS = ("截止", "报审", "验收", "付款", "请确认", "风险")


def _keyword_list(value: Any, default: tuple[str, ...] | list[str] = ()) -> list[str]:
    if value is None:
        return list(default)
    if isinstance(value, str):
        parts = re.split(r"[,，;；\n]+", value)
    elif isinstance(value, (list, tuple)):
        parts = [str(item) for item in value]
    else:
        return list(default)
    out: list[str] = []
    seen: set[str] = set()
    for part in parts:
        text = str(part).strip()
        if text and text.casefold() not in seen:
            seen.add(text.casefold())
            out.append(text)
    return out


def _bounded_int(value: Any, default: int, low: int, high: int) -> int:
    try:
        number = int(value)
    except (TypeError, ValueError):
        return default
    return max(low, min(high, number))


ALERT_COLORS = ("blue", "green", "orange", "red", "purple")
ALERT_LEVELS = ("normal", "important", "urgent")


def _normalize_alert_rules(cfg: dict, legacy_enabled: bool, legacy_keywords: list[str], legacy_excludes: list[str], legacy_senders: list[str]) -> list[dict]:
    raw = cfg.get("alertRules")
    if not isinstance(raw, list):
        return [{
            "id": "default", "name": "关键词提醒", "keywords": legacy_keywords,
            "exclude_keywords": legacy_excludes, "exclude_senders": legacy_senders,
            "targets": [], "enabled": legacy_enabled, "color": "blue", "level": "normal",
        }]
    rules: list[dict] = []
    seen_ids: set[str] = set()
    for index, item in enumerate(raw):
        if not isinstance(item, dict):
            continue
        rule_id = str(item.get("id") or f"rule_{index + 1}").strip()[:80] or f"rule_{index + 1}"
        candidate_id = rule_id
        suffix = 2
        while candidate_id in seen_ids:
            candidate_id = f"{rule_id}_{suffix}"
            suffix += 1
        rule_id = candidate_id
        seen_ids.add(rule_id)
        keywords = _keyword_list(item.get("keywords"), [])
        if not keywords:
            continue
        color = str(item.get("color") or "blue").strip().lower()
        level = str(item.get("level") or "normal").strip().lower()
        rules.append({
            "id": rule_id,
            "name": str(item.get("name") or f"规则{index + 1}").strip()[:80] or f"规则{index + 1}",
            "keywords": keywords,
            "exclude_keywords": _keyword_list(item.get("excludeKeywords", item.get("exclude_keywords")), []),
            "exclude_senders": _keyword_list(item.get("excludeSenders", item.get("exclude_senders")), []),
            "targets": _keyword_list(item.get("targets"), []),
            "enabled": item.get("enabled") is not False,
            "color": color if color in ALERT_COLORS else "blue",
            "level": level if level in ALERT_LEVELS else "normal",
        })
    return rules


def _config(payload: dict) -> dict:
    cfg = payload.get("config") if isinstance(payload.get("config"), dict) else {}
    output_dir = Path(cfg.get("outputDir") or (PLUGIN_DIR.parent / "wechat-archive"))
    cache_dir = Path(cfg.get("cacheDir") or (PLUGIN_DIR / "runtime"))
    legacy_enabled = bool(cfg.get("alertsEnabled", True))
    legacy_keywords = _keyword_list(cfg.get("alertKeywords"), DEFAULT_ALERT_KEYWORDS)
    legacy_excludes = _keyword_list(cfg.get("alertExcludeKeywords"), [])
    legacy_senders = _keyword_list(cfg.get("alertExcludeSenders"), [])
    return {
        "outputDir": output_dir,
        "cacheDir": cache_dir,
        "targets": cfg.get("targets") or [],
        "includeOwnMessages": bool(cfg.get("includeOwnMessages", True)),
        "includeSystemMessages": bool(cfg.get("includeSystemMessages", False)),
        "extractImages": bool(cfg.get("extractImages", True)),
        "extractFiles": bool(cfg.get("extractFiles", True)),
        "ocrImages": bool(cfg.get("ocrImages", True)),
        "generateSummaries": bool(cfg.get("generateSummaries", True)),
        "alertsEnabled": legacy_enabled,
        "alertKeywords": legacy_keywords,
        "alertExcludeKeywords": legacy_excludes,
        "alertExcludeSenders": legacy_senders,
        "alertRules": _normalize_alert_rules(cfg, legacy_enabled, legacy_keywords, legacy_excludes, legacy_senders),
        "alertArchiveDays": _bounded_int(cfg.get("alertArchiveDays", 90), 90, 0, 3650),
        "todoRulesEnabled": cfg.get("todoRulesEnabled", True) is not False,
        "todoActionWords": _keyword_list(cfg.get("todoActionWords"), list(TODO_ACTION_WORDS)),
        "todoExcludeWords": _keyword_list(cfg.get("todoExcludeWords"), []),
        "todoExcludeSenders": _keyword_list(cfg.get("todoExcludeSenders"), []),
        "todoExcludeTargets": _keyword_list(cfg.get("todoExcludeTargets"), []),
        "autoBackupDir": str(cfg.get("autoBackupDir") or "").strip(),
        "autoBackupKeep": max(1, min(100, int(cfg.get("autoBackupKeep") or 10))) if str(cfg.get("autoBackupKeep") or "10").isdigit() else 10,
        "reportProjectName": str(cfg.get("reportProjectName") or "").strip(),
        "reportUnitName": str(cfg.get("reportUnitName") or "").strip(),
        "reportPreparer": str(cfg.get("reportPreparer") or "").strip(),
        "mediaRetrySeconds": int(cfg.get("mediaRetrySeconds", 300) or 300),
        "forceMediaRetry": bool(cfg.get("forceMediaRetry", False)),
        "wechatDataDir": cfg.get("wechatDataDir") or "",
        "account": cfg.get("account") or "",
    }


def _args(payload: dict) -> dict:
    args = payload.get("args")
    return args if isinstance(args, dict) else {}


_lib_cache: dict | None = None


def _get_lib():
    global _lib_cache
    if _lib_cache is None:
        import wechatauto  # type: ignore
        from wechatauto import (  # type: ignore
            WeChatDB,
            MediaDownloader,
            auto_detect_db_dir,
            list_accounts,
        )

        _lib_cache = {
            "module": wechatauto,
            "WeChatDB": WeChatDB,
            "MediaDownloader": MediaDownloader,
            "auto_detect_db_dir": auto_detect_db_dir,
            "list_accounts": list_accounts,
            "version": getattr(wechatauto, "__version__", "unknown"),
        }
    return _lib_cache


def _open_db(config: dict):
    lib = _get_lib()
    workdir = config["cacheDir"] / "wechatauto_db"
    workdir.mkdir(parents=True, exist_ok=True)
    kwargs: dict[str, Any] = {"workdir": str(workdir)}
    if config.get("wechatDataDir"):
        kwargs["db_dir"] = config["wechatDataDir"]
    if config.get("account"):
        kwargs["account"] = config["account"]
    return lib["WeChatDB"](**kwargs)


def _wechat_process_info() -> dict:
    info = {"running": False, "version": "", "exe": ""}
    try:
        import psutil  # type: ignore

        for proc in psutil.process_iter(["name", "exe"]):
            try:
                name = (proc.info.get("name") or "").lower()
                if name in ("weixin.exe", "wechat.exe"):
                    exe = proc.info.get("exe") or ""
                    if exe:
                        info["exe"] = exe
                    info["running"] = True
                    if exe:
                        break
            except (psutil.NoSuchProcess, psutil.AccessDenied, psutil.ZombieProcess):
                continue
    except Exception:
        pass
    exe = info.get("exe") or ""
    if not exe:
        for candidate in (
            r"C:\Program Files\Tencent\Weixin\Weixin.exe",
            r"C:\Program Files\Tencent\WeChat\WeChat.exe",
            r"C:\Program Files (x86)\Tencent\Weixin\Weixin.exe",
            r"C:\Program Files (x86)\Tencent\WeChat\WeChat.exe",
        ):
            if os.path.isfile(candidate):
                exe = candidate
                break
    if exe and os.path.isfile(exe):
        try:
            import win32api  # type: ignore

            ver = win32api.GetFileVersionInfo(exe, "\\")
            ms, ls = ver["FileVersionMS"], ver["FileVersionLS"]
            info["version"] = f"{ms >> 16}.{ms & 0xFFFF}.{ls >> 16}.{ls & 0xFFFF}"
        except Exception:
            pass
    return info


def _contact_rows(db) -> list[dict]:
    conn = db._contact_conn()
    if conn is None:
        return []
    rows = []
    try:
        try:
            cur = conn.execute("SELECT username, nick_name, remark, alias FROM contact")
        except Exception:
            cur = conn.execute("SELECT username, nick_name, remark FROM contact")
        rows = cur.fetchall()
    finally:
        try:
            conn.close()
        except Exception:
            pass
    return rows


def _list_contacts(db) -> list[dict]:
    contacts: dict[str, dict] = {}
    for row in _contact_rows(db):
        try:
            username = str(row["username"] or "").strip()
        except Exception:
            continue
        if not username:
            continue
        nick = ""
        remark = ""
        alias = ""
        try:
            nick = str(row["nick_name"] or "").strip()
        except Exception:
            pass
        try:
            remark = str(row["remark"] or "").strip()
        except Exception:
            pass
        try:
            alias = str(row["alias"] or "").strip()
        except Exception:
            pass
        ctype = "group" if username.endswith("@chatroom") else "friend"
        display = remark or nick or username
        contacts[username] = {
            "username": username,
            "nick_name": nick,
            "remark": remark,
            "alias": alias,
            "type": ctype,
            "display_name": display,
        }
    return list(contacts.values())


def _score_contact(c: dict, q: str) -> int:
    q = q.casefold()
    display = c["display_name"].casefold()
    username = c["username"].casefold()
    if display == q or username == q:
        return 0
    if display.startswith(q) or username.startswith(q):
        return 1
    return 2


def _resolve_targets(db, raw_specs: Any, state: dict, config: dict, contacts: list[dict] | None = None) -> tuple[list[dict], list[dict]]:
    """Resolve requested names/usernames to bound chat targets and state entries."""
    specs = raw_specs
    if not specs:
        specs = config.get("targets") or []
    if isinstance(specs, (str, dict)):
        specs = [specs]
    if not isinstance(specs, list) or not specs:
        raise ValueError("未指定采集目标：请传入 targets，或在插件配置中设置 targets")

    contacts = contacts if contacts is not None else _list_contacts(db)
    by_username = {c["username"]: c for c in contacts}
    state_targets = state.setdefault("targets", {})
    used_folders = {str(st.get("folder")) for st in state_targets.values() if isinstance(st, dict) and st.get("folder")}

    resolved: list[dict] = []
    errors: list[str] = []
    seen: set[str] = set()
    for spec in specs:
        username_hint = ""
        name = ""
        if isinstance(spec, str):
            name = spec.strip()
        elif isinstance(spec, dict):
            name = str(spec.get("name") or spec.get("display_name") or "").strip()
            username_hint = str(spec.get("username") or "").strip()
        else:
            errors.append(f"目标格式无效：{spec!r}")
            continue
        if not name and not username_hint:
            errors.append("目标不能为空")
            continue

        contact = None
        if username_hint:
            contact = by_username.get(username_hint)
            if contact is None:
                errors.append(f"未找到目标 username：{mask_username(username_hint)}")
                continue
        elif name in by_username:
            contact = by_username[name]
        else:
            exact = [
                c for c in contacts
                if c["display_name"] == name or c["remark"] == name or c["nick_name"] == name
            ]
            if not exact:
                errors.append(f"未找到名称精确匹配的目标：{name!r}（可先用 find_targets 查询准确名称）")
                continue
            if len(exact) > 1:
                preview = "；".join(
                    f"{c['display_name']}（{c['type']}，{mask_username(c['username'])}）"
                    for c in exact[:8]
                )
                errors.append(f"目标名称有多个匹配：{name!r} → {preview}；请改用 username 或更精确的目标")
                continue
            contact = exact[0]

        username = contact["username"]
        if username in seen:
            continue
        seen.add(username)
        display = contact["display_name"]
        ctype = contact["type"]
        st = state_targets.get(username)
        if not isinstance(st, dict):
            st = {}
            state_targets[username] = st
        existing_folder = st.get("folder")
        if isinstance(existing_folder, str) and existing_folder:
            folder = existing_folder
        else:
            preferred = sanitize_filename(display, fallback=username[-12:] or "chat")
            folder = preferred
            if folder in used_folders:
                tail = username[-4:] if len(username) >= 4 else "x"
                folder = sanitize_filename(f"{preferred}_{tail}", fallback="chat")
                counter = 2
                while folder in used_folders:
                    folder = sanitize_filename(f"{preferred}_{tail}_{counter}", fallback="chat")
                    counter += 1
            used_folders.add(folder)
        st["display_name"] = display
        st["type"] = ctype
        st["folder"] = folder
        st.setdefault("files", {})
        resolved.append({
            "username": username,
            "display_name": display,
            "type": ctype,
            "folder": folder,
        })

    if errors:
        raise ValueError("；".join(errors))
    if not resolved:
        raise ValueError("没有解析到任何采集目标")
    return resolved, contacts


def _fetch_raw_messages(db, username: str, start_ts: int, end_ts: int) -> list[dict]:
    got = db._run_msg_query(
        username,
        lambda tables: (
            db._shard_rows(tables, "WHERE create_time>=? AND create_time<=?", (start_ts, end_ts)),
            db._shard_maps(tables),
        ),
    )
    if not got:
        return []
    rows, maps = got
    rows = list(rows)
    rows.sort(key=lambda r: (r["sort_seq"] or 0, r["local_id"] or 0, str(r["shard"] or "")))
    out = []
    for row in rows:
        try:
            item = db._msg_row_to_dict(row, maps)
        except Exception:
            continue
        item["local_type"] = row["local_type"]
        out.append(item)
    return out


def _strip_group_sender_prefix(content: Any, mtype: str, sender_username: str, chat_type: str) -> Any:
    """WeChat 4.x group text rows often start with ``<sender wxid>:\\n``.

    The prefix is identity metadata, not message text; remove it when it is the
    resolved sender (or an obvious wxid prefix). Never strip arbitrary prefixes
    that could be legitimate message content.
    """
    if chat_type != "group" or mtype not in ("文本", "Text") or not isinstance(content, str):
        return content
    text = content
    if sender_username and text.startswith(sender_username + ":"):
        return text[len(sender_username) + 1 :].lstrip("\r\n \t")
    match = re.match(r"^wxid_[A-Za-z0-9_-]+:\s*\r?\n?", text)
    if match:
        return text[match.end() :]
    return text


def _normalize_messages(db, raw_messages: list[dict], contacts_by_username: dict[str, dict], config: dict, chat_type: str) -> list[dict]:
    nicks = db.nickname_map()
    self_info = db.get_self_info()
    self_username = getattr(db, "wxid", "") or self_info.get("username") or ""
    self_name = self_info.get("nick_name") or "我"
    include_own = bool(config.get("includeOwnMessages", True))
    include_system = bool(config.get("includeSystemMessages", False))

    out = []
    for raw in raw_messages:
        mtype = str(raw.get("type") or "未知")
        if not include_system and mtype in SYSTEM_TYPES:
            continue
        sender_username = str(raw.get("sender_username") or "")
        content = _strip_group_sender_prefix(raw.get("content"), mtype, sender_username, chat_type)
        own = bool(
            sender_username
            and (sender_username == self_username or sender_username == self_info.get("username"))
        )
        if own:
            sender_name = self_name
        else:
            contact = contacts_by_username.get(sender_username)
            if contact:
                sender_name = contact["display_name"]
            elif sender_username:
                sender_name = nicks.get(sender_username) or mask_username(sender_username)
            else:
                sender_name = "未知发送者"
        if own and not include_own:
            continue
        raw = dict(raw)
        raw["content"] = content
        message = normalize_message(raw, sender_name, own)
        message["sender_username"] = sender_username
        message["local_type"] = raw.get("local_type")
        message["raw_content"] = raw.get("content")
        out.append(message)
    out.sort(key=lambda m: (m.get("create_time") or 0, m.get("sort_seq") or 0, m.get("local_id") or 0, m.get("shard") or ""))
    return out


def _without_exported_at(text: str) -> str:
    return "\n".join(line for line in text.splitlines() if not line.startswith("exported_at:"))


def _write_daily_file(output_dir: Path, target_state: dict, folder: str, day: str, messages: list[dict], exported_at: str) -> tuple[dict, list[str]]:
    """Write/refresh one daily Markdown file without clobbering external edits."""
    content = render_daily(
        target_state.get("display_name") or folder,
        target_state.get("type") or "friend",
        day,
        messages,
        exported_at=exported_at,
    )
    path = output_dir / folder / f"{day}.md"
    files_state = target_state.setdefault("files", {})
    previous = files_state.get(day) if isinstance(files_state.get(day), dict) else None
    warnings: list[str] = []

    if not path.exists():
        atomic_write_text(path, content)
        files_state[day] = {"sha256": sha256_text(content), "message_count": len(messages), "updated_at": exported_at}
        return {"date": day, "count": len(messages), "file": str(path), "status": "created"}, warnings

    try:
        existing = path.read_text(encoding="utf-8")
    except Exception as exc:
        raise ValueError(f"无法读取已存在的归档文件：{path}（{type(exc).__name__}）") from exc
    existing_hash = sha256_file(path)

    if _without_exported_at(existing) == _without_exported_at(content):
        files_state[day] = {
            "sha256": existing_hash,
            "message_count": len(messages),
            "updated_at": exported_at,
        }
        return {"date": day, "count": len(messages), "file": str(path), "status": "unchanged"}, warnings

    if previous and previous.get("sha256") == existing_hash:
        atomic_write_text(path, content)
        files_state[day] = {"sha256": sha256_text(content), "message_count": len(messages), "updated_at": exported_at}
        return {"date": day, "count": len(messages), "file": str(path), "status": "updated"}, warnings

    # The file was modified outside the plugin (or predates state): never overwrite it.
    conflict_dir = output_dir / folder / CONFLICTS_DIRNAME
    stamp = dt.datetime.now(TZ).strftime("%Y%m%d-%H%M%S")
    conflict_path = unique_snapshot_path(conflict_dir, f"{day}_{stamp}")
    atomic_write_text(conflict_path, content)
    warnings.append(f"{day}.md 已被外部修改，未覆盖；新内容已保存为 {conflict_path.name}")
    return {"date": day, "count": len(messages), "file": str(path), "status": "conflict_copy", "conflict_file": str(conflict_path)}, warnings


INDEX_FILENAME = "index.sqlite"
SUMMARY_DIRNAME = "summaries"

SUMMARY_ACTION_WORDS = (
    "截止", "明天", "后天", "今天", "麻烦", "安排", "准备", "提交", "上报", "报送",
    "审核", "审批", "确认", "验收", "付款", "开会", "会议", "落实", "跟进", "处理", "整改",
    "报备", "材料", "图纸", "方案", "计划", "节点", "完成", "联系", "对接", "回复", "需要",
    "必须", "尽快", "汇总", "统计", "提醒", "前完成",
    "请确认", "请回复", "请处理", "请安排", "请准备", "请提交", "请上报", "请报送",
    "请审核", "请审批", "请登记", "请核实", "请落实", "请跟进", "请整改", "请提供",
    "请协助", "请对接", "请参加", "请查收", "请汇总", "请统计", "请尽快", "请及时", "请于",
    "催办", "催促", "催一下",
)
# High-precision cues for the dashboard's rule-based follow-up/todo list.
# These are deliberately narrower than SUMMARY_ACTION_WORDS: generic nouns
# ("材料", "图纸", "会议"), bare @ mentions and acknowledgements such as
# "收到，登记" must not turn ordinary chat into a todo.
TODO_ACTION_WORDS = (
    "请确认", "请回复", "请登记", "请跟进", "请整改", "请处理", "请安排",
    "请提交", "请上报", "请报送", "请审核", "请审批", "请准备", "请提供",
    "请落实", "请协助", "请对接", "请参加", "请查收", "请汇总", "请统计",
    "请尽快", "请及时", "请于",
    "麻烦", "务必", "必须", "尽快", "催办", "催促", "催一下", "催下",
    "申请采购", "采购申请", "申请", "提交", "上报", "报送", "报审",
    "复核", "跟进", "对接", "落实", "整改", "走流程", "要做过来", "要做",
    "带上", "拍个照片", "拍照", "提供", "前完成", "之前完成", "截止",
    "马上安排", "尽快安排", "安排一下", "安排人", "安排处理",
    "尽快处理", "及时处理", "抓紧处理", "处理一下",
    "需要你", "需要请", "需要把", "需要提交", "需要提供", "需要处理",
    "需要准备",
)
SUMMARY_RISK_WORDS = (
    "风险", "问题", "延期", "延误", "整改", "隐患", "投诉", "缺少", "不足", "异常", "故障",
    "停工", "返工", "罚款", "安全隐患", "不合格", "未完成", "逾期", "受阻", "卡住",
)
SUMMARY_PROGRESS_WORDS = (
    "已完成", "完成", "进展", "确认", "通过", "解决", "发布", "已发", "收到", "同意",
    "验收", "上线", "更新", "结束", "落实",
)


def _index_path(output_dir: Path) -> Path:
    return output_dir / STATE_DIRNAME / INDEX_FILENAME


def _open_index(output_dir: Path) -> sqlite3.Connection:
    path = _index_path(output_dir)
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path), timeout=15)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("PRAGMA journal_mode=WAL")
    except sqlite3.Error:
        pass
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS messages (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          key TEXT NOT NULL UNIQUE,
          chat_username TEXT NOT NULL,
          chat_name TEXT NOT NULL,
          chat_type TEXT,
          date TEXT NOT NULL,
          time TEXT,
          ts INTEGER,
          sender TEXT,
          sender_username TEXT,
          own INTEGER DEFAULT 0,
          type TEXT,
          text TEXT,
          ocr_text TEXT DEFAULT '',
          archive_file TEXT,
          media_file TEXT,
          updated_at TEXT
        )
        """
    )
    conn.execute("CREATE INDEX IF NOT EXISTS idx_messages_chat_date ON messages(chat_username, date)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_messages_ts ON messages(ts)")
    legacy_alerts = conn.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name='alerts'").fetchone()
    if legacy_alerts and "rule_id" not in str(legacy_alerts["sql"] or ""):
        conn.execute("DROP TABLE IF EXISTS alerts_legacy_v1")
        conn.execute("ALTER TABLE alerts RENAME TO alerts_legacy_v1")
        legacy_alerts = None
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS alerts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          message_key TEXT NOT NULL,
          rule_id TEXT NOT NULL DEFAULT 'default',
          rule_name TEXT DEFAULT '',
          rule_color TEXT DEFAULT 'blue',
          rule_level TEXT DEFAULT 'normal',
          chat_username TEXT,
          chat_name TEXT,
          date TEXT,
          time TEXT,
          sender TEXT,
          keyword TEXT,
          snippet TEXT,
          created_at TEXT,
          read INTEGER NOT NULL DEFAULT 0,
          restored_at TEXT NOT NULL DEFAULT '',
          UNIQUE(message_key, rule_id)
        )
        """
    )
    if legacy_alerts is None and conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='alerts_legacy_v1'").fetchone():
        try:
            conn.execute(
                """
                INSERT OR IGNORE INTO alerts(message_key, rule_id, rule_name, rule_color, rule_level,
                  chat_username, chat_name, date, time, sender, keyword, snippet, created_at, read)
                SELECT message_key, 'default', '关键词提醒', 'blue', 'normal',
                  chat_username, chat_name, date, time, sender, keyword, snippet, created_at, read
                FROM alerts_legacy_v1
                """
            )
        except sqlite3.Error:
            pass
        conn.execute("DROP TABLE alerts_legacy_v1")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_alerts_read ON alerts(read, date, time)")
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS alert_archive (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          message_key TEXT NOT NULL,
          rule_id TEXT NOT NULL DEFAULT 'default',
          rule_name TEXT DEFAULT '',
          rule_color TEXT DEFAULT 'blue',
          rule_level TEXT DEFAULT 'normal',
          chat_username TEXT,
          chat_name TEXT,
          date TEXT,
          time TEXT,
          sender TEXT,
          keyword TEXT,
          snippet TEXT,
          created_at TEXT,
          read INTEGER NOT NULL DEFAULT 0,
          archived_at TEXT NOT NULL DEFAULT '',
          UNIQUE(message_key, rule_id)
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS alert_suppressed (
          message_key TEXT NOT NULL,
          rule_id TEXT NOT NULL DEFAULT 'default',
          created_at TEXT,
          PRIMARY KEY(message_key, rule_id)
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS todo_archive (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          key TEXT NOT NULL UNIQUE,
          source TEXT NOT NULL DEFAULT 'rule',
          title TEXT NOT NULL DEFAULT '',
          owner TEXT NOT NULL DEFAULT '',
          chat_name TEXT NOT NULL DEFAULT '',
          sender TEXT NOT NULL DEFAULT '',
          date TEXT NOT NULL DEFAULT '',
          time TEXT NOT NULL DEFAULT '',
          done INTEGER NOT NULL DEFAULT 0,
          priority TEXT NOT NULL DEFAULT 'normal',
          deadline_date TEXT NOT NULL DEFAULT '',
          archived_at TEXT NOT NULL DEFAULT '',
          snapshot_json TEXT NOT NULL DEFAULT '{}'
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS todo_suppressed (
          key TEXT PRIMARY KEY,
          created_at TEXT NOT NULL DEFAULT ''
        )
        """
    )
    conn.execute("CREATE INDEX IF NOT EXISTS idx_alert_archive_date ON alert_archive(date, time)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_todo_archive_archived_at ON todo_archive(archived_at)")
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS task_state (
          message_key TEXT PRIMARY KEY,
          done INTEGER NOT NULL DEFAULT 0,
          updated_at TEXT
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS task_overrides (
          message_key TEXT PRIMARY KEY,
          hidden INTEGER NOT NULL DEFAULT 0,
          title TEXT,
          owner TEXT,
          deadline_date TEXT,
          priority TEXT,
          note TEXT,
          updated_at TEXT
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS custom_tasks (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          title TEXT NOT NULL,
          owner TEXT NOT NULL DEFAULT '',
          deadline_date TEXT NOT NULL DEFAULT '',
          priority TEXT NOT NULL DEFAULT 'normal',
          note TEXT NOT NULL DEFAULT '',
          done INTEGER NOT NULL DEFAULT 0,
          created_at TEXT,
          updated_at TEXT,
          done_at TEXT
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS reminder_log (
          message_key TEXT NOT NULL,
          kind TEXT NOT NULL,
          deadline_date TEXT NOT NULL DEFAULT '',
          deadline_time TEXT NOT NULL DEFAULT '',
          sent_at TEXT,
          PRIMARY KEY (message_key, kind, deadline_date, deadline_time)
        )
        """
    )
    for table_name, columns in (
        ("alerts", (("restored_at", "TEXT NOT NULL DEFAULT ''"),)),
        ("task_overrides", (("deadline_time", "TEXT DEFAULT ''"), ("pinned", "INTEGER DEFAULT 0"), ("remind_after", "TEXT DEFAULT ''"), ("mute_reminders", "INTEGER DEFAULT 0"))),
        ("custom_tasks", (("deadline_time", "TEXT DEFAULT ''"), ("pinned", "INTEGER DEFAULT 0"), ("remind_after", "TEXT DEFAULT ''"), ("mute_reminders", "INTEGER DEFAULT 0"))),
    ):
        existing_columns = {row[1] for row in conn.execute(f"PRAGMA table_info({table_name})").fetchall()}
        for column_name, column_decl in columns:
            if column_name not in existing_columns:
                conn.execute(f"ALTER TABLE {table_name} ADD COLUMN {column_name} {column_decl}")
    have_fts = conn.execute(
        "SELECT name FROM sqlite_master WHERE type IN ('table','view') AND name='messages_fts'"
    ).fetchone()
    if not have_fts:
        try:
            conn.execute(
                "CREATE VIRTUAL TABLE messages_fts USING fts5(text, sender, chat_name, ocr_text, content='messages', content_rowid='id', tokenize='trigram')"
            )
        except sqlite3.Error:
            try:
                conn.execute(
                    "CREATE VIRTUAL TABLE messages_fts USING fts5(text, sender, chat_name, ocr_text, content='messages', content_rowid='id', tokenize='unicode61')"
                )
            except sqlite3.Error:
                pass
    have_fts = conn.execute(
        "SELECT name FROM sqlite_master WHERE type IN ('table','view') AND name='messages_fts'"
    ).fetchone()
    if have_fts:
        conn.executescript(
            """
            CREATE TRIGGER IF NOT EXISTS messages_ai AFTER INSERT ON messages BEGIN
              INSERT INTO messages_fts(rowid, text, sender, chat_name, ocr_text)
              VALUES (new.id, new.text, new.sender, new.chat_name, new.ocr_text);
            END;
            CREATE TRIGGER IF NOT EXISTS messages_ad AFTER DELETE ON messages BEGIN
              INSERT INTO messages_fts(messages_fts, rowid, text, sender, chat_name, ocr_text)
              VALUES ('delete', old.id, old.text, old.sender, old.chat_name, old.ocr_text);
            END;
            CREATE TRIGGER IF NOT EXISTS messages_au AFTER UPDATE ON messages BEGIN
              INSERT INTO messages_fts(messages_fts, rowid, text, sender, chat_name, ocr_text)
              VALUES ('delete', old.id, old.text, old.sender, old.chat_name, old.ocr_text);
              INSERT INTO messages_fts(rowid, text, sender, chat_name, ocr_text)
              VALUES (new.id, new.text, new.sender, new.chat_name, new.ocr_text);
            END;
            """
        )
    conn.commit()
    return conn


def _index_messages(output_dir: Path, chat_username: str, chat_display: str, chat_type: str, folder: str, messages: list[dict], run_ts: str) -> int:
    if not messages:
        return 0
    try:
        conn = _open_index(output_dir)
    except Exception:
        return 0
    count = 0
    try:
        for message in messages:
            local_id = message.get("local_id")
            if local_id is None:
                continue
            shard = str(message.get("shard") or "")
            key = f"{chat_username}:{shard}:{local_id}"
            media_rel = str(message.get("media_rel") or "")
            media_file = f"{folder}/{media_rel}" if media_rel else ""
            archive_file = f"{folder}/{message.get('date') or ''}.md"
            conn.execute(
                """
                INSERT INTO messages(
                  key, chat_username, chat_name, chat_type, date, time, ts, sender, sender_username,
                  own, type, text, ocr_text, archive_file, media_file, updated_at
                ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                ON CONFLICT(key) DO UPDATE SET
                  chat_name=excluded.chat_name, chat_type=excluded.chat_type, date=excluded.date,
                  time=excluded.time, ts=excluded.ts, sender=excluded.sender,
                  sender_username=excluded.sender_username, own=excluded.own, type=excluded.type,
                  text=excluded.text, ocr_text=excluded.ocr_text, archive_file=excluded.archive_file,
                  media_file=excluded.media_file, updated_at=excluded.updated_at
                """,
                (
                    key, chat_username, chat_display, chat_type, message.get("date"), message.get("time"),
                    int(message.get("create_time") or 0), message.get("sender") or "",
                    message.get("sender_username") or "", 1 if message.get("own") else 0,
                    message.get("type") or "", message.get("text") or "", message.get("ocr_text") or "",
                    archive_file, media_file, run_ts,
                ),
            )
            count += 1
        conn.commit()
    except Exception:
        pass
    finally:
        conn.close()
    return count


def _ffmpeg_path() -> str | None:
    try:
        import imageio_ffmpeg  # type: ignore

        exe = imageio_ffmpeg.get_ffmpeg_exe()
        if exe and os.path.isfile(exe):
            return exe
    except Exception:
        pass
    return shutil.which("ffmpeg")


def _convert_wxgf_file(path: Path) -> Path | None:
    """Convert a wxgf (HEVC in WXGF container) image to jpg next to the original."""
    try:
        data = path.read_bytes()
        if data[:4] != b"wxgf":
            return None
        start = data.find(b"\x00\x00\x00\x01")
        if start < 0:
            return None
        exe = _ffmpeg_path()
        if not exe:
            return None
        dst = path.with_suffix(".jpg")
        if dst.exists() and dst.stat().st_size > 0 and dst.read_bytes()[:3] == b"\xff\xd8\xff":
            return dst
        # Some ffmpeg builds cannot write directly next to archive files on other drives
        # (Windows reports "Permission denied" from the image2 muxer).  Transcode under
        # the plugin's own workspace, then copy the finished jpg with Python.
        work_dir = PLUGIN_DIR / "runtime" / "wxgf-tmp"
        work_dir.mkdir(parents=True, exist_ok=True)
        stem = f"{os.getpid()}_{time.time_ns()}"
        src = work_dir / (stem + ".hevc")
        out = work_dir / (stem + ".jpg")
        try:
            src.write_bytes(data[start:])
            result = subprocess.run(
                [exe, "-y", "-v", "error", "-i", str(src), "-frames:v", "1", str(out)],
                capture_output=True, timeout=30,
            )
            if result.returncode == 0 and out.exists() and out.stat().st_size > 0:
                jpg = out.read_bytes()
                if jpg[:3] == b"\xff\xd8\xff":
                    dst.write_bytes(jpg)
                    return dst
            return None
        except Exception:
            return None
        finally:
            for leftover in (src, out):
                try:
                    if leftover.exists():
                        leftover.unlink()
                except OSError:
                    pass
    except Exception:
        return None


def _ocr_image_inproc(path: Path) -> str:
    """OCR an image with the Windows OCR engine (WinRT), using a local PNG for WinRT StorageFile."""
    temp_png: Path | None = None
    try:
        from PIL import Image  # type: ignore

        with Image.open(path) as img:
            img.load()
            if img.mode not in ("RGB", "L"):
                img = img.convert("RGB")
            if max(img.size) > 2200:
                ratio = 2200.0 / float(max(img.size))
                img = img.resize((max(1, int(img.width * ratio)), max(1, int(img.height * ratio))))
            temp_png = path.with_name(f".ocr_{os.getpid()}_{int(time.time() * 1000)}.png")
            img.save(temp_png, "PNG")
        if temp_png is None:
            return ""
        from winrt.windows.graphics.imaging import BitmapDecoder  # type: ignore
        from winrt.windows.media.ocr import OcrEngine  # type: ignore
        from winrt.windows.storage import StorageFile  # type: ignore
        import asyncio

        async def _run() -> str:
            storage_file = await StorageFile.get_file_from_path_async(str(temp_png))
            stream = await storage_file.open_async(0)
            try:
                decoder = await BitmapDecoder.create_async(stream)
                bitmap = await decoder.get_software_bitmap_async()
                engine = OcrEngine.try_create_from_user_profile_languages()
                if engine is None:
                    return ""
                result = await engine.recognize_async(bitmap)
                text = "\n".join(str(line.text).strip() for line in result.lines if str(line.text).strip()).strip()
                # Windows OCR often inserts a space between every CJK character; join them for searchable text.
                text = re.sub(r"(?<=[\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])", "", text)
                text = re.sub(r"(?<=[\u4e00-\u9fff])\s+(?=[，。；：、！？（）])", "", text)
                text = re.sub(r"(?<=[，。；：、！？（）])\s+(?=[\u4e00-\u9fff])", "", text)
                text = re.sub(r"(?<=\d)\s+(?=[年月日点时分])", "", text)
                text = re.sub(r"(?<=[年月日])\s+(?=\d)", "", text)
                return text
            finally:
                try:
                    stream.close()
                except Exception:
                    pass

        try:
            return asyncio.run(asyncio.wait_for(_run(), timeout=15)) or ""
        except Exception:
            return ""
    except Exception:
        return ""
    finally:
        if temp_png is not None:
            try:
                temp_png.unlink()
            except OSError:
                pass


def _ocr_image(path: Path) -> str:
    """Run OCR in a short-lived child process so a WinRT/OCR stall can never block collection."""
    payload = json.dumps({"command": "ocr", "args": {"path": str(path)}}, ensure_ascii=False)
    try:
        result = subprocess.run(
            [sys.executable, "-X", "utf8", str(Path(__file__).resolve())],
            input=payload,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=25,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        lines = [line for line in (result.stdout or "").splitlines() if line.strip()]
        if lines:
            data = json.loads(lines[-1])
            if isinstance(data, dict) and data.get("ok"):
                return str(data.get("text") or "")
    except Exception:
        pass
    finally:
        try:
            for leftover in path.parent.glob(".ocr_*.png"):
                try:
                    leftover.unlink()
                except OSError:
                    pass
        except OSError:
            pass
    return ""


def cmd_ocr(payload: dict) -> dict:
    args = _args(payload)
    try:
        path = Path(str(args.get("path") or ""))
    except Exception:
        return _fail("invalid_args", "无效的图片路径")
    if not path.is_file():
        return _fail("invalid_args", "图片不存在")
    text = _ocr_image_inproc(path)
    return _ok(text=text, chars=len(text))


def _extract_deadlines(text: str) -> list[str]:
    found: list[str] = []
    patterns = (
        r"20\d{2}[-/.年]\d{1,2}[-/.月]\d{1,2}[日号]?",
        r"\d{1,2}月\d{1,2}[日号]",
        r"(?:今天|明天|后天|本周[一二三四五六日天]?|下周[一二三四五六日天]?|周[一二三四五六日天])",
    )
    for pattern in patterns:
        for match in re.findall(pattern, text):
            if match not in found:
                found.append(match)
            if len(found) >= 3:
                return found
    for match in re.findall(r"(?:上午|下午|晚上)?\d{1,2}[点:：]\d{0,2}(?:前|之前)", text):
        if match not in found:
            found.append(match)
        if len(found) >= 3:
            break
    return found


def _shorten_summary(text: Any, max_len: int = 260) -> str:
    value = re.sub(r"\s+", " ", str(text or "")).strip()
    if len(value) <= max_len:
        return value
    return value[: max_len - 1] + "…"


def _summary_markdown(chat_name: str, chat_type: str, period: str, period_label: str, period_id: str, rows: list[sqlite3.Row], generated_at: str) -> str:
    from collections import Counter

    type_counts = Counter(str(row["type"] or "未知") for row in rows)
    sender_counts = Counter(str(row["sender"] or "未知") for row in rows if row["sender"])
    top_senders = "、".join(f"{name}（{count}）" for name, count in sender_counts.most_common(5))
    sections: dict[str, list[str]] = {"todo": [], "risk": [], "progress": []}
    seen = {key: set() for key in sections}
    for row in rows:
        text = str(row["text"] or "").strip()
        ocr = str(row["ocr_text"] or "").strip()
        msg_type = str(row["type"] or "")
        if msg_type == "文本":
            body = (text + ("\n[图片OCR] " + ocr if ocr else "")).strip()
        elif ocr:
            body = ("[图片OCR] " + ocr).strip()
        else:
            # Media placeholders contain filenames/dates and are not work text by themselves.
            continue
        if not body or re.fullmatch(r"\[(图片|语音|视频|表情|动画表情|文件/链接/卡片|系统消息|撤回消息)\]", body):
            continue
        key = str(row["key"] or row["id"])
        actions = [w for w in SUMMARY_ACTION_WORDS if w in body]
        risks = [w for w in SUMMARY_RISK_WORDS if w in body]
        progress = [w for w in SUMMARY_PROGRESS_WORDS if w in body]
        deadlines = _extract_deadlines(body)
        mention = "@" in body
        tags = []
        if mention:
            tags.append("@提醒")
        if actions:
            tags.append("关键词:" + "/".join(actions[:4]))
        if deadlines:
            tags.append("截止:" + "、".join(deadlines))
        if risks:
            tags.append("风险:" + "/".join(risks[:3]))
        bullet = f"- **{row['time'] or ''} {row['sender'] or '未知'}**：{_shorten_summary(body)}"
        if tags:
            bullet += f"（{'；'.join(tags)}）"
        if (actions or deadlines or mention) and key not in seen["todo"]:
            sections["todo"].append(bullet)
            seen["todo"].add(key)
        if risks and key not in seen["risk"]:
            sections["risk"].append(bullet)
            seen["risk"].add(key)
        if progress and key not in seen["progress"]:
            sections["progress"].append(bullet)
            seen["progress"].add(key)
    lines = [
        "---",
        f"chat: {json.dumps(chat_name, ensure_ascii=False)}",
        f"chat_type: {json.dumps(chat_type, ensure_ascii=False)}",
        f"period: {period}",
        f"period_id: {period_id}",
        f"period_label: {json.dumps(period_label, ensure_ascii=False)}",
        "timezone: Asia/Shanghai",
        f"message_count: {len(rows)}",
        f"generated_at: {json.dumps(generated_at, ensure_ascii=False)}",
        "extractor: rule-based",
        "---",
        "",
        f"# 微信工作摘要 · {chat_name} · {period_label}",
        "",
        "> 本摘要由规则自动提取，仅供快速浏览；完整原文与上下文见原始归档 Markdown。",
        "",
        "## 概览",
        "",
        f"- 消息总数：{len(rows)}",
        "- 消息类型：" + "、".join(f"{name} {count}" for name, count in type_counts.most_common()) if type_counts else "- 消息类型：无",
        f"- 图片 OCR 文本条数：{sum(1 for r in rows if str(r['ocr_text'] or '').strip())}",
        f"- 活跃发言人：{len(sender_counts)} 人" + (f"；主要发言人：{top_senders}" if top_senders else ""),
        f"- 命中：待办/跟进 {len(sections['todo'])} 条，风险/问题 {len(sections['risk'])} 条，进展/结果 {len(sections['progress'])} 条",
        "",
        "## 待办与跟进",
        "",
    ]
    if sections["todo"]:
        lines.extend(sections["todo"][:40])
        if len(sections["todo"]) > 40:
            lines.append(f"- （其余 {len(sections['todo']) - 40} 条见原文）")
    else:
        lines.append("_本时段没有命中待办关键词的消息。_")
    lines += ["", "## 风险与问题", ""]
    if sections["risk"]:
        lines.extend(sections["risk"][:25])
    else:
        lines.append("_本时段没有命中风险关键词的消息。_")
    lines += ["", "## 进展与结果", ""]
    if sections["progress"]:
        lines.extend(sections["progress"][:25])
    else:
        lines.append("_本时段没有命中进展关键词的消息。_")
    lines += ["", "---", f"生成时间：{generated_at}", ""]
    return "\n".join(lines)


def _write_summary_if_changed(path: Path, content: str) -> bool:
    try:
        existing = path.read_text(encoding="utf-8")
    except Exception:
        existing = None
    if existing is not None:
        strip = lambda t: "\n".join(line for line in t.splitlines() if not line.startswith("generated_at:") and not line.startswith("生成时间："))
        if strip(existing) == strip(content):
            return False
    atomic_write_text(path, content)
    return True


def _generate_summaries(output_dir: Path, chat_username: str, chat_name: str, chat_type: str, folder: str, start_day: dt.date, end_day: dt.date, generated_at: str) -> dict:
    result = {"daily": 0, "weekly": 0, "directory": str(output_dir / SUMMARY_DIRNAME / folder)}
    try:
        conn = _open_index(output_dir)
    except Exception:
        return result
    try:
        rows = conn.execute(
            "SELECT * FROM messages WHERE chat_username=? AND date>=? AND date<=? ORDER BY ts ASC, id ASC",
            (chat_username, date_to_str(start_day), date_to_str(end_day)),
        ).fetchall()
        if not rows:
            return result
        by_day: dict[str, list[sqlite3.Row]] = {}
        for row in rows:
            by_day.setdefault(str(row["date"]), []).append(row)
        weeks: dict[tuple[int, int, dt.date, dt.date], None] = {}
        daily_dir = output_dir / SUMMARY_DIRNAME / folder / "daily"
        weekly_dir = output_dir / SUMMARY_DIRNAME / folder / "weekly"
        for day_str in sorted(by_day):
            day_rows = by_day[day_str]
            content = _summary_markdown(chat_name, chat_type, "daily", day_str, day_str, day_rows, generated_at)
            _write_summary_if_changed(daily_dir / f"{day_str}.md", content)
            result["daily"] += 1
            try:
                day_value = dt.datetime.strptime(day_str, "%Y-%m-%d").date()
            except ValueError:
                continue
            week_start = day_value - dt.timedelta(days=day_value.weekday())
            week_end = week_start + dt.timedelta(days=6)
            iso_year, iso_week, _ = week_start.isocalendar()
            weeks[(iso_year, iso_week, week_start, week_end)] = None
        for iso_year, iso_week, week_start, week_end in weeks:
            week_rows = conn.execute(
                "SELECT * FROM messages WHERE chat_username=? AND date>=? AND date<=? ORDER BY ts ASC, id ASC",
                (chat_username, date_to_str(week_start), date_to_str(week_end)),
            ).fetchall()
            if not week_rows:
                continue
            period_id = f"{iso_year}-W{iso_week:02d}"
            period_label = f"{period_id}（{date_to_str(week_start)} 至 {date_to_str(week_end)}）"
            content = _summary_markdown(chat_name, chat_type, "weekly", period_label, period_id, week_rows, generated_at)
            _write_summary_if_changed(weekly_dir / f"{period_id}.md", content)
            result["weekly"] += 1
        return result
    except Exception:
        return result
    finally:
        conn.close()


def _message_work_body(message: dict) -> str:
    text = str(message.get("text") or "").strip()
    ocr = str(message.get("ocr_text") or "").strip()
    msg_type = str(message.get("type") or "")
    if msg_type == "文本":
        body = text
    elif ocr:
        body = ocr
    else:
        return ""
    if not body or re.fullmatch(r"\[(图片|语音|视频|表情|动画表情|文件/链接/卡片|系统消息|撤回消息)\]", body):
        return ""
    return body


def _row_work_body(row: sqlite3.Row) -> str:
    return _message_work_body({"text": row["text"], "ocr_text": row["ocr_text"], "type": row["type"]})


_ASCII_WORD_CHAR_RE = re.compile(r"[A-Za-z0-9_]")


def _is_ascii_word_char(value: str) -> bool:
    return bool(value) and bool(_ASCII_WORD_CHAR_RE.fullmatch(value))


def _keyword_occurs(text: str, keyword: str) -> bool:
    """Require the whole configured keyword; ASCII/digit edges also require word boundaries."""
    word = str(keyword or "").strip().casefold()
    if not word:
        return False
    low = str(text or "").casefold()
    left_edge_word = _is_ascii_word_char(word[0])
    right_edge_word = _is_ascii_word_char(word[-1])
    start = 0
    while True:
        index = low.find(word, start)
        if index < 0:
            return False
        before = low[index - 1] if index > 0 else ""
        after = low[index + len(word)] if index + len(word) < len(low) else ""
        left_ok = not (left_edge_word and _is_ascii_word_char(before))
        right_ok = not (right_edge_word and _is_ascii_word_char(after))
        if left_ok and right_ok:
            return True
        start = index + 1


def _match_alert_keywords(body: str, keywords: list[str], excludes: list[str]) -> list[str]:
    for word in excludes:
        if _keyword_occurs(body, word):
            return []
    return [word for word in keywords if _keyword_occurs(body, word)]


def _sender_is_excluded(sender: Any, sender_username: Any, excluded: list[str]) -> bool:
    if not excluded:
        return False
    candidates = {
        str(sender or "").strip().casefold(),
        str(sender_username or "").strip().casefold(),
    }
    candidates.discard("")
    return any(word.strip().casefold() in candidates for word in excluded if str(word).strip())


def _alert_rules_from_config(config: dict) -> list[dict]:
    rules = config.get("alertRules")
    if isinstance(rules, list):
        if config.get("alertsEnabled", True) is False:
            return []
        return [rule for rule in rules if isinstance(rule, dict) and rule.get("keywords")]
    legacy_enabled = bool(config.get("alertsEnabled", True))
    return _normalize_alert_rules(
        {}, legacy_enabled,
        _keyword_list(config.get("alertKeywords"), DEFAULT_ALERT_KEYWORDS),
        _keyword_list(config.get("alertExcludeKeywords"), []),
        _keyword_list(config.get("alertExcludeSenders"), []),
    )


def _rule_targets_chat(rule: dict, chat_username: str, chat_name: str) -> bool:
    targets = _keyword_list(rule.get("targets"), [])
    if not targets:
        return True
    user_cf = str(chat_username or "").casefold()
    name_cf = str(chat_name or "").casefold()
    for spec in targets:
        value = spec.casefold()
        if value == user_cf or value == name_cf or value in name_cf:
            return True
    return False


ALERT_ARCHIVE_COLUMNS = (
    "message_key", "rule_id", "rule_name", "rule_color", "rule_level",
    "chat_username", "chat_name", "date", "time", "sender", "keyword",
    "snippet", "created_at", "read", "archived_at",
)


def _archive_alert_row(conn: sqlite3.Connection, row: sqlite3.Row, archived_at: str) -> None:
    conn.execute(
        """
        INSERT INTO alert_archive(message_key, rule_id, rule_name, rule_color, rule_level,
          chat_username, chat_name, date, time, sender, keyword, snippet, created_at, read, archived_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(message_key, rule_id) DO UPDATE SET
          rule_name=excluded.rule_name, rule_color=excluded.rule_color,
          rule_level=excluded.rule_level, chat_username=excluded.chat_username,
          chat_name=excluded.chat_name, date=excluded.date, time=excluded.time,
          sender=excluded.sender, keyword=excluded.keyword, snippet=excluded.snippet,
          created_at=excluded.created_at, read=excluded.read, archived_at=excluded.archived_at
        """,
        tuple(row[column] for column in ALERT_ARCHIVE_COLUMNS[:-1]) + (archived_at,),
    )


def _auto_archive_alerts(conn: sqlite3.Connection, config: dict) -> int:
    days = _bounded_int(config.get("alertArchiveDays", 90), 90, 0, 3650)
    if days <= 0:
        return 0
    cutoff = date_to_str(today_local() - dt.timedelta(days=days))
    rows = conn.execute(
        "SELECT * FROM alerts WHERE date IS NOT NULL AND date<>'' AND date<? "
        "AND (COALESCE(restored_at, '')='' OR substr(restored_at, 1, 10)<?)",
        (cutoff, cutoff),
    ).fetchall()
    if not rows:
        return 0
    archived_at = now_iso()
    for row in rows:
        _archive_alert_row(conn, row, archived_at)
        conn.execute("DELETE FROM alerts WHERE id=?", (row["id"],))
    conn.commit()
    return len(rows)


def _alert_was_archived_or_suppressed(conn: sqlite3.Connection, message_key: str, rule_id: str) -> bool:
    return bool(conn.execute(
        """
        SELECT 1 FROM alert_archive WHERE message_key=? AND rule_id=?
        UNION ALL
        SELECT 1 FROM alert_suppressed WHERE message_key=? AND rule_id=?
        LIMIT 1
        """,
        (message_key, rule_id, message_key, rule_id),
    ).fetchone())


def _archive_todo_item(conn: sqlite3.Connection, item: dict, archived_at: str) -> None:
    conn.execute(
        """
        INSERT INTO todo_archive(key, source, title, owner, chat_name, sender, date, time,
          done, priority, deadline_date, archived_at, snapshot_json)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(key) DO UPDATE SET
          source=excluded.source, title=excluded.title, owner=excluded.owner,
          chat_name=excluded.chat_name, sender=excluded.sender, date=excluded.date,
          time=excluded.time, done=excluded.done, priority=excluded.priority,
          deadline_date=excluded.deadline_date, archived_at=excluded.archived_at,
          snapshot_json=excluded.snapshot_json
        """,
        (
            str(item.get("key") or ""), str(item.get("source") or "rule"),
            str(item.get("title") or item.get("snippet") or ""), str(item.get("owner") or ""),
            str(item.get("chat") or ""), str(item.get("sender") or ""),
            str(item.get("date") or ""), str(item.get("time") or ""),
            1 if item.get("done") else 0, _normalize_priority(item.get("priority")),
            str(item.get("deadline_date") or ""), archived_at,
            json.dumps(item, ensure_ascii=False),
        ),
    )
    if item.get("source") == "manual":
        custom_id = _custom_task_id(str(item.get("key") or ""))
        if custom_id is not None:
            conn.execute("DELETE FROM custom_tasks WHERE id=?", (custom_id,))


def _evaluate_alerts(output_dir: Path, chat_username: str, chat_name: str, messages: list[dict], config: dict, run_ts: str) -> dict:
    all_rules = _alert_rules_from_config(config)
    rules = [rule for rule in all_rules if rule.get("enabled", True) and _rule_targets_chat(rule, chat_username, chat_name)]
    info = {"new": 0, "enabled": bool(rules), "rules": len(rules)}
    if not rules:
        return info
    try:
        conn = _open_index(output_dir)
    except Exception:
        return info
    try:
        for message in messages:
            local_id = message.get("local_id")
            if local_id is None:
                continue
            body = _message_work_body(message)
            if not body:
                continue
            shard = str(message.get("shard") or "")
            key = f"{chat_username}:{shard}:{local_id}"
            for rule in rules:
                rule_id = str(rule.get("id") or "default")
                if _alert_was_archived_or_suppressed(conn, key, rule_id):
                    continue
                if _sender_is_excluded(message.get("sender"), message.get("sender_username"), rule.get("exclude_senders") or []):
                    continue
                matched = _match_alert_keywords(body, rule.get("keywords") or [], rule.get("exclude_keywords") or [])
                if not matched:
                    continue
                existed = conn.execute("SELECT 1 FROM alerts WHERE message_key=? AND rule_id=?", (key, rule_id)).fetchone()
                conn.execute(
                    """
                    INSERT INTO alerts(message_key, rule_id, rule_name, rule_color, rule_level,
                      chat_username, chat_name, date, time, sender, keyword, snippet, created_at, read)
                    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,0)
                    ON CONFLICT(message_key, rule_id) DO UPDATE SET
                      rule_name=excluded.rule_name, rule_color=excluded.rule_color, rule_level=excluded.rule_level,
                      chat_name=excluded.chat_name, date=excluded.date, time=excluded.time,
                      sender=excluded.sender, keyword=excluded.keyword, snippet=excluded.snippet
                    """,
                    (
                        key, rule_id, str(rule.get("name") or rule_id), str(rule.get("color") or "blue"),
                        str(rule.get("level") or "normal"), chat_username, chat_name, message.get("date"),
                        message.get("time"), message.get("sender") or "", "、".join(matched[:4]),
                        _shorten_summary(body, 260), run_ts,
                    ),
                )
                if existed is None:
                    info["new"] += 1
        conn.commit()
    except Exception:
        pass
    finally:
        conn.close()
    return info


def _rescan_alerts(output_dir: Path, config: dict) -> dict:
    rules = [rule for rule in _alert_rules_from_config(config) if rule.get("enabled", True)]
    result = {
        "alerts": 0, "messages": 0, "rules": len(rules), "enabled": bool(rules),
        "per_rule": [{"id": r["id"], "name": r["name"], "count": 0} for r in rules],
    }
    conn = _open_index(output_dir)
    try:
        rows = conn.execute("SELECT * FROM messages ORDER BY ts ASC, id ASC").fetchall()
        result["messages"] = len(rows)
        conn.execute("DELETE FROM alerts")
        if not rules:
            conn.commit()
            return result
        now = now_iso()
        for row in rows:
            body = _row_work_body(row)
            if not body:
                continue
            for rule_index, rule in enumerate(rules):
                if _alert_was_archived_or_suppressed(conn, str(row["key"]), str(rule.get("id") or "default")):
                    continue
                if not _rule_targets_chat(rule, str(row["chat_username"] or ""), str(row["chat_name"] or "")):
                    continue
                if _sender_is_excluded(row["sender"], row["sender_username"], rule.get("exclude_senders") or []):
                    continue
                matched = _match_alert_keywords(body, rule.get("keywords") or [], rule.get("exclude_keywords") or [])
                if not matched:
                    continue
                conn.execute(
                    """
                    INSERT OR IGNORE INTO alerts(message_key, rule_id, rule_name, rule_color, rule_level,
                      chat_username, chat_name, date, time, sender, keyword, snippet, created_at, read)
                    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,0)
                    """,
                    (
                        row["key"], str(rule.get("id") or "default"), str(rule.get("name") or rule.get("id") or ""),
                        str(rule.get("color") or "blue"), str(rule.get("level") or "normal"),
                        row["chat_username"], row["chat_name"], row["date"], row["time"],
                        row["sender"] or "", "、".join(matched[:4]), _shorten_summary(body, 260), now,
                    ),
                )
                result["alerts"] += 1
                result["per_rule"][rule_index]["count"] += 1
        conn.commit()
        return result
    finally:
        conn.close()


def cmd_alerts_preview(payload: dict) -> dict:
    config = _config(payload)
    output_dir: Path = config["outputDir"]
    rules = [rule for rule in _alert_rules_from_config(config) if rule.get("enabled", True)]
    previews = [
        {"id": rule["id"], "name": rule["name"], "color": rule["color"], "level": rule["level"],
         "targets": rule["targets"], "count": 0, "samples": []}
        for rule in rules
    ]
    try:
        conn = _open_index(output_dir)
        try:
            rows = conn.execute("SELECT * FROM messages ORDER BY ts DESC, id DESC").fetchall()
        finally:
            conn.close()
    except Exception as exc:
        return _fail("index_unavailable", f"无法打开索引：{type(exc).__name__}")
    total = 0
    for row in rows:
        body = _row_work_body(row)
        if not body:
            continue
        for rule, preview in zip(rules, previews):
            if not _rule_targets_chat(rule, str(row["chat_username"] or ""), str(row["chat_name"] or "")):
                continue
            if _sender_is_excluded(row["sender"], row["sender_username"], rule.get("exclude_senders") or []):
                continue
            matched = _match_alert_keywords(body, rule.get("keywords") or [], rule.get("exclude_keywords") or [])
            if not matched:
                continue
            preview["count"] += 1
            total += 1
            if len(preview["samples"]) < 5:
                preview["samples"].append({
                    "message_key": row["key"], "date": row["date"], "time": row["time"],
                    "sender": row["sender"], "chat": row["chat_name"], "keyword": "、".join(matched[:4]),
                    "snippet": _shorten_summary(body, 180),
                    "archive_file": str(output_dir / row["archive_file"]) if row["archive_file"] else "",
                })
    return _ok(total=total, messages=len(rows), rules=previews, generated_at=now_iso())


_WEEKDAY_INDEX = {"一": 0, "二": 1, "三": 2, "四": 3, "五": 4, "六": 5, "日": 6, "天": 6}


def _deadline_date_from_label(label: str, message_date: dt.date) -> dt.date | None:
    value = str(label or "").strip()
    if not value:
        return None
    try:
        m = re.search(r"(20\d{2})\D+(\d{1,2})\D+(\d{1,2})", value)
        if m:
            candidate = dt.date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
            return candidate if candidate >= message_date else None
        m = re.match(r"(\d{1,2})月(\d{1,2})[日号]?", value)
        if m:
            candidate = dt.date(message_date.year, int(m.group(1)), int(m.group(2)))
            return candidate if candidate >= message_date else None
        if "今天" in value:
            return message_date
        if "明天" in value:
            return message_date + dt.timedelta(days=1)
        if "后天" in value:
            return message_date + dt.timedelta(days=2)
        m = re.search(r"下周([一二三四五六日天])", value)
        if m:
            monday = message_date + dt.timedelta(days=7 - message_date.weekday())
            return monday + dt.timedelta(days=_WEEKDAY_INDEX[m.group(1)])
        m = re.search(r"(?:本周)?周([一二三四五六日天])", value)
        if m:
            monday = message_date - dt.timedelta(days=message_date.weekday())
            candidate = monday + dt.timedelta(days=_WEEKDAY_INDEX[m.group(1)])
            return candidate if candidate >= message_date else None
    except ValueError:
        return None
    return None


def _task_deadline(body: str, message_date: dt.date) -> tuple[list[str], str]:
    labels = _extract_deadlines(body)
    parsed: list[dt.date] = []
    for label in labels:
        candidate = _deadline_date_from_label(label, message_date)
        if candidate is not None:
            parsed.append(candidate)
    if not parsed:
        return labels, ""
    return labels, date_to_str(min(parsed))


def _safe_media_part(value: Any, max_len: int = 48) -> str:
    text = str(value or "")
    text = re.sub(r'[<>:"/\\|?*\[\]()\x00-\x1f]', "_", text)
    text = re.sub(r"\s+", "_", text)
    text = re.sub(r"_+", "_", text).strip("._ ")
    if len(text) > max_len:
        text = text[:max_len].rstrip("._ ")
    return text or "x"


def _is_file_message(message: dict) -> bool:
    mtype = str(message.get("type") or "")
    if mtype in ("文件", "File"):
        return True
    local_type = message.get("local_type")
    if isinstance(local_type, int):
        low = local_type & 0xFFFFFFFF
        high = (local_type >> 32) & 0xFFFFFFFF
        if low == 49 and high in (0, 6):
            return True
    return False


def _file_title_from_text(text: Any) -> str:
    match = re.match(r"^\[(?:文件/链接/卡片|文件): (.*)\]$", str(text or ""))
    return match.group(1) if match else ""


def _finalize_media_file(src_path: Path, target_dir: Path, subdir: str, message: dict, kind: str, original_title: str = "") -> tuple[str, Path]:
    """Move a library-exported media file into a stable, privacy-friendly path."""
    src = Path(src_path)
    dest_dir = target_dir / subdir
    dest_dir.mkdir(parents=True, exist_ok=True)
    ext = src.suffix.lower()
    sender = _safe_media_part(message.get("sender"), 24)
    hhmm = str(message.get("time") or "").replace(":", "")
    key = f"{message.get('shard') or ''}:{message.get('local_id')}"
    tag = hashlib.sha1(key.encode("utf-8")).hexdigest()[:6]
    lid = message.get("local_id") or "0"
    if kind == "image":
        name = f"{message.get('date')}_{hhmm}_{sender}_{lid}_{tag}{ext or '.jpg'}"
    else:
        title = _safe_media_part(original_title or src.name, 60)
        name = f"{message.get('date')}_{hhmm}_{sender}_{lid}_{tag}_{title}"
        if not Path(name).suffix and ext:
            name += ext
    dest = dest_dir / name
    if dest.exists():
        if src.resolve() != dest.resolve() and src.exists():
            try:
                src.unlink()
            except OSError:
                pass
    else:
        shutil.move(str(src), str(dest))
    # Remove empty intermediate directories created by the library (e.g. files/<md5>/).
    parent = src.parent
    try:
        while parent != dest_dir and target_dir in parent.parents and parent.exists() and not any(parent.iterdir()):
            parent.rmdir()
            parent = parent.parent
    except OSError:
        pass
    rel = dest.relative_to(target_dir).as_posix()
    return rel, dest


def _extract_media_messages(
    db,
    media_ctx: dict,
    username: str,
    messages: list[dict],
    output_dir: Path,
    folder: str,
    target_state: dict,
    config: dict,
    run_ts: str,
) -> dict:
    counters: dict[str, Any] = {
        "images_extracted": 0,
        "images_cached": 0,
        "images_unavailable": 0,
        "images_ocr": 0,
        "images_wxgf_converted": 0,
        "files_extracted": 0,
        "files_cached": 0,
        "files_unavailable": 0,
        "errors": [],
    }
    want_images = bool(config.get("extractImages", True))
    want_files = bool(config.get("extractFiles", True))
    want_ocr = bool(config.get("ocrImages", True))
    if not want_images and not want_files:
        return counters
    target_dir = output_dir / folder
    media_state = target_state.get("media")
    if not isinstance(media_state, dict):
        media_state = {}
        target_state["media"] = media_state
    retry_seconds = max(0, int(config.get("mediaRetrySeconds") or 300))
    force_retry = bool(config.get("forceMediaRetry", False))
    now_epoch = time.time()

    def get_downloader():
        downloader = media_ctx.get("downloader")
        if downloader is None:
            downloader = _get_lib()["MediaDownloader"](db)
            media_ctx["downloader"] = downloader
        return downloader

    for message in messages:
        mtype = str(message.get("type") or "")
        if mtype == "图片" and want_images:
            kind = "image"
        elif mtype in ("文件/链接/卡片", "文件") and want_files and _is_file_message(message):
            kind = "file"
        else:
            continue
        shard = str(message.get("shard") or "")
        local_id = message.get("local_id")
        if local_id is None:
            continue
        key = f"{shard}:{local_id}"
        existing = media_state.get(key) if isinstance(media_state.get(key), dict) else None
        if existing and existing.get("status") == "extracted" and existing.get("kind") == kind:
            rel = str(existing.get("relpath") or "")
            dest = (target_dir / rel) if rel else None
            if dest is not None and dest.exists():
                if kind == "image":
                    if dest.suffix.lower() == ".wxgf":
                        conv = _convert_wxgf_file(dest)
                        if conv is not None and conv.exists():
                            rel = conv.relative_to(target_dir).as_posix()
                            dest = conv
                            existing["relpath"] = rel
                            existing["converted_from"] = "wxgf"
                            counters["images_wxgf_converted"] += 1
                    ocr_text = str(existing.get("ocr_text") or "")
                    if want_ocr and not existing.get("ocr_done") and dest.suffix.lower() in (".jpg", ".jpeg", ".png", ".bmp", ".gif", ".webp"):
                        ocr_text = _ocr_image(dest)
                        existing["ocr_text"] = ocr_text
                        existing["ocr_done"] = True
                        if ocr_text:
                            counters["images_ocr"] += 1
                    existing["date"] = message.get("date")
                    existing["time"] = message.get("time")
                    existing["sender"] = message.get("sender")
                    message["text"] = f"[图片]({rel})"
                    message["media_rel"] = rel
                    message["ocr_text"] = ocr_text
                    counters["images_cached"] += 1
                else:
                    title = str(existing.get("title") or _file_title_from_text(message.get("text"))).replace("]", "\\]")
                    message["text"] = f"[文件: {title}]({rel})" if title else f"[文件]({rel})"
                    message["media_rel"] = rel
                    existing["date"] = message.get("date")
                    existing["time"] = message.get("time")
                    existing["sender"] = message.get("sender")
                    counters["files_cached"] += 1
                continue
        if existing and existing.get("status") in ("unavailable", "error") and not force_retry:
            try:
                attempted = float(existing.get("attempted_at") or 0)
            except (TypeError, ValueError):
                attempted = 0
            if now_epoch - attempted < retry_seconds:
                continue
        title = _file_title_from_text(message.get("text")) if kind == "file" else ""
        save_dir = target_dir / ("images" if kind == "image" else "files")
        try:
            if kind == "image":
                got = get_downloader().download_image(
                    username,
                    int(local_id),
                    save_dir=str(save_dir),
                    tier="best",
                    shard=shard or None,
                )
            else:
                got = get_downloader().download_file(
                    username,
                    int(local_id),
                    save_dir=str(save_dir),
                    shard=shard or None,
                )
        except Exception as exc:
            media_state[key] = {"kind": kind, "status": "error", "attempted_at": now_epoch, "error_type": type(exc).__name__}
            counters["errors"].append(f"{kind}:{local_id}:{type(exc).__name__}")
            continue
        if not got:
            media_state[key] = {"kind": kind, "status": "unavailable", "attempted_at": now_epoch}
            counters["images_unavailable" if kind == "image" else "files_unavailable"] += 1
            continue
        try:
            rel, dest = _finalize_media_file(Path(got), target_dir, "images" if kind == "image" else "files", message, kind, title)
            if kind == "image":
                if dest.suffix.lower() == ".wxgf":
                    conv = _convert_wxgf_file(dest)
                    if conv is not None and conv.exists():
                        rel = conv.relative_to(target_dir).as_posix()
                        dest = conv
                        counters["images_wxgf_converted"] += 1
                ocr_text = ""
                ocr_done = False
                if want_ocr and dest.suffix.lower() in (".jpg", ".jpeg", ".png", ".bmp", ".gif", ".webp"):
                    ocr_text = _ocr_image(dest)
                    ocr_done = True
                    if ocr_text:
                        counters["images_ocr"] += 1
                media_state[key] = {
                    "kind": kind, "status": "extracted", "relpath": rel, "title": title,
                    "extracted_at": run_ts, "ocr_text": ocr_text, "ocr_done": ocr_done,
                    "date": message.get("date"), "time": message.get("time"), "sender": message.get("sender"),
                }
                message["text"] = f"[图片]({rel})"
                message["media_rel"] = rel
                message["ocr_text"] = ocr_text
                counters["images_extracted"] += 1
            else:
                media_state[key] = {
                    "kind": kind, "status": "extracted", "relpath": rel, "title": title,
                    "extracted_at": run_ts, "date": message.get("date"),
                    "time": message.get("time"), "sender": message.get("sender"),
                }
                safe_title = title.replace("]", "\\]")
                message["text"] = f"[文件: {safe_title}]({rel})" if safe_title else f"[文件]({rel})"
                message["media_rel"] = rel
                counters["files_extracted"] += 1
        except Exception as exc:
            media_state[key] = {"kind": kind, "status": "error", "attempted_at": now_epoch, "error_type": type(exc).__name__}
            counters["errors"].append(f"{kind}:{local_id}:{type(exc).__name__}")
    return counters


def cmd_accounts(payload: dict) -> dict:
    config = _config(payload)
    lib = _get_lib()
    db_dir = config.get("wechatDataDir") or lib["auto_detect_db_dir"]()
    if not db_dir:
        return _fail("db_dir_not_found", "未找到微信数据目录；请确认微信已安装并登录过")
    try:
        raw_accounts = lib["list_accounts"](db_dir)
    except Exception as exc:
        return _fail("accounts_failed", f"读取微信账号列表失败：{type(exc).__name__}")
    raw_accounts = sorted(raw_accounts, key=lambda a: a.get("last_activity") or 0, reverse=True)
    current = raw_accounts[0]["account"] if raw_accounts else ""
    accounts = []
    for item in raw_accounts:
        account = item["account"]
        wxid = item.get("wxid") or account
        masked = mask_username(wxid)
        accounts.append({
            "account": account,
            "label": ("最近活跃 · " if account == current else "") + "微信账号 " + masked,
            "active": account == current,
            "wxid_masked": masked,
            "last_activity": item.get("last_activity"),
        })
    return _ok(
        accounts=accounts,
        current_account=current,
        selected_account=config.get("account") or "",
        db_dir=db_dir,
    )


def cmd_catalog(payload: dict) -> dict:
    args = _args(payload)
    config = _config(payload)
    if "account" in args:
        config = dict(config)
        config["account"] = str(args.get("account") or "")
    wanted_type = str(args.get("type") or "all")
    if wanted_type not in ("all", "group", "friend"):
        return _fail("invalid_args", "type 只能是 all、group 或 friend")
    query = str(args.get("query") or "").strip().casefold()
    try:
        limit = int(args.get("limit") or 100)
        offset = int(args.get("offset") or 0)
    except (TypeError, ValueError):
        return _fail("invalid_args", "limit 和 offset 必须是整数")
    offset = max(0, offset)
    limit = max(1, min(limit, 300))
    try:
        db = _open_db(config)
        contacts = _list_contacts(db)
    except Exception as exc:
        return _fail("wechat_unavailable", f"无法读取微信联系人：{type(exc).__name__}", detail=str(exc)[:200])
    self_wxid = getattr(db, "wxid", "") or ""
    total_groups = 0
    total_friends = 0
    matches = []
    for contact in contacts:
        username = contact["username"]
        if contact["type"] == "group":
            total_groups += 1
            if wanted_type == "friend":
                continue
            item_type = "group"
        else:
            if username.startswith("gh_") or username in SYSTEM_USERS or username == self_wxid:
                continue
            total_friends += 1
            if wanted_type == "group":
                continue
            item_type = "friend"
        if query:
            haystack = " ".join((contact["display_name"], contact["nick_name"], contact["remark"], username)).casefold()
            if query not in haystack:
                continue
        matches.append({"username": username, "name": contact["display_name"], "type": item_type})
    matches.sort(key=lambda x: (x["name"].casefold(), x["username"]))
    total_matched = len(matches)
    items = matches[offset:offset + limit]
    try:
        info = db.get_self_info()
        self_name = str(info.get("nick_name") or "")
    except Exception:
        self_name = ""
    return _ok(
        account={
            "account": db.account,
            "wxid_masked": mask_username(getattr(db, "wxid", "") or ""),
            "label": self_name or ("微信账号 " + mask_username(getattr(db, "wxid", "") or "")),
        },
        items=items,
        total_matched=total_matched,
        returned=len(items),
        offset=offset,
        counts={"groups": total_groups, "friends": total_friends},
        query=query,
        type=wanted_type,
    )


def _search_snippet(row: sqlite3.Row, query: str) -> str:
    text = str(row["text"] or "")
    ocr = str(row["ocr_text"] or "")
    if ocr and str(row["type"] or "") == "图片":
        # Image text is just a markdown link placeholder; show the OCR text instead.
        haystack = "[图片OCR] " + ocr
    else:
        haystack = text + (("\n[图片OCR] " + ocr) if ocr else "")
    q = query.casefold()
    idx = haystack.casefold().find(q)
    if idx < 0 and " " in q:
        first = next((part for part in q.split() if part), "")
        if first:
            idx = haystack.casefold().find(first)
    if idx >= 0:
        start = max(0, idx - 24)
        end = min(len(haystack), idx + len(q) + 56)
        return ("…" if start > 0 else "") + haystack[start:end].replace("\n", " ").strip() + ("…" if end < len(haystack) else "")
    return _shorten_summary(haystack, 160)


def cmd_search(payload: dict) -> dict:
    args = _args(payload)
    config = _config(payload)
    output_dir: Path = config["outputDir"]
    query = str(args.get("query") or "").strip()
    if not query:
        return _fail("invalid_args", "query 不能为空")
    try:
        since_arg = parse_date(args.get("since"), "since")
        until_arg = parse_date(args.get("until"), "until")
    except ValueError as exc:
        return _fail("invalid_args", str(exc))
    since_str = date_to_str(since_arg) if since_arg else ""
    until_str = date_to_str(until_arg) if until_arg else ""
    raw_targets = args.get("targets")
    if isinstance(raw_targets, str):
        raw_targets = [raw_targets]
    if not isinstance(raw_targets, list):
        raw_targets = []
    target_filters = [str(t).strip().casefold() for t in raw_targets if str(t).strip()]
    sender_filter = str(args.get("sender") or "").strip().casefold()
    try:
        limit = int(args.get("limit") or 20)
        offset = int(args.get("offset") or 0)
    except (TypeError, ValueError):
        return _fail("invalid_args", "limit 和 offset 必须是整数")
    limit = max(1, min(limit, 100))
    offset = max(0, offset)
    try:
        conn = _open_index(output_dir)
    except Exception as exc:
        return _fail("index_unavailable", f"无法打开搜索索引：{type(exc).__name__}")
    rows: list[sqlite3.Row] = []
    try:
        terms = [part for part in query.split() if part]
        used_fts = False
        if terms and all(len(part) >= 3 for part in terms):
            match_expr = " AND ".join('"' + part.replace('"', '""') + '"' for part in terms)
            try:
                rows = conn.execute(
                    "SELECT m.* FROM messages_fts JOIN messages m ON m.id = messages_fts.rowid "
                    "WHERE messages_fts MATCH ? ORDER BY m.ts DESC, m.id DESC",
                    (match_expr,),
                ).fetchall()
                used_fts = True
            except sqlite3.Error:
                rows = []
                used_fts = False
        if not used_fts:
            like = f"%{query}%"
            rows = conn.execute(
                "SELECT m.* FROM messages m "
                "WHERE m.text LIKE ? OR m.ocr_text LIKE ? OR m.sender LIKE ? OR m.chat_name LIKE ? "
                "ORDER BY m.ts DESC, m.id DESC",
                (like, like, like, like),
            ).fetchall()
    finally:
        conn.close()
    filtered: list[sqlite3.Row] = []
    for row in rows:
        if since_str and str(row["date"] or "") < since_str:
            continue
        if until_str and str(row["date"] or "") > until_str:
            continue
        if sender_filter and sender_filter not in str(row["sender"] or "").casefold():
            continue
        if target_filters:
            ok = False
            chat_username = str(row["chat_username"] or "").casefold()
            chat_name = str(row["chat_name"] or "").casefold()
            for spec in target_filters:
                if spec == chat_username or spec == chat_name or spec in chat_name:
                    ok = True
                    break
            if not ok:
                continue
        filtered.append(row)
    total = len(filtered)
    page = filtered[offset:offset + limit]
    results = []
    for row in page:
        archive_file = str(output_dir / row["archive_file"]) if row["archive_file"] else ""
        media_file = str(output_dir / row["media_file"]) if row["media_file"] else ""
        results.append({
            "chat": row["chat_name"],
            "chat_type": row["chat_type"],
            "target_ref": mask_username(str(row["chat_username"] or "")),
            "date": row["date"],
            "time": row["time"],
            "sender": row["sender"],
            "own": bool(row["own"]),
            "type": row["type"],
            "snippet": _search_snippet(row, query),
            "has_ocr": bool(str(row["ocr_text"] or "").strip()),
            "archive_file": archive_file,
            "media_file": media_file,
            "key": row["key"],
        })
    return _ok(query=query, total=total, returned=len(results), offset=offset, results=results, used_fts=used_fts)


def cmd_summarize(payload: dict) -> dict:
    args = _args(payload)
    config = _config(payload)
    output_dir: Path = config["outputDir"]
    try:
        state = load_state(output_dir)
    except Exception as exc:
        return _fail("invalid_state", str(exc))
    raw_targets = args.get("targets")
    if not raw_targets:
        raw_targets = config.get("targets") or []
    if isinstance(raw_targets, str):
        raw_targets = [raw_targets]
    known = state.get("targets") or {}
    if not raw_targets:
        specs = list(known.keys())
    else:
        specs = []
        for spec in raw_targets:
            value = spec.get("username") if isinstance(spec, dict) else spec
            name = spec.get("name") if isinstance(spec, dict) else None
            matched = None
            for username, st in known.items():
                if not isinstance(st, dict):
                    continue
                if value and value == username:
                    matched = username
                    break
                if name and name == st.get("display_name"):
                    matched = username
                    break
                if value and value == st.get("display_name"):
                    matched = username
                    break
            if matched:
                specs.append(matched)
    if not specs:
        return _fail("no_targets", "没有找到已归档的目标，请先执行一次采集")
    try:
        since_arg = parse_date(args.get("since"), "since")
        until_arg = parse_date(args.get("until"), "until")
    except ValueError as exc:
        return _fail("invalid_args", str(exc))
    now = now_iso()
    results = []
    for username in specs:
        st = known.get(username)
        if not isinstance(st, dict):
            continue
        folder = st.get("folder") or sanitize_filename(st.get("display_name") or username)
        display = st.get("display_name") or username
        ctype = st.get("type") or ("group" if username.endswith("@chatroom") else "friend")
        start_day = since_arg
        end_day = until_arg or today_local()
        try:
            conn = _open_index(output_dir)
            try:
                if start_day is None:
                    row = conn.execute(
                        "SELECT MIN(date) AS first_date FROM messages WHERE chat_username=?",
                        (username,),
                    ).fetchone()
                    first_date = row["first_date"] if row else None
                    start_day = parse_date(first_date, "first_date") if first_date else None
            finally:
                conn.close()
        except Exception:
            start_day = None
        if start_day is None or start_day > end_day:
            results.append({"target": display, "type": ctype, "since": date_to_str(start_day) if start_day else "", "until": date_to_str(end_day), "daily": 0, "weekly": 0, "directory": str(output_dir / SUMMARY_DIRNAME / folder)})
            continue
        info = _generate_summaries(output_dir, username, display, ctype, folder, start_day, end_day, now)
        results.append({
            "target": display,
            "type": ctype,
            "since": date_to_str(start_day),
            "until": date_to_str(end_day),
            **info,
        })
    return _ok(results=results, output_dir=str(output_dir), summaries_root=str(output_dir / SUMMARY_DIRNAME))


def cmd_alerts(payload: dict) -> dict:
    args = _args(payload)
    config = _config(payload)
    output_dir: Path = config["outputDir"]
    try:
        limit = max(1, min(int(args.get("limit") or 20), 100))
        offset = max(0, int(args.get("offset") or 0))
    except (TypeError, ValueError):
        return _fail("invalid_args", "limit 和 offset 必须是整数")
    raw_unread = args.get("unread_only", False)
    unread_only = raw_unread in (True, 1, "1", "true", "True")
    raw_archived = args.get("archived_only", False)
    archived_only = raw_archived in (True, 1, "1", "true", "True")
    query = str(args.get("query") or "").strip()
    try:
        conn = _open_index(output_dir)
    except Exception as exc:
        return _fail("index_unavailable", f"无法打开提醒索引：{type(exc).__name__}")
    try:
        _auto_archive_alerts(conn, config)
        alerts_table = "alert_archive" if archived_only else "alerts"
        where = ["1=1"]
        params: list[Any] = []
        if unread_only:
            where.append("a.read=0")
        rule_filter = str(args.get("rule_id") or "").strip()
        if rule_filter:
            where.append("a.rule_id=?")
            params.append(rule_filter)
        if query:
            like = f"%{query}%"
            where.append("(a.snippet LIKE ? OR a.keyword LIKE ? OR a.sender LIKE ? OR a.chat_name LIKE ?)")
            params.extend([like, like, like, like])
        where_sql = " AND ".join(where)
        total = conn.execute(f"SELECT COUNT(*) FROM {alerts_table} a WHERE {where_sql}", params).fetchone()[0]
        rows = conn.execute(
            f"""
            SELECT a.*, m.archive_file, m.media_file, m.chat_type, m.type AS message_type
            FROM {alerts_table} a LEFT JOIN messages m ON m.key = a.message_key
            WHERE {where_sql}
            ORDER BY a.date DESC, a.time DESC, a.id DESC
            LIMIT ? OFFSET ?
            """,
            (*params, limit, offset),
        ).fetchall()
        unread = conn.execute(f"SELECT COUNT(*) FROM {alerts_table} WHERE read=0").fetchone()[0]
        rule_stats = []
        try:
            for stat in conn.execute(
                "SELECT rule_id, rule_name, rule_color, rule_level, COUNT(*) AS total, "
                "SUM(CASE WHEN read=0 THEN 1 ELSE 0 END) AS unread, MAX(date) AS last_date "
                f"FROM {alerts_table} GROUP BY rule_id, rule_name, rule_color, rule_level ORDER BY total DESC"
            ).fetchall():
                rule_stats.append({
                    "rule_id": stat["rule_id"], "name": stat["rule_name"], "color": stat["rule_color"],
                    "level": stat["rule_level"], "total": stat["total"], "unread": stat["unread"],
                    "last_date": stat["last_date"],
                })
        except sqlite3.Error:
            rule_stats = []
        results = []
        for row in rows:
            results.append({
                "id": row["id"],
                "message_key": row["message_key"],
                "rule_id": row["rule_id"] or "default",
                "rule_name": row["rule_name"] or "关键词提醒",
                "rule_color": row["rule_color"] or "blue",
                "rule_level": row["rule_level"] or "normal",
                "keyword": row["keyword"],
                "chat": row["chat_name"],
                "chat_type": row["chat_type"] or "",
                "date": row["date"],
                "time": row["time"],
                "sender": row["sender"],
                "snippet": row["snippet"],
                "read": bool(row["read"]),
                "archive_file": str(output_dir / row["archive_file"]) if row["archive_file"] else "",
                "media_file": str(output_dir / row["media_file"]) if row["media_file"] else "",
                "message_type": row["message_type"] or "",
                "archived": archived_only,
                "archived_at": row["archived_at"] if archived_only else "",
            })
    finally:
        conn.close()
    return _ok(
        total=total, unread=unread, results=results, limit=limit, offset=offset, archived_only=archived_only,
        enabled=any(rule.get("enabled", True) for rule in config.get("alertRules") or []),
        rules=config.get("alertRules") or [],
        rule_stats=rule_stats,
    )


def cmd_alerts_read(payload: dict) -> dict:
    args = _args(payload)
    config = _config(payload)
    output_dir: Path = config["outputDir"]
    raw_read = args.get("read", True)
    read_value = 0 if raw_read in (False, 0, "0", "false", "False") else 1
    raw_ids = args.get("ids")
    ids: list[int] = []
    if isinstance(raw_ids, list):
        for value in raw_ids[:500]:
            try:
                ids.append(int(value))
            except (TypeError, ValueError):
                continue
    try:
        conn = _open_index(output_dir)
    except Exception as exc:
        return _fail("index_unavailable", f"无法打开提醒索引：{type(exc).__name__}")
    try:
        if ids:
            placeholders = ",".join("?" for _ in ids)
            cur = conn.execute(
                f"UPDATE alerts SET read=? WHERE read<>? AND id IN ({placeholders})",
                (read_value, read_value, *ids),
            )
        else:
            cur = conn.execute("UPDATE alerts SET read=? WHERE read<>?", (read_value, read_value))
        conn.commit()
        updated = cur.rowcount
        unread = conn.execute("SELECT COUNT(*) FROM alerts WHERE read=0").fetchone()[0]
    finally:
        conn.close()
    return _ok(updated=updated, unread=unread)


def cmd_alerts_rescan(payload: dict) -> dict:
    config = _config(payload)
    output_dir: Path = config["outputDir"]
    try:
        info = _rescan_alerts(output_dir, config)
    except Exception as exc:
        return _fail("alerts_rescan_failed", f"{type(exc).__name__}: {str(exc)[:200]}")
    return _ok(**info)


def _parse_int_ids(value: Any, cap: int = 5000) -> list[int]:
    if not isinstance(value, list):
        return []
    out: list[int] = []
    for item in value[:cap]:
        try:
            out.append(int(item))
        except (TypeError, ValueError):
            continue
    return out


def _alert_rows_for_action(conn: sqlite3.Connection, table: str, args: dict, allow_all: bool = True) -> list[sqlite3.Row]:
    ids = _parse_int_ids(args.get("ids"))
    if ids:
        placeholders = ",".join("?" for _ in ids)
        return conn.execute(f"SELECT * FROM {table} WHERE id IN ({placeholders})", ids).fetchall()
    mode = str(args.get("mode") or "").strip().lower()
    if mode == "read":
        return conn.execute(f"SELECT * FROM {table} WHERE read=1").fetchall()
    if allow_all and mode == "all":
        return conn.execute(f"SELECT * FROM {table}").fetchall()
    return []


def cmd_alerts_archive(payload: dict) -> dict:
    args = _args(payload)
    config = _config(payload)
    output_dir: Path = config["outputDir"]
    try:
        conn = _open_index(output_dir)
    except Exception as exc:
        return _fail("index_unavailable", f"无法打开提醒索引：{type(exc).__name__}")
    try:
        rows = _alert_rows_for_action(conn, "alerts", args)
        archived_at = now_iso()
        for row in rows:
            _archive_alert_row(conn, row, archived_at)
            conn.execute("DELETE FROM alerts WHERE id=?", (row["id"],))
        conn.commit()
    finally:
        conn.close()
    return _ok(archived=len(rows))


def cmd_alerts_restore(payload: dict) -> dict:
    args = _args(payload)
    config = _config(payload)
    output_dir: Path = config["outputDir"]
    ids = _parse_int_ids(args.get("ids"))
    if not ids:
        return _fail("invalid_args", "请选择要恢复的归档提醒")
    try:
        conn = _open_index(output_dir)
    except Exception as exc:
        return _fail("index_unavailable", f"无法打开提醒索引：{type(exc).__name__}")
    try:
        placeholders = ",".join("?" for _ in ids)
        rows = conn.execute(f"SELECT * FROM alert_archive WHERE id IN ({placeholders})", ids).fetchall()
        restored_at = now_iso()
        for row in rows:
            conn.execute(
                """
                INSERT INTO alerts(message_key, rule_id, rule_name, rule_color, rule_level,
                  chat_username, chat_name, date, time, sender, keyword, snippet, created_at, read)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                ON CONFLICT(message_key, rule_id) DO UPDATE SET
                  rule_name=excluded.rule_name, rule_color=excluded.rule_color,
                  rule_level=excluded.rule_level, chat_username=excluded.chat_username,
                  chat_name=excluded.chat_name, date=excluded.date, time=excluded.time,
                  sender=excluded.sender, keyword=excluded.keyword, snippet=excluded.snippet,
                  created_at=excluded.created_at, read=excluded.read
                """,
                tuple(row[column] for column in ALERT_ARCHIVE_COLUMNS[:-2]) + (row["read"],),
            )
            conn.execute(
                "UPDATE alerts SET restored_at=? WHERE message_key=? AND rule_id=?",
                (restored_at, row["message_key"], row["rule_id"]),
            )
            conn.execute("DELETE FROM alert_archive WHERE id=?", (row["id"],))
            conn.execute("DELETE FROM alert_suppressed WHERE message_key=? AND rule_id=?", (row["message_key"], row["rule_id"]))
        conn.commit()
    finally:
        conn.close()
    return _ok(restored=len(rows))


def cmd_alerts_delete(payload: dict) -> dict:
    args = _args(payload)
    config = _config(payload)
    output_dir: Path = config["outputDir"]
    try:
        conn = _open_index(output_dir)
    except Exception as exc:
        return _fail("index_unavailable", f"无法打开提醒索引：{type(exc).__name__}")
    try:
        rows = _alert_rows_for_action(conn, "alerts", args)
        created_at = now_iso()
        for row in rows:
            conn.execute(
                "INSERT OR REPLACE INTO alert_suppressed(message_key, rule_id, created_at) VALUES (?,?,?)",
                (row["message_key"], row["rule_id"], created_at),
            )
            conn.execute("DELETE FROM alerts WHERE id=?", (row["id"],))
        conn.commit()
    finally:
        conn.close()
    return _ok(deleted=len(rows))


def cmd_alerts_archive_delete(payload: dict) -> dict:
    args = _args(payload)
    config = _config(payload)
    output_dir: Path = config["outputDir"]
    try:
        conn = _open_index(output_dir)
    except Exception as exc:
        return _fail("index_unavailable", f"无法打开提醒索引：{type(exc).__name__}")
    try:
        rows = _alert_rows_for_action(conn, "alert_archive", args, allow_all=True)
        created_at = now_iso()
        for row in rows:
            conn.execute(
                "INSERT OR REPLACE INTO alert_suppressed(message_key, rule_id, created_at) VALUES (?,?,?)",
                (row["message_key"], row["rule_id"], created_at),
            )
            conn.execute("DELETE FROM alert_archive WHERE id=?", (row["id"],))
        conn.commit()
    finally:
        conn.close()
    return _ok(deleted=len(rows))


_TASK_PRIORITIES = ("high", "normal", "low")


def _normalize_priority(value: Any) -> str:
    text = str(value or "normal").strip().lower()
    return text if text in _TASK_PRIORITIES else "normal"


def _task_date_text(value: Any) -> str:
    text = str(value or "").strip()
    if not text:
        return ""
    parsed = dt.datetime.strptime(text, "%Y-%m-%d").date()
    return date_to_str(parsed)


def _custom_task_id(key: str) -> int | None:
    if not key.startswith("custom:"):
        return None
    try:
        value = int(key.split(":", 1)[1])
    except (TypeError, ValueError):
        return None
    return value if value > 0 else None


def _task_time_text(value: Any) -> str:
    text = str(value or "").strip()
    if not text:
        return ""
    parsed = dt.datetime.strptime(text, "%H:%M")
    return parsed.strftime("%H:%M")


def _task_remind_after_text(value: Any) -> str:
    text = str(value or "").strip().replace(" ", "T")
    if not text:
        return ""
    parsed = dt.datetime.strptime(text, "%Y-%m-%dT%H:%M")
    return parsed.strftime("%Y-%m-%dT%H:%M")


def _task_is_overdue(deadline_date: str, done: bool, today: dt.date) -> bool:
    if done or not deadline_date:
        return False
    try:
        return dt.datetime.strptime(deadline_date, "%Y-%m-%d").date() < today
    except ValueError:
        return False


def _task_is_due_soon(deadline_date: str, done: bool, overdue: bool, today: dt.date) -> bool:
    if done or overdue or not deadline_date:
        return False
    try:
        delta = (dt.datetime.strptime(deadline_date, "%Y-%m-%d").date() - today).days
    except ValueError:
        return False
    return 0 <= delta <= 2


def cmd_task_set(payload: dict) -> dict:
    args = _args(payload)
    config = _config(payload)
    output_dir: Path = config["outputDir"]
    key = str(args.get("key") or "").strip()
    if not key or len(key) > 500:
        return _fail("invalid_args", "无效的任务标识")
    done = bool(args.get("done"))
    try:
        conn = _open_index(output_dir)
    except Exception as exc:
        return _fail("index_unavailable", f"无法打开索引：{type(exc).__name__}")
    try:
        custom_id = _custom_task_id(key)
        if custom_id is not None:
            cur = conn.execute(
                "UPDATE custom_tasks SET done=?, updated_at=?, done_at=? WHERE id=?",
                (1 if done else 0, now_iso(), now_iso() if done else None, custom_id),
            )
            if cur.rowcount == 0:
                return _fail("task_not_found", "待办不存在")
        else:
            exists = conn.execute("SELECT 1 FROM messages WHERE key=?", (key,)).fetchone()
            if exists is None:
                return _fail("task_not_found", "任务对应的消息不存在")
            conn.execute(
                "INSERT INTO task_state(message_key, done, updated_at) VALUES (?,?,?) "
                "ON CONFLICT(message_key) DO UPDATE SET done=excluded.done, updated_at=excluded.updated_at",
                (key, 1 if done else 0, now_iso()),
            )
        conn.commit()
    finally:
        conn.close()
    return _ok(key=key, done=done)


def cmd_task_create(payload: dict) -> dict:
    args = _args(payload)
    config = _config(payload)
    output_dir: Path = config["outputDir"]
    title = str(args.get("title") or "").strip()
    if not title:
        return _fail("invalid_args", "待办标题不能为空")
    if len(title) > 500:
        return _fail("invalid_args", "待办标题最多 500 个字符")
    try:
        deadline_date = _task_date_text(args.get("deadline_date"))
        deadline_time = _task_time_text(args.get("deadline_time"))
        remind_after = _task_remind_after_text(args.get("remind_after"))
    except ValueError:
        return _fail("invalid_args", "日期、时间或稍后提醒格式不正确")
    owner = str(args.get("owner") or "").strip()[:200]
    priority = _normalize_priority(args.get("priority"))
    note = str(args.get("note") or "").strip()[:2000]
    pinned = 1 if args.get("pinned") is True else 0
    mute_reminders = 1 if args.get("mute_reminders") is True else 0
    try:
        conn = _open_index(output_dir)
    except Exception as exc:
        return _fail("index_unavailable", f"无法打开索引：{type(exc).__name__}")
    now = now_iso()
    try:
        cur = conn.execute(
            "INSERT INTO custom_tasks(title, owner, deadline_date, deadline_time, priority, note, done, pinned, remind_after, mute_reminders, created_at, updated_at) "
            "VALUES (?,?,?,?,?,?,0,?,?,?,?,?)",
            (title, owner, deadline_date, deadline_time, priority, note, pinned, remind_after, mute_reminders, now, now),
        )
        custom_id = cur.lastrowid
        conn.commit()
    finally:
        conn.close()
    return _ok(key=f"custom:{custom_id}", id=custom_id)


def cmd_task_update(payload: dict) -> dict:
    args = _args(payload)
    config = _config(payload)
    output_dir: Path = config["outputDir"]
    key = str(args.get("key") or "").strip()
    if not key or len(key) > 500:
        return _fail("invalid_args", "无效的任务标识")
    try:
        conn = _open_index(output_dir)
    except Exception as exc:
        return _fail("index_unavailable", f"无法打开索引：{type(exc).__name__}")
    now = now_iso()
    try:
        custom_id = _custom_task_id(key)
        if custom_id is not None:
            row = conn.execute("SELECT * FROM custom_tasks WHERE id=?", (custom_id,)).fetchone()
            if row is None:
                return _fail("task_not_found", "手动待办不存在")
            title = str(args["title"]).strip() if "title" in args else str(row["title"] or "")
            if not title:
                return _fail("invalid_args", "待办标题不能为空")
            try:
                deadline_date = _task_date_text(args["deadline_date"]) if "deadline_date" in args else str(row["deadline_date"] or "")
                deadline_time = _task_time_text(args["deadline_time"]) if "deadline_time" in args else str(row["deadline_time"] or "")
                remind_after = _task_remind_after_text(args["remind_after"]) if "remind_after" in args else str(row["remind_after"] or "")
            except ValueError:
                return _fail("invalid_args", "日期、时间或稍后提醒格式不正确")
            owner = str(args["owner"]).strip()[:200] if "owner" in args else str(row["owner"] or "")
            priority = _normalize_priority(args["priority"]) if "priority" in args else _normalize_priority(row["priority"])
            note = str(args["note"]).strip()[:2000] if "note" in args else str(row["note"] or "")
            done = bool(args["done"]) if "done" in args else bool(row["done"])
            pinned = 1 if (bool(args["pinned"]) if "pinned" in args else bool(row["pinned"])) else 0
            mute_reminders = 1 if (bool(args["mute_reminders"]) if "mute_reminders" in args else bool(row["mute_reminders"])) else 0
            done_at = row["done_at"]
            if done and not row["done"]:
                done_at = now
            if not done:
                done_at = None
            conn.execute(
                "UPDATE custom_tasks SET title=?, owner=?, deadline_date=?, deadline_time=?, priority=?, note=?, done=?, done_at=?, pinned=?, remind_after=?, mute_reminders=?, updated_at=? WHERE id=?",
                (title[:500], owner, deadline_date, deadline_time, priority, note, 1 if done else 0, done_at, pinned, remind_after, mute_reminders, now, custom_id),
            )
            conn.commit()
            return _ok(key=key, updated=True)

        message = conn.execute("SELECT 1 FROM messages WHERE key=?", (key,)).fetchone()
        if message is None:
            return _fail("task_not_found", "任务对应的消息不存在")
        existing = conn.execute("SELECT * FROM task_overrides WHERE message_key=?", (key,)).fetchone()
        title = str(args["title"]).strip()[:500] if "title" in args else (str(existing["title"] or "") if existing else "")
        owner = str(args["owner"]).strip()[:200] if "owner" in args else (str(existing["owner"] or "") if existing else "")
        try:
            deadline_date = _task_date_text(args["deadline_date"]) if "deadline_date" in args else (str(existing["deadline_date"] or "") if existing else "")
            deadline_time = _task_time_text(args["deadline_time"]) if "deadline_time" in args else (str(existing["deadline_time"] or "") if existing else "")
            remind_after = _task_remind_after_text(args["remind_after"]) if "remind_after" in args else (str(existing["remind_after"] or "") if existing else "")
        except ValueError:
            return _fail("invalid_args", "日期、时间或稍后提醒格式不正确")
        priority = _normalize_priority(args["priority"]) if "priority" in args else (str(existing["priority"] or "") if existing else "")
        if priority:
            priority = _normalize_priority(priority)
        note = str(args["note"]).strip()[:2000] if "note" in args else (str(existing["note"] or "") if existing else "")
        hidden = bool(args["hidden"]) if "hidden" in args else (bool(existing["hidden"]) if existing else False)
        pinned = bool(args["pinned"]) if "pinned" in args else (bool(existing["pinned"]) if existing else False)
        mute_reminders = bool(args["mute_reminders"]) if "mute_reminders" in args else (bool(existing["mute_reminders"]) if existing else False)
        conn.execute(
            """
            INSERT INTO task_overrides(message_key, hidden, title, owner, deadline_date, deadline_time, priority, note, pinned, remind_after, mute_reminders, updated_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(message_key) DO UPDATE SET
              hidden=excluded.hidden, title=excluded.title, owner=excluded.owner,
              deadline_date=excluded.deadline_date, deadline_time=excluded.deadline_time, priority=excluded.priority,
              note=excluded.note, pinned=excluded.pinned, remind_after=excluded.remind_after,
              mute_reminders=excluded.mute_reminders, updated_at=excluded.updated_at
            """,
            (key, 1 if hidden else 0, title, owner, deadline_date, deadline_time, priority, note,
             1 if pinned else 0, remind_after, 1 if mute_reminders else 0, now),
        )
        if "done" in args:
            done = bool(args["done"])
            conn.execute(
                "INSERT INTO task_state(message_key, done, updated_at) VALUES (?,?,?) "
                "ON CONFLICT(message_key) DO UPDATE SET done=excluded.done, updated_at=excluded.updated_at",
                (key, 1 if done else 0, now),
            )
        conn.commit()
        return _ok(key=key, updated=True)
    finally:
        conn.close()


def cmd_task_delete(payload: dict) -> dict:
    args = _args(payload)
    config = _config(payload)
    output_dir: Path = config["outputDir"]
    key = str(args.get("key") or "").strip()
    custom_id = _custom_task_id(key)
    if custom_id is None:
        return _fail("invalid_args", "规则待办不能删除，请使用隐藏")
    conn = _open_index(output_dir)
    try:
        cur = conn.execute("DELETE FROM custom_tasks WHERE id=?", (custom_id,))
        conn.commit()
        if cur.rowcount == 0:
            return _fail("task_not_found", "手动待办不存在")
    finally:
        conn.close()
    return _ok(key=key, deleted=True)


def cmd_task_archive(payload: dict) -> dict:
    args = _args(payload)
    config = _config(payload)
    output_dir: Path = config["outputDir"]
    days = _bounded_int(args.get("days", 30), 30, 0, 3650)
    mode = str(args.get("mode") or "").strip().lower()
    keys = {str(item) for item in args.get("keys", []) if str(item).strip()} if isinstance(args.get("keys"), list) else set()
    if not keys and mode != "done":
        return _fail("invalid_args", "请选择要归档的待办，或使用归档已完成")
    board = cmd_dashboard({
        "config": payload.get("config", {}),
        "args": {"days": days, "todo_limit": 100000},
    })
    if board.get("ok") is False:
        return board
    items = list(board.get("todos") or [])
    if keys:
        targets = [item for item in items if str(item.get("key") or "") in keys]
    else:
        targets = [item for item in items if item.get("done") and not item.get("hidden")]
    conn = _open_index(output_dir)
    try:
        archived_at = now_iso()
        for item in targets:
            _archive_todo_item(conn, item, archived_at)
        conn.commit()
    finally:
        conn.close()
    return _ok(archived=len(targets), keys=[item.get("key") for item in targets])


def cmd_task_archive_list(payload: dict) -> dict:
    args = _args(payload)
    config = _config(payload)
    output_dir: Path = config["outputDir"]
    query = str(args.get("query") or "").strip()
    limit = _bounded_int(args.get("limit", 1000), 1000, 1, 5000)
    offset = _bounded_int(args.get("offset", 0), 0, 0, 100000000)
    conn = _open_index(output_dir)
    try:
        where = ["1=1"]
        params: list[Any] = []
        if query:
            like = f"%{query}%"
            where.append("(title LIKE ? OR owner LIKE ? OR chat_name LIKE ? OR sender LIKE ? OR date LIKE ?)")
            params.extend([like, like, like, like, like])
        where_sql = " AND ".join(where)
        total = conn.execute(f"SELECT COUNT(*) FROM todo_archive WHERE {where_sql}", params).fetchone()[0]
        rows = conn.execute(
            f"SELECT * FROM todo_archive WHERE {where_sql} ORDER BY archived_at DESC, id DESC LIMIT ? OFFSET ?",
            (*params, limit, offset),
        ).fetchall()
        results: list[dict] = []
        for row in rows:
            try:
                item = json.loads(row["snapshot_json"] or "{}")
            except (TypeError, ValueError, json.JSONDecodeError):
                item = {}
            if not isinstance(item, dict):
                item = {}
            item.update({
                "archive_id": row["id"], "key": row["key"], "source": row["source"],
                "title": row["title"], "owner": row["owner"], "chat": row["chat_name"],
                "sender": row["sender"], "date": row["date"], "time": row["time"],
                "done": bool(row["done"]), "priority": row["priority"],
                "deadline_date": row["deadline_date"], "archived_at": row["archived_at"],
            })
            results.append(item)
    finally:
        conn.close()
    return _ok(total=total, results=results, limit=limit, offset=offset)


def cmd_task_restore(payload: dict) -> dict:
    args = _args(payload)
    config = _config(payload)
    output_dir: Path = config["outputDir"]
    ids = _parse_int_ids(args.get("ids"))
    if not ids:
        return _fail("invalid_args", "请选择要恢复的归档待办")
    conn = _open_index(output_dir)
    try:
        placeholders = ",".join("?" for _ in ids)
        rows = conn.execute(f"SELECT * FROM todo_archive WHERE id IN ({placeholders})", ids).fetchall()
        restored = 0
        for row in rows:
            if row["source"] == "manual":
                try:
                    item = json.loads(row["snapshot_json"] or "{}")
                except (TypeError, ValueError, json.JSONDecodeError):
                    item = {}
                if not isinstance(item, dict):
                    item = {}
                now = now_iso()
                conn.execute(
                    """
                    INSERT INTO custom_tasks(title, owner, deadline_date, priority, note, done,
                      created_at, updated_at, done_at, deadline_time, pinned, remind_after, mute_reminders)
                    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
                    """,
                    (
                        str(item.get("title") or row["title"] or "已恢复待办"),
                        str(item.get("owner") or ""), str(item.get("deadline_date") or ""),
                        _normalize_priority(item.get("priority")), str(item.get("note") or ""),
                        1 if item.get("done") else 0, str(item.get("date") or now), now, "",
                        str(item.get("deadline_time") or ""), 1 if item.get("pinned") else 0,
                        str(item.get("remind_after") or ""), 1 if item.get("mute_reminders") else 0,
                    ),
                )
            conn.execute("DELETE FROM todo_archive WHERE id=?", (row["id"],))
            conn.execute("DELETE FROM todo_suppressed WHERE key=?", (row["key"],))
            restored += 1
        conn.commit()
    finally:
        conn.close()
    return _ok(restored=restored)


def cmd_task_archive_delete(payload: dict) -> dict:
    args = _args(payload)
    config = _config(payload)
    output_dir: Path = config["outputDir"]
    ids = _parse_int_ids(args.get("ids"))
    mode = str(args.get("mode") or "").strip().lower()
    if not ids and mode != "all":
        return _fail("invalid_args", "请选择要清理的归档待办")
    conn = _open_index(output_dir)
    try:
        if ids:
            placeholders = ",".join("?" for _ in ids)
            rows = conn.execute(f"SELECT * FROM todo_archive WHERE id IN ({placeholders})", ids).fetchall()
        else:
            rows = conn.execute("SELECT * FROM todo_archive").fetchall()
        created_at = now_iso()
        for row in rows:
            if row["source"] == "rule":
                conn.execute(
                    "INSERT OR REPLACE INTO todo_suppressed(key, created_at) VALUES (?,?)",
                    (row["key"], created_at),
                )
            conn.execute("DELETE FROM todo_archive WHERE id=?", (row["id"],))
        conn.commit()
    finally:
        conn.close()
    return _ok(deleted=len(rows))


def cmd_dashboard(payload: dict) -> dict:
    from collections import Counter

    args = _args(payload)
    config = _config(payload)
    output_dir: Path = config["outputDir"]
    try:
        days = int(args.get("days") or 30)
    except (TypeError, ValueError):
        return _fail("invalid_args", "days 必须是整数")
    days = max(0, min(days, 3650))
    todo_limit = _bounded_int(args.get("todo_limit", 300), 300, 1, 100000)
    todo_offset = _bounded_int(args.get("todo_offset", 0), 0, 0, 10000000)
    target_filter = str(args.get("target") or "").strip().casefold()
    today = today_local()
    since_day = today - dt.timedelta(days=days - 1) if days > 0 else None
    try:
        conn = _open_index(output_dir)
    except Exception as exc:
        return _fail("index_unavailable", f"无法打开索引：{type(exc).__name__}")
    try:
        _auto_archive_alerts(conn, config)
        sql = "SELECT * FROM messages WHERE date<=?"
        params: list[Any] = [date_to_str(today)]
        if since_day is not None:
            sql += " AND date>=?"
            params.append(date_to_str(since_day))
        sql += " ORDER BY ts ASC, id ASC"
        all_rows = conn.execute(sql, params).fetchall()
        task_state = {
            row["message_key"]: bool(row["done"])
            for row in conn.execute("SELECT message_key, done FROM task_state").fetchall()
        }
        task_overrides = {
            row["message_key"]: row
            for row in conn.execute("SELECT * FROM task_overrides").fetchall()
        }
        custom_task_rows = conn.execute(
            "SELECT * FROM custom_tasks ORDER BY done ASC, updated_at DESC, id DESC"
        ).fetchall()
        archived_rule_keys = {
            str(row["key"])
            for row in conn.execute(
                "SELECT key FROM todo_archive WHERE source='rule' UNION SELECT key FROM todo_suppressed"
            ).fetchall()
        }
        alert_where = ["read=0", "date<=?"]
        alert_params: list[Any] = [date_to_str(today)]
        if since_day is not None:
            alert_where.append("date>=?")
            alert_params.append(date_to_str(since_day))
        if target_filter:
            alert_where.append("(lower(chat_name) LIKE ? OR lower(chat_username) LIKE ?)")
            alert_params.extend([f"%{target_filter}%", f"%{target_filter}%"])
        alerts_unread = conn.execute(
            f"SELECT COUNT(*) FROM alerts WHERE {' AND '.join(alert_where)}", alert_params
        ).fetchone()[0]
    finally:
        conn.close()

    rows = []
    for row in all_rows:
        if target_filter and target_filter not in str(row["chat_name"] or "").casefold() and target_filter not in str(row["chat_username"] or "").casefold():
            continue
        rows.append(row)
    target_stats: dict[str, dict] = {}
    monthly_stats: dict[str, dict] = {}
    senders_overall: set[str] = set()
    todos: list[dict] = []
    risk_count = 0
    risk_set = set(SUMMARY_RISK_WORDS)
    todo_rules_enabled = config.get("todoRulesEnabled", True) is not False
    todo_action_words = _keyword_list(config.get("todoActionWords"), list(TODO_ACTION_WORDS))
    todo_exclude_words = _keyword_list(config.get("todoExcludeWords"), [])
    todo_exclude_senders = _keyword_list(config.get("todoExcludeSenders"), [])
    todo_exclude_targets = _keyword_list(config.get("todoExcludeTargets"), [])
    for row in rows:
        sender = str(row["sender"] or "")
        date_str = str(row["date"] or "")
        time_str = str(row["time"] or "")
        chat_username = str(row["chat_username"] or "")
        chat_name = str(row["chat_name"] or "")
        chat_type = str(row["chat_type"] or "")
        try:
            msg_date = dt.datetime.strptime(date_str, "%Y-%m-%d").date()
        except ValueError:
            continue
        stats = target_stats.setdefault(chat_username, {
            "target": chat_name, "type": chat_type, "message_count": 0, "senders": set(),
            "todo_total": 0, "todo_done": 0, "todo_open": 0, "risk_count": 0, "last_date": "",
        })
        stats["message_count"] += 1
        stats["last_date"] = max(stats["last_date"], date_str)
        if sender:
            stats["senders"].add(sender)
        month_key = date_str[:7]
        month = monthly_stats.setdefault(month_key, {
            "month": month_key, "message_count": 0, "senders": set(), "todo_total": 0, "risk_count": 0,
        })
        month["message_count"] += 1
        if sender:
            month["senders"].add(sender)
        body = _row_work_body(row)
        if not body:
            continue
        actions: list[str] = []
        if (
            todo_rules_enabled
            and not _sender_is_excluded(sender, row["sender_username"], todo_exclude_senders)
            and not (
                todo_exclude_targets
                and _rule_targets_chat({"targets": todo_exclude_targets}, chat_username, chat_name)
            )
            and not any(_keyword_occurs(body, word) for word in todo_exclude_words)
        ):
            actions = [word for word in todo_action_words if _keyword_occurs(body, word)]
        risks = [word for word in SUMMARY_RISK_WORDS if word in body]
        deadline_labels, deadline_date = _task_deadline(body, msg_date)
        # Only explicit request/action cues make a rule-based todo. A bare
        # @ mention, a date expression, generic nouns or an acknowledgement
        # are not enough; users can still add a manual todo when needed.
        is_todo = bool(actions)
        if risks:
            risk_count += 1
            stats["risk_count"] += 1
            month["risk_count"] += 1
        if not is_todo:
            continue
        key = str(row["key"])
        if key in archived_rule_keys:
            continue
        override = task_overrides.get(key)
        done = bool(task_state.get(key, False))
        snippet = _shorten_summary(body, 200)
        hidden = bool(override["hidden"]) if override else False
        title = str(override["title"] or "").strip() if override and override["title"] else snippet
        owner = str(override["owner"] or "").strip() if override and override["owner"] else sender
        default_priority = "high" if risks else "normal"
        priority = _normalize_priority(override["priority"]) if override and override["priority"] else default_priority
        note = str(override["note"] or "") if override else ""
        deadline_time = str(override["deadline_time"] or "") if override else ""
        pinned = bool(override["pinned"]) if override else False
        remind_after = str(override["remind_after"] or "") if override else ""
        mute_reminders = bool(override["mute_reminders"]) if override else False
        if override and str(override["deadline_date"] or "").strip():
            deadline_date = str(override["deadline_date"]).strip()
            deadline_label = "手动截止"
        else:
            deadline_label = "、".join(deadline_labels)
        overdue = _task_is_overdue(deadline_date, done, today)
        due_soon = _task_is_due_soon(deadline_date, done, overdue, today)
        if not hidden:
            stats["todo_total"] += 1
            month["todo_total"] += 1
            if done:
                stats["todo_done"] += 1
            else:
                stats["todo_open"] += 1
        todos.append({
            "key": key, "chat": chat_name, "chat_type": chat_type, "date": date_str, "time": time_str,
            "sender": sender, "snippet": snippet, "title": title, "owner": owner, "priority": priority,
            "note": note, "hidden": hidden, "source": "rule", "actions": actions[:5], "risk": bool(risks),
            "deadline_label": deadline_label, "deadline_date": deadline_date,
            "deadline_time": deadline_time, "pinned": pinned, "remind_after": remind_after,
            "mute_reminders": mute_reminders,
            "overdue": overdue, "due_soon": due_soon, "done": done,
            "archive_file": str(output_dir / row["archive_file"]) if row["archive_file"] else "",
            "media_file": str(output_dir / row["media_file"]) if row["media_file"] else "",
        })
    for crow in custom_task_rows:
        ctitle = str(crow["title"] or "").strip()
        if not ctitle:
            continue
        cdate = str(crow["created_at"] or "")[:10]
        cdeadline = str(crow["deadline_date"] or "")
        cdeadline_time = str(crow["deadline_time"] or "")
        cdone = bool(crow["done"])
        coverdue = _task_is_overdue(cdeadline, cdone, today)
        todos.append({
            "key": f"custom:{crow['id']}", "chat": "手动待办", "chat_type": "manual", "date": cdate, "time": "",
            "sender": "", "snippet": ctitle, "title": ctitle, "owner": str(crow["owner"] or ""),
            "priority": _normalize_priority(crow["priority"]), "note": str(crow["note"] or ""),
            "hidden": False, "source": "manual", "actions": [], "risk": False,
            "deadline_label": cdeadline, "deadline_date": cdeadline, "overdue": coverdue,
            "due_soon": _task_is_due_soon(cdeadline, cdone, coverdue, today), "done": cdone,
            "deadline_time": cdeadline_time, "pinned": bool(crow["pinned"]),
            "remind_after": str(crow["remind_after"] or ""), "mute_reminders": bool(crow["mute_reminders"]),
            "archive_file": "", "media_file": "",
        })
    for stats in target_stats.values():
        stats["active_senders"] = len(stats.pop("senders"))
    for month in monthly_stats.values():
        month["active_senders"] = len(month.pop("senders"))
    visible_todos = [item for item in todos if not item.get("hidden")]
    todos_total = len(visible_todos)
    status_order = lambda item: 3 if item.get("hidden") else (0 if item["overdue"] and not item["done"] else (1 if not item["done"] else 2))
    todos.sort(key=lambda item: (item["date"] or "", item["time"] or ""), reverse=True)
    todos.sort(key=lambda item: (0 if item.get("pinned") and not item.get("hidden") else 1, status_order(item)))
    todo_open = sum(1 for item in visible_todos if not item["done"])
    todo_done = sum(1 for item in visible_todos if item["done"])
    rule_todo_total = sum(1 for item in visible_todos if item.get("source") == "rule")
    rule_todo_open = sum(1 for item in visible_todos if item.get("source") == "rule" and not item.get("done"))
    manual_todo_total = sum(1 for item in visible_todos if item.get("source") == "manual")
    overdue_count = sum(1 for item in visible_todos if item["overdue"])
    due_soon_count = sum(1 for item in visible_todos if item.get("due_soon"))
    owner_stats: dict[str, dict] = {}
    for item in visible_todos:
        if item.get("done"):
            continue
        owner_name = str(item.get("owner") or "未指定")
        owner_row = owner_stats.setdefault(owner_name, {"owner": owner_name, "open": 0, "overdue": 0, "due_soon": 0})
        owner_row["open"] += 1
        if item.get("overdue"):
            owner_row["overdue"] += 1
        if item.get("due_soon"):
            owner_row["due_soon"] += 1
    owners = sorted(owner_stats.values(), key=lambda item: (-item["overdue"], -item["due_soon"], -item["open"], item["owner"]))
    overall_senders = set()
    for stats_row in rows:
        if stats_row["sender"]:
            overall_senders.add(str(stats_row["sender"]))
    target_list = sorted(target_stats.values(), key=lambda item: (-int(item["message_count"]), item["target"]))
    month_list = [monthly_stats[key] for key in sorted(monthly_stats.keys())]
    summary = {
        "total_messages": len(rows), "active_targets": len(target_list), "active_senders": len(overall_senders),
        "todo_total": todos_total, "todo_open": todo_open, "todo_done": todo_done, "overdue": overdue_count,
        "rule_todo_total": rule_todo_total, "rule_todo_open": rule_todo_open,
        "manual_todo_total": manual_todo_total,
        "due_soon": due_soon_count,
        "risk_count": risk_count, "alerts_unread": alerts_unread,
    }
    range_info = {
        "days": days, "since": date_to_str(since_day) if since_day else "", "until": date_to_str(today),
        "label": f"最近 {days} 天" if days > 0 else "全部归档",
    }
    todos_all_total = len(todos)
    todos_page = todos[todo_offset:todo_offset + todo_limit]
    return _ok(
        summary=summary,
        targets=[{k: v for k, v in item.items() if k != "folder"} for item in target_list],
        monthly=month_list,
        todos=todos_page,
        todos_total=todos_total,
        todos_all_total=todos_all_total,
        todos_offset=todo_offset,
        todos_limit=todo_limit,
        owners=owners[:20],
        range=range_info,
        generated_at=now_iso(),
    )


def cmd_due_reminders(payload: dict) -> dict:
    args = _args(payload)
    config = _config(payload)
    output_dir: Path = config["outputDir"]
    now_text = str(args.get("now") or "").strip().replace(" ", "T")
    if now_text:
        try:
            now = dt.datetime.strptime(now_text[:16], "%Y-%m-%dT%H:%M")
        except ValueError:
            return _fail("invalid_args", "now 必须是 YYYY-MM-DDTHH:MM")
    else:
        now = dt.datetime.now(TZ).replace(tzinfo=None)
    board = cmd_dashboard({"config": payload.get("config", {}), "args": {"days": 0, "todo_limit": 100000}})
    if board.get("ok") is False:
        return board
    conn = _open_index(output_dir)
    try:
        logged = {
            (row["message_key"], row["kind"], row["deadline_date"], row["deadline_time"])
            for row in conn.execute("SELECT message_key, kind, deadline_date, deadline_time FROM reminder_log").fetchall()
        }
    finally:
        conn.close()
    reminders: list[dict] = []
    for item in board.get("todos", []):
        if item.get("done") or item.get("hidden") or item.get("mute_reminders"):
            continue
        dd = str(item.get("deadline_date") or "").strip()
        if not dd:
            continue
        try:
            deadline_day = dt.datetime.strptime(dd, "%Y-%m-%d").date()
        except ValueError:
            continue
        deadline_time = str(item.get("deadline_time") or "").strip()
        try:
            time_value = dt.datetime.strptime(deadline_time or "18:00", "%H:%M").time()
        except ValueError:
            continue
        deadline_dt = dt.datetime.combine(deadline_day, time_value)
        if now >= deadline_dt:
            continue
        remind_after = str(item.get("remind_after") or "").strip()
        if remind_after:
            try:
                if now < dt.datetime.strptime(remind_after.replace(" ", "T")[:16], "%Y-%m-%dT%H:%M"):
                    continue
            except ValueError:
                pass
        key = str(item.get("key") or "")
        kind = None
        if deadline_time and now >= deadline_dt - dt.timedelta(hours=2) and (key, "due_2h", dd, deadline_time) not in logged:
            kind = "due_2h"
        elif now >= deadline_dt - dt.timedelta(days=1) and (key, "due_1d", dd, deadline_time) not in logged and (key, "due_2h", dd, deadline_time) not in logged:
            kind = "due_1d"
        if kind is None:
            continue
        reminders.append({
            "message_key": key, "kind": kind,
            "label": "截止前 2 小时" if kind == "due_2h" else "截止前 1 天",
            "title": item.get("title") or item.get("snippet") or "待办",
            "owner": item.get("owner") or "", "priority": item.get("priority") or "normal",
            "note": item.get("note") or "", "chat": item.get("chat") or "",
            "deadline_date": dd, "deadline_time": deadline_time,
        })
    return _ok(reminders=reminders, now=now.strftime("%Y-%m-%dT%H:%M"))


def cmd_reminder_mark(payload: dict) -> dict:
    args = _args(payload)
    config = _config(payload)
    output_dir: Path = config["outputDir"]
    key = str(args.get("message_key") or "").strip()
    kind = str(args.get("kind") or "").strip()
    deadline_date = str(args.get("deadline_date") or "").strip()
    deadline_time = str(args.get("deadline_time") or "").strip()
    if not key or kind not in ("due_1d", "due_2h"):
        return _fail("invalid_args", "无效的提醒标识")
    conn = _open_index(output_dir)
    try:
        conn.execute(
            "INSERT OR REPLACE INTO reminder_log(message_key, kind, deadline_date, deadline_time, sent_at) VALUES (?,?,?,?,?)",
            (key, kind, deadline_date, deadline_time, now_iso()),
        )
        conn.commit()
    finally:
        conn.close()
    return _ok(message_key=key, kind=kind, marked=True)


_PRIORITY_LABELS = {"high": "高", "normal": "中", "low": "低"}


def _report_row_bullet(row: sqlite3.Row) -> str:
    body = _row_work_body(row)
    if not body:
        return ""
    return f"- {row['time'] or ''} {row['sender'] or '未知'}（{row['chat_name']}）：{_shorten_summary(body, 220)}"


def _task_meta_text(item: dict) -> str:
    parts = [f"负责人：{item.get('owner') or '未指定'}"]
    if item.get("deadline_date") or item.get("deadline_label"):
        parts.append(f"截止：{item.get('deadline_date') or item.get('deadline_label')}")
    parts.append(f"优先级：{_PRIORITY_LABELS.get(item.get('priority') or 'normal', '中')}")
    if item.get("overdue"):
        parts.append("已逾期")
    elif item.get("due_soon"):
        parts.append("即将到期")
    if item.get("chat"):
        parts.append(f"来源：{item['chat']}")
    if item.get("note"):
        parts.append(f"备注：{item['note']}")
    return "；".join(parts)


def _open_report_tasks(board: dict) -> list[dict]:
    items = [item for item in board.get("todos", []) if not item.get("done") and not item.get("hidden")]
    items.sort(key=lambda item: (0 if item.get("overdue") else 1 if item.get("due_soon") else 2, item.get("deadline_date") or "9999-99-99", {"high": 0, "normal": 1, "low": 2}.get(item.get("priority") or "normal", 1)))
    return items


def _build_report_markdown(kind: str, start_str: str, end_str: str, rows: list[sqlite3.Row], board: dict, generated_at: str, meta: dict | None = None) -> tuple[str, str]:
    from collections import Counter

    period_label = f"{start_str} 至 {end_str}" if kind == "weekly" else start_str
    title = f"微信工作周报 · {start_str} 至 {end_str}" if kind == "weekly" else f"微信工作日报 · {start_str}"
    targets = Counter(str(row["chat_name"] or "") for row in rows)
    senders = {str(row["sender"] or "") for row in rows if row["sender"]}
    progress: list[str] = []
    risks: list[str] = []
    progress_words = tuple(dict.fromkeys(SUMMARY_PROGRESS_WORDS))
    risk_words = tuple(dict.fromkeys(SUMMARY_RISK_WORDS))
    for row in rows:
        body = _row_work_body(row)
        if not body:
            continue
        bullet = _report_row_bullet(row)
        if not bullet:
            continue
        if any(word in body for word in progress_words) and len(progress) < 24:
            progress.append(bullet)
        if any(word in body for word in risk_words) and len(risks) < 24:
            risks.append(bullet)
    meta = meta or {}
    cover_lines = []
    if meta.get("reportProjectName"):
        cover_lines.append(f"- 项目名称：{meta['reportProjectName']}")
    if meta.get("reportUnitName"):
        cover_lines.append(f"- 编制单位：{meta['reportUnitName']}")
    if meta.get("reportPreparer"):
        cover_lines.append(f"- 编制人：{meta['reportPreparer']}")
    lines = [
        f"# {title}",
        "",
        *cover_lines,
        f"- 统计周期：{period_label}",
        f"- 生成时间：{generated_at}",
        "",
        "## 一、总体概览",
        "",
        f"- 归档消息：{len(rows)} 条",
        f"- 涉及目标：{len(targets)} 个",
        f"- 活跃成员：{len(senders)} 人",
        f"- 未完成待办：{board.get('summary', {}).get('todo_open', 0)} 条；已逾期：{board.get('summary', {}).get('overdue', 0)} 条；即将到期：{board.get('summary', {}).get('due_soon', 0)} 条",
        "",
        "## 二、进展与结果",
        "",
    ]
    lines.extend(progress or ["_本时段没有命中进展关键词的消息。_"])
    lines += ["", "## 三、问题与风险", ""]
    lines.extend(risks or ["_本时段没有命中风险关键词的消息。_"])
    lines += ["", "## 四、待办与下一步", ""]
    open_tasks = _open_report_tasks(board)
    if open_tasks:
        for item in open_tasks[:30]:
            lines.append(f"- [ ] {item.get('title') or item.get('snippet') or '待办'}（{_task_meta_text(item)}）")
        if len(open_tasks) > 30:
            lines.append(f"- 其余 {len(open_tasks) - 30} 条未完成待办请在“工作看板”查看。")
    else:
        lines.append("_暂无未完成待办。_")
    lines += ["", "## 五、目标工作量", ""]
    if targets:
        for name, count in targets.most_common():
            lines.append(f"- {name}：{count} 条")
    else:
        lines.append("_本时段暂无归档消息。_")
    lines += ["", "---", "本报告由本地微信工作助理按规则生成，待办与截止日期可人工调整；完整沟通原文请在工作看板或搜索摘要中查看。", "", "编制人：____________    审核人：____________    日期：____________", ""]
    return title, "\n".join(lines)


def _export_report_docx(markdown: str, path: Path, title: str) -> None:
    from docx import Document
    from docx.shared import Pt
    from docx.oxml.ns import qn

    document = Document()
    normal = document.styles["Normal"]
    normal.font.name = "Microsoft YaHei"
    normal.font.size = Pt(10.5)
    normal._element.rPr.rFonts.set(qn("w:eastAsia"), "Microsoft YaHei")
    for line in markdown.splitlines():
        text = line.rstrip()
        if not text:
            continue
        if text.startswith("# "):
            document.add_heading(text[2:].strip(), level=1)
        elif text.startswith("## "):
            document.add_heading(text[3:].strip(), level=2)
        elif text.startswith("- [ ] "):
            document.add_paragraph("☐ " + text[6:], style="List Bullet")
        elif text.startswith("- "):
            document.add_paragraph(text[2:], style="List Bullet")
        elif text.startswith("> "):
            paragraph = document.add_paragraph(text[2:])
            paragraph.runs[0].italic = True
        else:
            document.add_paragraph(text)
    document.save(str(path))


def _export_report_pdf(markdown: str, path: Path, title: str) -> None:
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.lib.units import mm
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.cidfonts import UnicodeCIDFont
    from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer
    from xml.sax.saxutils import escape

    pdfmetrics.registerFont(UnicodeCIDFont("STSong-Light"))
    styles = {
        "title": ParagraphStyle("WxaTitle", fontName="STSong-Light", fontSize=18, leading=24, spaceAfter=10),
        "h2": ParagraphStyle("WxaH2", fontName="STSong-Light", fontSize=12.5, leading=18, spaceBefore=8, spaceAfter=5),
        "body": ParagraphStyle("WxaBody", fontName="STSong-Light", fontSize=10, leading=15, spaceAfter=3),
        "small": ParagraphStyle("WxaSmall", fontName="STSong-Light", fontSize=8.5, leading=12, textColor="#666666"),
    }
    story = []
    for line in markdown.splitlines():
        text = line.rstrip()
        if not text:
            story.append(Spacer(1, 3))
        elif text.startswith("# "):
            story.append(Paragraph(escape(text[2:].strip()), styles["title"]))
        elif text.startswith("## "):
            story.append(Paragraph(escape(text[3:].strip()), styles["h2"]))
        elif text.startswith("- [ ] "):
            story.append(Paragraph("☐ " + escape(text[6:]), styles["body"], bulletText="•"))
        elif text.startswith("- "):
            story.append(Paragraph(escape(text[2:]), styles["body"], bulletText="•"))
        elif text.startswith("---"):
            story.append(Spacer(1, 6))
        elif text.startswith("> "):
            story.append(Paragraph(escape(text[2:]), styles["small"]))
        else:
            story.append(Paragraph(escape(text), styles["body"]))
    doc = SimpleDocTemplate(str(path), pagesize=A4, leftMargin=18 * mm, rightMargin=18 * mm, topMargin=18 * mm, bottomMargin=18 * mm, title=title)
    doc.build(story)


def cmd_report(payload: dict) -> dict:
    args = _args(payload)
    config = _config(payload)
    output_dir: Path = config["outputDir"]
    kind = str(args.get("kind") or "daily").strip().lower()
    if kind not in ("daily", "weekly"):
        return _fail("invalid_args", "kind 只能是 daily 或 weekly")
    try:
        ref_date = parse_date(args.get("date"), "date") or today_local()
    except ValueError as exc:
        return _fail("invalid_args", str(exc))
    if kind == "weekly":
        start_day = ref_date - dt.timedelta(days=ref_date.weekday())
        end_day = start_day + dt.timedelta(days=6)
        iso_year, iso_week, _ = start_day.isocalendar()
        period_id = f"{iso_year}-W{iso_week:02d}"
    else:
        start_day = end_day = ref_date
        period_id = date_to_str(ref_date)
    start_str, end_str = date_to_str(start_day), date_to_str(end_day)
    board = cmd_dashboard({"config": payload.get("config", {}), "args": {"days": 0}})
    if board.get("ok") is False:
        board = {"summary": {}, "todos": []}
    try:
        conn = _open_index(output_dir)
        try:
            rows = conn.execute(
                "SELECT * FROM messages WHERE date>=? AND date<=? ORDER BY ts ASC, id ASC",
                (start_str, end_str),
            ).fetchall()
        finally:
            conn.close()
    except Exception as exc:
        return _fail("index_unavailable", f"无法打开索引：{type(exc).__name__}")
    generated_at = now_iso()
    title, markdown = _build_report_markdown(kind, start_str, end_str, rows, board, generated_at, {
        "reportProjectName": config.get("reportProjectName") or "",
        "reportUnitName": config.get("reportUnitName") or "",
        "reportPreparer": config.get("reportPreparer") or "",
    })
    reports_dir = output_dir / "reports"
    reports_dir.mkdir(parents=True, exist_ok=True)
    base = f"{kind}_{period_id}"
    md_path = reports_dir / f"{base}.md"
    docx_path = reports_dir / f"{base}.docx"
    pdf_path = reports_dir / f"{base}.pdf"
    atomic_write_text(md_path, markdown)
    errors: list[str] = []
    try:
        _export_report_docx(markdown, docx_path, title)
    except Exception as exc:
        errors.append(f"Word 导出失败：{type(exc).__name__}")
        docx_path = None
    try:
        _export_report_pdf(markdown, pdf_path, title)
    except Exception as exc:
        errors.append(f"PDF 导出失败：{type(exc).__name__}")
        pdf_path = None
    files = {"markdown": str(md_path), "docx": str(docx_path) if docx_path else "", "pdf": str(pdf_path) if pdf_path else ""}
    return _ok(kind=kind, title=title, period_id=period_id, since=start_str, until=end_str, markdown=markdown, preview=markdown, files=files, directory=str(reports_dir), export_errors=errors, generated_at=generated_at)


def cmd_excel_export(payload: dict) -> dict:
    args = _args(payload)
    config = _config(payload)
    output_dir: Path = config["outputDir"]
    try:
        since_arg = parse_date(args.get("since"), "since")
        until_arg = parse_date(args.get("until"), "until")
    except ValueError as exc:
        return _fail("invalid_args", str(exc))
    since_str = date_to_str(since_arg) if since_arg else ""
    until_str = date_to_str(until_arg) if until_arg else ""
    try:
        conn = _open_index(output_dir)
        try:
            sql = "SELECT * FROM messages WHERE 1=1"
            params: list[Any] = []
            if since_str:
                sql += " AND date>=?"
                params.append(since_str)
            if until_str:
                sql += " AND date<=?"
                params.append(until_str)
            sql += " ORDER BY ts ASC, id ASC"
            rows = conn.execute(sql, params).fetchall()
        finally:
            conn.close()
        board = cmd_dashboard({"config": payload.get("config", {}), "args": {"days": 0}})
        if board.get("ok") is False:
            board = {"todos": []}
        attachment_items, _targets = _attachment_items(output_dir)
        attachment_filtered, _error = _filter_attachments(attachment_items, {"since": since_str, "until": until_str})
        from openpyxl import Workbook
        from openpyxl.styles import Font, PatternFill, Alignment

        workbook = Workbook()
        header_fill = PatternFill("solid", fgColor="DCEEF2")
        header_font = Font(bold=True, color="173B48")

        def add_sheet(title: str, headers: list[str], data_rows: list[list[Any]]) -> None:
            if workbook.worksheets and workbook.worksheets[0].title == "Sheet":
                sheet = workbook.active
                sheet.title = title
            else:
                sheet = workbook.create_sheet(title)
            sheet.append(headers)
            for cell in sheet[1]:
                cell.fill = header_fill
                cell.font = header_font
                cell.alignment = Alignment(vertical="center")
            for values in data_rows:
                sheet.append(values)
            sheet.freeze_panes = "A2"
            for column in sheet.columns:
                letter = column[0].column_letter
                max_len = max(len(str(cell.value or "")) for cell in column[:200])
                sheet.column_dimensions[letter].width = min(48, max(10, min(max_len, 36)))

        add_sheet("消息台账", ["日期", "时间", "群/好友", "类型", "发送人", "是否本人", "文本/OCR", "附件路径"], [
            [row["date"], row["time"], row["chat_name"], row["type"], row["sender"], "是" if row["own"] else "否",
             _row_work_body(row) or row["text"] or "", row["media_file"] or ""]
            for row in rows
        ])
        add_sheet("待办清单", ["状态", "置顶", "标题", "负责人", "截止日期", "截止时间", "优先级", "风险", "来源目标", "备注", "已隐藏", "来源类型", "原文/附件"], [
            ["已完成" if item.get("done") else "未完成", "是" if item.get("pinned") else "否",
             item.get("title") or item.get("snippet") or "", item.get("owner") or "",
             item.get("deadline_date") or "", item.get("deadline_time") or "",
             _PRIORITY_LABELS.get(item.get("priority") or "normal", "中"), "是" if item.get("risk") else "否",
             item.get("chat") or "", item.get("note") or "", "是" if item.get("hidden") else "否",
             "手动待办" if item.get("source") == "manual" else "规则待办",
             item.get("archive_file") or item.get("media_file") or ""]
            for item in board.get("todos", [])
        ])
        add_sheet("附件清单", ["目标", "日期", "时间", "发送人", "类型", "状态", "缺失", "大小(字节)", "相对路径", "OCR文本"], [
            [item["target"], item["date"], item["time"], item["sender"], item["kind"],
             "已提取" if item["status"] == "extracted" and not item["missing"] else "缺失",
             "是" if item["missing"] else "否", item["size"], item["relpath"], item["ocr_text"]]
            for item in attachment_filtered
        ])
        reports_dir = output_dir / "reports"
        reports_dir.mkdir(parents=True, exist_ok=True)
        stamp = dt.datetime.now(TZ).strftime("%Y%m%d_%H%M%S")
        target = reports_dir / f"work_ledger_{stamp}.xlsx"
        suffix = 2
        while target.exists():
            target = reports_dir / f"work_ledger_{stamp}_{suffix}.xlsx"
            suffix += 1
        workbook.save(str(target))
    except Exception as exc:
        return _fail("excel_export_failed", f"{type(exc).__name__}: {str(exc)[:200]}")
    return _ok(path=str(target), directory=str(reports_dir), messages=len(rows), todos=len(board.get("todos", [])), attachments=len(attachment_filtered))


def cmd_report_bundle(payload: dict) -> dict:
    config = _config(payload)
    output_dir: Path = config["outputDir"]
    report = cmd_report(payload)
    if report.get("ok") is False:
        return report
    report_files = report.get("files") or {}
    att_payload = {
        "config": payload.get("config", {}),
        "args": {"since": report.get("since") or "", "until": report.get("until") or ""},
    }
    attachments = cmd_attachment_export(att_payload)
    reports_dir = Path(report.get("directory") or (output_dir / "reports"))
    bundle_path = reports_dir / f"bundle_{report.get('kind')}_{report.get('period_id')}.zip"
    suffix = 2
    while bundle_path.exists():
        bundle_path = reports_dir / f"bundle_{report.get('kind')}_{report.get('period_id')}_{suffix}.zip"
        suffix += 1
    included = []
    try:
        with zipfile.ZipFile(bundle_path, "w", zipfile.ZIP_DEFLATED) as archive:
            for key, path in report_files.items():
                if path and Path(path).is_file():
                    archive.write(path, Path(path).name)
                    included.append(Path(path).name)
            if attachments.get("ok") and attachments.get("zip_path") and Path(attachments["zip_path"]).is_file():
                archive.write(attachments["zip_path"], "attachments.zip")
                included.append("attachments.zip")
            manifest = {
                "application": "微信工作助理", "version": _plugin_version(), "created_at": now_iso(),
                "report": report.get("title"), "since": report.get("since"), "until": report.get("until"),
                "files": included,
            }
            archive.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))
    except Exception as exc:
        return _fail("bundle_failed", f"{type(exc).__name__}: {str(exc)[:200]}")
    return _ok(path=str(bundle_path), directory=str(reports_dir), files=included, report=report, attachments_exported=bool(attachments.get("ok")))


def cmd_save_ai_report(payload: dict) -> dict:
    args = _args(payload)
    config = _config(payload)
    output_dir: Path = config["outputDir"]
    kind = str(args.get("kind") or "daily").strip().lower()
    if kind not in ("daily", "weekly"):
        return _fail("invalid_args", "kind 只能是 daily 或 weekly")
    period_id = re.sub(r"[^0-9A-Za-z._-]+", "_", str(args.get("period_id") or "report").strip()) or "report"
    title = str(args.get("title") or "AI 润色报告").strip()[:200]
    markdown = str(args.get("markdown") or "").strip()
    if not markdown:
        return _fail("invalid_args", "AI 报告内容为空")
    reports_dir = output_dir / "reports"
    reports_dir.mkdir(parents=True, exist_ok=True)
    base = f"ai_{kind}_{period_id}"
    md_path = reports_dir / f"{base}.md"
    docx_path = reports_dir / f"{base}.docx"
    pdf_path = reports_dir / f"{base}.pdf"
    atomic_write_text(md_path, markdown + "\n")
    errors: list[str] = []
    try:
        _export_report_docx(markdown, docx_path, title)
    except Exception as exc:
        errors.append(f"Word 导出失败：{type(exc).__name__}")
        docx_path = None
    try:
        _export_report_pdf(markdown, pdf_path, title)
    except Exception as exc:
        errors.append(f"PDF 导出失败：{type(exc).__name__}")
        pdf_path = None
    return _ok(
        files={"markdown": str(md_path), "docx": str(docx_path) if docx_path else "", "pdf": str(pdf_path) if pdf_path else ""},
        directory=str(reports_dir), export_errors=errors, title=title, markdown=markdown,
    )


def _build_digest_markdown(day_str: str, rows: list[sqlite3.Row], board: dict, generated_at: str) -> tuple[str, str]:
    title = f"微信工作简报 · {day_str}"
    senders = {str(row["sender"] or "") for row in rows if row["sender"]}
    progress: list[str] = []
    risks: list[str] = []
    for row in rows:
        body = _row_work_body(row)
        if not body:
            continue
        bullet = _report_row_bullet(row)
        if any(word in body for word in SUMMARY_PROGRESS_WORDS) and len(progress) < 8:
            progress.append(bullet)
        if any(word in body for word in SUMMARY_RISK_WORDS) and len(risks) < 8:
            risks.append(bullet)
    lines = [
        f"### {title}",
        "",
        f"**昨日概览**：{len(rows)} 条消息 · {len({str(r['chat_name'] or '') for r in rows})} 个目标 · {len(senders)} 位活跃成员",
        "",
        "**昨日进展**",
    ]
    lines.extend(progress or ["- 暂未命中进展关键词"])
    lines += ["", "**风险与问题**"]
    lines.extend(risks or ["- 暂无风险关键词命中"])
    open_tasks = _open_report_tasks(board)
    lines += ["", "**待办与到期提醒**"]
    if open_tasks:
        today_text = date_to_str(today_local())
        groups = {"overdue": [], "today": [], "upcoming": [], "other": []}
        for item in open_tasks:
            deadline_text = str(item.get("deadline_date") or "")
            if item.get("overdue"):
                groups["overdue"].append(item)
            elif deadline_text == today_text:
                groups["today"].append(item)
            elif deadline_text:
                try:
                    delta = (dt.datetime.strptime(deadline_text, "%Y-%m-%d").date() - today_local()).days
                    groups["upcoming" if 0 <= delta <= 3 else "other"].append(item)
                except ValueError:
                    groups["other"].append(item)
            else:
                groups["other"].append(item)
        for group_key, group_label in (("overdue", "已逾期"), ("today", "今日到期"), ("upcoming", "未来 3 天到期"), ("other", "其他未完成")):
            items = groups[group_key]
            if not items:
                continue
            lines.append(f"**{group_label}（{len(items)}）**")
            for item in items[:8]:
                lines.append(f"- [ ] {item.get('title') or item.get('snippet') or '待办'}（{item.get('owner') or '未指定'}；截止 {item.get('deadline_date') or item.get('deadline_label') or '未设置'}；优先级 {_PRIORITY_LABELS.get(item.get('priority') or 'normal', '中')}）")
            if len(items) > 8:
                lines.append(f"- 其余 {len(items) - 8} 条请在工作看板查看")
        owners = board.get("owners") or []
        if owners:
            lines.append("**按负责人汇总**：" + "、".join(f"{owner['owner']} {owner['open']} 条" for owner in owners[:8]))
    else:
        lines.append("- 暂无未完成待办")
    lines += ["", f"> 由本地微信工作助理自动生成 · {generated_at}"]
    return title, "\n".join(lines)


def cmd_digest(payload: dict) -> dict:
    args = _args(payload)
    config = _config(payload)
    output_dir: Path = config["outputDir"]
    try:
        ref_date = parse_date(args.get("date"), "date")
    except ValueError as exc:
        return _fail("invalid_args", str(exc))
    if ref_date is None:
        ref_date = today_local() - dt.timedelta(days=1)
    day_str = date_to_str(ref_date)
    board = cmd_dashboard({"config": payload.get("config", {}), "args": {"days": 0}})
    if board.get("ok") is False:
        board = {"summary": {}, "todos": []}
    try:
        conn = _open_index(output_dir)
        try:
            rows = conn.execute("SELECT * FROM messages WHERE date=? ORDER BY ts ASC, id ASC", (day_str,)).fetchall()
        finally:
            conn.close()
    except Exception as exc:
        return _fail("index_unavailable", f"无法打开索引：{type(exc).__name__}")
    title, markdown = _build_digest_markdown(day_str, rows, board, now_iso())
    return _ok(title=title, markdown=markdown, date=day_str)


def cmd_ding_push(payload: dict) -> dict:
    args = _args(payload)
    webhook = str(args.get("webhook") or "").strip()
    secret = str(args.get("secret") or "").strip()
    title = str(args.get("title") or "微信工作助理").strip()[:200]
    markdown = str(args.get("markdown") or "").strip()
    if not markdown:
        return _fail("invalid_args", "推送内容不能为空")
    try:
        parsed = urllib.parse.urlsplit(webhook)
        query = urllib.parse.parse_qs(parsed.query)
    except Exception:
        parsed = None
        query = {}
    if not parsed or parsed.scheme != "https" or parsed.hostname != "oapi.dingtalk.com" or parsed.path != "/robot/send" or not query.get("access_token"):
        return _fail("invalid_webhook", "请填写钉钉自定义机器人的 Webhook 地址（https://oapi.dingtalk.com/robot/send?access_token=...）")
    target = webhook
    if secret:
        timestamp = str(int(time.time() * 1000))
        string_to_sign = f"{timestamp}\n{secret}".encode("utf-8")
        digest = hmac.new(secret.encode("utf-8"), string_to_sign, digestmod=hashlib.sha256).digest()
        sign = urllib.parse.quote_plus(base64.b64encode(digest).decode("utf-8"))
        target = webhook + ("&" if "?" in webhook else "?") + f"timestamp={timestamp}&sign={sign}"
    body_data = json.dumps({"msgtype": "markdown", "markdown": {"title": title, "text": markdown}}, ensure_ascii=False).encode("utf-8")
    request = urllib.request.Request(target, data=body_data, headers={"Content-Type": "application/json; charset=utf-8"}, method="POST")
    try:
        with urllib.request.urlopen(request, timeout=15) as response:
            raw = response.read().decode("utf-8", errors="replace")
        data = json.loads(raw or "{}")
    except Exception as exc:
        return _fail("push_failed", f"钉钉推送网络失败：{type(exc).__name__}")
    if int(data.get("errcode", -1)) != 0:
        return _fail("push_failed", f"钉钉返回错误：{data.get('errmsg') or data.get('errcode') or '未知错误'}")
    return _ok(sent=True, title=title, chars=len(markdown))


def _attachment_items(output_dir: Path) -> tuple[list[dict], list[dict]]:
    state = load_state(output_dir)
    try:
        conn = _open_index(output_dir)
        rows = conn.execute("SELECT chat_username, date, time, sender, media_file, text FROM messages WHERE media_file<>''").fetchall()
        conn.close()
    except Exception:
        rows = []
    by_media = {str(row["media_file"]): row for row in rows if row["media_file"]}
    items: list[dict] = []
    targets: list[dict] = []
    for username, st in (state.get("targets") or {}).items():
        if not isinstance(st, dict):
            continue
        folder = str(st.get("folder") or sanitize_filename(st.get("display_name") or username))
        display = str(st.get("display_name") or username)
        targets.append({"username": username, "target": display, "type": st.get("type") or ("group" if username.endswith("@chatroom") else "friend"), "folder": folder})
        media_state = st.get("media") if isinstance(st.get("media"), dict) else {}
        for media_key, entry in media_state.items():
            if not isinstance(entry, dict):
                continue
            rel = str(entry.get("relpath") or "")
            rel_output = f"{folder}/{rel}" if rel else ""
            path = output_dir / rel_output if rel_output else None
            exists = bool(path and path.is_file())
            dbrow = by_media.get(rel_output)
            entry_status = str(entry.get("status") or "unknown")
            kind = str(entry.get("kind") or "file")
            missing = entry_status in ("unavailable", "error") or (entry_status == "extracted" and not exists)
            try:
                size = path.stat().st_size if exists and path else 0
            except OSError:
                size = 0
            items.append({
                "id": f"{username}:{media_key}", "target": display, "target_username": username,
                "target_type": st.get("type") or "", "media_key": media_key, "kind": kind,
                "status": entry_status, "missing": missing, "exists": exists,
                "relpath": rel_output, "path": str(path) if path else "",
                "size": size, "title": str(entry.get("title") or ""),
                "date": str(entry.get("date") or (dbrow["date"] if dbrow else "") or ""),
                "time": str(entry.get("time") or (dbrow["time"] if dbrow else "") or ""),
                "sender": str(entry.get("sender") or (dbrow["sender"] if dbrow else "") or ""),
                "ocr_text": str(entry.get("ocr_text") or ""), "ocr_done": bool(entry.get("ocr_done")),
                "converted_from": str(entry.get("converted_from") or ""),
            })
    items.sort(key=lambda item: (item["date"] or "", item["time"] or "", item["id"]), reverse=True)
    return items, targets


def _filter_attachments(items: list[dict], args: dict) -> tuple[list[dict], str]:
    target = str(args.get("target") or "").strip()
    kind = str(args.get("kind") or "all").strip().lower()
    status = str(args.get("status") or "all").strip().lower()
    try:
        since_arg = parse_date(args.get("since"), "since")
        until_arg = parse_date(args.get("until"), "until")
    except ValueError as exc:
        return [], str(exc)
    since_str = date_to_str(since_arg) if since_arg else ""
    until_str = date_to_str(until_arg) if until_arg else ""
    filtered = []
    for item in items:
        if target and target not in item["target"] and target != item["target_username"]:
            continue
        if kind in ("image", "file") and item["kind"] != kind:
            continue
        if status == "missing" and not item["missing"]:
            continue
        if status == "extracted" and (item["missing"] or item["status"] != "extracted"):
            continue
        if status in ("unavailable", "error") and item["status"] != status:
            continue
        if since_str and (not item["date"] or item["date"] < since_str):
            continue
        if until_str and (not item["date"] or item["date"] > until_str):
            continue
        filtered.append(item)
    return filtered, ""


def cmd_attachments(payload: dict) -> dict:
    args = _args(payload)
    config = _config(payload)
    output_dir: Path = config["outputDir"]
    try:
        items, targets = _attachment_items(output_dir)
    except Exception as exc:
        return _fail("attachments_failed", f"{type(exc).__name__}: {str(exc)[:200]}")
    filtered, error = _filter_attachments(items, args)
    if error:
        return _fail("invalid_args", error)
    return _ok(
        items=filtered, total=len(filtered),
        counts={
            "total": len(items), "extracted": sum(1 for i in items if i["status"] == "extracted" and not i["missing"]),
            "missing": sum(1 for i in items if i["missing"]), "images": sum(1 for i in items if i["kind"] == "image"),
            "files": sum(1 for i in items if i["kind"] == "file"),
        },
        targets=[{"username": t["username"], "target": t["target"], "type": t["type"]} for t in targets],
    )


def cmd_attachment_ocr(payload: dict) -> dict:
    args = _args(payload)
    config = _config(payload)
    output_dir: Path = config["outputDir"]
    target = str(args.get("target") or "").strip()
    media_key = str(args.get("media_key") or "").strip()
    if not target or not media_key:
        return _fail("invalid_args", "缺少 target 或 media_key")
    state = load_state(output_dir)
    matched_username = None
    for username, st in (state.get("targets") or {}).items():
        if isinstance(st, dict) and (target == username or target == st.get("display_name")):
            matched_username = username
            break
    if not matched_username:
        return _fail("target_not_found", "未找到附件目标")
    st = state["targets"][matched_username]
    media_state = st.get("media") if isinstance(st.get("media"), dict) else {}
    entry = media_state.get(media_key)
    if not isinstance(entry, dict):
        return _fail("attachment_not_found", "附件不存在")
    if entry.get("kind") != "image":
        return _fail("invalid_args", "仅图片支持 OCR")
    rel = str(entry.get("relpath") or "")
    folder = str(st.get("folder") or sanitize_filename(st.get("display_name") or matched_username))
    path = output_dir / folder / rel if rel else None
    if path is None or not path.is_file():
        return _fail("attachment_missing", "图片文件不存在")
    text = _ocr_image(path)
    entry["ocr_text"] = text
    entry["ocr_done"] = True
    save_state(output_dir, state)
    try:
        conn = _open_index(output_dir)
        try:
            conn.execute("UPDATE messages SET ocr_text=?, updated_at=? WHERE media_file=?", (text, now_iso(), f"{folder}/{rel}"))
            conn.commit()
        finally:
            conn.close()
    except Exception:
        pass
    return _ok(target=st.get("display_name") or matched_username, media_key=media_key, ocr_text=text, chars=len(text))


def cmd_attachment_export(payload: dict) -> dict:
    args = _args(payload)
    config = _config(payload)
    output_dir: Path = config["outputDir"]
    try:
        items, _targets = _attachment_items(output_dir)
    except Exception as exc:
        return _fail("attachments_failed", f"{type(exc).__name__}: {str(exc)[:200]}")
    filtered, error = _filter_attachments(items, args)
    if error:
        return _fail("invalid_args", error)
    available = [item for item in filtered if item["exists"] and item["path"]]
    if not available:
        return _fail("no_attachments", "当前筛选条件下没有可导出的附件")
    exports_dir = output_dir / "exports"
    exports_dir.mkdir(parents=True, exist_ok=True)
    stamp = dt.datetime.now(TZ).strftime("%Y%m%d_%H%M%S")
    zip_path = exports_dir / f"attachments_{stamp}.zip"
    counter = 2
    while zip_path.exists():
        zip_path = exports_dir / f"attachments_{stamp}_{counter}.zip"
        counter += 1
    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as archive:
        for item in available:
            source = Path(item["path"])
            try:
                archive.write(source, arcname=item["relpath"] or source.name)
            except OSError:
                continue
    return _ok(zip_path=str(zip_path), count=len(available), missing=sum(1 for item in filtered if item["missing"]), directory=str(exports_dir))


BACKUP_PREFIX = "wechat-work-assistant-backup_"


def _create_backup(output_dir: Path, config: dict, destination: str = "") -> dict:
    from zipfile import ZIP_DEFLATED

    backup_dir = Path(destination).expanduser() if destination else (output_dir / "backups")
    if not destination and config.get("autoBackupDir"):
        backup_dir = Path(str(config["autoBackupDir"])).expanduser()
    backup_dir.mkdir(parents=True, exist_ok=True)
    stamp = dt.datetime.now(TZ).strftime("%Y%m%d_%H%M%S")
    zip_path = backup_dir / f"{BACKUP_PREFIX}{stamp}.zip"
    suffix = 2
    while zip_path.exists():
        zip_path = backup_dir / f"{BACKUP_PREFIX}{stamp}_{suffix}.zip"
        suffix += 1
    cache_dir = Path(config.get("cacheDir") or (PLUGIN_DIR / "runtime"))
    cache_dir.mkdir(parents=True, exist_ok=True)
    temp_root = Path(tempfile.mkdtemp(prefix="wxa-backup-", dir=str(cache_dir)))
    snapshot = temp_root / "index.sqlite"
    try:
        try:
            source_index = _open_index(output_dir)
            target_index = sqlite3.connect(str(snapshot))
            try:
                source_index.backup(target_index)
            finally:
                target_index.close()
                source_index.close()
        except Exception:
            snapshot = None
        file_count = 0
        total_bytes = 0
        with zipfile.ZipFile(zip_path, "w", ZIP_DEFLATED, compresslevel=6) as archive:
            manifest = {
                "format": 1, "application": "微信工作助理", "version": _plugin_version(),
                "created_at": now_iso(), "output_dir": str(output_dir),
            }
            archive.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))
            for meta_name in ("settings.json", "push-status.json"):
                meta_path = cache_dir / meta_name
                if meta_path.is_file():
                    archive.write(meta_path, meta_name)
            if snapshot is not None and snapshot.is_file():
                archive.write(snapshot, "archive/_state/index.sqlite")
                file_count += 1
                total_bytes += snapshot.stat().st_size
            for dirpath, dirnames, filenames in os.walk(output_dir):
                current = Path(dirpath)
                try:
                    if current.resolve() == backup_dir.resolve():
                        dirnames[:] = []
                        continue
                except OSError:
                    pass
                rel_dir = current.relative_to(output_dir)
                if str(rel_dir) == ".":
                    dirnames[:] = [d for d in dirnames if d != "backups"]
                dirnames.sort()
                for name in sorted(filenames):
                    if str(rel_dir) == "_state" and name in ("index.sqlite", "index.sqlite-wal", "index.sqlite-shm"):
                        continue
                    source = current / name
                    if not source.is_file():
                        continue
                    if source.resolve() == zip_path.resolve():
                        continue
                    try:
                        archive.write(source, "archive/" + source.relative_to(output_dir).as_posix())
                        file_count += 1
                        total_bytes += source.stat().st_size
                    except OSError:
                        continue
    finally:
        shutil.rmtree(temp_root, ignore_errors=True)
    keep = int(config.get("autoBackupKeep") or 10)
    try:
        old = sorted(backup_dir.glob(f"{BACKUP_PREFIX}*.zip"), key=lambda item: item.name, reverse=True)
        for extra in old[keep:]:
            extra.unlink(missing_ok=True)
    except OSError:
        pass
    return {
        "path": str(zip_path), "size": zip_path.stat().st_size, "files": file_count,
        "source_bytes": total_bytes, "created_at": now_iso(), "directory": str(backup_dir),
    }


def _plugin_version() -> str:
    try:
        return str(json.loads((PLUGIN_DIR / "package.json").read_text(encoding="utf-8")).get("version") or "")
    except Exception:
        return ""


def cmd_backup(payload: dict) -> dict:
    args = _args(payload)
    config = _config(payload)
    output_dir: Path = config["outputDir"]
    try:
        info = _create_backup(output_dir, config, str(args.get("targetDir") or ""))
        return _ok(**info)
    except Exception as exc:
        return _fail("backup_failed", f"{type(exc).__name__}: {str(exc)[:200]}")


def cmd_restore(payload: dict) -> dict:
    args = _args(payload)
    config = _config(payload)
    output_dir: Path = config["outputDir"]
    cache_dir = Path(config.get("cacheDir") or (PLUGIN_DIR / "runtime"))
    backup_path = Path(str(args.get("backupPath") or "")).expanduser()
    if not backup_path.is_file():
        return _fail("invalid_args", "备份文件不存在")
    try:
        archive = zipfile.ZipFile(backup_path)
    except Exception:
        return _fail("invalid_backup", "无法打开备份 ZIP")
    settings_restored = False
    restored_files = 0
    try:
        names = archive.namelist()
        if not any(name.startswith("archive/") for name in names):
            return _fail("invalid_backup", "不是微信工作助理备份包")
        safety = _create_backup(output_dir, config)
        base = output_dir.resolve()
        for info in archive.infolist():
            name = info.filename.replace("\\", "/")
            if not name.startswith("archive/") or name.endswith("/"):
                continue
            rel = name[len("archive/"):]
            if not rel:
                continue
            destination = (base / rel).resolve()
            if destination != base and not str(destination).startswith(str(base) + os.sep):
                continue
            destination.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(info) as source, open(destination, "wb") as target:
                shutil.copyfileobj(source, target)
            restored_files += 1
        for suffix_name in ("index.sqlite-wal", "index.sqlite-shm"):
            try:
                (output_dir / "_state" / suffix_name).unlink(missing_ok=True)
            except OSError:
                pass
        if "settings.json" in names:
            try:
                restored_settings = json.loads(archive.read("settings.json").decode("utf-8"))
                if isinstance(restored_settings, dict):
                    restored_settings["outputDir"] = str(output_dir)
                    cache_dir.mkdir(parents=True, exist_ok=True)
                    (cache_dir / "settings.json").write_text(
                        json.dumps(restored_settings, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
                    )
                    settings_restored = True
            except Exception:
                settings_restored = False
    finally:
        archive.close()
    return _ok(restored_files=restored_files, settings_restored=settings_restored, backupPath=str(backup_path), safety_backup=safety["path"])


def cmd_reindex(payload: dict) -> dict:
    config = _config(payload)
    output_dir: Path = config["outputDir"]
    conn = _open_index(output_dir)
    try:
        count = conn.execute("SELECT COUNT(*) FROM messages").fetchone()[0]
        try:
            conn.execute("INSERT INTO messages_fts(messages_fts) VALUES('rebuild')")
        except sqlite3.Error:
            conn.close()
            conn = _open_index(output_dir)
            count = conn.execute("SELECT COUNT(*) FROM messages").fetchone()[0]
        conn.commit()
    finally:
        conn.close()
    return _ok(indexed=count, rebuilt=True)


def cmd_archive_health(payload: dict) -> dict:
    config = _config(payload)
    output_dir: Path = config["outputDir"]
    state = load_state(output_dir)
    results = []
    total_missing = 0
    for username, st in (state.get("targets") or {}).items():
        if not isinstance(st, dict):
            continue
        files = st.get("files") if isinstance(st.get("files"), dict) else {}
        days = sorted(key for key in files.keys() if isinstance(key, str) and re.fullmatch(r"20\d{2}-\d{2}-\d{2}", key))
        if not days:
            continue
        try:
            first_day = dt.datetime.strptime(days[0], "%Y-%m-%d").date()
            last_text = str(st.get("last_until") or days[-1])
            last_day = dt.datetime.strptime(last_text, "%Y-%m-%d").date()
        except ValueError:
            continue
        if last_day < first_day:
            last_day = first_day
        existing = set(days)
        missing = []
        cursor = first_day
        while cursor <= last_day:
            text = date_to_str(cursor)
            if text not in existing:
                missing.append(text)
            cursor += dt.timedelta(days=1)
        total_missing += len(missing)
        results.append({
            "username": username, "target": st.get("display_name") or username, "folder": st.get("folder") or "",
            "since": days[0], "until": date_to_str(last_day), "archived_days": len(days),
            "missing": missing, "count": len(missing),
        })
    return _ok(results=results, total_missing=total_missing, checked_at=now_iso())


def cmd_backfill(payload: dict) -> dict:
    config = _config(payload)
    health = cmd_archive_health(payload)
    if health.get("ok") is False:
        return health
    collected_messages = 0
    runs = 0
    errors: list[str] = []
    for row in health.get("results", []):
        missing = row.get("missing") or []
        if not missing:
            continue
        groups: list[list[str]] = []
        for day in missing:
            if groups:
                try:
                    previous = dt.datetime.strptime(groups[-1][-1], "%Y-%m-%d").date()
                    current = dt.datetime.strptime(day, "%Y-%m-%d").date()
                    if current == previous + dt.timedelta(days=1):
                        groups[-1].append(day)
                        continue
                except ValueError:
                    pass
            groups.append([day])
        for group in groups:
            result = cmd_collect({
                "config": payload.get("config", {}),
                "args": {"targets": [row["username"]], "since": group[0], "until": group[-1], "mode": "daily"},
            })
            runs += 1
            if result.get("ok") is False:
                errors.append(f"{row['target']} {group[0]}~{group[-1]}：{result.get('error', {}).get('message', '失败')}")
            else:
                collected_messages += int(result.get("total_messages") or 0)
    return _ok(missing_total=health.get("total_missing", 0), runs=runs, collected_messages=collected_messages, errors=errors, results=health.get("results", []))


def cmd_doctor(payload: dict) -> dict:
    config = _config(payload)
    lib_info = _get_lib()
    wechat = _wechat_process_info()
    issues: list[str] = []
    warnings: list[str] = []
    result: dict[str, Any] = {
        "package_version": lib_info["version"],
        "python_version": sys.version.split()[0],
        "python_bits": 64 if sys.maxsize > 2**32 else 32,
        "wechat_running": wechat["running"],
        "wechat_version": wechat["version"],
        "supported_wechat": SUPPORTED_WECHAT,
        "supported_library": SUPPORTED_LIBRARY,
        "output_dir": str(config["outputDir"]),
        "state_dir": str(config["outputDir"] / STATE_DIRNAME),
    }
    if lib_info["version"] != SUPPORTED_LIBRARY:
        warnings.append(f"wechatauto-replica 版本为 {lib_info['version']}，已验证版本为 {SUPPORTED_LIBRARY}")
    if not wechat["running"]:
        issues.append("未检测到正在运行的微信；请先登录个人微信（读取密钥需要微信在运行）")
    if wechat["version"] and wechat["version"] != SUPPORTED_WECHAT:
        warnings.append(f"微信版本为 {wechat['version']}，本插件只在 {SUPPORTED_WECHAT} 上完成验证")

    try:
        db = _open_db(config)
        result["db_dir"] = str(db.db_dir)
        result["account_present"] = bool(db.account)
        db_files = list(db._db_files)
        result["db_files"] = len(db_files)
        ok_count = 0
        for rel, _path, _size in db_files:
            try:
                if db._key_works(rel):
                    ok_count += 1
            except Exception:
                pass
        result["decryptable_dbs"] = ok_count
        if ok_count == 0:
            issues.append("没有任何微信数据库可解密：微信需已登录运行，且 DSH 与微信需同权限级别")
        elif ok_count < len(db_files):
            warnings.append(f"{len(db_files) - ok_count} 个数据库当前无法解密")
        try:
            info = db.get_self_info()
            result["self_profile_readable"] = bool(info.get("nick_name") or info.get("username"))
        except Exception:
            result["self_profile_readable"] = False
        sessions = db.get_sessions(limit=500)
        result["sessions_scanned"] = len(sessions)
        result["groups_scanned"] = sum(1 for s in sessions if str(s.get("username", "")).endswith("@chatroom"))
    except Exception as exc:
        issues.append(f"数据库读取失败：{type(exc).__name__}: {str(exc)[:300]}")

    result["issues"] = issues
    result["warnings"] = warnings
    result["ok"] = not issues and result.get("decryptable_dbs", 0) > 0
    return result


def cmd_find(payload: dict) -> dict:
    args = _args(payload)
    config = _config(payload)
    query = str(args.get("query") or "").strip()
    if not query:
        return _fail("invalid_args", "query 不能为空")
    wanted_type = str(args.get("type") or "all")
    if wanted_type not in ("all", "group", "friend"):
        return _fail("invalid_args", "type 只能是 all、group 或 friend")
    try:
        limit = int(args.get("limit") or 20)
    except (TypeError, ValueError):
        return _fail("invalid_args", "limit 必须是整数")
    limit = max(1, min(limit, 50))
    reveal = bool(args.get("revealUsername", False))
    try:
        db = _open_db(config)
        contacts = _list_contacts(db)
    except Exception as exc:
        return _fail("wechat_unavailable", f"无法读取微信数据：{type(exc).__name__}", detail=str(exc)[:200])

    q = query.casefold()
    matches = []
    for c in contacts:
        haystack = " ".join((c["username"], c["nick_name"], c["remark"], c["alias"])).casefold()
        if q not in haystack:
            continue
        if wanted_type == "group" and c["type"] != "group":
            continue
        if wanted_type == "friend" and (c["type"] != "friend" or c["username"].startswith("gh_")):
            continue
        matches.append(c)
    matches.sort(key=lambda c: (_score_contact(c, query), len(c["display_name"]), c["display_name"]))
    total = len(matches)
    candidates = []
    for c in matches[:limit]:
        item = {
            "display_name": c["display_name"],
            "type": c["type"],
            "username_masked": mask_username(c["username"]),
        }
        if reveal:
            item["username"] = c["username"]
        candidates.append(item)
    return _ok(query=query, type=wanted_type, total_matched=total, candidates=candidates, reveal_username=reveal)


class SinceRequiredError(Exception):
    def __init__(self, names: list[str]):
        self.names = names
        super().__init__("以下目标还没有同步水位，首次采集必须显式传入 since：" + "、".join(names))


def _perform_collect(
    db,
    config: dict,
    state: dict,
    output_dir: Path,
    raw_specs: Any,
    since_arg: dt.date | None,
    until_arg: dt.date | None,
    mode: str = "daily",
    initial_since: dt.date | None = None,
    contacts: list[dict] | None = None,
    media_ctx: dict | None = None,
    record_manifest: bool = True,
) -> dict:
    """Run one collection cycle. Shared by the tool command and the monitor loop."""
    if mode not in ("daily", "range"):
        raise ValueError("mode 只能是 daily 或 range")
    today = today_local()
    if until_arg is None:
        until_arg = today
    if since_arg is not None and since_arg > until_arg:
        raise ValueError("since 不能晚于 until")

    targets, contacts = _resolve_targets(db, raw_specs, state, config, contacts=contacts)
    missing_since: list[str] = []
    for target in targets:
        st = state["targets"].setdefault(target["username"], {})
        t_since = since_arg
        if t_since is None:
            last = parse_date(st.get("last_until"), "last_until") if st.get("last_until") else None
            if last is None:
                if initial_since is not None:
                    t_since = initial_since
                else:
                    missing_since.append(target["display_name"])
                    continue
            else:
                t_since = last
        if t_since > until_arg:
            raise ValueError(
                f"目标 {target['display_name']} 的起始日 {date_to_str(t_since)} 晚于截止日 {date_to_str(until_arg)}"
            )
        target["since"] = t_since
        target["until"] = until_arg
    if missing_since:
        raise SinceRequiredError(missing_since)

    contacts_by_username = {c["username"]: c for c in contacts}
    run_ts = now_iso()
    output_dir.mkdir(parents=True, exist_ok=True)
    if media_ctx is None:
        media_ctx = {}
    results = []
    total_messages = 0
    total_written = 0
    media_totals = {
        "images_extracted": 0,
        "images_cached": 0,
        "images_unavailable": 0,
        "images_ocr": 0,
        "images_wxgf_converted": 0,
        "files_extracted": 0,
        "files_cached": 0,
        "files_unavailable": 0,
        "errors": 0,
    }
    for target in targets:
        username = target["username"]
        display = target["display_name"]
        ctype = target["type"]
        folder = target["folder"]
        t_since = target["since"]
        t_until = target["until"]
        t_state = state["targets"].setdefault(username, {})
        t_state["display_name"] = display
        t_state["type"] = ctype
        t_state["folder"] = folder
        t_state.setdefault("files", {})
        try:
            start_ts = day_start_ts(t_since)
            end_ts = day_end_ts(t_until)
            raw = _fetch_raw_messages(db, username, start_ts, end_ts)
            messages = _normalize_messages(db, raw, contacts_by_username, config, ctype)
        except Exception as exc:
            raise RuntimeError(f"采集目标 {display} 失败：{type(exc).__name__}: {str(exc)[:200]}") from exc

        media_summary = _extract_media_messages(db, media_ctx, username, messages, output_dir, folder, t_state, config, run_ts)
        for key in (
            "images_extracted", "images_cached", "images_unavailable", "images_ocr", "images_wxgf_converted",
            "files_extracted", "files_cached", "files_unavailable",
        ):
            media_totals[key] += int(media_summary.get(key) or 0)
        media_totals["errors"] += len(media_summary.get("errors") or [])

        by_day: dict[str, list[dict]] = {}
        for message in messages:
            by_day.setdefault(message["date"], []).append(message)
        file_entries: list[dict] = []
        warnings: list[str] = []
        for day in sorted(by_day):
            entry, warns = _write_daily_file(output_dir, t_state, folder, day, by_day[day], run_ts)
            file_entries.append(entry)
            warnings.extend(warns)
            if entry["status"] in ("created", "updated", "conflict_copy"):
                total_written += 1

        range_file = None
        range_status = None
        if mode == "range":
            since_str = date_to_str(t_since)
            until_str = date_to_str(t_until)
            content = render_range(display, ctype, since_str, until_str, messages, exported_at=run_ts)
            exports_dir = output_dir / EXPORTS_DIRNAME
            exports_dir.mkdir(parents=True, exist_ok=True)
            base_name = f"{folder}_{since_str}_{until_str}"
            candidate = exports_dir / f"{base_name}.md"
            if candidate.exists():
                try:
                    existing = candidate.read_text(encoding="utf-8")
                except Exception:
                    existing = None
                if existing is not None and _without_exported_at(existing) == _without_exported_at(content):
                    range_file = str(candidate)
                    range_status = "unchanged"
                else:
                    candidate = unique_snapshot_path(exports_dir, base_name)
                    atomic_write_text(candidate, content)
                    range_file = str(candidate)
                    range_status = "created"
                    total_written += 1
            else:
                atomic_write_text(candidate, content)
                range_file = str(candidate)
                range_status = "created"
                total_written += 1

        _index_messages(output_dir, username, display, ctype, folder, messages, run_ts)
        summary_info = {}
        if config.get("generateSummaries", True):
            summary_info = _generate_summaries(output_dir, username, display, ctype, folder, t_since, t_until, run_ts)
        alerts_info = {"new": 0, "enabled": bool(config.get("alertsEnabled", True))}
        if alerts_info["enabled"]:
            alerts_info = _evaluate_alerts(output_dir, username, display, messages, config, run_ts)

        t_state["last_until"] = date_to_str(t_until)
        t_state["last_run"] = run_ts
        save_state(output_dir, state)
        total_messages += len(messages)
        results.append({
            "target": display,
            "target_ref": mask_username(username),
            "type": ctype,
            "folder": folder,
            "since": date_to_str(t_since),
            "until": date_to_str(t_until),
            "message_count": len(messages),
            "files": file_entries,
            "range_file": range_file,
            "range_status": range_status,
            "warnings": warnings,
            "conflicts": [e["conflict_file"] for e in file_entries if e.get("conflict_file")],
            "media": media_summary,
            "summaries": summary_info,
            "alerts": alerts_info,
        })

    manifest = {
        "run_at": run_ts,
        "mode": mode,
        "targets": [
            {
                "target": r["target"],
                "target_ref": r["target_ref"],
                "since": r["since"],
                "until": r["until"],
                "message_count": r["message_count"],
                "files_written": sum(1 for f in r["files"] if f["status"] in ("created", "updated", "conflict_copy"))
                + (1 if r.get("range_status") == "created" else 0),
                "media": r.get("media"),
            }
            for r in results
        ],
        "total_messages": total_messages,
        "total_files_written": total_written,
        "media_totals": media_totals,
    }
    if record_manifest:
        try:
            append_manifest(output_dir, manifest)
        except Exception:
            pass
    return {
        "mode": mode,
        "output_dir": str(output_dir),
        "results": results,
        "total_messages": total_messages,
        "total_files_written": total_written,
        "media_totals": media_totals,
    }


def cmd_collect(payload: dict) -> dict:
    args = _args(payload)
    config = _config(payload)
    output_dir: Path = config["outputDir"]
    mode = str(args.get("mode") or "daily")
    if mode not in ("daily", "range"):
        return _fail("invalid_args", "mode 只能是 daily 或 range")
    try:
        state = load_state(output_dir)
    except Exception as exc:
        return _fail("invalid_state", str(exc))
    try:
        since_arg = parse_date(args.get("since"), "since")
        until_arg = parse_date(args.get("until"), "until")
    except ValueError as exc:
        return _fail("invalid_args", str(exc))
    today = today_local()
    if until_arg is None:
        until_arg = today
    if since_arg is not None and since_arg > until_arg:
        return _fail("invalid_args", "since 不能晚于 until")
    try:
        db = _open_db(config)
    except Exception as exc:
        return _fail("wechat_unavailable", f"无法读取微信数据：{type(exc).__name__}", detail=str(exc)[:200])
    try:
        result = _perform_collect(
            db,
            config,
            state,
            output_dir,
            args.get("targets"),
            since_arg,
            until_arg,
            mode=mode,
        )
    except SinceRequiredError as exc:
        return _fail("since_required", str(exc))
    except ValueError as exc:
        return _fail("target_error", str(exc))
    except RuntimeError as exc:
        return _fail("collect_failed", str(exc)[:400])
    except Exception as exc:
        return _fail("collect_failed", f"{type(exc).__name__}: {str(exc)[:300]}")
    return _ok(**result)


def cmd_status(payload: dict) -> dict:
    config = _config(payload)
    output_dir: Path = config["outputDir"]
    try:
        state = load_state(output_dir)
    except Exception as exc:
        return _fail("invalid_state", str(exc))
    rows = []
    for username, st in (state.get("targets") or {}).items():
        if not isinstance(st, dict):
            continue
        files = st.get("files") if isinstance(st.get("files"), dict) else {}
        days = sorted(k for k in files.keys() if isinstance(k, str))
        message_count = 0
        for value in files.values():
            if isinstance(value, dict):
                try:
                    message_count += int(value.get("message_count") or 0)
                except (TypeError, ValueError):
                    pass
        media_state = st.get("media") if isinstance(st.get("media"), dict) else {}
        media_counts = {"images_extracted": 0, "files_extracted": 0, "unavailable": 0, "error": 0}
        for value in media_state.values():
            if not isinstance(value, dict):
                continue
            status = value.get("status")
            kind = value.get("kind")
            if status == "extracted" and kind == "image":
                media_counts["images_extracted"] += 1
            elif status == "extracted" and kind == "file":
                media_counts["files_extracted"] += 1
            elif status == "unavailable":
                media_counts["unavailable"] += 1
            elif status == "error":
                media_counts["error"] += 1
        rows.append({
            "target": st.get("display_name") or username,
            "target_ref": mask_username(str(username)),
            "type": st.get("type") or ("group" if str(username).endswith("@chatroom") else "friend"),
            "folder": st.get("folder") or "",
            "last_until": st.get("last_until"),
            "last_run": st.get("last_run"),
            "archived_days": len(days),
            "first_archived_day": days[0] if days else None,
            "last_archived_day": days[-1] if days else None,
            "message_count": message_count,
            "media": media_counts,
        })
    rows.sort(key=lambda r: (r["target"], r["target_ref"]))
    return _ok(output_dir=str(output_dir), targets=rows)


def cmd_monitor(payload: dict) -> int:
    """Long-running watcher: poll the local database and archive new messages."""
    args = _args(payload)
    config = _config(payload)
    interval_raw = args.get("intervalSeconds") or payload.get("intervalSeconds") or 10
    try:
        interval = float(interval_raw)
    except (TypeError, ValueError):
        interval = 10.0
    interval = max(1.0, min(interval, 604800.0))
    try:
        initial_since = parse_date(args.get("initialSince") or config.get("since") or "", "since")
    except ValueError:
        initial_since = None
    if initial_since is None:
        initial_since = today_local()
    parent_pid = args.get("parentPid")
    output_dir: Path = config["outputDir"]
    cache_dir: Path = config["cacheDir"]
    cache_dir.mkdir(parents=True, exist_ok=True)
    status_path = cache_dir / "watcher-status.json"
    log_path = cache_dir / "watcher.log"
    started_at = now_iso()
    status: dict[str, Any] = {
        "running": True,
        "pid": os.getpid(),
        "parent_pid": parent_pid,
        "started_at": started_at,
        "interval_seconds": interval,
        "cycle_count": 0,
        "last_cycle_at": None,
        "next_cycle_at": None,
        "last_cycle_ok": None,
        "last_error": None,
        "last_message_count": 0,
        "last_files_written": 0,
        "last_media": {},
        "last_results": [],
        "initial_since": date_to_str(initial_since),
        "target_count": len(config.get("targets") or []),
    }

    def write_status(**fields: Any) -> None:
        status.update(fields)
        try:
            atomic_write_text(status_path, json.dumps(status, ensure_ascii=False, indent=2) + "\n")
        except Exception:
            pass

    def log(message: str) -> None:
        try:
            with log_path.open("a", encoding="utf-8", newline="\n") as handle:
                handle.write(f"{now_iso()} {message}\n")
        except Exception:
            pass
        try:
            print(message, file=sys.stderr)
        except Exception:
            pass

    try:
        import psutil  # type: ignore
    except Exception:
        psutil = None

    def parent_alive() -> bool:
        if not parent_pid or psutil is None:
            return True
        try:
            return psutil.pid_exists(int(parent_pid))
        except Exception:
            return True

    write_status()
    log(f"monitor started pid={os.getpid()} interval={interval}s parent={parent_pid} initial_since={date_to_str(initial_since)}")
    db = None
    media_ctx: dict = {}
    try:
        while True:
            if not parent_alive():
                log("parent process gone; monitor exiting")
                break
            cycle_at = now_iso()
            cycle_number = int(status.get("cycle_count") or 0) + 1
            try:
                if db is None:
                    db = _open_db(config)
                state = load_state(output_dir)
                contacts = _list_contacts(db)
                result = _perform_collect(
                    db,
                    config,
                    state,
                    output_dir,
                    config.get("targets"),
                    None,
                    today_local(),
                    mode="daily",
                    initial_since=initial_since,
                    contacts=contacts,
                    media_ctx=media_ctx,
                    record_manifest=False,
                )
                summary = [
                    {
                        "target": item["target"],
                        "since": item["since"],
                        "until": item["until"],
                        "message_count": item["message_count"],
                        "media": item.get("media") or {},
                    }
                    for item in result.get("results", [])
                ]
                next_at = (dt.datetime.now(TZ).replace(microsecond=0) + dt.timedelta(seconds=interval)).isoformat()
                write_status(
                    cycle_count=cycle_number,
                    last_cycle_at=cycle_at,
                    next_cycle_at=next_at,
                    last_cycle_ok=True,
                    last_error=None,
                    last_message_count=result.get("total_messages", 0),
                    last_files_written=result.get("total_files_written", 0),
                    last_media=result.get("media_totals", {}),
                    last_results=summary,
                )
            except SinceRequiredError as exc:
                write_status(
                    cycle_count=cycle_number,
                    last_cycle_at=cycle_at,
                    last_cycle_ok=False,
                    last_error="首次采集需要起始日期：" + "、".join(exc.names),
                    last_message_count=0,
                    last_files_written=0,
                )
            except ValueError as exc:
                write_status(
                    cycle_count=cycle_number,
                    last_cycle_at=cycle_at,
                    last_cycle_ok=False,
                    last_error=str(exc)[:300],
                    last_message_count=0,
                    last_files_written=0,
                )
            except Exception as exc:
                db = None
                media_ctx.clear()
                log(f"cycle error: {type(exc).__name__}: {str(exc)[:200]}")
                write_status(
                    cycle_count=cycle_number,
                    last_cycle_at=cycle_at,
                    last_cycle_ok=False,
                    last_error=f"{type(exc).__name__}: {str(exc)[:240]}",
                    last_message_count=0,
                    last_files_written=0,
                )
            next_at = (dt.datetime.now(TZ).replace(microsecond=0) + dt.timedelta(seconds=interval)).isoformat()
            write_status(next_cycle_at=next_at)
            deadline = time.time() + interval
            while time.time() < deadline:
                if not parent_alive():
                    break
                time.sleep(min(0.5, max(0.05, deadline - time.time())))
            if not parent_alive():
                log("parent process gone; monitor exiting")
                break
    except KeyboardInterrupt:
        pass
    finally:
        write_status(running=False, stopped_at=now_iso(), next_cycle_at=None)
        log("monitor stopped")
    return 0


def main() -> int:
    try:
        raw = sys.stdin.buffer.read().decode("utf-8")
        payload = json.loads(raw) if raw.strip() else {}
    except Exception as exc:
        _emit(_fail("invalid_request", f"无法解析请求：{type(exc).__name__}"))
        return 0
    command = payload.get("command")
    try:
        if command == "doctor":
            result = cmd_doctor(payload)
        elif command == "find":
            result = cmd_find(payload)
        elif command == "collect":
            result = cmd_collect(payload)
        elif command == "status":
            result = cmd_status(payload)
        elif command == "accounts":
            result = cmd_accounts(payload)
        elif command == "catalog":
            result = cmd_catalog(payload)
        elif command == "search":
            result = cmd_search(payload)
        elif command == "summarize":
            result = cmd_summarize(payload)
        elif command == "alerts":
            result = cmd_alerts(payload)
        elif command == "alerts_preview":
            result = cmd_alerts_preview(payload)
        elif command == "alerts_read":
            result = cmd_alerts_read(payload)
        elif command == "alerts_rescan":
            result = cmd_alerts_rescan(payload)
        elif command == "alerts_archive":
            result = cmd_alerts_archive(payload)
        elif command == "alerts_restore":
            result = cmd_alerts_restore(payload)
        elif command == "alerts_delete":
            result = cmd_alerts_delete(payload)
        elif command == "alerts_archive_delete":
            result = cmd_alerts_archive_delete(payload)
        elif command == "task_set":
            result = cmd_task_set(payload)
        elif command == "task_create":
            result = cmd_task_create(payload)
        elif command == "task_update":
            result = cmd_task_update(payload)
        elif command == "task_delete":
            result = cmd_task_delete(payload)
        elif command == "task_archive":
            result = cmd_task_archive(payload)
        elif command == "task_archive_list":
            result = cmd_task_archive_list(payload)
        elif command == "task_restore":
            result = cmd_task_restore(payload)
        elif command == "task_archive_delete":
            result = cmd_task_archive_delete(payload)
        elif command == "dashboard":
            result = cmd_dashboard(payload)
        elif command == "due_reminders":
            result = cmd_due_reminders(payload)
        elif command == "reminder_mark":
            result = cmd_reminder_mark(payload)
        elif command == "report":
            result = cmd_report(payload)
        elif command == "excel_export":
            result = cmd_excel_export(payload)
        elif command == "report_bundle":
            result = cmd_report_bundle(payload)
        elif command == "save_ai_report":
            result = cmd_save_ai_report(payload)
        elif command == "digest":
            result = cmd_digest(payload)
        elif command == "ding_push":
            result = cmd_ding_push(payload)
        elif command == "attachments":
            result = cmd_attachments(payload)
        elif command == "attachment_ocr":
            result = cmd_attachment_ocr(payload)
        elif command == "attachment_export":
            result = cmd_attachment_export(payload)
        elif command == "backup":
            result = cmd_backup(payload)
        elif command == "restore":
            result = cmd_restore(payload)
        elif command == "reindex":
            result = cmd_reindex(payload)
        elif command == "archive_health":
            result = cmd_archive_health(payload)
        elif command == "backfill":
            result = cmd_backfill(payload)
        elif command == "ocr":
            result = cmd_ocr(payload)
        elif command == "monitor":
            return cmd_monitor(payload)
        else:
            result = _fail("unknown_command", f"未知命令：{command!r}")
    except ValueError as exc:
        result = _fail("invalid_args", str(exc))
    except Exception as exc:
        result = _fail("internal_error", f"{type(exc).__name__}: {str(exc)[:400]}")
    _emit(result)
    return 0


def _emit(result: dict) -> None:
    _REAL_STDOUT.write(json.dumps(result, ensure_ascii=False) + "\n")
    _REAL_STDOUT.flush()


if __name__ == "__main__":
    raise SystemExit(main())
