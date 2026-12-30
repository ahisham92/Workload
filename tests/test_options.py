"""Quick fixes where things show (Workload, 2026-12-30): late tasks moved or
finished in one tap, only what is left of a late task booked today, empty
timesheet days said to be away, skills per person, a right band per grade,
and possible jobs with a chance of winning. Made-up timesheets only."""

import datetime as dt
import re

import pytest

from workload_app import config as cfg, daily, needs, people, tasks
from workload_app.app import STATIC_DIR

from test_across import app, ask, unit  # noqa: F401  (fixture)
from test_checkins import booking, export

INDEX = (STATIC_DIR / "index.html").read_text(encoding="utf-8")
OPTIONS = (STATIC_DIR / "options.js").read_text(encoding="utf-8")
SHOWCASE = (STATIC_DIR / "showcase.js").read_text(encoding="utf-8")


def _unit(app, bassem_rows=None):
    unit(app, "Marine Structures", [
        export("amal", booking("Amal Ashdown", "N1-0100D", 8)),
        export("bassem", bassem_rows or booking("Bassem Northwind", "N1-0100D", 8)),
        # A third, so a day most of the team booked is a working day.
        export("carla", booking("Carla Fenwick", "N1-0100D", 8))])


def _task(**extra):
    body = {"name": "Pile cap check", "assignees": ["Amal"], "required_hours": 10,
            "due": "2026-10-01", "status": "In progress"}
    body.update(extra)
    status, made = ask("POST", "/api/tasks", body)
    assert status == 200, made
    return made["task"]["id"]


class TestLateTaskToday:
    def _late(self, **extra):
        values = dict(id=1, name="Check", assignees=["Amal"], required_hours=10.0,
                      due=dt.date(2026, 10, 1), status=cfg.TASK_STATUSES[1])
        values.update(extra)
        return tasks.Task(**values)

    def test_only_what_is_left_lands_today(self):
        config = {"work_days": [0, 1, 2, 3, 4], "holidays": set(), "day_start": "09:00",
                  "day_end": "17:30"}
        today = dt.date(2026, 10, 7)
        assert daily.task_hours_on(self._late(actual_hours=6.0), today, today, config) == pytest.approx(4.0)
        assert daily.task_hours_on(self._late(), today, today, config) == pytest.approx(10.0)
        # Booked past its hours: nothing more is put on today.
        assert daily.task_hours_on(self._late(actual_hours=12.0), today, today, config) == 0.0

    def test_left_share(self):
        assert self._late(actual_hours=2.5).left_share() == pytest.approx(0.75)
        assert self._late(required_hours=None).left_share() == 1.0


class TestMoveTasks:
    def test_late_tasks_get_a_new_date_and_nothing_else_changes(self, app):
        _unit(app)
        first = _task()
        second = _task(name="Fender loads", assignees=["Bassem"], start="2026-09-20")
        status, body = ask("POST", "/api/tasks/move", {"ids": [first, second], "due": "2026-10-12"})
        assert status == 200, body
        assert sorted(body["moved"]) == sorted([first, second])
        listed = {t["id"]: t for t in ask("GET", "/api/tasks")[1]["tasks"]}
        assert listed[first]["due"] == "2026-10-12"
        assert listed[first]["assignees"] == ["Amal"]
        assert listed[first]["required_hours"] == 10
        assert listed[second]["start"] == "2026-09-20"

    def test_a_start_after_the_new_date_comes_back_to_it(self, app):
        _unit(app)
        task = _task(start="2026-10-20", due="2026-10-25")
        ask("POST", "/api/tasks/move", {"ids": [task], "due": "2026-10-10"})
        listed = {t["id"]: t for t in ask("GET", "/api/tasks")[1]["tasks"]}
        assert listed[task]["start"] == "2026-10-10"

    def test_marked_done(self, app):
        _unit(app)
        task = _task()
        status, body = ask("POST", "/api/tasks/move", {"ids": [task], "done": True})
        assert status == 200, body
        listed = {t["id"]: t for t in ask("GET", "/api/tasks")[1]["tasks"]}
        assert listed[task]["done"]

    @pytest.mark.parametrize("body", [{"ids": [], "due": "2026-10-12"},
                                      {"ids": [1]},
                                      {"ids": [1], "due": "2026-10-01"},
                                      {"ids": ["x"], "due": "2026-10-12"}])
    def test_refused(self, app, body):
        _unit(app)
        _task()
        assert ask("POST", "/api/tasks/move", body)[0] == 422

    def test_check_ins_name_the_task(self, app):
        _unit(app)
        _task()
        data = ask("GET", "/api/checkins")[1]
        points = [c for p in data["people"] for c in p["checkpoints"] if c["kind"] == "overdue"]
        assert points and points[0]["task_name"].startswith("Pile cap check")


class TestEmptyTimesheetDays:
    def _rows(self):
        rows = booking("Bassem Northwind", "N1-0100D", 8)
        days = sorted({r["Date"] for r in rows})
        self.gone = days[10:13]
        return [r for r in rows if r["Date"] not in self.gone]

    def _bassem(self):
        return ask("GET", "/api/reports")[1]["per_engineer"]["Bassem"]

    def test_the_days_are_listed(self, app):
        _unit(app, self._rows())
        bassem = self._bassem()
        assert bassem["days_not_filled"] == 3
        assert bassem["days_not_filled_dates"] == [d.isoformat() for d in self.gone]

    def test_days_said_to_be_away_are_not_missing(self, app):
        _unit(app, self._rows())
        before = self._bassem()
        status, body = ask("POST", "/api/absences", {
            "person": "Bassem", "start": self.gone[0].isoformat(),
            "end": self.gone[1].isoformat(), "note": "Away"})
        assert status == 200, body
        after = self._bassem()
        assert after["days_not_filled"] == 1
        assert after["days_marked_away"] == 2
        # Time off comes off the hours they were there to work: busier, not idler.
        assert after["utilisation"] > before["utilisation"]


class TestSkills:
    def test_split(self):
        assert people.split_skills("piles, Sheet piles ,piles,, Revit") == ["piles", "Sheet piles", "Revit"]
        assert people.split_skills(None) == []
        assert len(people.split_skills([f"s{i}" for i in range(30)])) == people.MAX_SKILLS

    def test_saved_and_follow_a_rename(self, app):
        _unit(app)
        assert ask("PUT", "/api/people/Amal", {"skills": "piles, Revit"})[0] == 200
        roster = {p["name"]: p for p in ask("GET", "/api/people")[1]["people"]}
        assert roster["Amal"]["skills"] == ["piles", "Revit"]
        assert roster["Bassem"]["skills"] == []
        assert ask("PUT", "/api/team/Amal", {"short_name": "Amala"})[0] == 200
        roster = {p["name"]: p for p in ask("GET", "/api/people")[1]["people"]}
        assert roster["Amala"]["skills"] == ["piles", "Revit"]


class TestGradeTargets:
    def test_usual_until_set_then_back(self, app):
        _unit(app)
        targets = ask("GET", "/api/people")[1]["targets"]
        assert targets["manager"] == {"low": 0.85, "high": 1.05, "set": False}
        status, body = ask("PUT", "/api/grade-targets", {"manager": {"low": 55, "high": 85}})
        assert status == 200, body
        assert body["targets"]["manager"] == {"low": 0.55, "high": 0.85, "set": True}
        assert ask("GET", "/api/people")[1]["targets"]["senior"]["set"] is False
        ask("PUT", "/api/grade-targets", {"manager": None})
        assert ask("GET", "/api/people")[1]["targets"]["manager"]["set"] is False

    @pytest.mark.parametrize("band", [{"low": 90, "high": 80}, {"low": "x", "high": 80},
                                      {"low": -5, "high": 80}, {"low": 50, "high": 250}])
    def test_refused(self, app, band):
        _unit(app)
        assert ask("PUT", "/api/grade-targets", {"engineer": band})[0] == 422
        assert ask("PUT", "/api/grade-targets", {"captain": {"low": 50, "high": 80}})[0] == 422


class TestPossibleJobs:
    def test_cleaned(self):
        jobs = needs.clean_possible([
            {"name": " Port X  bid ", "mm": "12", "start": "2027-01", "end": "2027-06", "chance": 50},
            {"name": "", "mm": 3, "start": "2027-01", "end": "2027-02"}])
        assert jobs == [{"name": "Port X bid", "number": "", "mm": 12.0, "chance": 50,
                         "start": "2027-01", "end": "2027-06"}]

    @pytest.mark.parametrize("job", [
        {"name": "A", "mm": 0, "start": "2027-01", "end": "2027-02"},
        {"name": "A", "mm": 2, "start": "2027-03", "end": "2027-02"},
        {"name": "A", "mm": 2, "start": "", "end": "2027-02"},
        {"name": "A", "mm": 2, "start": "2027-01", "end": "2027-02", "chance": 120}])
    def test_refused(self, job):
        with pytest.raises(Exception):
            needs.clean_possible([job])

    def test_weighted_by_chance_over_the_months(self):
        by = needs.possible_by_month([{"name": "A", "mm": 12, "start": "2027-01",
                                       "end": "2027-06", "chance": 50}])
        assert by["2027-01"]["A"] == pytest.approx(1.0)
        assert by["2027-06"]["A"] == pytest.approx(1.0)
        assert "2027-07" not in by

    def test_on_people_needed(self, app):
        _unit(app)
        status, body = ask("PUT", "/api/needs/possible", {"jobs": [
            {"name": "Bid", "mm": 6, "start": "2026-11", "end": "2026-12", "chance": 40}]})
        assert status == 200, body
        data = ask("GET", "/api/needs")[1]
        assert data["possible"][0]["name"] == "Bid"
        months = {m["month"]: m for m in data["by_month"]["months"]}
        assert months["2026-11"]["maybe_needed"] == pytest.approx(1.2)
        assert months["2026-10"]["maybe_needed"] == 0
        assert ask("PUT", "/api/needs/possible", {"jobs": "nope"})[0] == 422


class TestPage:
    def test_loaded_before_the_picker_and_the_polish(self):
        scripts = re.findall(r'<script src="([^"]+)"></script>', INDEX)
        assert scripts.index("fixit.js") < scripts.index("options.js") < scripts.index("pick.js")
        links = re.findall(r'<link rel="stylesheet" href="([^"]+)"', INDEX)
        assert links.index("fixit.css") < links.index("options.css") < links.index("polish.css")

    def test_no_long_dashes_on_screen(self):
        code = [line for line in OPTIONS.splitlines()
                if not line.strip().startswith(("/*", "*", "//"))]
        assert not any("\u2014" in line or "\u2013" in line for line in code)

    def test_team_cards_follow_the_score(self):
        assert "scoreOf(b) - scoreOf(a)" in SHOWCASE
