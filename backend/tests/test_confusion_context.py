import json
import sqlite3
import unittest

from backend.app.main import _confusion_snapshot
from backend.app.schemas import Event


class ConfusionContext(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(":memory:")
        self.addCleanup(self.conn.close)
        self.conn.execute("CREATE TABLE events(course INTEGER,payload TEXT)")

    def stored(self, course, **fields):
        row = dict(session="live-a", time=1000, kind="text", text="")
        row.update(fields)
        self.conn.execute("INSERT INTO events VALUES(?,?)", (course, json.dumps(row)))

    def question(self, **fields):
        defaults = dict(id="q1", kind="question", text="没听懂 · 待回顾", time=5000, session="offline-b")
        defaults.update(fields)
        return Event(**defaults)

    def test_explicit_context_copies_question_sentence_and_candidate(self):
        self.stored(1, id="u1", text="The scheduler picks the next ready process.",
                    result=dict(status="confirmed", mode="REMOTE_AI", candidates=[
                        dict(page=3, chapter="Scheduling", quote="picks the next ready process")]))
        snap = _confusion_snapshot(self.conn, 1, self.question(time=5000, context_event_id="u1"))
        self.assertEqual(snap["text"], "The scheduler picks the next ready process.")
        self.assertEqual(snap["context_event_id"], "u1")
        self.assertEqual(snap["context_source"], "explicit")
        self.assertEqual(snap["question"], "没听懂 · 待回顾")
        self.assertEqual(snap["status"], "confirmed")
        self.assertEqual(snap["candidates"][0]["page"], 3)

    def test_same_session_fallback_ignores_stale_other_session_and_questions(self):
        self.stored(1, id="old", time=1000, session="s", text="old sentence",
                    result=dict(status="confirmed", candidates=[dict(quote="old")]))
        self.stored(1, id="new", time=4000, session="s", text="latest sentence",
                    result=dict(status="pending", candidates=[dict(quote="latest"), dict(quote="second")]))
        self.stored(1, id="other", time=4500, session="other", text="other session",
                    result=dict(status="confirmed", candidates=[dict(quote="other")]))
        snap = _confusion_snapshot(self.conn, 1, self.question(session="s", time=5000))
        self.assertEqual(snap["text"], "latest sentence")
        self.assertEqual(snap["context_event_id"], "new")
        self.assertEqual(snap["context_source"], "same_session")
        self.assertEqual(snap["status"], "pending")
        self.assertEqual(len(snap["candidates"]), 2)

    def test_outside_window_or_unmatched_hides_candidates_and_keeps_question(self):
        self.stored(1, id="stale", time=1000, session="s", text="stale sentence",
                    result=dict(status="confirmed", candidates=[dict(quote="stale")]))
        snap = _confusion_snapshot(self.conn, 1, self.question(session="s", time=500000, context_event_id="stale"))
        self.assertEqual(snap["text"], "")
        self.assertEqual(snap["candidates"], [])
        self.assertEqual(snap["context_event_id"], "")
        self.stored(1, id="unmatched", time=499000, session="s", text="no anchor",
                    result=dict(status="unmatched", candidates=[dict(quote="noise")]))
        snap2 = _confusion_snapshot(self.conn, 1, self.question(session="s", time=500000))
        self.assertEqual(snap2["text"], "no anchor")
        self.assertEqual(snap2["candidates"], [])
        self.assertEqual(snap2["status"], "unmatched")

    def test_legacy_text_preserved_and_custom_question_not_overwritten(self):
        snap = _confusion_snapshot(self.conn, 1, Event(
            id="q2", kind="question", text="没听懂 · 旧版附带原话", time=5000, session="offline-b"))
        self.assertEqual(snap["text"], "旧版附带原话")
        snap2 = _confusion_snapshot(self.conn, 1, Event(
            id="q3", kind="question", text="为什么就绪队列要分开？", time=5000, session="offline-b"))
        self.assertEqual(snap2["text"], "为什么就绪队列要分开？")
        self.assertEqual(snap2["candidates"], [])


if __name__ == "__main__":
    unittest.main()
