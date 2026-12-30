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
        assert detail["report"]["picture"] == PNG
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
