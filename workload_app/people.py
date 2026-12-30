"""Who is in which team, and where the work is not where the people are.

The workbook has room for twelve engineers in one flat list, which is fine for
a unit and no use to a head of department with teams under him.  So the
organisation lives in the unit's own database: a person has a grade and a team,
a team has a lead, and moving somebody is one row changing.

The point of it is the last function here.  Timesheets say where the hours
actually went; the establishment says where the people actually are.  Put the
two together per month and the questions a HOD asks answer themselves -- which
team is over its capacity and by how many people, which team has room, who
should move, and from which month it started rather than "at some point".

Everything is measured against *booked hours*, which are history.  A trend in
history is not a forecast, and this module never pretends otherwise: it says
what the last three months did and leaves the decision where it belongs.
"""

from __future__ import annotations

import datetime as _dt
import json
import math
from collections import defaultdict
from typing import Any, Dict, Iterable, List, Mapping, Optional, Sequence

from .model import ValidationError
from .model import month_done, today as model_today

#: What somebody is, in the order they rank. The label is what the app shows.
GRADES = [
    # Leads the whole unit: their day keeps time for the team (see management).
    ("manager", "Manager"),
    ("senior", "Senior"),
    ("engineer", "Engineer"),
    ("junior", "Junior"),
    ("bim", "BIM modeller"),
    ("drafter", "Draftsman"),
]
GRADE_KEYS = [key for key, _label in GRADES]
DEFAULT_GRADE = "engineer"

#: Above this a person or a team is doing more than a full month, every month.
OVER = 1.0
#: Below this there is room to take work on, or to lend somebody.
UNDER = 0.75
#: How many recent months a judgement is made on. One month is a holiday or a
#: deadline; three is a pattern.
WINDOW = 3

UNASSIGNED = "__none__"
#: What a person or project share outside every team is shown as.
NO_TEAM = "Not in a team"

#: Two kinds of capacity, which do not stand in for each other: engineers
#: design and check, the drawing office produces the drawings.  A team short
#: of draftsmen is not helped by a spare engineer, so the two are counted and
#: asked for separately.
ROLE_ENGINEERING = "engineering"
ROLE_DRAFTING = "drafting"
ROLES = [(ROLE_ENGINEERING, "Engineers"), (ROLE_DRAFTING, "Draftsmen")]
_DRAFTING_GRADES = {"drafter", "bim"}


def role_of(grade: Optional[str]) -> str:
    return ROLE_DRAFTING if grade in _DRAFTING_GRADES else ROLE_ENGINEERING


def role_label(role: str, count: Optional[float] = None) -> str:
    singular = {ROLE_ENGINEERING: "engineer", ROLE_DRAFTING: "draftsman"}[role]
    if count is None:
        return dict(ROLES)[role]
    if abs(count - 1) < 1e-9:
        return singular
    return "draftsmen" if role == ROLE_DRAFTING else "engineers"


class PeopleError(ValidationError):
    pass


def grade_label(key: str) -> str:
    return dict(GRADES).get(key, key)


def clean_grade(value: Any) -> str:
    key = str(value or "").strip().lower()
    if not key:
        return DEFAULT_GRADE
    if key not in GRADE_KEYS:
        raise PeopleError(
            f"{value!r} is not a grade. Use one of: "
            + ", ".join(f"{k} ({label})" for k, label in GRADES))
    return key


def clean_name(value: Any) -> str:
    name = " ".join(str(value or "").split())
    if not name:
        raise PeopleError("A person needs a name.")
    if len(name) > 80:
        raise PeopleError("A name has to be 80 characters or fewer.")
    return name


def _month_label(month: str) -> str:
    """"2026-06" as people read it: "Jun 2026"."""
    return _dt.date(int(month[:4]), int(month[5:7]), 1).strftime("%b %Y")


def _since(team: Mapping[str, Any]) -> str:
    """" since Jun 2026" for a team over capacity since then, else nothing."""
    return f" since {_month_label(team['over_since'])}" if team["over_since"] else ""


def month_of(date: Optional[_dt.date]) -> Optional[str]:
    return f"{date.year:04d}-{date.month:02d}" if date else None


# --------------------------------------------------------------------------
# the establishment
# --------------------------------------------------------------------------

#: How many skills one person can carry, and how long one may be.
MAX_SKILLS = 12
MAX_SKILL_LENGTH = 40


def split_skills(value: Any) -> List[str]:
    """Skills as a list, from the comma separated text they are kept as (or a
    list): trimmed, first capital kept as typed, no repeats (any case)."""
    if value in (None, ""):
        return []
    parts = value if isinstance(value, (list, tuple)) else str(value).split(",")
    out: List[str] = []
    seen = set()
    for part in parts:
        text = " ".join(str(part).replace(",", " ").split())[:MAX_SKILL_LENGTH]
        if text and text.lower() not in seen:
            seen.add(text.lower())
            out.append(text)
    return out[:MAX_SKILLS]


#: "Busy on real work" is right between these, unless a grade has its own.
TARGET_LOW, TARGET_HIGH = 0.85, 1.05
TARGETS_KEY = "grade_targets"


def targets(store) -> Dict[str, Dict[str, Any]]:
    """Each grade's right band for "Busy on real work", as fractions, and
    whether it was set or is the usual 85% to 105%."""
    try:
        saved = json.loads(store.setting(TARGETS_KEY) or "{}")
    except (TypeError, ValueError):
        saved = {}
    out = {}
    for key, _label in GRADES:
        band = saved.get(key) if isinstance(saved, dict) else None
        if (isinstance(band, (list, tuple)) and len(band) == 2
                and all(isinstance(v, (int, float)) for v in band)):
            out[key] = {"low": float(band[0]), "high": float(band[1]), "set": True}
        else:
            out[key] = {"low": TARGET_LOW, "high": TARGET_HIGH, "set": False}
    return out


def save_targets(store, body: Mapping[str, Any]) -> Dict[str, Dict[str, Any]]:
    """Set (or clear, with nothing typed) each grade's band, typed in %."""
    try:
        saved = json.loads(store.setting(TARGETS_KEY) or "{}")
    except (TypeError, ValueError):
        saved = {}
    if not isinstance(saved, dict):
        saved = {}
    errors = []
    for key, band in dict(body or {}).items():
        if key not in GRADE_KEYS:
            errors.append(f"{key!r} is not a grade.")
            continue
        if band in (None, "", []) or (isinstance(band, dict) and
                                      band.get("low") in (None, "")
                                      and band.get("high") in (None, "")):
            saved.pop(key, None)
            continue
        try:
            low = float(band["low"]) / 100.0
            high = float(band["high"]) / 100.0
        except (TypeError, ValueError, KeyError):
            errors.append(f"{grade_label(key)}: give both ends as numbers.")
            continue
        if not (0 <= low < high <= 2):
            errors.append(f"{grade_label(key)}: the lower end must be under the "
                          "upper end, both between 0% and 200%.")
            continue
        saved[key] = [round(low, 4), round(high, 4)]
    if errors:
        raise PeopleError(" ".join(errors))
    store.set_setting(TARGETS_KEY, json.dumps(saved, sort_keys=True) if saved else None)
    return targets(store)


def roster(store, *, known: Iterable[str] = ()) -> Dict[str, Any]:
    """Everyone this unit knows about, whether or not they have booked time.

    Somebody who appears in the timesheets but has never been given a team is
    still a person -- the roster is the union, so nobody is invisible just
    because the establishment was not filled in first.
    """
    defined = {person["name"]: person for person in store.people()}
    seen = set(store.people_with_rows()) | set(known)
    for name in sorted(seen - set(defined)):
        defined[name] = {"name": name, "team_id": None, "grade": DEFAULT_GRADE,
                         "capacity_hours": None, "active": 1, "created_at": None}
    teams = {team["id"]: team for team in store.teams()}
    people = []
    for person in sorted(defined.values(), key=lambda p: p["name"].lower()):
        team = teams.get(person["team_id"])
        people.append({
            **person,
            "active": bool(person.get("active", 1)),
            "grade": person.get("grade") or DEFAULT_GRADE,
            "grade_label": grade_label(person.get("grade") or DEFAULT_GRADE),
            "team_name": team["name"] if team else "",
            "skills": split_skills(person.get("skills")),
            "on_the_establishment": person["created_at"] is not None,
        })
    return {"people": people, "teams": list(teams.values()), "grades": GRADES,
            "targets": targets(store)}


# --------------------------------------------------------------------------
# where the work is against where the people are
# --------------------------------------------------------------------------

def balance(store, *, monthly_capacity: float, year: Optional[int] = None,
            today: Optional[_dt.date] = None,
            work_days: Sequence[int] = (0, 1, 2, 3, 4)) -> Dict[str, Any]:
    """The resourcing picture: teams, their people, and what to do about it."""
    monthly_capacity = float(monthly_capacity or 0) or 185.0
    people = {p["name"]: p for p in roster(store)["people"]}
    teams = {team["id"]: dict(team) for team in store.teams()}

    # Leave booked ahead is on the timesheets too, but a month not reached
    # yet has not been worked: it is no part of how loaded anybody has been.
    today = today or model_today()
    rows = [row for row in store.all_rows()
            if (year is None or (row["date"] and row["date"].year == year))
            and not (row["date"] and row["date"] > today)]

    # hours[person][month], and the projects each person and team touched
    hours: Dict[str, Dict[str, float]] = defaultdict(lambda: defaultdict(float))
    person_projects: Dict[str, set] = defaultdict(set)
    project_teams: Dict[str, Dict[str, float]] = defaultdict(lambda: defaultdict(float))
    for row in rows:
        month = month_of(row["date"])
        if month is None:
            continue
        hours[row["engineer"]][month] += row["hours"]
        if row["job_number"]:
            person_projects[row["engineer"]].add(row["job_number"])
            team_id = (people.get(row["engineer"]) or {}).get("team_id") or UNASSIGNED
            project_teams[row["job_number"]][team_id] += row["hours"]

    months = sorted({month for person in hours.values() for month in person})
    recent = months[-WINDOW:]
    # The month we are in counts only as far as today: capacity to date.
    done = {month: month_done(month, today, work_days) for month in months}
    # Nor does anybody have capacity in the months before they joined: a
    # month nobody could have booked is not a month they sat idle.
    joined = {name: min(booked) for name, booked in hours.items() if booked}

    def own_done(name: str) -> Dict[str, float]:
        first = joined.get(name)
        return {month: (value if first is not None and month >= first else 0.0)
                for month, value in done.items()}

    member_rows = []
    member_done: Dict[str, Dict[str, float]] = {}
    for name, person in people.items():
        booked = hours.get(name, {})
        capacity = float(person.get("capacity_hours") or monthly_capacity)
        member_done[name] = own_done(name)
        member_rows.append({
            "name": name,
            "grade": person["grade"],
            "grade_label": person["grade_label"],
            "team_id": person["team_id"],
            "team_name": person["team_name"],
            "active": person["active"],
            "monthly_capacity": round(capacity, 1),
            "hours": round(sum(booked.values()), 1),
            "months_booked": len(booked),
            "projects": len(person_projects.get(name, ())),
            "by_month": {month: round(booked.get(month, 0.0), 1)
                         for month in months},
            "recent_utilisation": _utilisation(booked, recent, capacity,
                                               member_done[name]),
            "utilisation": _utilisation(booked, months, capacity, member_done[name]),
        })

    team_rows = []
    for team_id in list(teams) + [UNASSIGNED]:
        members = [m for m in member_rows
                   if (m["team_id"] or UNASSIGNED) == team_id and m["active"]]
        if team_id == UNASSIGNED and not members:
            continue
        capacity = sum(m["monthly_capacity"] for m in members)
        booked: Dict[str, float] = defaultdict(float)
        for member in members:
            for month, value in member["by_month"].items():
                booked[month] += value
        # Each month's capacity is the people who were there that month, as
        # a share of the team's full capacity.
        team_done = {month: (sum(m["monthly_capacity"] * member_done[m["name"]][month]
                                 for m in members) / capacity if capacity else 0.0)
                     for month in months}
        team_rows.append({
            "id": team_id,
            "name": teams[team_id]["name"] if team_id in teams else NO_TEAM,
            "lead": teams.get(team_id, {}).get("lead", ""),
            "headcount": len(members),
            "by_grade": {key: sum(1 for m in members if m["grade"] == key)
                         for key, _ in GRADES},
            "monthly_capacity": round(capacity, 1),
            "hours": round(sum(booked.values()), 1),
            "projects": len({p for m in members
                             for p in person_projects.get(m["name"], ())}),
            "members": [m["name"] for m in members],
            "by_month": {month: round(booked.get(month, 0.0), 1)
                         for month in months},
            "recent_utilisation": _utilisation(booked, recent, capacity, team_done),
            "utilisation": _utilisation(booked, months, capacity, team_done),
            "over_since": _over_since(booked, months, capacity, team_done),
        })

    return {
        "year": year,
        "months": months,
        "recent_months": recent,
        "monthly_capacity": round(monthly_capacity, 1),
        "teams": team_rows,
        "members": member_rows,
        "projects": _projects(project_teams, teams),
        "findings": findings(team_rows, member_rows),
        "thresholds": {"over": OVER, "under": UNDER, "window": WINDOW},
    }


def _utilisation(booked: Dict[str, float], months: Sequence[str],
                 capacity: float, done: Mapping[str, float]) -> Optional[float]:
    """Booked against capacity to date over these months, or None."""
    worked = sum(done.get(month, 1.0) for month in months)
    if not months or capacity <= 0 or worked <= 0:
        return None
    total = sum(booked.get(month, 0.0) for month in months)
    return round(total / (capacity * worked), 3)


def _over_since(booked: Dict[str, float], months: Sequence[str],
                capacity: float, done: Mapping[str, float]) -> Optional[str]:
    """The first month of the run of over-capacity months ending at the last.

    Answering "since when", which is the question, rather than "at some point",
    which is not. A month back under capacity ends the run.
    """
    if capacity <= 0:
        return None
    started = None
    for month in months:
        if booked.get(month, 0.0) > capacity * done.get(month, 1.0) * OVER:
            started = started or month
        else:
            started = None
    return started


def _projects(project_teams: Dict[str, Dict[str, float]],
              teams: Dict[str, Any]) -> List[Dict[str, Any]]:
    """Which teams each project is being carried by, biggest share first."""
    out = []
    for number, shares in project_teams.items():
        total = sum(shares.values()) or 1.0
        ordered = sorted(shares.items(), key=lambda item: -item[1])
        # Percentages that add up: rounding each share on its own gives
        # "68% and 33%", which anybody reading it will take for a mistake.
        percents = _whole_percents([value / total for _team, value in ordered])
        out.append({
            "job_number": number,
            "hours": round(total, 1),
            "teams": [
                {"id": team_id,
                 "name": teams[team_id]["name"] if team_id in teams else NO_TEAM,
                 "hours": round(value, 1),
                 "share": round(value / total, 3),
                 "percent": percent}
                for (team_id, value), percent in zip(ordered, percents)],
        })
    out.sort(key=lambda item: -item["hours"])
    return out


def _whole_percents(shares: Sequence[float]) -> List[int]:
    """Whole numbers that still add up to 100: largest remainder wins."""
    if not shares:
        return []
    scaled = [share * 100 for share in shares]
    whole = [int(value) for value in scaled]
    short = 100 - sum(whole)
    order = sorted(range(len(scaled)), key=lambda i: -(scaled[i] - whole[i]))
    for position in order[:max(0, short)]:
        whole[position] += 1
    return whole


def findings(teams: Sequence[Dict[str, Any]],
             members: Sequence[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """What to do about it, in the order it is worth doing.

    Two kinds of answer, and they are different questions. A team over its
    capacity with nobody spare anywhere needs *hiring*; a team over its
    capacity while another has room needs a *move*, which is free.
    """
    out: List[Dict[str, Any]] = []
    stretched = [t for t in teams
                 if t["recent_utilisation"] is not None
                 and t["recent_utilisation"] > OVER and t["headcount"]]
    roomy = [t for t in teams
             if t["recent_utilisation"] is not None
             and t["recent_utilisation"] < UNDER and t["headcount"] >= 1]
    stretched.sort(key=lambda t: -t["recent_utilisation"])
    roomy.sort(key=lambda t: t["recent_utilisation"])

    spare = {t["id"]: _people_spare(t) for t in roomy}

    for team in stretched:
        short = (team["recent_utilisation"] - 1.0) * team["headcount"]
        # Only a team that can lose a whole person and stay inside its own
        # capacity: a move that overloads the lender has solved nothing.
        lender = next((t for t in roomy if spare.get(t["id"], 0) >= 1), None)
        if lender is not None:
            who = _who_to_move(lender, members)
            spare[lender["id"]] -= 1
            out.append({
                "kind": "move",
                "level": "warn",
                "team": team["name"],
                "from_team": lender["name"],
                "person": who["name"] if who else None,
                "grade": who["grade_label"] if who else None,
                "headline": (
                    f"Move {who['name']} from {lender['name']} to {team['name']}"
                    if who else
                    f"Move somebody from {lender['name']} to {team['name']}"),
                "detail": (
                    f"{team['name']} has been at "
                    f"{team['recent_utilisation'] * 100:.0f}% of its capacity"
                    + _since(team)
                    + f", about {short:.1f} people short, while "
                      f"{lender['name']} has been at "
                      f"{lender['recent_utilisation'] * 100:.0f}%."),
                "people": round(short, 1),
            })
        elif short < 0.5 and team["recent_utilisation"] <= 1.1:
            # A team a few percent over is not a hire; if somebody inside it is
            # carrying the excess, the person finding below says so.
            #
            # Both halves of that test matter. "Half a person short" is small
            # for a team of eight and is the whole story for a team of one --
            # a single half-time person at 149% is a tenth of a hire by
            # headcount and still somebody drowning, and saying nothing about
            # them is the one outcome this tab must not produce.
            continue
        else:
            nearest = roomy[0] if roomy else None
            why = "No other team is under its capacity."
            if nearest is not None:
                # Say why the obvious move is not the answer, rather than
                # leaving somebody to work it out and disagree.
                left = nearest["headcount"] - 1
                after = (nearest["recent_utilisation"] * nearest["headcount"]
                         / left) if left else None
                why = (
                    f"{nearest['name']} is the least loaded at "
                    f"{nearest['recent_utilisation'] * 100:.0f}%, but moving one "
                    + (f"of its {nearest['headcount']} would leave the rest at "
                       f"{after * 100:.0f}%." if after
                       else "would leave it with nobody."))
            out.append({
                "kind": "hire",
                "level": "bad",
                "team": team["name"],
                "person": None,
                "headline": (f"{team['name']} needs "
                             f"{max(1, math.ceil(short))} more "
                             f"{'person' if math.ceil(short) <= 1 else 'people'}"),
                "detail": (
                    f"At {team['recent_utilisation'] * 100:.0f}% of capacity"
                    + _since(team)
                    + f", about {short:.1f} people short. " + why),
                "people": round(short, 1),
            })

    for team in roomy:
        if spare.get(team["id"], 0) > 0.1 and not any(
                f["kind"] == "move" and f["from_team"] == team["name"]
                for f in out):
            out.append({
                "kind": "spare",
                "level": "ok",
                "team": team["name"],
                "person": None,
                "headline": (f"{team['name']} has room for more work"),
                "detail": (f"At {team['recent_utilisation'] * 100:.0f}% of "
                           f"capacity across {team['headcount']} people, about "
                           f"{spare[team['id']]:.1f} of a person spare."),
                "people": round(spare[team["id"]], 1),
            })

    # Only somebody carrying more than their own team is: when a whole team is
    # over, the team finding says so once, and repeating it per member buries
    # the person who is genuinely worse off than the people beside them.
    team_load = {t["name"]: (t["recent_utilisation"] or 0.0) for t in teams}
    for person in members:
        beside = team_load.get(person["team_name"] or NO_TEAM, 0.0)
        if person["recent_utilisation"] is not None and person["active"] \
                and person["recent_utilisation"] > 1.25 \
                and person["recent_utilisation"] - beside > 0.15:
            out.append({
                "kind": "person",
                "level": "warn",
                "team": person["team_name"] or NO_TEAM,
                "person": person["name"],
                "headline": f"{person['name']} is carrying too much",
                "detail": (f"{person['recent_utilisation'] * 100:.0f}% of a full "
                           f"month on {person['projects']} project(s), against "
                           f"{beside * 100:.0f}% for the team around them."),
                "people": round(person["recent_utilisation"] - 1.0, 2),
            })
    return out


def _people_spare(team: Dict[str, Any]) -> float:
    if team["recent_utilisation"] is None:
        return 0.0
    return max(0.0, (1.0 - team["recent_utilisation"]) * team["headcount"])


def _who_to_move(team: Dict[str, Any],
                 members: Sequence[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    """The least loaded of a team; never its lead or a manager; on a tie, the junior.

    Whose hours are freest is the first question. Where that is even -- which
    it usually is, because a quiet team is quiet all through -- the tie goes to
    the least senior, because seniority is what holds a team's work together
    and moving it costs the lender more than the hours say. It is a default,
    not a decision: the name is a suggestion with a button beside it.
    """
    candidates = [m for m in members
                  if m["team_id"] == team["id"] and m["active"]
                  and m["name"] != team.get("lead") and m["grade"] != "manager"]
    return min(candidates, default=None, key=lambda m: (
        round(m["recent_utilisation"] or 0.0, 2),
        -GRADE_KEYS.index(m["grade"]) if m["grade"] in GRADE_KEYS else 0,
        m["name"]))


# --------------------------------------------------------------------------
# the picture: teams, projects, and who is in more than one of them
# --------------------------------------------------------------------------

#: A project getting this much more effort than its share of the work left.
CROWDED = 1.25
#: ...and this much less.  Between the two it is being carried about right.
STARVED = 0.75


def portfolio_map(store, projects: Sequence[Dict[str, Any]], *,
                  year: Optional[int] = None,
                  today: Optional[_dt.date] = None) -> Dict[str, Any]:
    """Projects as circles, people as the threads between them.

    A circle's **size** is the effort still to spend to finish -- the forecast
    cost to complete, which on an overrunning project is more than the budget
    ever was. The big ones are the work ahead and the finished ones shrink to
    nothing, which is the right way round for a picture whose job is to say
    where to put people.

    A circle's **colour** is whether the effort going in matches the work left.
    Not efficiency and not overspend -- resourcing. A project taking a fifth of
    the team's recent hours while holding a twentieth of the work left is
    crowded; the other way round is starved. Both are worth seeing, and only
    the second is usually noticed.

    A person belongs to a project because they charged time to it, not because
    somebody said so, and a person on several is on all of them -- which is
    what puts them between the circles.
    """
    # Leave booked ahead is not recent effort, and a month not reached yet
    # must not push the months actually worked out of the window.
    today = today or model_today()
    rows = [row for row in store.all_rows()
            if (year is None or (row["date"] and row["date"].year == year))
            and not (row["date"] and row["date"] > today)]
    months = sorted({month_of(row["date"]) for row in rows if row["date"]})
    recent = set(months[-WINDOW:])

    establishment = {p["name"]: p for p in roster(store)["people"]}
    teams = {team["id"]: dict(team) for team in store.teams()}

    hours: Dict[str, Dict[str, float]] = defaultdict(lambda: defaultdict(float))
    for row in rows:
        if not row["job_number"]:
            continue
        if month_of(row["date"]) in recent:
            hours[row["job_number"]][row["engineer"]] += row["hours"]

    live = [p for p in projects if (p.get("remaining_mm") or 0) > 0
            or hours.get(p["number"])]
    total_remaining = sum(max(0.0, p.get("remaining_mm") or 0.0) for p in live)
    # Measured against the same projects the need is, so the shares compare.
    total_hours = sum(sum(hours.get(p["number"], {}).values()) for p in live)

    circles = []
    for project in live:
        number = project["number"]
        booked = hours.get(number, {})
        effort = sum(booked.values())
        remaining = max(0.0, project.get("remaining_mm") or 0.0)
        need_share = remaining / total_remaining if total_remaining else 0.0
        effort_share = effort / total_hours if total_hours else 0.0
        load = (effort_share / need_share) if need_share else None
        circles.append({
            "number": number,
            "name": project.get("name") or number,
            "status": project.get("status") or "",
            "budget_mm": round(project.get("budget_mm") or 0.0, 2),
            "remaining_mm": round(remaining, 2),
            "progress": project.get("progress"),
            "recent_hours": round(effort, 1),
            "need_share": round(need_share, 4),
            "effort_share": round(effort_share, 4),
            "load": round(load, 3) if load is not None else None,
            "state": _project_state(load, remaining),
            "members": sorted(
                ({"name": name,
                  "hours": round(value, 1),
                  "team_id": (establishment.get(name) or {}).get("team_id"),
                  "grade": (establishment.get(name) or {}).get("grade",
                                                               DEFAULT_GRADE)}
                 for name, value in booked.items()),
                key=lambda item: -item["hours"]),
        })
    circles.sort(key=lambda item: -item["remaining_mm"])

    on = defaultdict(list)
    for circle in circles:
        for member in circle["members"]:
            on[member["name"]].append(circle["number"])

    folk = []
    for name, person in sorted(establishment.items()):
        if not person.get("active", True) and name not in on:
            continue
        folk.append({
            "name": name,
            "team_id": person.get("team_id"),
            "team_name": person.get("team_name", ""),
            "grade": person.get("grade", DEFAULT_GRADE),
            "grade_label": grade_label(person.get("grade", DEFAULT_GRADE)),
            "projects": on.get(name, []),
            "shared": len(on.get(name, [])) > 1,
        })

    return {
        "year": year,
        "months": months,
        "recent_months": sorted(recent),
        "teams": [{"id": team["id"], "name": team["name"], "lead": team["lead"],
                   "members": [f["name"] for f in folk
                               if f["team_id"] == team["id"]]}
                  for team in teams.values()]
        + ([{"id": UNASSIGNED, "name": NO_TEAM, "lead": "",
             "members": [f["name"] for f in folk if not f["team_id"]]}]
           if any(not f["team_id"] for f in folk) else []),
        "projects": circles,
        "people": folk,
        "thresholds": {"crowded": CROWDED, "starved": STARVED, "window": WINDOW},
    }


def _project_state(load: Optional[float], remaining: float) -> str:
    """What the circle's colour says."""
    if remaining <= 0:
        return "finished"
    if load is None or load == 0:
        return "starved"
    if load > CROWDED:
        return "crowded"
    if load < STARVED:
        return "starved"
    return "steady"


# --------------------------------------------------------------------------
# teams the timesheets already state
# --------------------------------------------------------------------------

#: The setting that records who has been placed from their timesheets, so a
#: person a manager has since moved, or taken out of a team, stays where the
#: manager put them.
_PLACED_SETTING = "teams_from_timesheets"


def teams_from_timesheets(store, make_id) -> Dict[str, Any]:
    """Put people in the team their own timesheets name, once.

    Every export row carries ``CurrentUnitDesc``.  When one unit's timesheets
    hold people from more than one of those, that is somebody with several
    teams under them, and the export has already said who belongs where -- so
    nobody should have to type it in.  When they all name the same one, the
    unit *is* the team and nothing is made.

    Only people nobody has placed are touched, and each person only once: a
    manager's own move is never undone by the next import.
    """
    units = store.latest_units()
    if len(set(units.values())) < 2:
        return {"teams_made": [], "placed": []}
    try:
        placed = set(json.loads(store.setting(_PLACED_SETTING) or "[]"))
    except ValueError:
        placed = set()
    teams = {team["name"].lower(): team for team in store.teams()}
    have = {person["name"]: person for person in store.people()}
    made: List[str] = []
    moved: List[str] = []
    for name, unit in sorted(units.items()):
        if name in placed:
            continue
        placed.add(name)
        if (have.get(name) or {}).get("team_id"):
            continue
        team = teams.get(unit.lower())
        if team is None:
            team = store.add_team(make_id(), unit)
            teams[unit.lower()] = team
            made.append(unit)
        store.save_person(name, team_id=team["id"])
        moved.append(name)
    placed_now = json.dumps(sorted(placed))
    if placed_now != store.setting(_PLACED_SETTING):
        # Written only when it changes: every write starts the figures afresh.
        store.set_setting(_PLACED_SETTING, placed_now)
    return {"teams_made": made, "placed": moved}
