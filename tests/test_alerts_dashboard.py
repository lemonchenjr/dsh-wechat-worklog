import datetime as dt
import json
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

PLUGIN_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PLUGIN_DIR / "python"))
import wechat_archive as wa  # noqa: E402


class AlertAndDashboardTests(unittest.TestCase):
    def _fixture(self, out: Path) -> tuple[list[dict], str]:
        today = wa.today_local()
        yesterday = today - dt.timedelta(days=1)
        today_s = wa.date_to_str(today)
        yesterday_s = wa.date_to_str(yesterday)
        messages = [
            {
                "local_id": 1, "shard": "message_0.db", "date": today_s, "time": "09:00",
                "create_time": 1797814800, "sender": "张三", "sender_username": "u1", "own": False,
                "type": "文本", "text": "请明天前提交承台配筋图纸，验收前确认",
            },
            {
                "local_id": 2, "shard": "message_0.db", "date": today_s, "time": "09:05",
                "create_time": 1797815100, "sender": "张三", "sender_username": "u1", "own": False,
                "type": "文本", "text": "周末一起吃饭",
            },
            {
                "local_id": 3, "shard": "message_0.db", "date": today_s, "time": "09:10",
                "create_time": 1797815400, "sender": "李四", "sender_username": "u2", "own": False,
                "type": "文本", "text": "这里有个风险，付款需要复核",
            },
            {
                "local_id": 4, "shard": "message_0.db", "date": yesterday_s, "time": "10:00",
                "create_time": 1797722400, "sender": "李四", "sender_username": "u2", "own": False,
                "type": "图片", "text": "[图片](images/a.jpg)", "media_rel": "images/a.jpg",
                "ocr_text": "会议纪要：请明天前报审资料",
            },
            {
                "local_id": 5, "shard": "message_0.db", "date": yesterday_s, "time": "10:10",
                "create_time": 1797723000, "sender": "王五", "sender_username": "u5", "own": False,
                "type": "文本", "text": f"请于{yesterday_s}前提交资料，截止日期明确",
            },
        ]
        run_ts = "2026-12-21T12:00:00+08:00"
        wa._index_messages(out, "abc@chatroom", "测试群", "group", "测试群", messages, run_ts)
        return messages, run_ts

    def test_alert_evaluation_list_read_and_rescan(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            out = Path(td) / "archive"
            messages, run_ts = self._fixture(out)
            config = {
                "outputDir": str(out),
                "alertsEnabled": True,
                "alertKeywords": ["验收", "付款", "报审"],
                "alertExcludeKeywords": [],
            }
            info = wa._evaluate_alerts(out, "abc@chatroom", "测试群", messages, config, run_ts)
            self.assertEqual(info["new"], 3)
            listed = wa.cmd_alerts({"config": config, "args": {"limit": 20}})
            self.assertTrue(listed["ok"], listed)
            self.assertEqual(listed["total"], 3)
            self.assertEqual(listed["unread"], 3)
            keywords = sorted(item["keyword"] for item in listed["results"])
            self.assertEqual(keywords, ["付款", "报审", "验收"])
            first_id = listed["results"][0]["id"]
            read = wa.cmd_alerts_read({"config": config, "args": {"ids": [first_id]}})
            self.assertTrue(read["ok"], read)
            self.assertEqual(read["updated"], 1)
            self.assertEqual(read["unread"], 2)
            unread_again = wa.cmd_alerts_read({"config": config, "args": {"ids": [first_id], "read": False}})
            self.assertTrue(unread_again["ok"], unread_again)
            self.assertEqual(unread_again["updated"], 1)
            self.assertEqual(unread_again["unread"], 3)
            read_again = wa.cmd_alerts_read({"config": config, "args": {"ids": [first_id], "read": True}})
            self.assertTrue(read_again["ok"], read_again)
            self.assertEqual(read_again["updated"], 1)
            self.assertEqual(read_again["unread"], 2)
            excluded = {**config, "alertExcludeKeywords": ["复核"]}
            rescanned = wa.cmd_alerts_rescan({"config": excluded})
            self.assertTrue(rescanned["ok"], rescanned)
            self.assertEqual(rescanned["alerts"], 2)
            after = wa.cmd_alerts({"config": excluded, "args": {"limit": 20}})
            self.assertEqual(after["unread"], 2)
            self.assertNotIn("付款", [item["keyword"] for item in after["results"]])
            excluded_sender = {**excluded, "alertExcludeSenders": ["李四"]}
            no_sender = wa.cmd_alerts_rescan({"config": excluded_sender})
            self.assertTrue(no_sender["ok"], no_sender)
            self.assertEqual(no_sender["alerts"], 1)
            after_sender = wa.cmd_alerts({"config": excluded_sender, "args": {"limit": 20}})
            self.assertEqual(after_sender["unread"], 1)
            self.assertEqual([item["sender"] for item in after_sender["results"]], ["张三"])
            self.assertEqual([item["keyword"] for item in after_sender["results"]], ["验收"])

    def test_dashboard_todos_deadlines_and_completion(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            out = Path(td) / "archive"
            self._fixture(out)
            config = {"outputDir": str(out)}
            board = wa.cmd_dashboard({"config": config, "args": {"days": 30}})
            self.assertTrue(board["ok"], board)
            summary = board["summary"]
            self.assertEqual(summary["total_messages"], 5)
            self.assertEqual(summary["active_targets"], 1)
            self.assertEqual(summary["active_senders"], 3)
            self.assertEqual(summary["risk_count"], 1)
            self.assertGreaterEqual(summary["todo_open"], 3)
            self.assertEqual(summary["overdue"], 1)
            overdue_todo = next(item for item in board["todos"] if item["overdue"])
            self.assertIn("提交资料", overdue_todo["snippet"])
            self.assertTrue(board["monthly"])
            self.assertEqual(board["targets"][0]["target"], "测试群")

            first_key = next(item["key"] for item in board["todos"] if "承台配筋图纸" in item["snippet"])
            toggled = wa.cmd_task_set({"config": config, "args": {"key": first_key, "done": True}})
            self.assertTrue(toggled["ok"], toggled)
            board2 = wa.cmd_dashboard({"config": config, "args": {"days": 30}})
            done_todo = next(item for item in board2["todos"] if item["key"] == first_key)
            self.assertTrue(done_todo["done"])
            self.assertEqual(board2["summary"]["todo_done"], 1)
            self.assertEqual(board2["summary"]["todo_open"], summary["todo_open"] - 1)

    def test_rule_todos_ignore_mentions_acknowledgements_and_generic_chatter(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            out = Path(td) / "archive"
            today_s = wa.date_to_str(wa.today_local())
            texts = [
                "@王杰强",
                "收到，登记",
                "现在在镇里开会。",
                "明天下午到",
                "这里有个风险，付款需要复核",
                "请于今天前提交资料",
                "谁在附近，帮忙拍个照片 @张三",
                "申请采购砂浆王15箱",
                "现在有工人就马上安排处理",
            ]
            messages = [
                {
                    "local_id": i + 1, "shard": "message_0.db", "date": today_s, "time": f"09:{i:02d}",
                    "create_time": 1797810000 + i, "sender": "张三" if i % 2 == 0 else "李四",
                    "sender_username": f"u{i}", "own": False, "type": "文本", "text": text,
                }
                for i, text in enumerate(texts)
            ]
            wa._index_messages(out, "abc@chatroom", "测试群", "group", "测试群", messages, "2026-12-21T12:00:00+08:00")
            board = wa.cmd_dashboard({"config": {"outputDir": str(out)}, "args": {"days": 30}})
            self.assertTrue(board["ok"], board)
            titles = [item["snippet"] for item in board["todos"]]
            for noise in ("@王杰强", "收到，登记", "现在在镇里开会。", "明天下午到"):
                self.assertFalse(any(noise in title for title in titles), noise)
            for useful in ("需要复核", "请于今天前提交资料", "拍个照片", "申请采购", "马上安排处理"):
                self.assertTrue(any(useful in title for title in titles), useful)

    def test_todo_rules_are_configurable_with_exclusions_and_defaults(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            out = Path(td) / "archive"
            self._fixture(out)
            base = {"outputDir": str(out)}
            default = wa.cmd_dashboard({"config": base, "args": {"days": 30}})
            self.assertGreaterEqual(default["summary"]["rule_todo_total"], 3)

            custom = {**base, "todoActionWords": ["复核"], "todoExcludeWords": []}
            board = wa.cmd_dashboard({"config": custom, "args": {"days": 30}})
            self.assertEqual(board["summary"]["rule_todo_total"], 1)
            rule_item = next(item for item in board["todos"] if item["source"] == "rule")
            self.assertEqual(rule_item["actions"], ["复核"])
            self.assertIn("付款需要复核", rule_item["snippet"])

            excluded = {**custom, "todoExcludeWords": ["付款"]}
            self.assertEqual(
                wa.cmd_dashboard({"config": excluded, "args": {"days": 30}})["summary"]["rule_todo_total"], 0,
            )
            sender_excluded = {**custom, "todoExcludeSenders": ["李四"]}
            self.assertEqual(
                wa.cmd_dashboard({"config": sender_excluded, "args": {"days": 30}})["summary"]["rule_todo_total"], 0,
            )
            target_excluded = {**custom, "todoExcludeTargets": ["测试群"]}
            self.assertEqual(
                wa.cmd_dashboard({"config": target_excluded, "args": {"days": 30}})["summary"]["rule_todo_total"], 0,
            )

            created = wa.cmd_task_create({"config": base, "args": {"title": "手动保留"}})
            self.assertTrue(created["ok"], created)
            disabled = {**custom, "todoRulesEnabled": False}
            disabled_board = wa.cmd_dashboard({"config": disabled, "args": {"days": 30}})
            self.assertEqual(disabled_board["summary"]["rule_todo_total"], 0)
            self.assertEqual(disabled_board["summary"]["manual_todo_total"], 1)
            self.assertTrue(any(item["source"] == "manual" and item["title"] == "手动保留" for item in disabled_board["todos"]))

    def test_alert_disabled_and_default_keywords(self) -> None:
        cfg = wa._config({"config": {"outputDir": "X", "alertsEnabled": False}})
        self.assertFalse(cfg["alertsEnabled"])
        self.assertIn("截止", cfg["alertKeywords"])
        cfg2 = wa._config({"config": {"outputDir": "X", "alertKeywords": "报审，验收,报审", "alertExcludeKeywords": ["测试"]}})
        self.assertEqual(cfg2["alertKeywords"], ["报审", "验收"])
        self.assertEqual(cfg2["alertExcludeKeywords"], ["测试"])
        cfg3 = wa._config({"config": {"outputDir": "X", "alertExcludeSenders": "张三，李四"}})
        self.assertEqual(cfg3["alertExcludeSenders"], ["张三", "李四"])

    def test_alert_keywords_require_complete_phrase_and_ascii_word_boundaries(self) -> None:
        self.assertEqual(wa._match_alert_keywords("请", ["请确认"], []), [])
        self.assertEqual(wa._match_alert_keywords("请大家明天前提交", ["请确认"], []), [])
        self.assertEqual(wa._match_alert_keywords("请确认资料", ["请确认"], []), ["请确认"])
        self.assertEqual(wa._match_alert_keywords("收到请确认。", ["请确认"], []), ["请确认"])
        self.assertEqual(wa._match_alert_keywords("risky report", ["risk"], []), [])
        self.assertEqual(wa._match_alert_keywords("a risk report", ["risk"], []), ["risk"])
        self.assertEqual(wa._match_alert_keywords("这是请确认但不是完整短语", ["请确认"], ["不是"]), [])

    def test_single_char_qing_does_not_trigger_todos(self) -> None:
        self.assertNotIn("请", wa.SUMMARY_ACTION_WORDS)
        self.assertNotIn("催", wa.SUMMARY_ACTION_WORDS)
        self.assertIn("请确认", wa.SUMMARY_ACTION_WORDS)
        self.assertIn("请登记", wa.SUMMARY_ACTION_WORDS)
        with tempfile.TemporaryDirectory() as td:
            out = Path(td) / "archive"
            today_s = wa.date_to_str(wa.today_local())
            messages = [
                {"local_id": 1, "shard": "m.db", "date": today_s, "time": "09:00", "sender": "甲", "type": "文本", "text": "请带好安全帽"},
                {"local_id": 2, "shard": "m.db", "date": today_s, "time": "09:05", "sender": "甲", "type": "文本", "text": "请登记借用水泥"},
            ]
            wa._index_messages(out, "room@chatroom", "测试群", "group", "测试群", messages, "2026-12-21T12:00:00+08:00")
            board = wa.cmd_dashboard({"config": {"outputDir": str(out)}, "args": {"days": 30}})
            self.assertTrue(board["ok"], board)
            titles = [item["title"] or item["snippet"] for item in board["todos"]]
            self.assertNotIn("请带好安全帽", titles)
            self.assertIn("请登记借用水泥", titles)

    def test_task_editing_hiding_custom_todos_and_due_soon(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            out = Path(td) / "archive"
            self._fixture(out)
            config = {"outputDir": str(out)}
            today = wa.today_local()
            first_key = next(
                item["key"] for item in wa.cmd_dashboard({"config": config, "args": {"days": 30}})["todos"]
                if "承台配筋图纸" in (item.get("title") or item.get("snippet") or "")
            )
            updated = wa.cmd_task_update({
                "config": config,
                "args": {
                    "key": first_key, "title": "提交承台配筋图纸", "owner": "赵六",
                    "deadline_date": wa.date_to_str(today), "priority": "high", "note": "联系设计确认",
                },
            })
            self.assertTrue(updated["ok"], updated)
            board = wa.cmd_dashboard({"config": config, "args": {"days": 30}})
            item = next(row for row in board["todos"] if row["key"] == first_key)
            self.assertEqual(item["title"], "提交承台配筋图纸")
            self.assertEqual(item["owner"], "赵六")
            self.assertEqual(item["priority"], "high")
            self.assertEqual(item["note"], "联系设计确认")
            self.assertEqual(item["deadline_date"], wa.date_to_str(today))
            self.assertTrue(item["due_soon"])
            self.assertFalse(item["overdue"])
            self.assertGreaterEqual(board["summary"]["due_soon"], 1)
            open_before = board["summary"]["todo_open"]

            hidden = wa.cmd_task_update({"config": config, "args": {"key": first_key, "hidden": True}})
            self.assertTrue(hidden["ok"], hidden)
            board2 = wa.cmd_dashboard({"config": config, "args": {"days": 30}})
            self.assertTrue(next(row for row in board2["todos"] if row["key"] == first_key)["hidden"])
            self.assertEqual(board2["summary"]["todo_open"], open_before - 1)

            created = wa.cmd_task_create({
                "config": config,
                "args": {"title": "整理周报", "owner": "王五", "deadline_date": wa.date_to_str(today + dt.timedelta(days=1)), "priority": "high"},
            })
            self.assertTrue(created["ok"], created)
            custom_key = created["key"]
            board3 = wa.cmd_dashboard({"config": config, "args": {"days": 30}})
            custom = next(row for row in board3["todos"] if row["key"] == custom_key)
            self.assertEqual(custom["source"], "manual")
            self.assertEqual(custom["title"], "整理周报")
            self.assertEqual(board3["summary"]["todo_open"], board2["summary"]["todo_open"] + 1)

            toggled = wa.cmd_task_set({"config": config, "args": {"key": custom_key, "done": True}})
            self.assertTrue(toggled["ok"], toggled)
            board4 = wa.cmd_dashboard({"config": config, "args": {"days": 30}})
            self.assertTrue(next(row for row in board4["todos"] if row["key"] == custom_key)["done"])
            renamed = wa.cmd_task_update({"config": config, "args": {"key": custom_key, "title": "整理月报", "priority": "low"}})
            self.assertTrue(renamed["ok"], renamed)
            renamed_item = next(row for row in wa.cmd_dashboard({"config": config, "args": {"days": 30}})["todos"] if row["key"] == custom_key)
            self.assertEqual(renamed_item["title"], "整理月报")
            self.assertEqual(renamed_item["priority"], "low")
            deleted = wa.cmd_task_delete({"config": config, "args": {"key": custom_key}})
            self.assertTrue(deleted["ok"], deleted)
            self.assertFalse(any(row["key"] == custom_key for row in wa.cmd_dashboard({"config": config, "args": {"days": 30}})["todos"]))
            refused = wa.cmd_task_delete({"config": config, "args": {"key": first_key}})
            self.assertFalse(refused["ok"])

    def test_report_exports_and_digest(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            out = Path(td) / "archive"
            self._fixture(out)
            config = {"outputDir": str(out)}
            today = wa.date_to_str(wa.today_local())
            daily = wa.cmd_report({"config": config, "args": {"kind": "daily", "date": today}})
            self.assertTrue(daily["ok"], daily)
            self.assertEqual(daily["kind"], "daily")
            self.assertIn("微信工作日报", daily["markdown"])
            self.assertIn("## 四、待办与下一步", daily["markdown"])
            for key in ("markdown", "docx", "pdf"):
                self.assertTrue(daily["files"].get(key), f"missing {key} export")
                self.assertTrue(Path(daily["files"][key]).is_file(), f"{key} file missing")
                self.assertGreater(Path(daily["files"][key]).stat().st_size, 200)
            self.assertFalse(daily["export_errors"], daily["export_errors"])
            weekly = wa.cmd_report({"config": config, "args": {"kind": "weekly", "date": today}})
            self.assertTrue(weekly["ok"], weekly)
            self.assertIn("微信工作周报", weekly["markdown"])
            self.assertTrue(Path(weekly["files"]["docx"]).is_file())
            digest = wa.cmd_digest({"config": config, "args": {"date": today}})
            self.assertTrue(digest["ok"], digest)
            self.assertIn(today, digest["title"])
            self.assertIn("昨日进展", digest["markdown"])
            self.assertIn("待办与到期提醒", digest["markdown"])
            bad_push = wa.cmd_ding_push({"args": {"webhook": "http://example.com/x", "markdown": "测试"}})
            self.assertFalse(bad_push["ok"])

    def test_multi_rule_preview_targets_color_level(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            out = Path(td) / "archive"
            self._fixture(out)
            config = {
                "outputDir": str(out),
                "alertRules": [
                    {"id": "accept", "name": "验收规则", "keywords": ["验收"], "targets": ["测试群"], "color": "green", "level": "important", "enabled": True},
                    {"id": "pay", "name": "付款规则", "keywords": ["付款"], "targets": ["另一个群"], "color": "red", "level": "urgent", "enabled": True},
                    {"id": "risk", "name": "风险规则", "keywords": ["风险"], "excludeSenders": ["李四"], "color": "purple", "level": "normal", "enabled": True},
                ],
            }
            preview = wa.cmd_alerts_preview({"config": config})
            self.assertTrue(preview["ok"], preview)
            self.assertEqual(preview["total"], 1)
            by_id = {item["id"]: item for item in preview["rules"]}
            self.assertEqual(by_id["accept"]["count"], 1)
            self.assertEqual(by_id["pay"]["count"], 0)
            self.assertEqual(by_id["risk"]["count"], 0)
            before = wa.cmd_alerts({"config": config, "args": {}})
            self.assertEqual(before["total"], 0)
            applied = wa.cmd_alerts_rescan({"config": config})
            self.assertTrue(applied["ok"], applied)
            self.assertEqual(applied["alerts"], 1)
            listed = wa.cmd_alerts({"config": config, "args": {}})
            self.assertEqual(listed["total"], 1)
            alert = listed["results"][0]
            self.assertEqual(alert["rule_name"], "验收规则")
            self.assertEqual(alert["rule_color"], "green")
            self.assertEqual(alert["rule_level"], "important")
            self.assertEqual(alert["keyword"], "验收")
            config["alertRules"][2]["excludeSenders"] = []
            applied2 = wa.cmd_alerts_rescan({"config": config})
            self.assertEqual(applied2["alerts"], 2)
            self.assertEqual({row["rule_name"] for row in wa.cmd_alerts({"config": config, "args": {}})["results"]}, {"验收规则", "风险规则"})

    def test_due_reminders_pinning_owner_summary_and_mute(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            out = Path(td) / "archive"
            config = {"outputDir": str(out)}
            today = wa.today_local()
            tomorrow = today + dt.timedelta(days=1)
            created = wa.cmd_task_create({
                "config": config,
                "args": {
                    "title": "提交验收资料", "owner": "王五", "deadline_date": wa.date_to_str(tomorrow),
                    "deadline_time": "12:00", "priority": "high", "pinned": True,
                },
            })
            self.assertTrue(created["ok"], created)
            key = created["key"]
            board = wa.cmd_dashboard({"config": config, "args": {"days": 30}})
            self.assertEqual(board["todos"][0]["key"], key)
            self.assertTrue(board["todos"][0]["pinned"])
            self.assertEqual(board["owners"][0]["owner"], "王五")
            self.assertEqual(board["owners"][0]["open"], 1)
            # 距离次日前 26 小时：尚未进入提前 1 天窗口
            early = wa.cmd_due_reminders({"config": config, "args": {"now": f"{wa.date_to_str(today)}T10:00"}})
            self.assertTrue(early["ok"], early)
            self.assertEqual(early["reminders"], [])
            # 距离次日前 23 小时：触发提前 1 天
            due1d = wa.cmd_due_reminders({"config": config, "args": {"now": f"{wa.date_to_str(today)}T13:00"}})
            self.assertEqual([item["kind"] for item in due1d["reminders"]], ["due_1d"])
            marked1 = wa.cmd_reminder_mark({
                "config": config, "args": {
                    "message_key": key, "kind": "due_1d", "deadline_date": wa.date_to_str(tomorrow), "deadline_time": "12:00",
                },
            })
            self.assertTrue(marked1["ok"], marked1)
            # 已记录过 1 天提醒，不重复
            again = wa.cmd_due_reminders({"config": config, "args": {"now": f"{wa.date_to_str(today)}T16:00"}})
            self.assertEqual(again["reminders"], [])
            # 次日前 90 分钟：触发提前 2 小时
            due2h = wa.cmd_due_reminders({"config": config, "args": {"now": f"{wa.date_to_str(tomorrow)}T10:30"}})
            self.assertEqual([item["kind"] for item in due2h["reminders"]], ["due_2h"])
            wa.cmd_reminder_mark({
                "config": config, "args": {
                    "message_key": key, "kind": "due_2h", "deadline_date": wa.date_to_str(tomorrow), "deadline_time": "12:00",
                },
            })
            # 忽略到期提醒的待办不再出现
            muted = wa.cmd_task_update({"config": config, "args": {"key": key, "mute_reminders": True}})
            self.assertTrue(muted["ok"], muted)
            self.assertTrue(wa.cmd_task_update({"config": config, "args": {"key": key, "deadline_date": wa.date_to_str(today + dt.timedelta(days=2))}} )["ok"])
            second = wa.cmd_task_create({"config": config, "args": {
                "title": "被忽略的提醒", "owner": "赵六", "deadline_date": wa.date_to_str(tomorrow),
                "deadline_time": "12:00", "mute_reminders": True,
            }})
            self.assertTrue(second["ok"], second)
            muted_due = wa.cmd_due_reminders({"config": config, "args": {"now": f"{wa.date_to_str(today)}T13:00"}})
            self.assertTrue(all(item["title"] != "被忽略的提醒" for item in muted_due["reminders"]))
            self.assertEqual(wa.cmd_due_reminders({"config": config, "args": {"now": f"{wa.date_to_str(today)}T23:00"}})["reminders"], [])

    def test_backup_restore_health_reindex_and_report_bundle(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            out = Path(td) / "archive"
            cache = Path(td) / "cache"
            cache.mkdir(parents=True, exist_ok=True)
            self._fixture(out)
            (out / "notes.txt").write_text("原始内容", encoding="utf-8")
            (cache / "settings.json").write_text(json.dumps({"outputDir": str(out), "hello": "world"}, ensure_ascii=False), encoding="utf-8")
            config = {"outputDir": str(out), "cacheDir": str(cache), "autoBackupKeep": 2}
            backup = wa.cmd_backup({"config": config, "args": {}})
            self.assertTrue(backup["ok"], backup)
            zip_path = Path(backup["path"])
            self.assertTrue(zip_path.is_file())
            with zipfile.ZipFile(zip_path) as archive:
                names = archive.namelist()
            self.assertIn("archive/notes.txt", names)
            self.assertIn("archive/_state/index.sqlite", names)
            self.assertIn("settings.json", names)
            (out / "notes.txt").write_text("已被误改", encoding="utf-8")
            restored = wa.cmd_restore({"config": config, "args": {"backupPath": str(zip_path)}})
            self.assertTrue(restored["ok"], restored)
            self.assertEqual((out / "notes.txt").read_text(encoding="utf-8"), "原始内容")
            self.assertTrue(restored["settings_restored"])
            restored_settings = json.loads((cache / "settings.json").read_text(encoding="utf-8"))
            self.assertEqual(restored_settings["hello"], "world")
            self.assertEqual(restored_settings["outputDir"], str(out))
            self.assertTrue(Path(restored["safety_backup"]).is_file())

            state = wa.load_state(out)
            state.setdefault("targets", {})["room@chatroom"] = {
                "display_name": "测试群", "folder": "测试群", "type": "group",
                "files": {"2026-12-19": {"message_count": 1}, "2026-12-21": {"message_count": 1}},
                "last_until": "2026-12-21",
            }
            wa.save_state(out, state)
            health = wa.cmd_archive_health({"config": config})
            self.assertTrue(health["ok"], health)
            self.assertEqual(health["total_missing"], 1)
            self.assertEqual(health["results"][0]["missing"], ["2026-12-20"])
            reindexed = wa.cmd_reindex({"config": config})
            self.assertTrue(reindexed["ok"], reindexed)
            self.assertGreaterEqual(reindexed["indexed"], 5)

            report = wa.cmd_report({"config": {**config, "reportProjectName": "测试项目", "reportUnitName": "测试单位", "reportPreparer": "编制人"}, "args": {"kind": "daily", "date": "2026-12-21"}})
            self.assertTrue(report["ok"], report)
            self.assertIn("项目名称：测试项目", report["markdown"])
            self.assertIn("编制单位：测试单位", report["markdown"])
            self.assertIn("编制人：", report["markdown"])
            bundle = wa.cmd_report_bundle({"config": config, "args": {"kind": "daily", "date": "2026-12-21"}})
            self.assertTrue(bundle["ok"], bundle)
            self.assertTrue(Path(bundle["path"]).is_file())
            with zipfile.ZipFile(bundle["path"]) as archive:
                names = archive.namelist()
            self.assertTrue(any(name.endswith(".docx") for name in names))
            self.assertTrue(any(name.endswith(".pdf") for name in names))
            excel = wa.cmd_excel_export({"config": config, "args": {"since": "2026-12-21", "until": "2026-12-21"}})
            self.assertTrue(excel["ok"], excel)
            self.assertTrue(Path(excel["path"]).is_file())
            from openpyxl import load_workbook
            wb = load_workbook(excel["path"], read_only=True)
            self.assertEqual(wb.sheetnames, ["消息台账", "待办清单", "附件清单"])
            wb.close()
            ai_saved = wa.cmd_save_ai_report({"config": config, "args": {"kind": "daily", "period_id": "2026-12-21", "title": "AI 润色版", "markdown": "# 测试 AI 报告\n\n> AI 润色版"}})
            self.assertTrue(ai_saved["ok"], ai_saved)
            self.assertTrue(Path(ai_saved["files"]["docx"]).is_file())
            self.assertTrue(Path(ai_saved["files"]["pdf"]).is_file())

    def test_alert_archive_restore_delete_purge_and_retention(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            out = Path(td) / "archive"
            self._fixture(out)
            config = {
                "outputDir": str(out), "alertsEnabled": True,
                "alertRules": [{"id": "r1", "name": "归档测试", "keywords": ["验收", "付款", "报审"], "enabled": True}],
            }
            rescanned = wa.cmd_alerts_rescan({"config": config})
            self.assertTrue(rescanned["ok"], rescanned)
            self.assertEqual(rescanned["alerts"], 3)
            active = wa.cmd_alerts({"config": config, "args": {"limit": 20}})
            self.assertEqual(active["total"], 3)
            archived = wa.cmd_alerts_archive({"config": config, "args": {"ids": [active["results"][0]["id"]]}})
            self.assertEqual(archived["archived"], 1)
            self.assertEqual(wa.cmd_alerts({"config": config, "args": {"limit": 20}})["total"], 2)
            archive_list = wa.cmd_alerts({"config": config, "args": {"limit": 20, "archived_only": True}})
            self.assertEqual(archive_list["total"], 1)
            self.assertTrue(archive_list["results"][0]["archived"])
            restored = wa.cmd_alerts_restore({"config": config, "args": {"ids": [archive_list["results"][0]["id"]]}})
            self.assertEqual(restored["restored"], 1)
            self.assertEqual(wa.cmd_alerts({"config": config, "args": {"limit": 20}})["total"], 3)
            wa.cmd_alerts_read({"config": config})
            all_read = wa.cmd_alerts_archive({"config": config, "args": {"mode": "read"}})
            self.assertEqual(all_read["archived"], 3)
            self.assertEqual(wa.cmd_alerts({"config": config, "args": {"limit": 20}})["total"], 0)
            archived = wa.cmd_alerts({"config": config, "args": {"limit": 20, "archived_only": True}})
            self.assertEqual(archived["total"], 3)
            restored = wa.cmd_alerts_restore({"config": config, "args": {"ids": [archived["results"][0]["id"]]}})
            self.assertEqual(restored["restored"], 1)
            active_id = wa.cmd_alerts({"config": config, "args": {"limit": 20}})["results"][0]["id"]
            deleted = wa.cmd_alerts_delete({"config": config, "args": {"ids": [active_id]}})
            self.assertEqual(deleted["deleted"], 1)
            self.assertEqual(wa.cmd_alerts_rescan({"config": config})["alerts"], 0)
            archived = wa.cmd_alerts({"config": config, "args": {"limit": 20, "archived_only": True}})
            self.assertEqual(archived["total"], 2)
            purged = wa.cmd_alerts_archive_delete({"config": config, "args": {"mode": "all"}})
            self.assertEqual(purged["deleted"], 2)
            self.assertEqual(wa.cmd_alerts_rescan({"config": config})["alerts"], 0)

        with tempfile.TemporaryDirectory() as td:
            out = Path(td) / "archive"
            old_day = wa.date_to_str(wa.today_local() - dt.timedelta(days=120))
            message = {
                "local_id": 1, "shard": "message_0.db", "date": old_day, "time": "09:00",
                "create_time": 1797810000, "sender": "张三", "sender_username": "u1", "own": False,
                "type": "文本", "text": "请确认验收资料",
            }
            wa._index_messages(out, "abc@chatroom", "测试群", "group", "测试群", [message], "2026-12-21T12:00:00+08:00")
            config = {"outputDir": str(out), "alertKeywords": ["验收"], "alertArchiveDays": 90}
            self.assertEqual(wa.cmd_alerts_rescan({"config": config})["alerts"], 1)
            self.assertEqual(wa.cmd_alerts({"config": config, "args": {"limit": 20}})["total"], 0)
            archived = wa.cmd_alerts({"config": config, "args": {"limit": 20, "archived_only": True}})
            self.assertEqual(archived["total"], 1)
            restored = wa.cmd_alerts_restore({"config": config, "args": {"ids": [archived["results"][0]["id"]]}})
            self.assertEqual(restored["restored"], 1)
            self.assertEqual(wa.cmd_alerts({"config": config, "args": {"limit": 20}})["total"], 1)
            self.assertEqual(wa.cmd_alerts({"config": config, "args": {"limit": 20}})["results"][0]["date"], old_day)
            self.assertEqual(wa.cmd_alerts({"config": config, "args": {"limit": 20, "archived_only": True}})["total"], 0)

    def test_todo_archive_restore_purge_and_pagination(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            out = Path(td) / "archive"
            self._fixture(out)
            config = {"outputDir": str(out)}
            board = wa.cmd_dashboard({"config": config, "args": {"days": 30}})
            self.assertTrue(board["ok"], board)
            self.assertGreaterEqual(board["todos_all_total"], 4)
            self.assertEqual(board["todos_all_total"], len(board["todos"]))
            page1 = wa.cmd_dashboard({"config": config, "args": {"days": 30, "todo_limit": 2, "todo_offset": 0}})
            page2 = wa.cmd_dashboard({"config": config, "args": {"days": 30, "todo_limit": 2, "todo_offset": 2}})
            self.assertEqual(len(page1["todos"]), 2)
            self.assertEqual(len(page2["todos"]), 2)
            self.assertEqual(page1["todos_all_total"], board["todos_all_total"])
            self.assertEqual(
                [item["key"] for item in page1["todos"] + page2["todos"]],
                [item["key"] for item in board["todos"][:4]],
            )
            first_key = board["todos"][0]["key"]
            wa.cmd_task_set({"config": config, "args": {"key": first_key, "done": True}})
            archived = wa.cmd_task_archive({"config": config, "args": {"days": 30, "mode": "done"}})
            self.assertEqual(archived["archived"], 1)
            after = wa.cmd_dashboard({"config": config, "args": {"days": 30}})
            self.assertNotIn(first_key, [item["key"] for item in after["todos"]])
            archived_list = wa.cmd_task_archive_list({"config": config, "args": {}})
            self.assertEqual(archived_list["total"], 1)
            first_archive_id = archived_list["results"][0]["archive_id"]
            restored = wa.cmd_task_restore({"config": config, "args": {"ids": [first_archive_id]}})
            self.assertEqual(restored["restored"], 1)
            self.assertIn(first_key, [item["key"] for item in wa.cmd_dashboard({"config": config, "args": {"days": 30}})["todos"]])

            manual = wa.cmd_task_create({"config": config, "args": {"title": "手动归档测试"}})
            self.assertTrue(manual["ok"], manual)
            manual_key = manual["key"]
            archived = wa.cmd_task_archive({"config": config, "args": {"days": 30, "keys": [manual_key]}})
            self.assertEqual(archived["archived"], 1)
            archive_list = wa.cmd_task_archive_list({"config": config, "args": {"query": "手动归档测试"}})
            self.assertEqual(archive_list["total"], 1)
            self.assertEqual(archive_list["results"][0]["source"], "manual")
            wa.cmd_task_restore({"config": config, "args": {"ids": [archive_list["results"][0]["archive_id"]]}})
            self.assertTrue(any(item.get("title") == "手动归档测试" for item in wa.cmd_dashboard({"config": config, "args": {"days": 30}})["todos"]))

            rule_key = next(item["key"] for item in board["todos"] if item.get("source") == "rule" and item["key"] != first_key)
            wa.cmd_task_archive({"config": config, "args": {"days": 30, "keys": [rule_key]}})
            archived_list = wa.cmd_task_archive_list({"config": config, "args": {"limit": 100}})
            archive_item = next(item for item in archived_list["results"] if item["key"] == rule_key)
            purged = wa.cmd_task_archive_delete({"config": config, "args": {"ids": [archive_item["archive_id"]]}})
            self.assertEqual(purged["deleted"], 1)
            self.assertNotIn(rule_key, [item["key"] for item in wa.cmd_dashboard({"config": config, "args": {"days": 30}})["todos"]])


if __name__ == "__main__":
    unittest.main()
