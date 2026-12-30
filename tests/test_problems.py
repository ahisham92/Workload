"""Problems and ideas: anybody sends one, the administrator answers.

Ahmed (2026-12-30): "enhance the options we have if something needs fixed or
can be done better". Everything here is made up: names, units and text.
"""

import base64
import io
import json

import pytest

from workload_app import notify, wsgi
from workload_app.app import STATIC_DIR, WorkloadApp

ADMIN = {"id": 1, "login": "admin@example.com", "name": "Sara", "admin": True}
OTHER = {"id": 2, "login": "omar@example.com", "name": "Omar"}
THIRD = {"id": 3, "login": "lina@example.com", "name": "Lina"}

PNG = "data:image/png;base64," + base64.b64encode(b"\x89PNG\r\n\x1a\n" + b"0" * 40).decode()


@pytest.fixture
def app(tmp_path, monkeypatch):
    monkeypatch.setenv("WORKLOAD_TODAY", "2026-12-30")
    application = WorkloadApp(tmp_path / "instance")
    application.site_people = lambda: []
    application.tell_in_background = False
    monkeypatch.setattr(wsgi, "_app", application)
    return application


def ask(method, path, body=None, *, site, query=""):
    raw = json.dumps(body).encode() if body is not None else b""
    environ = {"REQUEST_METHOD": method, "SCRIPT_NAME": "/workload", "PATH_INFO": path,
               "QUERY_STRING": query, "CONTENT_LENGTH": str(len(raw)),
               "CONTENT_TYPE": "application/json", "wsgi.input": io.BytesIO(raw),
               "wsgi.url_scheme": "http", wsgi.SITE_KEY: site}
    seen = {}

    def start_response(status, headers):
        seen["status"] = int(status.split()[0])

    payload = b"".join(wsgi.application(environ, start_response))
    return seen["status"], json.loads(payload)


def send(site=OTHER, **extra):
    body = {"kind": "wrong", "impact": "stops", "area": "Planner",
            "what": "The plan does not open after I add a meeting.",
            "expected": "The plan opens.", "details": {"tab": "Planner", "messages": ["Request failed (500)"]}}
    body.update(extra)
    return ask("POST", "/api/problems", body, site=site)


class TestSending:
    def test_anybody_signed_in_sends_one_and_sees_it(self, app):
        status, out = send()
        assert status == 200, out
        report = out["report"]
        assert report["kind_label"] == "Something is wrong"
        assert report["impact_label"] == "It stops my work"
        assert report["status"] == "new" and report["open"]
        assert report["details"]["messages"] == ["Request failed (500)"]
        status, view = ask("GET", "/api/problems", site=OTHER)
        assert status == 200 and [r["id"] for r in view["mine"]] == [report["id"]]
        assert view["can_read_all"] is False and "all" not in view

    def test_the_words_are_needed_and_the_kind_must_be_known(self, app):
        status, out = send(what="  ")
        assert status == 422
        status, out = send(kind="football")
        assert status == 422

    def test_a_picture_is_kept_and_a_fake_one_refused(self, app):
        status, out = send(picture=PNG)
        assert status == 200 and out["report"]["has_picture"]
        status, detail = ask("GET", f"/api/problems/{out['report']['id']}", site=OTHER)
        assert detail["report"]["pictures"] == [PNG]
        fake = "data:image/png;base64," + base64.b64encode(b"<script>").decode()
        status, out = send(picture=fake)
        assert status == 422
        status, out = send(picture="data:text/html;base64,AAAA")
        assert status == 422

    def test_nobody_else_sees_someone_elses_report(self, app):
        _, out = send()
        status, _ = ask("GET", f"/api/problems/{out['report']['id']}", site=THIRD)
        assert status == 404
        status, _ = ask("POST", f"/api/problems/{out['report']['id']}/notes",
                        {"text": "me too"}, site=THIRD)
        assert status == 404


class TestAnswering:
    def test_the_administrator_reads_all_and_answers(self, app):
        _, out = send()
        report_id = out["report"]["id"]
        send(site=THIRD, kind="idea", impact="small", what="A dark look for the plan.")
        status, view = ask("GET", "/api/problems", site=ADMIN)
        assert view["can_read_all"] is True
        assert len(view["all"]) == 2 and view["counts"]["open"] == 2
        assert view["counts"]["stops"] == 1 and view["unread_reports"] == 2

        status, out = ask("PUT", f"/api/problems/{report_id}",
                          {"status": "done", "note": "Fixed. Try again."}, site=ADMIN)
        assert status == 200, out
        assert out["report"]["status_label"] == "Done" and not out["report"]["open"]

        status, view = ask("GET", "/api/problems", site=OTHER)
        assert view["unread_answers"] == 1
        status, detail = ask("GET", f"/api/problems/{report_id}", site=OTHER)
        assert detail["report"]["notes"][-1]["text"] == "Fixed. Try again."
        ask("GET", "/api/problems", site=OTHER, query="seen=1")
        status, view = ask("GET", "/api/problems", site=OTHER)
        assert view["unread_answers"] == 0

    def test_not_doing_and_more_needed_say_why(self, app):
        _, out = send()
        report_id = out["report"]["id"]
        status, _ = ask("PUT", f"/api/problems/{report_id}", {"status": "not_doing"}, site=ADMIN)
        assert status == 422
        status, _ = ask("PUT", f"/api/problems/{report_id}", {"status": "need_info"}, site=ADMIN)
        assert status == 422
        status, out = ask("PUT", f"/api/problems/{report_id}",
                          {"status": "need_info", "note": "Which meeting?"}, site=ADMIN)
        assert status == 200
        # The sender's answer sends it back to be looked at.
        status, out = ask("POST", f"/api/problems/{report_id}/notes",
                          {"text": "The Monday one."}, site=OTHER)
        assert status == 200 and out["report"]["status"] == "looking"

    def test_only_the_administrator_changes_where_it_stands(self, app):
        _, out = send()
        status, _ = ask("PUT", f"/api/problems/{out['report']['id']}",
                        {"status": "done"}, site=OTHER)
        assert status == 403

    def test_the_sender_s_phone_is_told(self, app, monkeypatch):
        _, out = send()
        sent = []
        monkeypatch.setattr(app.accounts, "has_push_devices", lambda ids: True)
        monkeypatch.setattr(notify, "deliver", lambda accounts, keys, uid, msg, **k: sent.append((uid, msg)))
        ask("PUT", f"/api/problems/{out['report']['id']}",
            {"status": "looking", "note": "On it."}, site=ADMIN)
        assert sent and sent[-1][1]["title"] == "Your report: Being looked at"
        assert sent[-1][1]["url"] == "./#problems"

    def test_the_administrator_hears_about_a_new_one(self, app, monkeypatch):
        ask("GET", "/api/problems", site=ADMIN)          # remembered as the reader
        sent = []
        monkeypatch.setattr(app.accounts, "has_push_devices", lambda ids: True)
        monkeypatch.setattr(notify, "deliver",
                            lambda accounts, keys, uid, msg, **k: sent.append((uid, msg)))
        send()
        assert sent and sent[0][1]["title"].startswith("Something is wrong")

    def test_the_routes_need_a_sign_in(self, app):
        raw = b""
        environ = {"REQUEST_METHOD": "GET", "SCRIPT_NAME": "/workload",
                   "PATH_INFO": "/api/problems", "QUERY_STRING": "", "CONTENT_LENGTH": "0",
                   "wsgi.input": io.BytesIO(raw), "wsgi.url_scheme": "http"}
        seen = {}
        wsgi.application(environ, lambda s, h: seen.setdefault("status", int(s.split()[0])))
        assert seen["status"] == 401


class TestMoreOptions:
    """Second pass (Ahmed 2026-12-30: "I see much options can be added")."""

    def test_steps_and_up_to_three_pictures(self, app):
        status, out = send(steps="1. Open Planner\n2. Add a meeting", pictures=[PNG, PNG, PNG])
        assert status == 200, out
        assert out["report"]["steps"].startswith("1. Open")
        assert len(out["report"]["pictures"]) == 3
        status, _ = send(pictures=[PNG] * 4)
        assert status == 422

    def test_the_sender_changes_it_while_new_then_not(self, app):
        _, out = send()
        rid = out["report"]["id"]
        status, out = ask("PUT", f"/api/problems/{rid}/mine",
                          {"what": "The plan does not open on Sundays.", "pictures": [PNG]}, site=OTHER)
        assert status == 200 and out["report"]["what"].endswith("Sundays.")
        assert out["report"]["pictures"] == [PNG]
        status, _ = ask("PUT", f"/api/problems/{rid}/mine", {"what": "x y z"}, site=THIRD)
        assert status == 404
        ask("PUT", f"/api/problems/{rid}", {"status": "looking"}, site=ADMIN)
        status, _ = ask("PUT", f"/api/problems/{rid}/mine", {"what": "Again"}, site=OTHER)
        assert status == 422

    def test_take_back_keeps_it(self, app):
        _, out = send()
        rid = out["report"]["id"]
        status, out = ask("POST", f"/api/problems/{rid}/take-back", {}, site=OTHER)
        assert status == 200 and out["report"]["status"] == "withdrawn" and not out["report"]["open"]
        _, view = ask("GET", "/api/problems", site=ADMIN)
        assert view["all"][0]["status_label"] == "Taken back"

    def test_works_now_or_still_wrong(self, app):
        _, out = send()
        rid = out["report"]["id"]
        status, _ = ask("POST", f"/api/problems/{rid}/verdict", {"verdict": "works"}, site=OTHER)
        assert status == 422                        # not done yet
        ask("PUT", f"/api/problems/{rid}", {"status": "done", "note": "Fixed."}, site=ADMIN)
        status, out = ask("POST", f"/api/problems/{rid}/verdict",
                          {"verdict": "still", "note": "Same on my phone."}, site=OTHER)
        assert status == 200 and out["report"]["status"] == "looking"
        assert out["report"]["verdict_label"] == "Still wrong"
        _, view = ask("GET", "/api/problems", site=ADMIN)
        assert view["counts"]["still"] == 1

    def test_known_problems_and_me_too(self, app):
        _, out = send()
        rid = out["report"]["id"]
        status, _ = ask("POST", f"/api/problems/{rid}/me-too", {}, site=THIRD)
        assert status == 404                        # not shown to everybody yet
        ask("PUT", f"/api/problems/{rid}", {"public": True}, site=ADMIN)
        _, view = ask("GET", "/api/problems", site=THIRD)
        assert [k["id"] for k in view["known"]] == [rid]
        assert "reporter" not in view["known"][0] and "user_id" not in view["known"][0]
        status, out = ask("POST", f"/api/problems/{rid}/me-too", {}, site=THIRD)
        assert status == 200 and out == {"id": rid, "me_too": 1, "voted": True}
        status, out = ask("POST", f"/api/problems/{rid}/me-too", {}, site=THIRD)
        assert out["me_too"] == 0 and out["voted"] is False
        status, _ = ask("POST", f"/api/problems/{rid}/me-too", {}, site=OTHER)
        assert status == 422                        # your own

    def test_priority_same_as_and_private_notes(self, app):
        _, first = send()
        _, second = send(site=THIRD, what="Planner will not open after adding a meeting.")
        a, b = first["report"]["id"], second["report"]["id"]
        status, out = ask("PUT", f"/api/problems/{a}", {"priority": "high"}, site=ADMIN)
        assert out["report"]["priority_label"] == "Do first"
        status, out = ask("PUT", f"/api/problems/{b}", {"same_as": a}, site=ADMIN)
        assert status == 200 and out["report"]["status"] == "same" and out["report"]["same_as"] == a
        _, detail = ask("GET", f"/api/problems/{a}", site=ADMIN)
        assert detail["report"]["me_too"] == 1      # the other sender counts there
        ask("POST", f"/api/problems/{a}/notes", {"text": "Check the meeting code.", "private": True},
            site=ADMIN)
        _, detail = ask("GET", f"/api/problems/{a}", site=ADMIN)
        assert detail["report"]["notes"][-1]["private"] is True
        _, theirs = ask("GET", f"/api/problems/{a}", site=OTHER)
        assert all(not n["private"] for n in theirs["report"]["notes"])
        assert not any("meeting code" in n["text"] for n in theirs["report"]["notes"])
        _, view = ask("GET", "/api/problems", site=OTHER)
        assert view["unread_answers"] == 0          # a private note tells nobody

    def test_download_for_excel(self, app):
        send(what="Planner, with a comma and \u0639\u0631\u0628\u064a")
        status, out = ask("GET", "/api/problems/download", site=ADMIN)
        assert status == 200 and out["filename"].endswith(".csv")
        text = base64.b64decode(out["content_base64"]).decode("utf-8")
        assert text.startswith("\ufeffNumber,Sent,From")
        assert "30/12/2026" in text or "/2026" in text
        status, _ = ask("GET", "/api/problems/download", site=OTHER)
        assert status == 403

    def test_an_old_database_gains_the_new_columns(self, tmp_path):
        import sqlite3
        from workload_app.accounts import Accounts
        from workload_app import problems as problems_module
        accounts = Accounts(tmp_path / "accounts.db")
        with sqlite3.connect(tmp_path / "accounts.db") as db:
            db.executescript(problems_module.SCHEMA.split("CREATE TABLE IF NOT EXISTS problem_pictures")[0])
            db.execute("INSERT INTO problem_reports (kind, impact, what, created_at, updated_at) "
                       "VALUES ('wrong', 'small', 'old one', 'x', 'x')")
        p = problems_module.Problems(accounts)
        assert p.everyone()[0]["priority"] == "normal" and p.everyone()[0]["steps"] == ""


class TestScreens:
    INDEX = (STATIC_DIR / "index.html").read_text(encoding="utf-8")
    MEMBER = (STATIC_DIR / "member.html").read_text(encoding="utf-8")
    JS = (STATIC_DIR / "fixit.js").read_text(encoding="utf-8")

    def test_both_pages_have_it_after_the_kit(self):
        for page in (self.INDEX, self.MEMBER):
            assert page.index('src="kit.js"') < page.index('src="fixit.js"')
            assert page.index('href="kit.css"') < page.index('href="fixit.css"')

    def test_red_messages_offer_report_this(self):
        assert "Report this" in self.JS and "window.kit.toast = function" in self.JS

    def test_no_long_dashes_or_emoji_on_screen(self):
        code = self.JS.split("*/", 1)[1]          # the file's heading may have one
        assert "\u2014" not in code and "\u2013" not in code
        assert not any(ord(c) > 0x2FFF for c in code)

    def test_the_guide_says_where_it_is(self):
        guide = (STATIC_DIR / "guide.js").read_text(encoding="utf-8")
        assert guide.count("Problem or idea") >= 2
