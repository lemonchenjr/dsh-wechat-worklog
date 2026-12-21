import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

PLUGIN_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PLUGIN_DIR / "python"))
import wechat_archive as wa  # noqa: E402


class AttachmentCenterTests(unittest.TestCase):
    def _fixture(self, out: Path) -> None:
        folder = out / "测试群"
        (folder / "images").mkdir(parents=True, exist_ok=True)
        (folder / "files").mkdir(parents=True, exist_ok=True)
        from PIL import Image

        Image.new("RGB", (32, 32), (80, 160, 220)).save(folder / "images" / "a.jpg", "JPEG")
        (folder / "files" / "资料.txt").write_text("测试附件", encoding="utf-8")
        state = {
            "version": 1,
            "targets": {
                "abc@chatroom": {
                    "display_name": "测试群", "type": "group", "folder": "测试群",
                    "media": {
                        "message_0.db:1": {
                            "kind": "image", "status": "extracted", "relpath": "images/a.jpg",
                            "title": "", "extracted_at": "2026-12-21T12:00:00+08:00",
                            "ocr_text": "会议纪要", "ocr_done": True, "converted_from": "wxgf",
                            "date": "2026-12-21", "time": "09:00", "sender": "张三",
                        },
                        "message_0.db:2": {
                            "kind": "file", "status": "unavailable", "title": "缺失资料.pdf",
                            "attempted_at": 1, "date": "2026-12-21", "time": "09:05", "sender": "李四",
                        },
                        "message_0.db:3": {
                            "kind": "file", "status": "extracted", "relpath": "files/资料.txt",
                            "title": "资料.txt", "date": "2026-12-21", "time": "09:10", "sender": "李四",
                        },
                    },
                }
            },
        }
        wa.save_state(out, state)

    def test_list_filters_export_and_ocr(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            out = Path(td) / "archive"
            self._fixture(out)
            config = {"outputDir": str(out)}
            listed = wa.cmd_attachments({"config": config, "args": {}})
            self.assertTrue(listed["ok"], listed)
            self.assertEqual(listed["total"], 3)
            self.assertEqual(listed["counts"]["total"], 3)
            self.assertEqual(listed["counts"]["extracted"], 2)
            self.assertEqual(listed["counts"]["missing"], 1)
            self.assertEqual(listed["targets"][0]["username"], "abc@chatroom")
            image = next(item for item in listed["items"] if item["kind"] == "image")
            self.assertEqual(image["ocr_text"], "会议纪要")
            self.assertTrue(image["exists"])
            self.assertEqual(image["converted_from"], "wxgf")
            missing = next(item for item in listed["items"] if item["media_key"] == "message_0.db:2")
            self.assertTrue(missing["missing"])

            images_only = wa.cmd_attachments({"config": config, "args": {"kind": "image"}})
            self.assertEqual(images_only["total"], 1)
            missing_only = wa.cmd_attachments({"config": config, "args": {"status": "missing"}})
            self.assertEqual(missing_only["total"], 1)
            target_only = wa.cmd_attachments({"config": config, "args": {"target": "测试群"}})
            self.assertEqual(target_only["total"], 3)
            date_none = wa.cmd_attachments({"config": config, "args": {"until": "2026-12-20"}})
            self.assertEqual(date_none["total"], 0)

            exported = wa.cmd_attachment_export({"config": config, "args": {}})
            self.assertTrue(exported["ok"], exported)
            self.assertEqual(exported["count"], 2)
            self.assertEqual(exported["missing"], 1)
            zip_path = Path(exported["zip_path"])
            self.assertTrue(zip_path.is_file())
            with zipfile.ZipFile(zip_path) as archive:
                names = archive.namelist()
            self.assertIn("测试群/images/a.jpg", names)
            self.assertIn("测试群/files/资料.txt", names)

            ocr = wa.cmd_attachment_ocr({"config": config, "args": {"target": "abc@chatroom", "media_key": "message_0.db:1"}})
            self.assertTrue(ocr["ok"], ocr)
            self.assertIn("ocr_text", ocr)
            reloaded = wa.cmd_attachments({"config": config, "args": {"kind": "image"}})
            self.assertTrue(reloaded["items"][0]["ocr_done"])


if __name__ == "__main__":
    unittest.main()
