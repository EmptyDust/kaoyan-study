"""Persistence, elapsed-time and concurrent update regressions for practice tools."""
import importlib.util
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("study_server", Path(__file__).parents[1] / "server.py")
server = importlib.util.module_from_spec(spec)
spec.loader.exec_module(server)


class StudyToolsTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.original_sessions = server.SESSIONS
        self.original_file = server.STUDY_STATE_FILE
        server.SESSIONS = self.root / "sessions"
        server.STUDY_STATE_FILE = self.root / "study-state.json"
        self.sessions = [f"00000000-0000-0000-0000-{i:012d}" for i in (1, 2)]
        self.answers = b'{"responses":{"q0":{"text":"preserve this draft"}}}'
        for sid in self.sessions:
            folder = server.SESSIONS / sid
            folder.mkdir(parents=True)
            (folder / "answers.json").write_bytes(self.answers)
        self.questions = patch.object(server, "questions", return_value=[{"id": f"q{i}"} for i in range(8)])
        self.questions.start()

    def tearDown(self):
        self.questions.stop()
        server.SESSIONS = self.original_sessions
        server.STUDY_STATE_FILE = self.original_file
        self.temp.cleanup()

    def test_old_answer_record_defaults_without_migration_or_rewrite(self):
        progress = server.read_study_progress(self.sessions[0])
        self.assertEqual(progress["marked_question_ids"], [])
        self.assertEqual(progress["timer"], {"elapsed_ms": 0, "started_at_ms": None})
        self.assertFalse(server.STUDY_STATE_FILE.exists())
        self.assertEqual((server.SESSIONS / self.sessions[0] / "answers.json").read_bytes(), self.answers)

    def test_marks_follow_question_across_attempts_and_unmark_persists(self):
        server.save_mark("q0", True)
        server.save_mark("q0", True)
        self.assertEqual(server.read_study_progress(self.sessions[1])["marked_question_ids"], ["q0"])
        server.save_mark("q0", False)
        self.assertEqual(server.read_study_progress(self.sessions[0])["marked_question_ids"], [])

    def test_timer_pause_resume_excludes_break_and_start_is_idempotent(self):
        sid = self.sessions[0]
        for timestamp, action in [(1000, "start"), (4000, "start"), (6500, "pause"), (9000, "pause"),
                                  (11000, "start"), (14000, "pause")]:
            with patch.object(server, "time_ms", return_value=timestamp):
                result = server.save_timer(sid, action)
        self.assertEqual(result["timer"], {"elapsed_ms": 8500, "started_at_ms": None})
        self.assertEqual(server.read_study_progress(self.sessions[1])["timer"]["elapsed_ms"], 0)
        self.assertEqual((server.SESSIONS / sid / "answers.json").read_bytes(), self.answers)

    def test_running_timer_restores_timestamp_and_reset_keeps_marks(self):
        sid = self.sessions[0]
        server.save_mark("q1", True)
        with patch.object(server, "time_ms", return_value=1000):
            server.save_timer(sid, "start")
        progress = server.read_study_progress(sid)
        self.assertEqual(server.timer_elapsed(progress["timer"], 5100), 4100)
        with patch.object(server, "time_ms", return_value=6000):
            server.save_timer(sid, "reset")
        progress = server.read_study_progress(sid)
        self.assertEqual(progress["timer"], {"elapsed_ms": 0, "started_at_ms": None})
        self.assertEqual(progress["marked_question_ids"], ["q1"])

    def test_concurrent_marks_and_timers_do_not_overwrite_each_other(self):
        jobs = [(server.save_mark, (f"q{i}", True)) for i in range(8)]
        jobs += [(server.save_timer, (sid, "start")) for sid in self.sessions]
        with ThreadPoolExecutor(max_workers=8) as pool:
            futures = [pool.submit(fn, *args) for fn, args in jobs]
            for future in futures:
                future.result()
        record = server.study_state()
        self.assertEqual(set(record["marked_question_ids"]), {f"q{i}" for i in range(8)})
        self.assertEqual(set(record["timers"]), set(self.sessions))
        self.assertFalse(list(self.root.glob("*.tmp")))

    def test_invalid_actions_and_question_ids_do_not_change_progress(self):
        for action in ["delete", None, []]:
            with self.assertRaises(ValueError):
                server.save_timer(self.sessions[0], action)
        for qid, marked in [("missing", True), ([], True), ("q0", "true")]:
            with self.assertRaises(ValueError):
                server.save_mark(qid, marked)
        self.assertFalse(server.STUDY_STATE_FILE.exists())


if __name__ == "__main__":
    unittest.main()
