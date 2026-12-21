import datetime as dt
import sys
import tempfile
import unittest
from pathlib import Path

PLUGIN_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PLUGIN_DIR / "python"))
import wechat_archive as wa  # noqa: E402


class SearchAndSummaryTests(unittest.TestCase):
    def _fixture(self, root: Path, out: Path) -> None:
        (out / "测试群").mkdir(parents=True, exist_ok=True)
        messages = [
            {
                "local_id": 1, "shard": "message_0.db", "date": "2026-12-21", "time": "09:00",
                "create_time": 1797814800, "sender": "张三", "sender_username": "u1", "own": False,
                "type": "文本", "text": "请明天前提交承台配筋图纸",
            },
            {
                "local_id": 2, "shard": "message_0.db", "date": "2026-12-21", "time": "09:05",
                "create_time": 1797815100, "sender": "李四", "sender_username": "u2", "own": False,
                "type": "图片", "text": "[图片](images/a.jpg)", "media_rel": "images/a.jpg",
                "ocr_text": "会议纪要：2026年12月22日下午三点，项目验收需要准备资料",
            },
            {
                "local_id": 3, "shard": "message_0.db", "date": "2026-12-21", "time": "09:06",
                "create_time": 1797815160, "sender": "李四", "sender_username": "u2", "own": False,
                "type": "图片", "text": "[图片](images/b.jpg)", "media_rel": "images/b.jpg", "ocr_text": "",
            },
        ]
        count = wa._index_messages(out, "abc@chatroom", "测试群", "group", "测试群", messages, "2026-12-21T12:00:00+08:00")
        self.assertEqual(count, 3)

    def test_fts_search_matches_text_and_ocr(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            out = Path(td) / "archive"
            self._fixture(Path(td), out)
            res = wa.cmd_search({"config": {"outputDir": str(out)}, "args": {"query": "承台配筋"}})
            self.assertTrue(res["ok"], res)
            self.assertTrue(res["used_fts"])
            self.assertEqual(res["total"], 1)
            self.assertIn("承台配筋", res["results"][0]["snippet"])
            self.assertTrue(res["results"][0]["archive_file"].endswith("2026-12-21.md"))

            ocr_res = wa.cmd_search({"config": {"outputDir": str(out)}, "args": {"query": "项目验收"}})
            self.assertTrue(ocr_res["ok"], ocr_res)
            self.assertEqual(ocr_res["total"], 1)
            self.assertTrue(ocr_res["results"][0]["has_ocr"])
            self.assertIn("项目验收", ocr_res["results"][0]["snippet"])
            self.assertEqual(Path(ocr_res["results"][0]["media_file"]).name, "a.jpg")

            short_res = wa.cmd_search({"config": {"outputDir": str(out)}, "args": {"query": "验收"}})
            self.assertTrue(short_res["ok"], short_res)
            self.assertFalse(short_res["used_fts"])
            self.assertEqual(short_res["total"], 1)

    def test_summary_uses_ocr_and_ignores_image_filenames(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            out = Path(td) / "archive"
            self._fixture(Path(td), out)
            info = wa._generate_summaries(
                out, "abc@chatroom", "测试群", "group", "测试群",
                dt.date(2026, 12, 21), dt.date(2026, 12, 21), "2026-12-21T12:00:00+08:00",
            )
            self.assertEqual(info["daily"], 1)
            self.assertEqual(info["weekly"], 1)
            daily = (out / "summaries" / "测试群" / "daily" / "2026-12-21.md").read_text(encoding="utf-8")
            self.assertIn("请明天前提交承台配筋图纸", daily)
            self.assertIn("项目验收需要准备资料", daily)
            self.assertIn("图片 OCR 文本条数：1", daily)
            self.assertNotIn("images/a.jpg", daily)
            self.assertNotIn("images/b.jpg", daily)
            weekly = out / "summaries" / "测试群" / "weekly" / "2026-W52.md"
            self.assertTrue(weekly.exists())
            self.assertIn("period: weekly", weekly.read_text(encoding="utf-8"))

    def test_search_filters_and_empty_query(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            out = Path(td) / "archive"
            self._fixture(Path(td), out)
            miss = wa.cmd_search({"config": {"outputDir": str(out)}, "args": {"query": ""}})
            self.assertEqual(miss["ok"], False)
            filtered = wa.cmd_search({
                "config": {"outputDir": str(out)},
                "args": {"query": "图纸", "sender": "张三", "since": "2026-12-21", "until": "2026-12-21"},
            })
            self.assertTrue(filtered["ok"], filtered)
            self.assertEqual(filtered["total"], 1)
            self.assertEqual(filtered["results"][0]["sender"], "张三")
            excluded = wa.cmd_search({
                "config": {"outputDir": str(out)},
                "args": {"query": "图纸", "sender": "李四"},
            })
            self.assertEqual(excluded["total"], 0)


if __name__ == "__main__":
    unittest.main()
