"""Original image storage and concurrent answer updates, without real sessions."""
import base64
import importlib.util
import io
import json
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("image_server", Path(__file__).parents[1] / "server.py")
server = importlib.util.module_from_spec(spec)
spec.loader.exec_module(server)


class AnswerImagesTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.original_sessions = server.SESSIONS
        server.SESSIONS = Path(self.temp.name) / "sessions"
        self.sid = "00000000-0000-0000-0000-000000000001"
        self.folder = server.session_path(self.sid)
        self.folder.mkdir(parents=True)
        self.path = self.folder / "answers.json"
        self.record = {"session_id": self.sid, "question_ids": ["q1", "q2"],
                       "responses": {}, "uploads": [], "submitted": False}
        server.write_json_atomic(self.path, self.record)
        self.raw = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/b9sAAAAASUVORK5CYII=")

    def tearDown(self):
        server.SESSIONS = self.original_sessions
        self.temp.cleanup()

    def request(self, path, **data):
        handler = object.__new__(server.Handler)
        handler.path = path
        body = json.dumps({"session_id": self.sid, **data}).encode()
        handler.headers = {"Content-Length": str(len(body))}
        handler.rfile = io.BytesIO(body)
        handler._send = lambda status, record: (status, record)
        return handler.do_POST()

    def upload(self, qid="q1", **extra):
        return self.request("/api/upload", question_id=qid, mime="image/png",
                            original_name="截图.png", data=base64.b64encode(self.raw).decode(), **extra)

    def test_original_bytes_metadata_and_image_only_answer_survive_reload(self):
        status, image = self.upload()
        self.assertEqual(status, 201)
        self.assertEqual((self.folder / image["file"]).read_bytes(), self.raw)
        reloaded = server.read_json(self.path)
        saved = reloaded["uploads"][0]
        self.assertEqual(saved["question_id"], "q1")
        self.assertEqual(saved["original_name"], "截图.png")
        self.assertEqual(saved["mime"], "image/png")
        self.assertEqual(saved["size_bytes"], len(self.raw))
        self.assertEqual(server.answered_count(reloaded), 1)
        self.assertEqual(server.public_session(reloaded)["uploads"][0]["url"], image["url"])

    def test_concurrent_uploads_and_different_question_saves_keep_all_records(self):
        with ThreadPoolExecutor(max_workers=8) as pool:
            jobs = [pool.submit(self.upload, "q1" if i % 2 else "q2") for i in range(12)]
            jobs += [pool.submit(self.request, "/api/save", question_id=qid, response={"text": qid})
                     for qid in ("q1", "q2")]
            self.assertTrue(all(job.result()[0] in (200, 201) for job in jobs))
        saved = server.read_json(self.path)
        self.assertEqual(len(saved["uploads"]), 12)
        self.assertEqual(saved["responses"], {qid: {"text": qid} for qid in ("q1", "q2")})
        self.assertEqual(len(list(self.folder.glob("answer-*.png"))), 12)

    def test_invalid_images_and_wrong_question_leave_answer_unchanged(self):
        original = self.path.read_bytes()
        for qid, mime, data in [("unknown", "image/png", "YQ=="), ("q1", "image/gif", "YQ=="),
                                ("q1", "image/png", ""), ("q1", "image/png", "!")]:
            status, _ = self.request("/api/upload", question_id=qid, mime=mime, data=data)
            self.assertEqual(status, 400)
        self.assertEqual(self.path.read_bytes(), original)
        self.assertFalse(list(self.folder.glob("answer-*")))

    def test_delete_image_removes_file_and_record(self):
        status, image = self.upload()
        self.assertEqual(status, 201)
        self.assertTrue((self.folder / image["file"]).is_file())

        status, result = self.request("/api/delete-upload", file=image["file"])
        self.assertEqual(status, 200)
        self.assertEqual(result["deleted"], image["file"])
        self.assertFalse((self.folder / image["file"]).exists())
        self.assertEqual(server.read_json(self.path)["uploads"], [])

    def test_delete_unknown_or_traversal_file_is_rejected(self):
        status, _ = self.request("/api/delete-upload", file="answer-0123456789.png")
        self.assertEqual(status, 404)
        status, _ = self.request("/api/delete-upload", file="../answer-0123456789.png")
        self.assertEqual(status, 400)

    def test_failed_atomic_replace_preserves_previous_answer(self):
        original = self.path.read_bytes()
        with patch.object(Path, "replace", side_effect=OSError("disk write failed")):
            with self.assertRaises(OSError):
                server.write_json_atomic(self.path, {"responses": {"q1": {"text": "new"}}})
        self.assertEqual(self.path.read_bytes(), original)
        self.assertFalse(list(self.folder.glob(".*.tmp")))


if __name__ == "__main__":
    unittest.main()
