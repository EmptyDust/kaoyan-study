#!/usr/bin/env python3
"""Loopback-only local exam runner with editable answer files."""

import base64
import json
import mimetypes
import os
import re
import threading
import time
import uuid
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

ROOT = Path(__file__).resolve().parent
BANK = ROOT / "bank"
SESSIONS = ROOT / "sessions"
HOST = "127.0.0.1"
PORT = int(os.environ.get("KAOYAN_EXAM_PORT", "8765"))
MAX_BODY = 12 * 1024 * 1024
STUDY_STATE_FILE = ROOT / "study-state.json"
STUDY_LOCK = threading.RLock()
SESSION_LOCK = threading.RLock()


def now():
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def time_ms():
    return time.time_ns() // 1_000_000


def study_state():
    return read_json(STUDY_STATE_FILE) if STUDY_STATE_FILE.exists() else {"marked_question_ids": [], "timers": {}, "timer_marks": {}}


def write_json_atomic(path, record):
    temporary = path.with_name(f".{path.name}.{uuid.uuid4().hex}.tmp")
    try:
        temporary.write_text(json.dumps(record, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


def write_study_state(record):
    write_json_atomic(STUDY_STATE_FILE, record)


def timer_elapsed(timer, timestamp):
    started = timer.get("started_at_ms")
    return timer.get("elapsed_ms", 0) + (max(0, timestamp - started) if started is not None else 0)


def update_timer(timer, action, timestamp):
    if not isinstance(action, str) or action not in {"start", "pause", "reset"}:
        raise ValueError("Invalid timer action")
    updated = {"elapsed_ms": timer.get("elapsed_ms", 0), "started_at_ms": timer.get("started_at_ms")}
    if action == "start" and updated["started_at_ms"] is None:
        updated["started_at_ms"] = timestamp
    elif action == "pause":
        updated = {"elapsed_ms": timer_elapsed(updated, timestamp), "started_at_ms": None}
    elif action == "reset":
        updated = {"elapsed_ms": 0, "started_at_ms": None}
    return updated


def validate_timer_session(sid):
    if not isinstance(sid, str):
        raise ValueError("Invalid session id")
    if not (session_path(sid) / "answers.json").is_file():
        raise ValueError("Session not found")


def read_study_progress(sid):
    validate_timer_session(sid)
    with STUDY_LOCK:
        record = study_state()
        return {"marked_question_ids": record.get("marked_question_ids", []),
                "timer": record.get("timers", {}).get(sid, {"elapsed_ms": 0, "started_at_ms": None}),
                "timer_marks": record.get("timer_marks", {}).get(sid, []),
                "server_time_ms": time_ms()}


def save_mark(qid, marked):
    if not isinstance(qid, str) or not isinstance(marked, bool) or qid not in {q["id"] for q in questions()}:
        raise ValueError("Select a valid question and mark state")
    with STUDY_LOCK:
        record = study_state()
        marks = set(record.get("marked_question_ids", []))
        if marked:
            marks.add(qid)
        else:
            marks.discard(qid)
        record["marked_question_ids"] = sorted(marks)
        write_study_state(record)
        return {"question_id": qid, "marked": marked}


def save_timer(sid, action):
    validate_timer_session(sid)
    with STUDY_LOCK:
        record = study_state()
        timers = record.setdefault("timers", {})
        timestamp = time_ms()
        timers[sid] = update_timer(timers.get(sid, {}), action, timestamp)
        write_study_state(record)
        return {"timer": timers[sid], "server_time_ms": timestamp}


def save_timer_mark(sid, label, question_id=None, section=None, question_number=None):
    """Save a named checkpoint against the active answer sheet's elapsed timer."""
    validate_timer_session(sid)
    session = read_json(session_path(sid) / "answers.json")
    if question_id is not None and question_id not in session.get("question_ids", []):
        raise ValueError("Question is not part of this session")
    label = str(label or "").strip()[:80]
    if not label:
        label = "时间标记"
    section = str(section or "").strip()[:100]
    try:
        question_number = int(question_number) if question_number is not None else None
    except (TypeError, ValueError):
        question_number = None
    with STUDY_LOCK:
        record = study_state()
        timestamp = time_ms()
        timer = record.get("timers", {}).get(sid, {"elapsed_ms": 0, "started_at_ms": None})
        marker = {"id": uuid.uuid4().hex[:12], "label": label,
                  "elapsed_ms": timer_elapsed(timer, timestamp),
                  "created_at_ms": timestamp}
        if question_id is not None:
            marker["question_id"] = question_id
        if section:
            marker["section"] = section
        if question_number is not None:
            marker["question_number"] = question_number
        marks = record.setdefault("timer_marks", {})
        marks.setdefault(sid, []).append(marker)
        # Keep the checkpoint list useful over long-running sessions.
        marks[sid] = marks[sid][-100:]
        write_study_state(record)
        return {"timer_mark": marker, "timer_marks": marks[sid], "server_time_ms": timestamp}


def delete_timer_mark(sid, marker_id):
    validate_timer_session(sid)
    marker_id = str(marker_id or "")
    if not re.fullmatch(r"[0-9a-f]{12}", marker_id):
        raise ValueError("Invalid timer mark")
    with STUDY_LOCK:
        record = study_state()
        marks = record.setdefault("timer_marks", {})
        before = marks.get(sid, [])
        marks[sid] = [marker for marker in before if marker.get("id") != marker_id]
        if len(marks[sid]) == len(before):
            raise ValueError("Timer mark not found")
        write_study_state(record)
        return {"timer_marks": marks[sid]}


def session_path(session_id):
    if not re.fullmatch(r"[0-9a-f-]{36}", session_id):
        raise ValueError("Invalid session id")
    target = (SESSIONS / session_id).resolve()
    if SESSIONS.resolve() not in target.parents:
        raise ValueError("Invalid session path")
    return target


def matching_sessions(query):
    """Find this paper's attempts, including records created by older versions."""
    raw_ids = parse_qs(query).get("question_ids", [None])[0]
    ids = json.loads(raw_ids) if raw_ids is not None else None
    if ids is not None and (not isinstance(ids, list) or not ids
                            or any(not isinstance(item, str) for item in ids)
                            or len(set(ids)) != len(ids)):
        raise ValueError("Invalid question ids")
    records = []
    for path in sorted(SESSIONS.glob("*/answers.json"), key=lambda p: p.stat().st_mtime, reverse=True):
        record = read_json(path)
        if ids is None or set(record["question_ids"]) == set(ids):
            records.append(record)
    return records


def answered_count(record):
    answered = {qid for qid, response in record.get("responses", {}).items()
                if str(response.get("text", "")).strip()
                or response.get("selected_option_ids") or response.get("images")}
    answered.update(item["question_id"] for item in record.get("uploads", []))
    return len(answered)


def resumable_session(records):
    # Old paper switches created blank attempts. They must not mask actual work.
    return next((record for record in records if answered_count(record)
                 or record.get("submitted") or record.get("explicit_new")),
                records[0] if records else None)


def public_session(record):
    if record is not None:
        sid = record["session_id"]
        for upload in record.get("uploads", []):
            upload["url"] = f"/session-files/{sid}/{upload['file']}"
    return record


def questions():
    items = []
    for path in sorted(BANK.glob("*.json")):
        loaded = read_json(path)
        candidates = loaded if isinstance(loaded, list) else [loaded]
        for item in candidates:
            items.append(normalize_paper_item(item) if "section" in item and "type" in item else item)
    return items


def normalize_paper_item(item):
    section = item["section"]
    is_choice = item["type"] == "单项选择"
    points = [{"criterion": label, "points": score, "evidence": label}
              for label, score in item["rubric"]]
    answer = {"visibility": "after_submission", "reference": item["answer"] if is_choice else item["answer"],
              "accepted_alternatives": []}
    blocks = [{"type": "markdown", "content": item["prompt"]}]
    if is_choice:
        answer["correct_option_ids"] = [item["answer"]]
        blocks.append({"type": "choice", "selection": "single",
                       "options": [{"id": chr(65 + i), "content": text} for i, text in enumerate(item["options"])]})
    return {
        "schema_version": "1.0", "id": item["id"],
        "exam": {"subject": "408", "paper": "408 标准结构模拟卷", "section": section,
                 "question_type": item["type"], "year_style": "training"},
        "knowledge_points": item["knowledge"], "score": item["score"], "suggested_minutes": item["minutes"],
        "grading": {"mode": "single_choice" if is_choice else "manual"},
        "prompt": {"blocks": blocks}, "answer": answer, "rubric": points,
        "explanation": item.get("explanation", ""), "references": []
    }


class Handler(BaseHTTPRequestHandler):
    server_version = "KaoyanLocal/1.0"

    def log_message(self, fmt, *args):
        print("%s - %s" % (self.address_string(), fmt % args))

    def _send(self, status, body, content_type="application/json; charset=utf-8"):
        payload = body if isinstance(body, bytes) else json.dumps(body, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(payload)

    def _body(self):
        length = int(self.headers.get("Content-Length", "0"))
        if length > MAX_BODY:
            raise ValueError("Request too large")
        return self.rfile.read(length)

    def _json(self):
        return json.loads(self._body().decode("utf-8"))

    def _check_origin(self):
        origin = self.headers.get("Origin")
        if origin and origin not in {f"http://{HOST}:{PORT}", f"http://localhost:{PORT}"}:
            raise ValueError("Cross-origin request rejected")

    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path.startswith("/local-paper-images/"):
            if self.client_address[0] != "127.0.0.1":
                return self._send(403, {"error": "Local access only"})
            name = unquote(parsed.path.removeprefix("/local-paper-images/"))
            if not re.fullmatch(r"(?:english1|math1|politics)/20\d{2}/[A-Za-z0-9_-]+\.png", name):
                return self._send(404, {"error": "Not found"})
            archive = "politics-2009-2026" if name.startswith("politics/") else "math-english-2010-2026"
            image = ROOT / "resources/past-papers" / archive / "question-images" / name
            if not image.is_file():
                return self._send(404, {"error": "Not found"})
            return self._send(200, image.read_bytes(), "image/png")
        if parsed.path.startswith("/local-papers/"):
            # Personal paper files stay outside public assets and are loopback-only.
            if self.client_address[0] != "127.0.0.1":
                return self._send(403, {"error": "Local access only"})
            name = unquote(parsed.path.removeprefix("/local-papers/"))
            if not re.fullmatch(r"(?:english1|math1|politics)-20\d{2}\.pdf", name):
                return self._send(404, {"error": "Not found"})
            archive = "politics-2009-2026" if name.startswith("politics-") else "math-english-2010-2026"
            paper = ROOT / "resources/past-papers" / archive / "files" / name
            if not paper.is_file():
                return self._send(404, {"error": "Not found"})
            return self._send(200, paper.read_bytes(), "application/pdf")
        if parsed.path == "/api/study-state":
            try:
                sid = parse_qs(parsed.query).get("session_id", [""])[0]
                return self._send(200, read_study_progress(sid))
            except (ValueError, KeyError, OSError) as exc:
                return self._send(400, {"error": str(exc)})
        if parsed.path == "/api/questions":
            public = []
            for item in questions():
                clone = dict(item)
                clone.pop("answer", None)
                clone.pop("rubric", None)
                clone.pop("explanation", None)
                public.append(clone)
            return self._send(200, public)
        if parsed.path == "/api/sources":
            source_file = ROOT / "sources.json"
            return self._send(200, read_json(source_file) if source_file.is_file() else [])
        if parsed.path in {"/api/session/latest", "/api/sessions"}:
            try:
                records = matching_sessions(parsed.query)
                if parsed.path == "/api/sessions":
                    return self._send(200, [
                        {"session_id": record["session_id"], "created_at": record["created_at"],
                         "updated_at": record["updated_at"], "submitted": record.get("submitted", False),
                         "answered_count": answered_count(record), "upload_count": len(record.get("uploads", []))}
                        for record in records])
                record = resumable_session(records) if parsed.query else (records[0] if records else None)
                return self._send(200, public_session(record))
            except (ValueError, KeyError, OSError) as exc:
                return self._send(400, {"error": str(exc)})
        if parsed.path.startswith("/api/session/"):
            try:
                record = read_json(session_path(parsed.path.rsplit("/", 1)[-1]) / "answers.json")
                return self._send(200, public_session(record))
            except (ValueError, KeyError, OSError) as exc:
                return self._send(404, {"error": str(exc)})
        if parsed.path.startswith("/session-files/"):
            parts = parsed.path.split("/")
            if len(parts) != 4:
                return self._send(404, {"error": "Not found"})
            try:
                folder = session_path(parts[2])
                file_path = (folder / unquote(parts[3])).resolve()
                if folder not in file_path.parents or not file_path.is_file():
                    return self._send(404, {"error": "Not found"})
                kind = mimetypes.guess_type(file_path.name)[0] or "application/octet-stream"
                return self._send(200, file_path.read_bytes(), kind)
            except (ValueError, OSError):
                return self._send(404, {"error": "Not found"})
        path = "/index.html" if parsed.path == "/" else parsed.path
        allowed = {"/index.html", "/app.js", "/styles.css", "/local-materials.html"}
        public_root = (ROOT / "public").resolve()
        asset = (public_root / unquote(path).lstrip("/")).resolve()
        vendor_root = public_root / "vendor"
        materials_root = public_root / "assets"
        local_asset = ((path.startswith("/vendor/") and vendor_root in asset.parents)
                       or (path.startswith("/assets/") and materials_root in asset.parents)) and asset.is_file()
        if path not in allowed and not local_asset:
            return self._send(404, "Not found", "text/plain; charset=utf-8")
        return self._send(200, asset.read_bytes(), mimetypes.guess_type(str(asset))[0] or "application/octet-stream")

    def do_POST(self):
        try:
            self._check_origin()
            data = self._json()
            if self.path == "/api/mark":
                return self._send(200, save_mark(data.get("question_id"), data.get("marked")))
            if self.path == "/api/timer":
                return self._send(200, save_timer(data.get("session_id", ""), data.get("action")))
            with SESSION_LOCK:
                return self._session_post(data)
        except (ValueError, KeyError, json.JSONDecodeError, OSError) as exc:
            return self._send(400, {"error": str(exc)})

    def _session_post(self, data):
        if self.path == "/api/session":
            ids = data.get("question_ids", [])
            known = {q["id"] for q in questions()}
            if not ids or len(ids) > 100 or any(item not in known for item in ids):
                return self._send(400, {"error": "Select valid questions"})
            sid = str(uuid.uuid4())
            folder = session_path(sid)
            folder.mkdir(parents=True)
            record = {"session_id": sid, "created_at": now(), "updated_at": now(), "submitted": False,
                      "question_ids": ids, "responses": {}, "uploads": [], "grading": None,
                      "explicit_new": bool(data.get("explicit_new", False)),
                      "answer_file": str(folder / "answers.json")}
            write_json_atomic(folder / "answers.json", record)
            return self._send(201, record)
        sid = data.get("session_id", "")
        folder = session_path(sid)
        answer_file = folder / "answers.json"
        record = read_json(answer_file)
        if self.path == "/api/withdraw":
            record["submitted"] = False
            record["grading"] = None
            record.pop("submitted_at", None)
            record["updated_at"] = now()
            write_json_atomic(answer_file, record)
            return self._send(200, record)
        if self.path == "/api/save":
            qid = data.get("question_id")
            if qid not in record["question_ids"]:
                return self._send(400, {"error": "Question is not part of this session"})
            record["responses"][qid] = data.get("response", {})
            record["updated_at"] = now()
            write_json_atomic(answer_file, record)
            return self._send(200, {"saved_at": record["updated_at"], "file": str(answer_file)})
        if self.path == "/api/upload":
            qid = data.get("question_id")
            if qid not in record["question_ids"]:
                return self._send(400, {"error": "Question is not part of this session"})
            mime = data.get("mime", "")
            if mime not in {"image/jpeg", "image/png", "image/webp"}:
                return self._send(400, {"error": "Only JPEG, PNG, or WebP images are accepted"})
            raw = base64.b64decode(data.get("data", ""), validate=True)
            if not raw or len(raw) > 8 * 1024 * 1024:
                return self._send(400, {"error": "Image must be under 8 MB"})
            suffix = {"image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp"}[mime]
            name = f"answer-{uuid.uuid4().hex[:10]}{suffix}"
            (folder / name).write_bytes(raw)
            original_name = data.get("original_name", "")
            original_name = Path(str(original_name).replace("\\", "/")).name[:255]
            item = {"question_id": qid, "file": name, "uploaded_at": now(),
                    "original_name": original_name, "mime": mime, "size_bytes": len(raw)}
            record["uploads"].append(item)
            record["updated_at"] = now()
            write_json_atomic(answer_file, record)
            return self._send(201, {**item, "url": f"/session-files/{sid}/{name}", "file_path": str(folder / name)})
        if self.path == "/api/delete-upload":
            file_name = Path(str(data.get("file", "")).replace("\\", "/")).name
            if not file_name or file_name != str(data.get("file", "")) or not re.fullmatch(r"answer-[0-9a-f]{10}\.(?:jpg|png|webp)", file_name):
                return self._send(400, {"error": "Invalid image file"})
            upload = next((item for item in record.get("uploads", []) if item.get("file") == file_name), None)
            if upload is None:
                return self._send(404, {"error": "Image not found"})
            record["uploads"] = [item for item in record.get("uploads", []) if item.get("file") != file_name]
            record["updated_at"] = now()
            write_json_atomic(answer_file, record)
            (folder / file_name).unlink(missing_ok=True)
            return self._send(200, {"deleted": file_name, "session_id": sid})
        if self.path == "/api/submit":
            results = []
            by_id = {q["id"]: q for q in questions()}
            for qid in record["question_ids"]:
                q = by_id[qid]
                response = record["responses"].get(qid, {})
                mode = q["grading"]["mode"]
                grade = {"mode": mode, "score": None, "max_score": q["score"], "status": "manual_review"}
                if mode in {"single_choice", "multiple_choice"}:
                    selected = set(response.get("selected_option_ids", []))
                    expected = set(q["answer"].get("correct_option_ids", []))
                    correct = selected == expected
                    grade.update(score=q["score"] if correct else 0, status="auto_graded",
                                 selected_option_ids=sorted(selected), correct_option_ids=sorted(expected),
                                 explanation=q["explanation"], rubric=q["rubric"])
                elif mode == "exact_text":
                    text = str(response.get("text", "")).strip()
                    accepted = [str(x).strip() for x in q["answer"].get("accepted_texts", [])]
                    correct = text in accepted
                    grade.update(score=q["score"] if correct else 0, status="auto_graded",
                                 accepted_texts=accepted, explanation=q["explanation"], rubric=q["rubric"])
                else:
                    grade.update(rubric=q["rubric"], reference_answer=q["answer"].get("reference", ""),
                                 explanation=q["explanation"])
                results.append({"question_id": qid, **grade})
            record["submitted"] = True
            record["submitted_at"] = now()
            record["updated_at"] = record["submitted_at"]
            record["grading"] = results
            write_json_atomic(answer_file, record)
            return self._send(200, {"results": results, "file": str(answer_file), "submitted_at": record["submitted_at"]})
        return self._send(404, {"error": "Not found"})


if __name__ == "__main__":
    BANK.mkdir(exist_ok=True)
    SESSIONS.mkdir(exist_ok=True)
    print(f"Kaoyan exam app: http://{HOST}:{PORT}")
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
