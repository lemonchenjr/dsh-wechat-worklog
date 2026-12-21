"""Offline unit tests for archive_core and sidecar rendering helpers."""
from __future__ import annotations

import datetime as dt
import sys
import tempfile
import unittest
from pathlib import Path

PLUGIN_DIR = Path(__file__).resolve().parent.parent
PY_DIR = PLUGIN_DIR / "python"
if str(PY_DIR) not in sys.path:
    sys.path.insert(0, str(PY_DIR))

import archive_core as core  # noqa: E402

# Importing the sidecar redirects sys.stdout to stderr; unittest already writes
# its report to stderr, so keep it and restore stdout afterwards.
import wechat_archive as sidecar  # noqa: E402


class DateAndNameTests(unittest.TestCase):
    def test_parse_date_ok_and_empty(self):
        self.assertEqual(core.parse_date("2026-12-21", "since"), dt.date(2026, 12, 21))
        self.assertIsNone(core.parse_date("", "since"))
        self.assertIsNone(core.parse_date(None, "since"))

    def test_parse_date_rejects_bad_formats(self):
        for bad in ("2026/12/21", "2026-13-01", "2026-1-1", "yesterday", 20261221):
            with self.assertRaises(ValueError):
                core.parse_date(bad, "since")

    def test_day_bounds_are_inclusive_local(self):
        day = dt.date(2026, 12, 21)
        start = core.day_start_ts(day)
        end = core.day_end_ts(day)
        self.assertEqual(end - start, 86399)
        self.assertEqual(dt.datetime.fromtimestamp(start, core.TZ).strftime("%Y-%m-%d %H:%M:%S"), "2026-12-21 00:00:00")
        self.assertEqual(dt.datetime.fromtimestamp(end, core.TZ).strftime("%Y-%m-%d %H:%M:%S"), "2026-12-21 23:59:59")

    def test_sanitize_filename(self):
        self.assertEqual(core.sanitize_filename('a<b>c:d"e/f\\g|h?i*j'), "a_b_c_d_e_f_g_h_i_j")
        self.assertEqual(core.sanitize_filename("  name.  "), "name")
        self.assertEqual(core.sanitize_filename("", fallback="chat"), "chat")
        self.assertLessEqual(len(core.sanitize_filename("x" * 200, max_len=50)), 50)

    def test_mask_username(self):
        self.assertEqual(core.mask_username("58199703427@chatroom"), "5819…room")
        self.assertEqual(core.mask_username("short"), "***")


class PlaceholderTests(unittest.TestCase):
    def test_text_keeps_content_and_cleans_controls(self):
        self.assertEqual(core.message_placeholder("文本", "hello\x00world"), "helloworld")
        self.assertEqual(core.message_placeholder("文本", "line1\nline2"), "line1\nline2")
        self.assertEqual(core.message_placeholder("文本", ""), "[文本]")

    def test_non_text_placeholders(self):
        self.assertEqual(core.message_placeholder("图片", "<msg/>"), "[图片]")
        self.assertEqual(core.message_placeholder("语音", ""), "[语音]")
        self.assertEqual(core.message_placeholder("视频", ""), "[视频]")
        self.assertEqual(core.message_placeholder("系统消息", ""), "[系统消息]")
        self.assertEqual(core.message_placeholder("未知类型", "raw"), "[未知类型]")

    def test_file_title_extraction(self):
        xml = '<appmsg><title>承台配筋.dwg</title><type>6</type></appmsg>'
        self.assertEqual(core.message_placeholder("文件/链接/卡片", xml), "[文件/链接/卡片: 承台配筋.dwg]")
        xml2 = '<msg filename="report.pdf"/>'
        self.assertEqual(core.message_placeholder("文件/链接/卡片", xml2), "[文件/链接/卡片: report.pdf]")

    def test_strip_group_sender_prefix(self):
        kw = dict(mtype="文本", sender_username="wxid_abc123", chat_type="group")
        self.assertEqual(sidecar._strip_group_sender_prefix("wxid_abc123:\nhello", **kw), "hello")
        self.assertEqual(sidecar._strip_group_sender_prefix("wxid_abc123: hello", **kw), "hello")
        self.assertEqual(sidecar._strip_group_sender_prefix("wxid_other:\nhello", **kw), "hello")
        # arbitrary user-looking prefixes are not stripped
        self.assertEqual(sidecar._strip_group_sender_prefix("time: 10:30", **kw), "time: 10:30")
        # friend chats are untouched
        self.assertEqual(sidecar._strip_group_sender_prefix("wxid_abc123:\nhello", mtype="文本", sender_username="wxid_abc123", chat_type="friend"), "wxid_abc123:\nhello")


class RenderTests(unittest.TestCase):
    def _msgs(self):
        return [
            {
                "date": "2026-12-21", "time": "09:15", "sender": "张三", "text": "下午三点前给",
                "sort_seq": 2, "local_id": 8, "shard": "message__message_0.db", "create_time": 1797820500,
            },
            {
                "date": "2026-12-21", "time": "09:12", "sender": "李四", "text": "图纸\n第二行",
                "sort_seq": 1, "local_id": 7, "shard": "message__message_0.db", "create_time": 1797820320,
            },
        ]

    def test_render_daily_sorted_and_frontmatter(self):
        text = core.render_daily("项目群", "group", "2026-12-21", self._msgs(), exported_at="2026-12-21T10:00:00+08:00")
        self.assertTrue(text.startswith("---\nchat: \"项目群\"\nchat_type: \"group\"\ndate: 2026-12-21\n"))
        self.assertIn("message_count: 2", text)
        self.assertIn("exported_at: \"2026-12-21T10:00:00+08:00\"", text)
        pos_first = text.index("李四")
        pos_second = text.index("张三")
        self.assertLess(pos_first, pos_second)
        self.assertIn("- **09:12 李四**：图纸\n  第二行", text)

    def test_render_range_groups_by_day(self):
        msgs = self._msgs()
        msgs.append({
            "date": "2026-12-20", "time": "10:00", "sender": "王五", "text": "昨天",
            "sort_seq": 0, "local_id": 1, "shard": "s", "create_time": 1797735000,
        })
        text = core.render_range("项目群", "group", "2026-12-20", "2026-12-21", msgs, exported_at="2026-12-21T10:00:00+08:00")
        self.assertIn("since: 2026-12-20", text)
        self.assertIn("until: 2026-12-21", text)
        self.assertIn("## 2026-12-20", text)
        self.assertIn("## 2026-12-21", text)
        self.assertLess(text.index("## 2026-12-20"), text.index("## 2026-12-21"))

    def test_render_range_empty(self):
        text = core.render_range("项目群", "group", "2026-12-20", "2026-12-21", [], exported_at="x")
        self.assertIn("_所选范围内没有消息。_", text)


class StateAndWriteTests(unittest.TestCase):
    def test_state_roundtrip(self):
        with tempfile.TemporaryDirectory() as td:
            out = Path(td)
            state = core.load_state(out)
            self.assertEqual(state, {"version": 1, "targets": {}})
            state["targets"]["u"] = {"folder": "x", "files": {}, "last_until": "2026-12-21"}
            core.save_state(out, state)
            self.assertEqual(core.load_state(out)["targets"]["u"]["last_until"], "2026-12-21")

    def test_unique_snapshot_path(self):
        with tempfile.TemporaryDirectory() as td:
            d = Path(td)
            self.assertEqual(core.unique_snapshot_path(d, "a").name, "a.md")
            (d / "a.md").write_text("x", encoding="utf-8")
            self.assertEqual(core.unique_snapshot_path(d, "a").name, "a_2.md")

    def test_write_daily_unchanged_update_and_conflict(self):
        with tempfile.TemporaryDirectory() as td:
            out = Path(td)
            target_state = {"display_name": "项目群", "type": "group", "folder": "项目群", "files": {}}
            msg = {
                "date": "2026-12-21", "time": "09:00", "sender": "甲", "text": "第一版",
                "sort_seq": 1, "local_id": 1, "shard": "s", "create_time": 1797820800,
            }
            entry, warns = sidecar._write_daily_file(out, target_state, "项目群", "2026-12-21", [msg], "2026-12-21T10:00:00+08:00")
            self.assertEqual(entry["status"], "created")
            path = out / "项目群" / "2026-12-21.md"
            self.assertTrue(path.exists())
            # Re-run with a later exported_at: content is same modulo exported_at => unchanged.
            entry, _ = sidecar._write_daily_file(out, target_state, "项目群", "2026-12-21", [msg], "2026-12-21T11:00:00+08:00")
            self.assertEqual(entry["status"], "unchanged")
            # New message => state hash matches the existing file, so safe to update.
            msg2 = dict(msg, text="第二版", sort_seq=2, local_id=2, create_time=1797820860)
            entry, _ = sidecar._write_daily_file(out, target_state, "项目群", "2026-12-21", [msg, msg2], "2026-12-21T12:00:00+08:00")
            self.assertEqual(entry["status"], "updated")
            self.assertIn("第二版", path.read_text(encoding="utf-8"))
            # External edit protects the edited file and writes a conflict copy.
            path.write_text("MY HAND EDIT\n", encoding="utf-8")
            msg3 = dict(msg, text="第三版", sort_seq=3, local_id=3, create_time=1797820920)
            entry, warns = sidecar._write_daily_file(out, target_state, "项目群", "2026-12-21", [msg, msg2, msg3], "2026-12-21T13:00:00+08:00")
            self.assertEqual(entry["status"], "conflict_copy")
            self.assertEqual(path.read_text(encoding="utf-8"), "MY HAND EDIT\n")
            self.assertTrue(Path(entry["conflict_file"]).exists())
            self.assertTrue(warns)


if __name__ == "__main__":
    unittest.main(verbosity=2)
