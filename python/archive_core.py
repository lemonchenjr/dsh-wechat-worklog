"""Pure helpers for the WeChat -> Markdown archive plugin.

This module deliberately has no dependency on wechatauto so that rendering,
date handling and state helpers can be unit-tested offline.
"""
from __future__ import annotations

import datetime as dt
import hashlib
import json
import os
import re
import tempfile
from pathlib import Path
from typing import Any, Iterable

TZ = dt.timezone(dt.timedelta(hours=8), "Asia/Shanghai")
DATE_FMT = "%Y-%m-%d"
TIME_FMT = "%H:%M"
STATE_DIRNAME = "_state"
STATE_FILENAME = "state.json"
MANIFEST_FILENAME = "manifest.jsonl"
EXPORTS_DIRNAME = "exports"
CONFLICTS_DIRNAME = "conflicts"
SUPPORTED_WECHAT = "4.2.1.11"
SUPPORTED_LIBRARY = "1.3.0.12"

SYSTEM_USERS = {
    "filehelper",
    "weixin",
    "fmessage",
    "floatbottle",
    "qmessage",
    "newsapp",
    "medianote",
    "qqmail",
    "tmessage",
    "weibo",
    "notifymessage",
}

TEXT_TYPES = {"文本"}
SYSTEM_TYPES = {"系统消息", "系统提示", "系统通知"}


def now_datetime() -> dt.datetime:
    return dt.datetime.now(TZ).replace(microsecond=0)


def now_iso() -> str:
    return now_datetime().isoformat()


def today_local() -> dt.date:
    return now_datetime().date()


def parse_date(value: Any, field: str = "date") -> dt.date | None:
    """Parse a strict YYYY-MM-DD date. Empty/None returns None."""
    if value is None:
        return None
    if not isinstance(value, str):
        raise ValueError(f"{field} 必须是 YYYY-MM-DD 字符串")
    text = value.strip()
    if not text:
        return None
    try:
        parsed = dt.datetime.strptime(text, DATE_FMT).date()
    except ValueError as exc:
        raise ValueError(f"{field} 格式错误，必须是 YYYY-MM-DD：{value!r}") from exc
    if parsed.strftime(DATE_FMT) != text:
        raise ValueError(f"{field} 格式错误，必须是 YYYY-MM-DD：{value!r}")
    return parsed


def day_start_ts(day: dt.date) -> int:
    return int(dt.datetime(day.year, day.month, day.day, tzinfo=TZ).timestamp())


def day_end_ts(day: dt.date) -> int:
    return day_start_ts(day + dt.timedelta(days=1)) - 1


def date_to_str(day: dt.date) -> str:
    return day.strftime(DATE_FMT)


def mask_username(username: str) -> str:
    text = username or ""
    if len(text) <= 6:
        return "***"
    return f"{text[:4]}…{text[-4:]}"


def sanitize_filename(name: str, fallback: str = "chat", max_len: int = 80) -> str:
    text = (name or "").strip()
    text = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", text)
    text = re.sub(r"\s+", " ", text).strip(" .")
    if not text:
        text = fallback
    if len(text) > max_len:
        text = text[:max_len].rstrip(" .")
    return text or fallback


def yaml_string(value: Any) -> str:
    return json.dumps(str(value), ensure_ascii=False)


def sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def sha256_file(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def atomic_write_text(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=path.name + ".", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(text)
        os.replace(tmp_name, path)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def load_state(output_dir: Path) -> dict:
    state_path = output_dir / STATE_DIRNAME / STATE_FILENAME
    if not state_path.exists():
        return {"version": 1, "targets": {}}
    try:
        data = json.loads(state_path.read_text(encoding="utf-8"))
    except Exception as exc:
        raise ValueError(f"状态文件损坏或无法读取：{state_path}（{type(exc).__name__}）") from exc
    if not isinstance(data, dict) or not isinstance(data.get("targets"), dict):
        raise ValueError(f"状态文件格式无效：{state_path}")
    data.setdefault("version", 1)
    return data


def save_state(output_dir: Path, state: dict) -> None:
    state_path = output_dir / STATE_DIRNAME / STATE_FILENAME
    atomic_write_text(state_path, json.dumps(state, ensure_ascii=False, indent=2) + "\n")


def append_manifest(output_dir: Path, record: dict) -> None:
    path = output_dir / STATE_DIRNAME / MANIFEST_FILENAME
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8", newline="\n") as handle:
        handle.write(json.dumps(record, ensure_ascii=False) + "\n")


def _extract_title(content: str) -> str:
    if not isinstance(content, str):
        return ""
    for pattern in (
        r'<title>([^<]{1,200})</title>',
        r'(?:title|filename)\s*=\s*"([^"]{1,200})"',
        r"(?:title|filename)\s*=\s*'([^']{1,200})'",
    ):
        match = re.search(pattern, content)
        if match:
            value = match.group(1).strip()
            if value:
                return value
    return ""


def message_placeholder(mtype: str, content: Any) -> str:
    """Return safe Markdown body text for a WeChat message (text kept verbatim)."""
    type_name = str(mtype or "未知")
    text = content if isinstance(content, str) else ("" if content is None else str(content))
    if type_name in TEXT_TYPES:
        text = text.replace("\r\n", "\n").replace("\r", "\n")
        # WeChat sometimes prefixes group messages with an XML-ish wrapper; keep
        # plain text only when the decoded content is still readable text.
        cleaned = "".join(ch for ch in text if ch == "\n" or ch == "\t" or ord(ch) >= 32)
        return cleaned.strip("\n") or "[文本]"
    title = _extract_title(text)
    if type_name == "图片":
        return "[图片]"
    if type_name == "语音":
        return "[语音]"
    if type_name == "视频":
        return "[视频]"
    if type_name == "动画表情":
        return "[动画表情]"
    if type_name == "表情":
        return "[表情]"
    if type_name in ("文件/链接/卡片", "文件", "链接", "卡片"):
        return f"[文件/链接/卡片: {title}]" if title else "[文件/链接/卡片]"
    if type_name in SYSTEM_TYPES:
        return "[系统消息]"
    if type_name in ("撤回消息",):
        return "[撤回消息]"
    if type_name in ("合并转发", "聊天记录"):
        return "[合并转发]" if title == "" else f"[合并转发: {title}]"
    if type_name in ("位置", "位置分享"):
        return "[位置]"
    if type_name in ("名片", "个人名片"):
        return "[名片]"
    if type_name in ("转账", "红包"):
        return f"[{type_name}]"
    if type_name in ("音视频通话",):
        return "[音视频通话]"
    if title:
        return f"[{type_name}: {title}]"
    return f"[{type_name}]"


def normalize_message(raw: dict, sender_name: str, own: bool = False) -> dict:
    mtype = str(raw.get("type") or "未知")
    text = message_placeholder(mtype, raw.get("content"))
    ts = int(raw.get("create_time") or 0)
    local_dt = dt.datetime.fromtimestamp(ts, TZ) if ts else dt.datetime(1970, 1, 1, tzinfo=TZ)
    return {
        "date": local_dt.strftime(DATE_FMT),
        "time": local_dt.strftime(TIME_FMT),
        "sender": sender_name or "未知发送者",
        "type": mtype,
        "text": text,
        "own": bool(own),
        "server_id": raw.get("server_id"),
        "md5": raw.get("md5"),
        "local_id": raw.get("local_id"),
        "sort_seq": raw.get("sort_seq"),
        "shard": raw.get("shard") or "",
        "create_time": ts,
    }


def _format_bullet(message: dict) -> str:
    text = str(message.get("text") or "")
    lines = text.split("\n")
    first = lines[0] if lines else ""
    head = f"- **{message.get('time', '')} {message.get('sender', '未知发送者')}**：{first}"
    if len(lines) == 1:
        return head
    rest = "\n".join(("  " + line) if line else "  " for line in lines[1:])
    return head + "\n" + rest


def render_daily(chat_name: str, chat_type: str, day: str, messages: list[dict], exported_at: str | None = None) -> str:
    exported_at = exported_at or now_iso()
    ordered = sorted(messages, key=lambda m: (m.get("sort_seq") or 0, m.get("local_id") or 0, m.get("shard") or ""))
    lines = [
        "---",
        f"chat: {yaml_string(chat_name)}",
        f"chat_type: {yaml_string(chat_type)}",
        f"date: {day}",
        "timezone: Asia/Shanghai",
        f"message_count: {len(ordered)}",
        f"exported_at: {yaml_string(exported_at)}",
        "---",
        "",
        f"# {chat_name} · {day}",
        "",
    ]
    lines.extend(_format_bullet(m) for m in ordered)
    if not ordered:
        lines.append("_当日没有消息。_")
    return "\n".join(lines) + "\n"


def render_range(
    chat_name: str,
    chat_type: str,
    since: str,
    until: str,
    messages: list[dict],
    exported_at: str | None = None,
) -> str:
    exported_at = exported_at or now_iso()
    ordered = sorted(messages, key=lambda m: (m.get("create_time") or 0, m.get("sort_seq") or 0, m.get("local_id") or 0, m.get("shard") or ""))
    lines = [
        "---",
        f"chat: {yaml_string(chat_name)}",
        f"chat_type: {yaml_string(chat_type)}",
        f"since: {since}",
        f"until: {until}",
        "timezone: Asia/Shanghai",
        f"message_count: {len(ordered)}",
        f"exported_at: {yaml_string(exported_at)}",
        "---",
        "",
        f"# {chat_name} · 聊天记录（{since} 至 {until}）",
        "",
    ]
    if not ordered:
        lines.append("_所选范围内没有消息。_")
    current_day = None
    for message in ordered:
        day = message.get("date") or ""
        if day != current_day:
            if current_day is not None:
                lines.append("")
            lines.append(f"## {day}")
            lines.append("")
            current_day = day
        lines.append(_format_bullet(message))
    return "\n".join(lines) + "\n"


def unique_snapshot_path(exports_dir: Path, base_name: str, suffix: str = ".md") -> Path:
    exports_dir.mkdir(parents=True, exist_ok=True)
    candidate = exports_dir / f"{base_name}{suffix}"
    index = 2
    while candidate.exists():
        candidate = exports_dir / f"{base_name}_{index}{suffix}"
        index += 1
    return candidate


def encode_json(data: dict) -> str:
    return json.dumps(data, ensure_ascii=False)
