"""Regression cases for switching papers without losing older answer records."""
import importlib.util
import json
import os
import tempfile
import unittest
from pathlib import Path
from urllib.parse import urlencode

spec = importlib.util.spec_from_file_location("exam_server", Path(__file__).parents[1] / "server.py")
server = importlib.util.module_from_spec(spec)
spec.loader.exec_module(server)


class SessionRestoreTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.previous_sessions = server.SESSIONS
        server.SESSIONS = Path(self.temp.name)

    def tearDown(self):
        server.SESSIONS = self.previous_sessions
        self.temp.cleanup()

    def attempt(self, name, ids, mtime, responses=None, **kwargs):
        folder = server.SESSIONS / name
        folder.mkdir()
        record = {"session_id": name, "question_ids": ids, "responses": responses or {},
                  "uploads": [], "submitted": False, **kwargs}
        path = folder / "answers.json"
        path.write_text(json.dumps(record), encoding="utf-8")
        os.utime(path, (mtime, mtime))
        return record

    def resume(self, ids):
        return server.resumable_session(server.matching_sessions(urlencode({"question_ids": json.dumps(ids)})))

    def test_older_answers_survive_blank_switch_and_other_paper(self):
        self.attempt("original", ["a1", "a2"], 100, {"a1": {"selected_option_ids": ["B"]}})
        self.attempt("accidental-blank", ["a1", "a2"], 200)
        self.attempt("other-paper", ["b1"], 300, {"b1": {"text": "draft"}})
        self.assertEqual(self.resume(["a1", "a2"])["session_id"], "original")
        self.assertEqual(self.resume(["b1"])["session_id"], "other-paper")

    def test_deliberate_blank_attempt_remains_selected(self):
        self.attempt("older", ["a1"], 100, {"a1": {"text": "draft"}})
        self.attempt("new-attempt", ["a1"], 200, explicit_new=True)
        self.assertEqual(self.resume(["a1"])["session_id"], "new-attempt")
        self.assertEqual(len(server.matching_sessions(urlencode({"question_ids": '["a1"]'}))), 2)

    def test_submitted_and_image_only_records_can_be_restored(self):
        self.attempt("submitted", ["a1"], 100, submitted=True)
        self.attempt("images", ["a1"], 200, uploads=[{"question_id": "a1", "file": "answer.png"}])
        self.attempt("blank", ["a1"], 300)
        record = self.resume(["a1"])
        self.assertEqual(record["session_id"], "images")
        self.assertEqual(server.answered_count(record), 1)
        self.assertIn("/images/answer.png", server.public_session(record)["uploads"][0]["url"])

    def test_order_change_does_not_hide_same_paper(self):
        self.attempt("original", ["a1", "a2"], 100)
        self.assertEqual(self.resume(["a2", "a1"])["session_id"], "original")
        self.assertIsNone(self.resume(["a1"]))

    def test_no_record_and_invalid_filter(self):
        self.assertIsNone(self.resume(["a1"]))
        for value in ['"a1"', '[]', '["a1", "a1"]', '[123]']:
            with self.assertRaises(ValueError):
                server.matching_sessions(urlencode({"question_ids": value}))


if __name__ == "__main__":
    unittest.main()
