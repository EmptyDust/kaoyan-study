"""Withdrawal preserves answers and originals and supports subsequent grading."""
import importlib.util
import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('withdraw_server', Path(__file__).parents[1] / 'server.py')
server = importlib.util.module_from_spec(spec)
spec.loader.exec_module(server)

class WithdrawTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.patched = patch.object(server, 'SESSIONS', Path(self.temp.name))
        self.patched.start()
        self.sid = '00000000-0000-0000-0000-000000000001'
        self.folder = server.session_path(self.sid)
        self.folder.mkdir()
        self.path = self.folder / 'answers.json'
        self.record = {'session_id': self.sid, 'question_ids': ['q1', 'q2'],
                       'responses': {'q1': {'selected_option_ids': ['B']}, 'q2': {'text': 'draft'}},
                       'uploads': [{'question_id': 'q2', 'file': 'original.png'}],
                       'submitted': True, 'submitted_at': 'before', 'grading': [{'score': 0}]}
        server.write_json_atomic(self.path, self.record)
        (self.folder / 'original.png').write_bytes(b'original image bytes')

    def tearDown(self):
        self.patched.stop()
        self.temp.cleanup()

    def request(self, route, **body):
        handler = object.__new__(server.Handler)
        handler.path = route
        raw = json.dumps({'session_id': self.sid, **body}).encode()
        handler.headers = {'Content-Length': str(len(raw))}
        handler.rfile = io.BytesIO(raw)
        handler._send = lambda status, result: (status, result)
        return handler.do_POST()

    def test_withdraw_preserves_draft_originals_and_is_idempotent(self):
        for _ in range(2):
            status, result = self.request('/api/withdraw')
            self.assertEqual(status, 200)
            self.assertFalse(result['submitted'])
            self.assertIsNone(result['grading'])
            self.assertNotIn('submitted_at', result)
            self.assertEqual(result['responses'], self.record['responses'])
            self.assertEqual(result['uploads'], self.record['uploads'])
            self.assertEqual((self.folder / 'original.png').read_bytes(), b'original image bytes')
        self.assertFalse(server.read_json(self.path)['submitted'])

    def test_modify_and_resubmit_replaces_previous_grading(self):
        choice = {'id': 'q1', 'score': 2, 'grading': {'mode': 'single_choice'},
                  'answer': {'correct_option_ids': ['A']}, 'explanation': 'why', 'rubric': []}
        written = {'id': 'q2', 'score': 15, 'grading': {'mode': 'manual'},
                   'answer': {'reference': 'reference'}, 'explanation': 'why', 'rubric': []}
        with patch.object(server, 'questions', return_value=[choice, written]):
            self.request('/api/withdraw')
            self.request('/api/save', question_id='q1', response={'selected_option_ids': ['A']})
            status, result = self.request('/api/submit')
        self.assertEqual(status, 200)
        self.assertEqual(result['results'][0]['score'], 2)
        self.assertEqual(result['results'][1]['status'], 'manual_review')
        self.assertTrue(server.read_json(self.path)['submitted'])

    def test_invalid_session_cannot_change_existing_record(self):
        before = self.path.read_bytes()
        status, _ = self.request('/api/withdraw', session_id='../other')
        self.assertEqual(status, 400)
        self.assertEqual(self.path.read_bytes(), before)
