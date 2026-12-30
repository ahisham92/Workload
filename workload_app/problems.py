"""Problems and ideas: what anybody using the app says needs fixing or could
be done better, and the answers they get back.

Anybody signed in, manager or team member, can send one from any page: what
kind it is, where in the app, how much it gets in the way, what happened,
the steps that make it happen and what they expected, up to three pictures,
and what the app noticed itself (the tab, the screen, the last problem
messages it showed).  While nobody has looked they can still change it, or
take it back; once it is done they say whether it works now, and "Still
wrong" opens it again.

Whoever looks after the site -- its administrator inside a larger site, an
admin account on its own -- reads every one: says where it stands, how
urgent it is, answers (from ready answers if they like), keeps notes only
administrators see, marks one the same as another, and can show one to
everybody, who then say "Me too" instead of sending it again.  The whole
list downloads for Excel.

Kept in the account database beside the accounts, since a report belongs to
the site rather than to one unit.  Nothing is ever deleted from here: a
report that will not be acted on is marked "Not doing" with a reason, and
one taken back stays, marked so.
"""

from __future__ import annotations

import base64
import binascii
import csv
import io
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
#: How soon the administrator means to act on it.
PRIORITIES = {
    "high": "Do first",
    "normal": "Normal",
    "low": "When there is time",
}
#: Where a report stands, in the order they usually go.
STATUSES = {
    "new": "New",
    "looking": "Being looked at",
    "need_info": "Needs more from you",
    "planned": "Planned for later",
    "done": "Done",
    "not_doing": "Not doing",
    "same": "Same as another report",
    "withdrawn": "Taken back",
}
#: The ones the administrator can pick (the last two come from other steps).
READER_STATUSES = ("new", "looking", "need_info", "planned", "done", "not_doing")
#: The ones still to be acted on.
OPEN = ("new", "looking", "need_info", "planned")
#: What the sender's list says each one means for them.
STATUS_MEANS = {
    "new": "Sent. Nobody has looked yet. You can still change it.",
    "looking": "Somebody is on it.",
    "need_info": "Add a note below to say more.",
    "planned": "Agreed, and kept for a later change.",
    "done": "Fixed or added. Try it, then say if it works now.",
    "not_doing": "Will not be changed. The note says why.",
    "same": "Somebody sent this already. Follow that one instead.",
    "withdrawn": "You took it back. Nothing more happens.",
}
#: Answers the administrator can drop in with one tap.
READY_ANSWERS = [
    "Thanks, I can see it. Looking at it now.",
    "Fixed. Please try again after the next update.",
    "Could you add a screenshot of the screen when it happens?",
    "Which unit and which person was it for?",
    "Good idea. It is kept for a later change.",
    "This works as planned, and here is why:",
]
VERDICTS = {"works": "Works now", "still": "Still wrong"}

MAX_TEXT = 4000
MAX_WHERE = 120
MAX_PICTURES = 3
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
-- detail from the sender, and each change of where it stands.  private = 1
-- (added below) is a note only administrators see.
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

-- The pictures with a report, up to three, in the order they were added.
CREATE TABLE IF NOT EXISTS problem_pictures (
    report_id  INTEGER NOT NULL REFERENCES problem_reports(id) ON DELETE CASCADE,
    n          INTEGER NOT NULL,
    data       TEXT NOT NULL,
    PRIMARY KEY (report_id, n)
);

-- "Me too": somebody else has the same problem or wants the same thing.
CREATE TABLE IF NOT EXISTS problem_votes (
    report_id  INTEGER NOT NULL REFERENCES problem_reports(id) ON DELETE CASCADE,
    user_id    INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (report_id, user_id)
);
"""

#: Columns added after the first version, with what they hold.
_ADDED = (
    ("steps", "TEXT NOT NULL DEFAULT ''"),          # the steps that make it happen
    ("priority", "TEXT NOT NULL DEFAULT 'normal'"),
    ("public", "INTEGER NOT NULL DEFAULT 0"),       # shown to everybody
    ("same_as", "INTEGER"),                         # the report it repeats
    ("verdict", "TEXT NOT NULL DEFAULT ''"),        # works / still, after Done
)

_LIST_COLUMNS = ("id, user_id, reporter, role, unit_name, kind, impact, area, what, "
                 "expected, steps, priority, public, same_as, verdict, status, "
                 "created_at, updated_at, sender_unread, reader_unread")


def _choice(value: Any, choices, what: str) -> str:
    value = str(value or "").strip()
    if value not in choices:
        raise AccountError(f"Pick {what}.")
    return value


def _text(value: Any, limit: int) -> str:
    text = str(value or "").replace("\r\n", "\n").strip()
    if len(text) > limit:
        raise AccountError(f"Keep it under {limit} letters.")
    return text


def _who(user: Dict[str, Any]) -> str:
    return user.get("display_name") or user.get("username") or ""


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


def clean_pictures(body: Dict[str, Any]) -> List[str]:
    """Up to three pictures: "pictures" as a list, or one "picture"."""
    items = body.get("pictures")
    if items is None:
        items = [body.get("picture")] if body.get("picture") else []
    if not isinstance(items, list):
        raise AccountError("The pictures could not be read.")
    if len(items) > MAX_PICTURES:
        raise AccountError(f"Add at most {MAX_PICTURES} pictures.")
    return [p for p in (clean_picture(item) for item in items) if p]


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
            have = {row["name"] for row in db.execute("PRAGMA table_info(problem_reports)")}
            for column, kind in _ADDED:
                if column not in have:
                    db.execute(f"ALTER TABLE problem_reports ADD COLUMN {column} {kind}")
            notes = {row["name"] for row in db.execute("PRAGMA table_info(problem_notes)")}
            if "private" not in notes:
                db.execute("ALTER TABLE problem_notes ADD COLUMN private INTEGER NOT NULL DEFAULT 0")

    def _connect(self) -> sqlite3.Connection:
        return self.accounts._connect()

    # -- sending ---------------------------------------------------------
    def _fields(self, body: Dict[str, Any]) -> Dict[str, Any]:
        kind = _choice(body.get("kind"), KINDS, "what kind it is")
        impact = _choice(body.get("impact") or "small", IMPACTS, "how much it gets in the way")
        what = _text(body.get("what"), MAX_TEXT)
        if len(what) < 3:
            raise AccountError("Say in a few words what happened or what you would like.")
        return {"kind": kind, "impact": impact, "what": what,
                "expected": _text(body.get("expected"), MAX_TEXT),
                "steps": _text(body.get("steps"), MAX_TEXT),
                "area": _text(body.get("area"), MAX_WHERE)}

    def send(self, user: Dict[str, Any], body: Dict[str, Any], *,
             unit_name: str = "") -> Dict[str, Any]:
        fields = self._fields(body)
        pictures = clean_pictures(body)
        details = clean_details(body.get("details"))
        stamp = now()
        with self._connect() as db:
            cursor = db.execute(
                "INSERT INTO problem_reports (user_id, reporter, role, unit_name, kind, "
                "impact, area, what, expected, steps, details, created_at, updated_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (user["id"], _who(user), user.get("role") or "", str(unit_name or "")[:120],
                 fields["kind"], fields["impact"], fields["area"], fields["what"],
                 fields["expected"], fields["steps"], details, stamp, stamp))
            report_id = cursor.lastrowid
            for n, data in enumerate(pictures):
                db.execute("INSERT INTO problem_pictures (report_id, n, data) VALUES (?, ?, ?)",
                           (report_id, n, data))
        return self.get(report_id)

    def change(self, report_id: int, user: Dict[str, Any], body: Dict[str, Any]) -> Dict[str, Any]:
        """The sender puts it right while nobody has looked yet."""
        report = self._row(report_id)
        if report["status"] != "new":
            raise AccountError("Somebody is already on it. Add a note instead.")
        fields = self._fields({**report, **{k: v for k, v in body.items() if k in
                                           ("kind", "impact", "what", "expected", "steps", "area")}})
        pictures = clean_pictures(body) if "pictures" in body else None
        with self._connect() as db:
            db.execute("UPDATE problem_reports SET kind = ?, impact = ?, what = ?, expected = ?, "
                       "steps = ?, area = ?, updated_at = ?, reader_unread = 1 WHERE id = ?",
                       (fields["kind"], fields["impact"], fields["what"], fields["expected"],
                        fields["steps"], fields["area"], now(), report_id))
            if pictures is not None:
                db.execute("DELETE FROM problem_pictures WHERE report_id = ?", (report_id,))
                db.execute("UPDATE problem_reports SET picture = NULL WHERE id = ?", (report_id,))
                for n, data in enumerate(pictures):
                    db.execute("INSERT INTO problem_pictures (report_id, n, data) "
                               "VALUES (?, ?, ?)", (report_id, n, data))
        return self.get(report_id)

    def take_back(self, report_id: int, user: Dict[str, Any]) -> Dict[str, Any]:
        report = self._row(report_id)
        if report["status"] not in OPEN:
            raise AccountError("This one is closed already.")
        self._move(report_id, user, "withdrawn", "", by_reader=False, tell_sender=False)
        return self.get(report_id)

    def verdict(self, report_id: int, user: Dict[str, Any], verdict: Any,
                note: Any = "") -> Dict[str, Any]:
        """After Done: it works now, or it is still wrong (opened again)."""
        verdict = _choice(verdict, VERDICTS, "whether it works now")
        note = _text(note, MAX_TEXT)
        report = self._row(report_id)
        if report["status"] != "done":
            raise AccountError("Say this once it is marked Done.")
        with self._connect() as db:
            db.execute("UPDATE problem_reports SET verdict = ? WHERE id = ?", (verdict, report_id))
        text = VERDICTS[verdict] + (f": {note}" if note else ".")
        self._move(report_id, user, "looking" if verdict == "still" else "done", text,
                   by_reader=False, tell_sender=False)
        return self.get(report_id)

    def add_note(self, report_id: int, user: Dict[str, Any], text: Any, *,
                 by_reader: bool, private: bool = False) -> Dict[str, Any]:
        text = _text(text, MAX_TEXT)
        if not text:
            raise AccountError("Write something first.")
        report = self._row(report_id)
        private = bool(private and by_reader)
        stamp = now()
        with self._connect() as db:
            db.execute(
                "INSERT INTO problem_notes (report_id, user_id, author, by_reader, text, "
                "private, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                (report_id, user["id"], _who(user), int(by_reader), text, int(private), stamp))
            if private:
                pass                      # nobody else is told about a private note
            elif by_reader:
                db.execute("UPDATE problem_reports SET sender_unread = 1, updated_at = ? "
                           "WHERE id = ?", (stamp, report_id))
            else:
                # More detail when more was asked for: back to whoever reads.
                status = "looking" if report["status"] == "need_info" else report["status"]
                db.execute("UPDATE problem_reports SET reader_unread = 1, status = ?, "
                           "updated_at = ? WHERE id = ?", (status, stamp, report_id))
        return self.get(report_id)

    def _move(self, report_id: int, user: Dict[str, Any], status: str, note: str, *,
              by_reader: bool, tell_sender: bool) -> None:
        report = self._row(report_id)
        stamp = now()
        with self._connect() as db:
            db.execute(
                "INSERT INTO problem_notes (report_id, user_id, author, by_reader, text, "
                "status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                (report_id, user["id"], _who(user), int(by_reader), note,
                 status if status != report["status"] else None, stamp))
            if by_reader:
                # Whoever changed it knows already; the sender is told unless
                # it is them.
                db.execute("UPDATE problem_reports SET status = ?, sender_unread = ?, "
                           "reader_unread = 0, updated_at = ? WHERE id = ?",
                           (status, int(tell_sender and report["user_id"] != user["id"]),
                            stamp, report_id))
            else:
                db.execute("UPDATE problem_reports SET status = ?, reader_unread = 1, "
                           "updated_at = ? WHERE id = ?", (status, stamp, report_id))

    def set_status(self, report_id: int, user: Dict[str, Any], status: Any,
                   note: Any = "") -> Dict[str, Any]:
        status = _choice(status, READER_STATUSES, "where it stands")
        note = _text(note, MAX_TEXT)
        report = self._row(report_id)
        if status == "not_doing" and not note:
            raise AccountError("Say why it will not be done, so the sender knows.")
        if status == "need_info" and not note:
            raise AccountError("Say what you need to know.")
        if status == report["status"] and not note:
            return self.get(report_id)
        if status != report["status"]:
            with self._connect() as db:
                db.execute("UPDATE problem_reports SET verdict = '' WHERE id = ?", (report_id,))
        self._move(report_id, user, status, note, by_reader=True, tell_sender=True)
        return self.get(report_id)

    def same_as(self, report_id: int, user: Dict[str, Any], other: Any) -> Dict[str, Any]:
        """This repeats another report: it is closed, and its sender counts
        as a "Me too" on the other one."""
        try:
            other_id = int(other)
        except (TypeError, ValueError):
            raise AccountError("Pick the report it repeats.")
        if other_id == report_id:
            raise AccountError("A report cannot repeat itself.")
        report = self._row(report_id)
        target = self._row(other_id)
        if target["status"] == "same" and target["same_as"]:
            other_id = target["same_as"]
            if other_id == report_id:
                raise AccountError("Those two already point at each other.")
        with self._connect() as db:
            db.execute("UPDATE problem_reports SET same_as = ? WHERE id = ?", (other_id, report_id))
            if report["user_id"] and report["user_id"] != self._row(other_id)["user_id"]:
                db.execute("INSERT OR IGNORE INTO problem_votes (report_id, user_id, created_at) "
                           "VALUES (?, ?, ?)", (other_id, report["user_id"], now()))
        self._move(report_id, user, "same", f"Same as report {other_id}. Follow that one.",
                   by_reader=True, tell_sender=True)
        return self.get(report_id)

    def set_flags(self, report_id: int, *, priority: Any = None,
                  public: Any = None) -> Dict[str, Any]:
        self._row(report_id)
        with self._connect() as db:
            if priority is not None:
                db.execute("UPDATE problem_reports SET priority = ? WHERE id = ?",
                           (_choice(priority, PRIORITIES, "how soon"), report_id))
            if public is not None:
                db.execute("UPDATE problem_reports SET public = ? WHERE id = ?",
                           (int(bool(public)), report_id))
        return self.get(report_id)

    def me_too(self, report_id: int, user_id: int) -> Dict[str, Any]:
        """Somebody else has it too, or wants it too; once more takes it off."""
        report = self._row(report_id)
        if not report["public"] or report["status"] not in OPEN:
            raise LookupError("There is no such report.")
        if report["user_id"] == user_id:
            raise AccountError("This is your own report.")
        with self._connect() as db:
            gone = db.execute("DELETE FROM problem_votes WHERE report_id = ? AND user_id = ?",
                              (report_id, user_id)).rowcount
            if not gone:
                db.execute("INSERT INTO problem_votes (report_id, user_id, created_at) "
                           "VALUES (?, ?, ?)", (report_id, user_id, now()))
                db.execute("UPDATE problem_reports SET reader_unread = 1 WHERE id = ?",
                           (report_id,))
        return {"id": report_id, "me_too": self._votes(report_id), "voted": not gone}

    # -- reading ---------------------------------------------------------
    def _row(self, report_id: int) -> Dict[str, Any]:
        with self._connect() as db:
            row = db.execute("SELECT * FROM problem_reports WHERE id = ?",
                             (report_id,)).fetchone()
        if row is None:
            raise LookupError("There is no such report.")
        return dict(row)

    def _votes(self, report_id: int) -> int:
        with self._connect() as db:
            return db.execute("SELECT COUNT(*) FROM problem_votes WHERE report_id = ?",
                              (report_id,)).fetchone()[0]

    def owner_of(self, report_id: int) -> Optional[int]:
        return self._row(report_id)["user_id"]

    def get(self, report_id: int, *, reader: bool = True) -> Dict[str, Any]:
        report = self._row(report_id)
        try:
            report["details"] = json.loads(report["details"] or "{}")
        except ValueError:
            report["details"] = {}
        with self._connect() as db:
            pictures = [r["data"] for r in db.execute(
                "SELECT data FROM problem_pictures WHERE report_id = ? ORDER BY n", (report_id,))]
            report["notes"] = [dict(r) for r in db.execute(
                "SELECT id, author, by_reader, text, status, private, created_at "
                "FROM problem_notes WHERE report_id = ? ORDER BY id", (report_id,))]
        report["pictures"] = ([report["picture"]] if report["picture"] else []) + pictures
        report.pop("picture", None)
        report["has_picture"] = bool(report["pictures"])
        if not reader:
            report["notes"] = [n for n in report["notes"] if not n["private"]]
        for note in report["notes"]:
            note["by_reader"] = bool(note["by_reader"])
            note["private"] = bool(note["private"])
        report["me_too"] = self._votes(report_id)
        return _dress(report)

    def _list(self, where: str = "", args=()) -> List[Dict[str, Any]]:
        with self._connect() as db:
            rows = db.execute(f"SELECT {_LIST_COLUMNS} FROM problem_reports {where} "
                              "ORDER BY id DESC", args).fetchall()
            notes = {r["report_id"]: r["n"] for r in db.execute(
                "SELECT report_id, COUNT(*) AS n FROM problem_notes WHERE text != '' "
                "AND private = 0 GROUP BY report_id")}
            votes = {r["report_id"]: r["n"] for r in db.execute(
                "SELECT report_id, COUNT(*) AS n FROM problem_votes GROUP BY report_id")}
            shots = {r["report_id"]: r["n"] for r in db.execute(
                "SELECT report_id, COUNT(*) AS n FROM problem_pictures GROUP BY report_id")}
            old = {r["id"] for r in db.execute(
                "SELECT id FROM problem_reports WHERE picture IS NOT NULL")}
        out = []
        for row in rows:
            item = dict(row)
            item["notes"] = notes.get(item["id"], 0)
            item["me_too"] = votes.get(item["id"], 0)
            item["pictures"] = shots.get(item["id"], 0) + (item["id"] in old)
            item["has_picture"] = bool(item["pictures"])
            out.append(_dress(item))
        return out

    def mine(self, user_id: int) -> List[Dict[str, Any]]:
        return self._list("WHERE user_id = ?", (user_id,))

    def everyone(self) -> List[Dict[str, Any]]:
        return self._list()

    def known(self, user_id: int) -> List[Dict[str, Any]]:
        """Open reports shown to everybody, without who sent them."""
        with self._connect() as db:
            voted = {r["report_id"] for r in db.execute(
                "SELECT report_id FROM problem_votes WHERE user_id = ?", (user_id,))}
        out = []
        placeholders = ",".join("?" * len(OPEN))
        for item in self._list(f"WHERE public = 1 AND status IN ({placeholders})", OPEN):
            shown = {k: item[k] for k in (
                "id", "kind", "kind_label", "area", "what", "status", "status_label",
                "me_too", "created_at", "updated_at")}
            shown.update(mine=item["user_id"] == user_id, voted=item["id"] in voted)
            out.append(shown)
        out.sort(key=lambda r: (-r["me_too"], r["id"]))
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

    # -- for Excel -------------------------------------------------------
    def as_csv(self) -> bytes:
        """Every report, one row each, for Excel (UTF-8 with its mark, so
        Excel reads Arabic names and accents right). Dates day first."""
        out = io.StringIO()
        writer = csv.writer(out)
        writer.writerow(["Number", "Sent", "From", "Unit", "Kind", "Where in the app",
                         "How much", "How soon", "Where it stands", "Me too", "What happened",
                         "Steps", "Expected", "Pictures", "Notes", "Works now?",
                         "Last change"])
        for r in self.everyone():
            writer.writerow([r["id"], _day_first(r["created_at"]), r["reporter"], r["unit_name"],
                             r["kind_label"], r["area"], r["impact_label"], r["priority_label"],
                             r["status_label"] + (f" {r['same_as']}" if r["same_as"] else ""),
                             r["me_too"], r["what"], r["steps"], r["expected"], r["pictures"],
                             r["notes"], VERDICTS.get(r["verdict"], ""),
                             _day_first(r["updated_at"])])
        return ("\ufeff" + out.getvalue()).encode("utf-8")


def _day_first(iso: str) -> str:
    day = str(iso or "")[:10]
    return f"{day[8:10]}/{day[5:7]}/{day[:4]}" if len(day) == 10 else ""


def _dress(report: Dict[str, Any]) -> Dict[str, Any]:
    """The words for each code, so every screen says them the same way."""
    report["kind_label"] = KINDS.get(report["kind"], report["kind"])
    report["impact_label"] = IMPACTS.get(report["impact"], report["impact"])
    report["priority"] = report.get("priority") or "normal"
    report["priority_label"] = PRIORITIES.get(report["priority"], report["priority"])
    report["status_label"] = STATUSES.get(report["status"], report["status"])
    report["status_means"] = STATUS_MEANS.get(report["status"], "")
    report["verdict"] = report.get("verdict") or ""
    report["verdict_label"] = VERDICTS.get(report["verdict"], "")
    report["open"] = report["status"] in OPEN
    report["public"] = bool(report.get("public"))
    report["can_change"] = report["status"] == "new"
    report["sender_unread"] = bool(report.get("sender_unread"))
    report["reader_unread"] = bool(report.get("reader_unread"))
    return report


def counts(reports: List[Dict[str, Any]]) -> Dict[str, int]:
    out = {key: 0 for key in STATUSES}
    for report in reports:
        out[report["status"]] = out.get(report["status"], 0) + 1
    out["open"] = sum(out[k] for k in OPEN)
    out["stops"] = sum(1 for r in reports if r["open"] and r["impact"] == "stops")
    out["high"] = sum(1 for r in reports if r["open"] and r["priority"] == "high")
    out["still"] = sum(1 for r in reports if r["open"] and r["verdict"] == "still")
    return out


def choices() -> Dict[str, Any]:
    pairs = lambda d: [{"value": k, "label": v} for k, v in d.items()]  # noqa: E731
    return {"kinds": pairs(KINDS), "impacts": pairs(IMPACTS),
            "statuses": pairs(STATUSES),
            "reader_statuses": [{"value": k, "label": STATUSES[k]} for k in READER_STATUSES],
            "priorities": pairs(PRIORITIES), "ready_answers": READY_ANSWERS,
            "status_means": STATUS_MEANS, "max_pictures": MAX_PICTURES}
