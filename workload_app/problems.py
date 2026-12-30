"""Problems and ideas: what anybody using the app says needs fixing or could
be done better, and the answers they get back.

Anybody signed in, manager or team member, can send one from any page: what
kind it is, where in the app, how much it gets in the way, what happened and
what they expected, a picture if they have one, and what the app noticed
itself (the tab, the screen, the last problem messages it showed).  Whoever
looks after the site -- its administrator inside a larger site, an admin
account on its own -- reads every one, says where it stands and writes back.
The sender sees each answer on their own list, and their phone is told.

Kept in the account database beside the accounts, since a report belongs to
the site rather than to one unit.  Nothing is ever deleted from here: a
report that will not be acted on is marked "Not doing" with a reason.
"""

from __future__ import annotations

import base64
import binascii
import json
import sqlite3
from typing import Any, Dict, List, Optional

from .accounts import AccountError, now

#: What a report can be, as the form says it.
KINDS = {
    "wrong": "Something is wrong",
    "better": "Could work better",
    "idea": "A new idea",
    "question": "A question",
}
#: How much it gets in the way.
IMPACTS = {
    "stops": "It stops my work",
    "slows": "It slows me down",
    "small": "Small thing",
}
#: Where a report stands, in the order they usually go.
STATUSES = {
    "new": "New",
    "looking": "Being looked at",
    "need_info": "Needs more from you",
    "planned": "Planned for later",
    "done": "Done",
    "not_doing": "Not doing",
}
#: The ones still to be acted on.
OPEN = ("new", "looking", "need_info", "planned")
#: What the sender's list says each one means for them.
STATUS_MEANS = {
    "new": "Sent. Nobody has looked yet.",
    "looking": "Somebody is on it.",
    "need_info": "Add a note below to say more.",
    "planned": "Agreed, and kept for a later change.",
    "done": "Fixed or added. Try it again.",
    "not_doing": "Will not be changed. The note says why.",
}

MAX_TEXT = 4000
MAX_WHERE = 120
#: A picture, after the phone has shrunk it, as base64.
MAX_PICTURE = 2_500_000
PICTURE_TYPES = ("image/jpeg", "image/png", "image/webp")
#: What the app noticed by itself, as JSON.
MAX_DETAILS = 8000

SCHEMA = """
CREATE TABLE IF NOT EXISTS problem_reports (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id         INTEGER,
    reporter        TEXT NOT NULL DEFAULT '',
    role            TEXT NOT NULL DEFAULT '',
    unit_name       TEXT NOT NULL DEFAULT '',
    kind            TEXT NOT NULL,
    impact          TEXT NOT NULL,
    area            TEXT NOT NULL DEFAULT '',
    what            TEXT NOT NULL,
    expected        TEXT NOT NULL DEFAULT '',
    picture         TEXT,
    details         TEXT NOT NULL DEFAULT '{}',
    status          TEXT NOT NULL DEFAULT 'new',
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL,
    sender_unread   INTEGER NOT NULL DEFAULT 0,
    reader_unread   INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS problem_reports_user ON problem_reports(user_id);

-- The conversation under a report: answers from whoever reads them, more
-- detail from the sender, and each change of where it stands.
CREATE TABLE IF NOT EXISTS problem_notes (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    report_id   INTEGER NOT NULL REFERENCES problem_reports(id) ON DELETE CASCADE,
    user_id     INTEGER,
    author      TEXT NOT NULL DEFAULT '',
    by_reader   INTEGER NOT NULL DEFAULT 0,
    text        TEXT NOT NULL DEFAULT '',
    status      TEXT,
    created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS problem_notes_report ON problem_notes(report_id);

-- Who has read the reports as their administrator, so their phones hear
-- about a new one.  Inside a larger site only the site knows who that is,
-- and it says so request by request; this remembers it.
CREATE TABLE IF NOT EXISTS problem_readers (
    user_id  INTEGER PRIMARY KEY,
    seen_at  TEXT NOT NULL
);
"""

_LIST_COLUMNS = ("id, user_id, reporter, role, unit_name, kind, impact, area, what, "
                 "expected, picture IS NOT NULL AS has_picture, status, created_at, "
                 "updated_at, sender_unread, reader_unread")


def _choice(value: Any, choices: Dict[str, str], what: str) -> str:
    value = str(value or "").strip()
    if value not in choices:
        raise AccountError(f"Pick {what}.")
    return value


def _text(value: Any, limit: int) -> str:
    text = str(value or "").replace("\r\n", "\n").strip()
    if len(text) > limit:
        raise AccountError(f"Keep it under {limit} letters.")
    return text


def clean_picture(value: Any) -> Optional[str]:
    """A picture as a data address, checked to be the image it says it is."""
    if value in (None, ""):
        return None
    text = str(value).strip()
    head, sep, data = text.partition(",")
    kind = head[5:].split(";")[0] if head.startswith("data:") else ""
    if not sep or kind not in PICTURE_TYPES or not head.endswith(";base64"):
        raise AccountError("The picture must be a photo or screenshot (JPEG, PNG or WebP).")
    if len(data) > MAX_PICTURE:
        raise AccountError("That picture is too big. Try a smaller screenshot.")
    try:
        raw = base64.b64decode(data, validate=True)
    except (binascii.Error, ValueError):
        raise AccountError("That picture could not be read.")
    signatures = {"image/jpeg": (b"\xff\xd8\xff",), "image/png": (b"\x89PNG\r\n\x1a\n",),
                  "image/webp": (b"RIFF",)}
    if not raw.startswith(signatures[kind]) or (kind == "image/webp" and raw[8:12] != b"WEBP"):
        raise AccountError("That picture could not be read.")
    return text


def clean_details(value: Any) -> str:
    """What the app noticed by itself: a small object of plain values."""
    if not isinstance(value, dict):
        return "{}"
    out: Dict[str, Any] = {}
    for key, item in list(value.items())[:20]:
        key = str(key)[:40]
        if isinstance(item, (str, int, float, bool)) or item is None:
            out[key] = item if not isinstance(item, str) else item[:600]
        elif isinstance(item, list):
            out[key] = [str(x)[:600] for x in item[:8]]
    text = json.dumps(out, ensure_ascii=False)
    if len(text) > MAX_DETAILS:
        raise AccountError("Too much detail came with the report.")
    return text


class Problems:
    """The reports, in the account database at ``accounts.path``."""

    def __init__(self, accounts):
        self.accounts = accounts
        with self._connect() as db:
            db.executescript(SCHEMA)

    def _connect(self) -> sqlite3.Connection:
        return self.accounts._connect()

    # -- sending ---------------------------------------------------------
    def send(self, user: Dict[str, Any], body: Dict[str, Any], *,
             unit_name: str = "") -> Dict[str, Any]:
        kind = _choice(body.get("kind"), KINDS, "what kind it is")
        impact = _choice(body.get("impact") or "small", IMPACTS, "how much it gets in the way")
        what = _text(body.get("what"), MAX_TEXT)
        if len(what) < 3:
            raise AccountError("Say in a few words what happened or what you would like.")
        expected = _text(body.get("expected"), MAX_TEXT)
        area = _text(body.get("area"), MAX_WHERE)
        picture = clean_picture(body.get("picture"))
        details = clean_details(body.get("details"))
        stamp = now()
        with self._connect() as db:
            cursor = db.execute(
                "INSERT INTO problem_reports (user_id, reporter, role, unit_name, kind, "
                "impact, area, what, expected, picture, details, created_at, updated_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (user["id"], user.get("display_name") or user.get("username") or "",
                 user.get("role") or "", str(unit_name or "")[:120], kind, impact, area,
                 what, expected, picture, details, stamp, stamp))
            report_id = cursor.lastrowid
        return self.get(report_id)

    def add_note(self, report_id: int, user: Dict[str, Any], text: Any, *,
                 by_reader: bool) -> Dict[str, Any]:
        text = _text(text, MAX_TEXT)
        if not text:
            raise AccountError("Write something first.")
        report = self._row(report_id)
        stamp = now()
        with self._connect() as db:
            db.execute(
                "INSERT INTO problem_notes (report_id, user_id, author, by_reader, text, "
                "created_at) VALUES (?, ?, ?, ?, ?, ?)",
                (report_id, user["id"], user.get("display_name") or user.get("username") or "",
                 int(by_reader), text, stamp))
            if by_reader:
                db.execute("UPDATE problem_reports SET sender_unread = 1, updated_at = ? "
                           "WHERE id = ?", (stamp, report_id))
            else:
                # More detail when more was asked for: back to whoever reads.
                status = "looking" if report["status"] == "need_info" else report["status"]
                db.execute("UPDATE problem_reports SET reader_unread = 1, status = ?, "
                           "updated_at = ? WHERE id = ?", (status, stamp, report_id))
        return self.get(report_id)

    def set_status(self, report_id: int, user: Dict[str, Any], status: Any,
                   note: Any = "") -> Dict[str, Any]:
        status = _choice(status, STATUSES, "where it stands")
        note = _text(note, MAX_TEXT)
        report = self._row(report_id)
        if status == "not_doing" and not note:
            raise AccountError("Say why it will not be done, so the sender knows.")
        if status == "need_info" and not note:
            raise AccountError("Say what you need to know.")
        if status == report["status"] and not note:
            return self.get(report_id)
        stamp = now()
        with self._connect() as db:
            db.execute(
                "INSERT INTO problem_notes (report_id, user_id, author, by_reader, text, "
                "status, created_at) VALUES (?, ?, ?, 1, ?, ?, ?)",
                (report_id, user["id"], user.get("display_name") or user.get("username") or "",
                 note, status if status != report["status"] else None, stamp))
            # Whoever changed it knows already; the sender is told unless it
            # is them.
            db.execute("UPDATE problem_reports SET status = ?, sender_unread = ?, "
                       "reader_unread = 0, updated_at = ? WHERE id = ?",
                       (status, int(report["user_id"] != user["id"]), stamp, report_id))
        return self.get(report_id)

    # -- reading ---------------------------------------------------------
    def _row(self, report_id: int) -> Dict[str, Any]:
        with self._connect() as db:
            row = db.execute("SELECT * FROM problem_reports WHERE id = ?",
                             (report_id,)).fetchone()
        if row is None:
            raise LookupError("There is no such report.")
        return dict(row)

    def owner_of(self, report_id: int) -> Optional[int]:
        return self._row(report_id)["user_id"]

    def get(self, report_id: int) -> Dict[str, Any]:
        report = self._row(report_id)
        try:
            report["details"] = json.loads(report["details"] or "{}")
        except ValueError:
            report["details"] = {}
        report["has_picture"] = bool(report["picture"])
        with self._connect() as db:
            report["notes"] = [dict(r) for r in db.execute(
                "SELECT id, author, by_reader, text, status, created_at FROM problem_notes "
                "WHERE report_id = ? ORDER BY id", (report_id,))]
        for note in report["notes"]:
            note["by_reader"] = bool(note["by_reader"])
        return _dress(report)

    def mine(self, user_id: int) -> List[Dict[str, Any]]:
        with self._connect() as db:
            rows = db.execute(f"SELECT {_LIST_COLUMNS} FROM problem_reports "
                              "WHERE user_id = ? ORDER BY id DESC", (user_id,)).fetchall()
            return self._with_counts(db, rows)

    def everyone(self) -> List[Dict[str, Any]]:
        with self._connect() as db:
            rows = db.execute(f"SELECT {_LIST_COLUMNS} FROM problem_reports "
                              "ORDER BY id DESC").fetchall()
            return self._with_counts(db, rows)

    @staticmethod
    def _with_counts(db, rows) -> List[Dict[str, Any]]:
        out = []
        counts = {r["report_id"]: r["n"] for r in db.execute(
            "SELECT report_id, COUNT(*) AS n FROM problem_notes WHERE text != '' "
            "GROUP BY report_id")}
        for row in rows:
            item = dict(row)
            item["has_picture"] = bool(item["has_picture"])
            item["notes"] = counts.get(item["id"], 0)
            out.append(_dress(item))
        return out

    def seen_by_sender(self, user_id: int) -> None:
        with self._connect() as db:
            db.execute("UPDATE problem_reports SET sender_unread = 0 WHERE user_id = ?",
                       (user_id,))

    def seen_by_reader(self, report_id: int) -> None:
        with self._connect() as db:
            db.execute("UPDATE problem_reports SET reader_unread = 0 WHERE id = ?",
                       (report_id,))

    # -- who reads them --------------------------------------------------
    def note_reader(self, user_id: int) -> None:
        with self._connect() as db:
            db.execute("INSERT INTO problem_readers (user_id, seen_at) VALUES (?, ?) "
                       "ON CONFLICT(user_id) DO UPDATE SET seen_at = excluded.seen_at",
                       (user_id, now()))

    def readers(self) -> List[int]:
        """Everybody who reads the reports: remembered site administrators
        and the admin accounts."""
        with self._connect() as db:
            ids = {r["user_id"] for r in db.execute("SELECT user_id FROM problem_readers")}
            ids |= {r["id"] for r in db.execute("SELECT id FROM users WHERE is_admin = 1")}
        return sorted(ids)


def _dress(report: Dict[str, Any]) -> Dict[str, Any]:
    """The words for each code, so every screen says them the same way."""
    report["kind_label"] = KINDS.get(report["kind"], report["kind"])
    report["impact_label"] = IMPACTS.get(report["impact"], report["impact"])
    report["status_label"] = STATUSES.get(report["status"], report["status"])
    report["status_means"] = STATUS_MEANS.get(report["status"], "")
    report["open"] = report["status"] in OPEN
    report["sender_unread"] = bool(report.get("sender_unread"))
    report["reader_unread"] = bool(report.get("reader_unread"))
    return report


def counts(reports: List[Dict[str, Any]]) -> Dict[str, int]:
    out = {key: 0 for key in STATUSES}
    for report in reports:
        out[report["status"]] = out.get(report["status"], 0) + 1
    out["open"] = sum(out[k] for k in OPEN)
    out["stops"] = sum(1 for r in reports if r["open"] and r["impact"] == "stops")
    return out


def choices() -> Dict[str, Any]:
    pairs = lambda d: [{"value": k, "label": v} for k, v in d.items()]  # noqa: E731
    return {"kinds": pairs(KINDS), "impacts": pairs(IMPACTS), "statuses": pairs(STATUSES),
            "status_means": STATUS_MEANS}
