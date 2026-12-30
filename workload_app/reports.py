"""The workbook's report sheets, recomputed in the app.

Five sheets are reproduced here -- Dashboard, Engineer KPIs, Team Member,
Scorecard and Management Review -- and they overlap heavily: the same actual MM
appears on all five, the same per-engineer allocation on four.  So everything is
computed **once**, into a :class:`ReportSet`, and each view is a selection from
it rather than its own arithmetic.  Nothing is calculated twice, and no two
views can drift apart.

The definitions are the workbook's own:

* **planned MM** per project per quarter -- the budget spread across the
  project's dates, unless a figure is typed in for that quarter;
* **actual MM** -- timesheet hours in the quarter, over hours per man-month;
* **earned MM** in a quarter -- the project's total earned value, split across
  quarters in proportion to the effort actually spent in each;
* **capacity to date** -- the team's availability for the year, over the
  working days up to today (or the last day the timesheets reach, if earlier);
* **utilisation** ("busy on real work") -- project and proposal hours against
  the time the person was there to work: capacity to date less their leave and
  holidays. General and department codes are the gap, so somebody with no
  work who still fills the day shows up; the workbook counted project hours
  against all of capacity;
* **timesheet filled** -- every hour on the timesheet against capacity to
  date, and the working days that leaves unaccounted for: a check that the
  timesheets are in, kept apart from how busy anybody is;
* **per-engineer figures** -- each project's value multiplied by that engineer's
  share of it;
* **type-weighted** figures -- earned value scaled by the portfolio weight of
  the work's project type, which is what the KPI and scorecard views rank on.
"""

from __future__ import annotations

import datetime as _dt
from collections import defaultdict
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Sequence, Tuple

from . import config as cfg, progress
from .metrics import (CHARGE_KINDS, TimesheetIndex, charge_kind, counted_to,
                      is_proposal_code, project_rows)
from .model import iso, today
from .unit import Unit

#: Capacity is counted in man-months: three to a quarter.
MONTHS_PER_QUARTER = 3.0
#: How far past the plan year a project's end date may stretch the quarters.
YEARS_AHEAD_AT_MOST = 10


def _round(value: Optional[float], places: int = 3) -> Optional[float]:
    return None if value is None else round(value, places)


def _safe(numerator: Optional[float], denominator: Optional[float]
          ) -> Optional[float]:
    if not denominator or numerator is None:
        return None
    return numerator / denominator


# --------------------------------------------------------------------------
# periods
# --------------------------------------------------------------------------

@dataclass
class Quarter:
    """One quarter the reports count in, or the opening balance before them.

    ``column`` is the quarter's key: the ISO date it starts on, or
    ``"opening"`` for everything before the first quarter.
    """
    column: str
    label: str
    year: Optional[int]
    start: _dt.date
    end: _dt.date
    opening: bool = False

    def overlap_days(self, start: _dt.date, end: _dt.date) -> int:
        first = max(start, self.start)
        last = min(end, self.end)
        return max(0, (last - first).days + 1)

    def elapsed_fraction(self, as_at: _dt.date) -> float:
        """How much of this quarter has already happened."""
        total = (self.end - self.start).days + 1
        if total <= 0:
            return 0.0
        done = (min(as_at, self.end) - self.start).days + 1
        return max(0.0, min(1.0, done / total))

    def worked_fraction(self, as_at: _dt.date, work_days: Sequence[int]) -> float:
        """How much of this quarter's working days have gone by ``as_at``,
        that day included: utilisation never counts days still to come."""
        days = [self.start + _dt.timedelta(days=i)
                for i in range((self.end - self.start).days + 1)]
        working = [d for d in days if d.weekday() in work_days] or days
        return sum(1 for d in working if d <= as_at) / len(working)


@dataclass
class Period:
    kind: str                      # "all" | "year" | "quarter"
    label: str
    quarters: List[Quarter]
    year: Optional[int] = None
    quarter: Optional[str] = None

    @property
    def start(self) -> Optional[_dt.date]:
        return min((q.start for q in self.quarters), default=None)

    @property
    def end(self) -> Optional[_dt.date]:
        return max((q.end for q in self.quarters), default=None)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "kind": self.kind, "label": self.label, "year": self.year,
            "quarter": self.quarter,
            "from": iso(self.start), "to": iso(self.end),
        }


def read_quarters(wb: Unit) -> List[Quarter]:
    """An opening balance, then one quarter at a time.

    The quarters run over the years the unit keeps availability for, and on
    to the year the last project ends, so nothing planned falls off the end.
    """
    years = set(wb.availability_years()) | {wb.plan_year()}
    last = max(years)
    for project in wb.projects():
        if project.end and project.end.year > last:
            last = min(project.end.year, wb.plan_year() + YEARS_AHEAD_AT_MOST)
    first = min(years)
    out: List[Quarter] = [Quarter(
        column="opening", label="Opening", year=first - 1,
        start=_dt.date(1899, 12, 31), end=_dt.date(first - 1, 12, 31),
        opening=True)]
    for year in range(first, last + 1):
        for number in range(4):
            start = _dt.date(year, 3 * number + 1, 1)
            end = (_dt.date(year + 1, 1, 1) if number == 3
                   else _dt.date(year, 3 * number + 4, 1)) - _dt.timedelta(days=1)
            out.append(Quarter(column=start.isoformat(),
                               label=f"Q{number + 1}-{year % 100:02d}",
                               year=year, start=start, end=end))
    return out


def resolve_period(quarters: Sequence[Quarter], kind: str,
                   year: Optional[int] = None,
                   quarter: Optional[str] = None) -> Period:
    """Pick the columns a chosen period covers, the way the Dashboard filter does."""
    if kind == "year" and year is not None:
        chosen = [q for q in quarters if q.year == year]
        return Period("year", f"Full year {year}", chosen, year=year)
    if kind == "quarter" and year is not None and quarter:
        chosen = [q for q in quarters
                  if q.year == year and q.label.upper().startswith(quarter.upper())]
        return Period("quarter", f"{quarter} {year}", chosen, year=year,
                      quarter=quarter)
    return Period("all", "All time, including opening balances", list(quarters))


# --------------------------------------------------------------------------
# the whole report set
# --------------------------------------------------------------------------

@dataclass
class ReportSet:
    """Everything the five report views need, computed once."""

    period: Period
    as_at: _dt.date
    hours_per_mm: float
    engineers: List[str]
    counted_to: Optional[_dt.date] = None
    projects: List[Dict[str, Any]] = field(default_factory=list)
    team: Dict[str, Any] = field(default_factory=dict)
    per_engineer: Dict[str, Dict[str, Any]] = field(default_factory=dict)
    by_status: List[Dict[str, Any]] = field(default_factory=list)
    scorecard: Dict[str, Any] = field(default_factory=dict)
    quarterly: List[Dict[str, Any]] = field(default_factory=list)
    delivery_mix: List[Dict[str, Any]] = field(default_factory=list)
    monthly: List[Dict[str, Any]] = field(default_factory=list)
    heroes: Dict[str, Any] = field(default_factory=dict)
    champion: Optional[Dict[str, Any]] = None

    def to_dict(self) -> Dict[str, Any]:
        return {
            "period": self.period.to_dict(),
            "as_at": iso(self.as_at),
            "counted_to": iso(self.counted_to),
            "hours_per_man_month": self.hours_per_mm,
            "engineers": self.engineers,
            "projects": self.projects,
            "team": self.team,
            "per_engineer": self.per_engineer,
            "by_status": self.by_status,
            "scorecard": self.scorecard,
            "quarterly": self.quarterly,
            "delivery_mix": self.delivery_mix,
            "monthly": self.monthly,
            "heroes": self.heroes,
            "champion": self.champion,
        }


def build(wb: Unit, kind: str = "year", year: Optional[int] = None,
          quarter: Optional[str] = None,
          index: Optional[TimesheetIndex] = None) -> ReportSet:
    """Compute every report figure for one period, in a single pass."""
    index = index or TimesheetIndex(wb)
    quarters = read_quarters(wb)
    if year is None and kind != "all":
        year = wb.plan_year()
    period = resolve_period(quarters, kind, year, quarter)
    as_at = _as_at(wb)
    hours_per_mm = wb.hours_per_man_month()
    engineers = wb.engineer_names()

    lifetime = {row["number"]: row for row in project_rows(wb, index)}
    type_factors = _type_factors(wb)
    overrides = _planned_overrides(wb, quarters)

    projects = [
        _project_in_period(index, row, period, as_at, overrides,
                           type_factors, hours_per_mm)
        for row in lifetime.values()
    ]

    upto = counted_to(wb, index)
    capacity = _capacity(wb, period, upto)
    booked = _booked(wb, index, period, upto)
    days_booked = _days_booked(index)
    away = typed_away(wb)
    empty_dates: Dict[str, List[_dt.date]] = {}
    away_dates: Dict[str, List[_dt.date]] = {}
    empty = _empty_days(days_booked, period.start,
                        min(period.end, upto) if period.end else None,
                        away=away, dates=empty_dates, away_dates=away_dates)
    # A day said to be away (Planner, Who is off) with nothing on the
    # timesheet is time off, not a day of real work missing.
    a_day = _a_day(wb)
    for name, days in away_dates.items():
        if days:
            booked[name]["time_off"] += len(days) * a_day
    team = _team_totals(projects, capacity, booked, hours_per_mm)
    per_engineer = _per_engineer(projects, engineers, capacity, hours_per_mm,
                                 index, period, booked, empty)
    _add_rework(per_engineer, wb, engineers)
    for name in engineers:
        if name in per_engineer:
            per_engineer[name]["days_not_filled_dates"] = [
                d.isoformat() for d in empty_dates.get(name, [])][-90:]
            per_engineer[name]["days_marked_away"] = len(away_dates.get(name, []))
    # The team's empty days are each person's added up.
    team["days_not_filled"] = sum(per_engineer[name]["days_not_filled"]
                                  for name in engineers if name in capacity)
    report = ReportSet(
        period=period, as_at=as_at, hours_per_mm=hours_per_mm,
        engineers=engineers, counted_to=upto, projects=projects, team=team,
        per_engineer=per_engineer,
        by_status=_by_status(projects),
        scorecard=_scorecard(per_engineer, engineers, wb.scorecard_factors()),
        quarterly=_quarterly(index, quarters, engineers, hours_per_mm),
        delivery_mix=_delivery_mix(index, hours_per_mm, period),
    )
    report.monthly = _monthly_scores(wb, index, projects, engineers, period,
                                     as_at, hours_per_mm, days_booked)
    report.heroes = _heroes(report.monthly, report.scorecard, period)
    report.champion = _champion(projects, period)
    return report


# -- per project -----------------------------------------------------------

def _type_factors(wb: Unit) -> Dict[str, float]:
    """Each project's weighted average project-type factor."""
    weights = {t.code: (t.portfolio_weight if t.portfolio_weight is not None else 1.0)
               for t in wb.project_types()}
    totals: Dict[str, List[float]] = defaultdict(lambda: [0.0, 0.0])
    for deliverable in wb.deliverables():
        weight = deliverable.phase_weight or 0.0
        factor = weights.get(deliverable.type_code, 1.0)
        entry = totals[deliverable.project_number]
        entry[0] += weight * factor
        entry[1] += weight
    return {
        number: (value / total if total else 1.0)
        for number, (value, total) in totals.items()
    }


def _planned_overrides(wb: Unit, quarters: Sequence[Quarter]
                       ) -> Dict[Tuple[str, str], float]:
    """Typed-in planned MM, which beats the spread from the project's dates."""
    out: Dict[Tuple[str, str], float] = {}
    typed = wb.phasing_overrides()
    for project in wb.projects():
        for quarter in quarters:
            value = typed.get(project.number, {}).get(quarter.column)
            if value is not None:
                out[(project.number, quarter.column)] = value
    return out


def _project_in_period(index, lifetime, period, as_at, overrides,
                       type_factors, hours_per_mm) -> Dict[str, Any]:
    number = lifetime["number"]
    start = _parse(lifetime["start"])
    end = _parse(lifetime["end"])
    budget = lifetime["budget_mm"] or 0.0

    planned = 0.0
    planned_to_date = 0.0
    for quarter in period.quarters:
        value = overrides.get((number, quarter.column))
        if value is None:
            value = _spread(budget, start, end, quarter)
        planned += value
        planned_to_date += value * quarter.elapsed_fraction(as_at)

    actual_hours = _hours_in(index, number, period)
    actual = actual_hours / hours_per_mm if hours_per_mm else 0.0

    # The workbook splits a project's earned value across quarters in proportion
    # to the effort spent in each, so a period's share follows its effort.
    # Hours, not the rounded man-months, so the shares add back up to the whole.
    # Earned value with no effort booked behind it belongs to no quarter, but
    # it is still the project's: the all-time view counts it.
    lifetime_hours = lifetime["actual_hours"] or 0.0
    lifetime_earned = lifetime["earned_mm"] or 0.0
    if lifetime_hours:
        earned = actual_hours / lifetime_hours * lifetime_earned
    else:
        earned = lifetime_earned if period.kind == "all" else 0.0

    live = bool(start and end and period.start and period.end
                and start <= period.end and end >= period.start)
    return {
        "number": number,
        "name": lifetime["name"],
        "status": lifetime["status"],
        "in_scope": lifetime["in_scope"],
        "live": live or period.kind == "all",
        "budget_mm": budget,
        "progress": lifetime["progress"],
        "planned_mm": _round(planned),
        "planned_to_date_mm": _round(planned_to_date),
        "actual_mm": _round(actual),
        "actual_hours": _round(actual_hours, 2),
        "earned_mm": _round(earned),
        "profit_mm": _round(earned - actual),
        "cpi": _round(_safe(earned, actual)),
        "lifetime_actual_mm": lifetime["actual_mm"],
        "lifetime_earned_mm": lifetime["earned_mm"],
        "cost_at_completion_mm": lifetime["cost_at_completion_mm"],
        "remaining_mm": lifetime["remaining_mm"],
        "lifetime_profit_mm": lifetime["profit_mm"],
        "type_factor": _round(type_factors.get(number, 1.0)),
        "shares": lifetime["share_by_engineer"],
        "start": lifetime["start"],
        "end": lifetime["end"],
    }


def _as_at(wb: Unit) -> _dt.date:
    """The date the reports are counted to: frozen if the unit says so."""
    return wb.as_at() or today()


def _parse(value: Optional[str]) -> Optional[_dt.date]:
    return _dt.date.fromisoformat(value) if value else None


def _spread(budget: float, start: Optional[_dt.date], end: Optional[_dt.date],
            quarter: Quarter) -> float:
    """A project's budget spread evenly across the days it runs."""
    if not budget or start is None or end is None:
        return 0.0
    duration = (end - start).days + 1
    if duration <= 0:
        return 0.0
    return budget * quarter.overlap_days(start, end) / duration


def _hours_in(index: TimesheetIndex, number: str, period: Period,
              engineer: Optional[str] = None) -> float:
    if period.start is None or period.end is None:
        return 0.0
    between = (period.start, period.end)
    if is_proposal_code(number):
        return index.hours_for_proposal(number, engineer=engineer, between=between)
    return index.hours_for_job(number, engineer=engineer, between=between)


# -- team and people -------------------------------------------------------

def _capacity(wb: Unit, period: Period, upto: _dt.date
              ) -> Dict[str, Dict[str, float]]:
    """Capacity per engineer for the period, and to date: the working days
    up to ``upto``, never the whole period."""
    months = MONTHS_PER_QUARTER
    work_days = wb.task_settings()["work_days"]
    out: Dict[str, Dict[str, float]] = {}
    for engineer in wb.engineers():
        full = 0.0
        to_date = 0.0
        for quarter in period.quarters:
            if quarter.opening:
                continue
            availability = engineer.availability.get(quarter.year or 0, 1.0)
            value = availability * months
            full += value
            to_date += value * quarter.worked_fraction(upto, work_days)
        out[engineer.short_name] = {"full": full, "to_date": to_date}
    return out


def _booked(wb: Unit, index: TimesheetIndex, period: Period, upto: _dt.date
            ) -> Dict[str, Dict[str, float]]:
    """Every hour on each person's timesheet in the period up to ``upto``,
    by what it went on: projects and proposals are the real work utilisation
    counts, time off comes off the time there was to work, and everything
    together says how full the timesheet is."""
    out: Dict[str, Dict[str, float]] = defaultdict(
        lambda: {kind: 0.0 for kind in CHARGE_KINDS})
    start, end = period.start, period.end
    if start is None or end is None:
        return out
    end = min(end, upto)
    non_project = wb.non_project_codes()
    project_numbers = {p.number for p in wb.projects()}
    for row in index.rows:
        if row["date"] is None or not start <= row["date"] <= end:
            continue
        person = out[row["engineer"]]
        person[charge_kind(row, non_project, project_numbers)] += row["hours"]
        person["overtime"] = person.get("overtime", 0.0) + row["overtime_hours"]
    return out


#: The kinds of hours that are real work: what "busy on real work" counts.
REAL_WORK = ("projects", "proposals")


def _busy(hours: Dict[str, float], capacity_mm: float, hours_per_mm: float,
          empty_days: int = 0) -> Dict[str, Any]:
    """How busy on real work, and how full the timesheet is.

    ``utilisation`` is project and proposal hours over the time the person was
    there to work: capacity less leave and holidays, so leave never counts
    against anybody, and general or department hours show as the gap.
    ``timesheet_filled`` is every hour over capacity, and ``days_not_filled``
    the working days with nothing on the timesheet at all.
    """
    if not hours_per_mm:
        return {"utilisation": None, "timesheet_filled": None,
                "days_not_filled": empty_days}
    real = sum(hours.get(kind, 0.0) for kind in REAL_WORK) / hours_per_mm
    there = capacity_mm - hours.get("time_off", 0.0) / hours_per_mm
    total = sum(hours.get(kind, 0.0) for kind in CHARGE_KINDS)
    return {
        "utilisation": _round(real / there) if there > 1e-9 else None,
        "timesheet_filled": _round(_safe(total / hours_per_mm, capacity_mm)),
        "days_not_filled": empty_days,
    }


def _days_booked(index: TimesheetIndex) -> Dict[str, set]:
    """The days each person has anything on their timesheet."""
    out: Dict[str, set] = defaultdict(set)
    for row in index.rows:
        if row["date"] is not None and row["hours"]:
            out[row["engineer"]].add(row["date"])
    return out


def typed_away(wb: Unit) -> Dict[str, set]:
    """The days each person was said to be away, typed in the app (not the
    leave the timesheets carry, which is on the timesheet already)."""
    out: Dict[str, set] = defaultdict(set)
    try:
        absences = wb.store.absences()
    except Exception:                      # a unit without a store
        return out
    for absence in absences:
        try:
            first = _dt.date.fromisoformat(absence["start"])
            last = _dt.date.fromisoformat(absence["end"])
        except (TypeError, ValueError, KeyError):
            continue
        if absence.get("person") in (None, "", "*"):
            continue
        day = first
        while day <= last:
            out[absence["person"]].add(day)
            day += _dt.timedelta(days=1)
    return out


def _a_day(wb: Unit) -> float:
    """The hours in one working day, as the planner counts them."""
    try:
        from . import tasks as task_list
        return float(task_list.hours_per_day(task_list.settings(wb)))
    except Exception:
        return 8.0


def _empty_days(booked: Dict[str, set], start: Optional[_dt.date],
                end: Optional[_dt.date], *, away: Optional[Dict[str, set]] = None,
                dates: Optional[Dict[str, List[_dt.date]]] = None,
                away_dates: Optional[Dict[str, List[_dt.date]]] = None
                ) -> Dict[str, int]:
    """Each person's working days from ``start`` to ``end`` with nothing on
    their timesheet: no project, no code, no leave.

    A working day is one most of the team booked something on. That follows
    the week the timesheets really keep (Sunday to Thursday or Monday to
    Friday), skips the days everybody was off, and is not fooled by one
    person's weekend overtime. Nobody is missing days from before the first
    day they ever booked.
    """
    if start is None or end is None or end < start:
        return {}
    first = {name: min(dates) for name, dates in booked.items() if dates}
    out = {name: 0 for name in first}
    day = start
    while day <= end:
        there = [name for name, since in first.items() if since <= day]
        filled = [name for name in there if day in booked[name]]
        if there and len(filled) * 2 > len(there):
            for name in there:
                if day not in booked[name]:
                    if away and day in away.get(name, ()):
                        if away_dates is not None:
                            away_dates.setdefault(name, []).append(day)
                        continue
                    out[name] += 1
                    if dates is not None:
                        dates.setdefault(name, []).append(day)
        day += _dt.timedelta(days=1)
    return out


def _hours_split(hours: Dict[str, float]) -> Dict[str, Any]:
    split = {kind: _round(hours.get(kind, 0.0), 1) for kind in CHARGE_KINDS}
    split["total"] = _round(sum(hours.get(kind, 0.0) for kind in CHARGE_KINDS), 1)
    split["overtime"] = _round(hours.get("overtime", 0.0), 1)   # of the total
    return split


def _team_totals(projects, capacity, booked, hours_per_mm) -> Dict[str, Any]:
    # The headline block on the Dashboard is "all projects regardless of
    # status"; only the status table below it is narrowed to what is live in
    # the period, so the two are counted differently on purpose.
    live = [p for p in projects if p["live"]]
    planned = sum(p["planned_mm"] or 0.0 for p in projects)
    planned_to_date = sum(p["planned_to_date_mm"] or 0.0 for p in projects)
    actual = sum(p["actual_mm"] or 0.0 for p in projects)
    earned = sum(p["earned_mm"] or 0.0 for p in projects)
    capacity_to_date = sum(c["to_date"] for c in capacity.values())
    capacity_full = sum(c["full"] for c in capacity.values())
    hours = {kind: sum(b.get(kind, 0.0) for name, b in booked.items()
                       if name in capacity)
             for kind in (*CHARGE_KINDS, "overtime")}
    booked_mm = (sum(hours[kind] for kind in CHARGE_KINDS) / hours_per_mm
                 if hours_per_mm else 0.0)
    return {
        "planned_mm": _round(planned, 2),
        "planned_to_date_mm": _round(planned_to_date, 2),
        "actual_mm": _round(actual, 2),
        "earned_mm": _round(earned, 2),
        "profit_mm": _round(earned - actual, 2),
        "capacity_mm": _round(capacity_full, 2),
        "capacity_to_date_mm": _round(capacity_to_date, 2),
        "booked_mm": _round(booked_mm, 2),
        "hours": _hours_split(hours),
        **_busy(hours, capacity_to_date, hours_per_mm),
        "plan_adherence": _round(_safe(actual, planned_to_date)),
        "cpi": _round(_safe(earned, actual)),
        "spi": _round(_safe(earned, planned_to_date)),
        "projects_live": len(live),
        "projects_active": sum(1 for p in live if p["status"] == "Active"),
        "projects_not_started": sum(1 for p in live if p["status"] == "Not Started"),
        "projects_in_scope": sum(1 for p in live if p["in_scope"]),
    }


def _add_rework(per_engineer: Dict[str, Dict[str, Any]], wb, engineers) -> None:
    """How much rework each person's submissions caused.

    Hours say how much was done; they never say how much of it had to be done
    again. A deliverable that came back Code C three times cost the same hours
    as one approved first time and is not the same piece of work, and this is
    the only number in the KPIs that knows the difference.
    """
    stats = progress.rework(wb.task_records(), engineers)
    for name, entry in stats.items():
        if name in per_engineer:
            per_engineer[name].update({
                "submissions": entry["submissions"],
                "revisions": entry["revisions"],
                "revisions_per_submission": entry["revisions_per_submission"],
                "first_time_right": entry["first_time_right"],
            })


def _per_engineer(projects, engineers, capacity, hours_per_mm, index, period,
                  timesheet, empty) -> Dict[str, Dict[str, Any]]:
    """Each project's figures multiplied by that engineer's share of it."""
    out: Dict[str, Dict[str, Any]] = {}
    total_actual = sum(p["actual_mm"] or 0.0 for p in projects)
    for engineer in engineers:
        planned = actual = earned = remaining = type_weighted = 0.0
        planned_to_date = 0.0
        worked: List[Dict[str, Any]] = []
        for project in projects:
            share = (project["shares"] or {}).get(engineer) or 0.0
            planned += (project["planned_mm"] or 0.0) * share
            planned_to_date += (project["planned_to_date_mm"] or 0.0) * share
            earned += (project["earned_mm"] or 0.0) * share
            # Work still to do counts only what the team is actually on the
            # hook for: in delivery scope, and live in the period.
            if project["in_scope"] and project["live"]:
                remaining += (project["remaining_mm"] or 0.0) * share
            type_weighted += ((project["earned_mm"] or 0.0) * share
                              * (project["type_factor"] or 1.0))
            hours = _hours_in(index, project["number"], period, engineer)
            booked = hours / hours_per_mm if hours else 0.0
            actual += booked
            if booked:
                worked.append({
                    "number": project["number"], "name": project["name"],
                    "status": project["status"], "actual_mm": _round(booked),
                })
        room = capacity.get(engineer, {"full": 0.0, "to_date": 0.0})
        hours = timesheet.get(engineer, {})
        booked_mm = (sum(hours.get(kind, 0.0) for kind in CHARGE_KINDS) / hours_per_mm
                     if hours_per_mm else 0.0)
        worked.sort(key=lambda item: -(item["actual_mm"] or 0))
        out[engineer] = {
            "planned_mm": _round(planned),
            "planned_to_date_mm": _round(planned_to_date),
            "actual_mm": _round(actual),
            "earned_mm": _round(earned),
            "profit_mm": _round(earned - actual),
            "remaining_mm": _round(remaining),
            "capacity_mm": _round(room["full"]),
            "capacity_to_date_mm": _round(room["to_date"]),
            "booked_mm": _round(booked_mm),
            "hours": _hours_split(hours),
            **_busy(hours, room["to_date"], hours_per_mm, empty.get(engineer, 0)),
            "plan_adherence": _round(_safe(actual, planned_to_date)),
            "cpi": _round(_safe(earned, actual)),
            "type_weighted_earned_mm": _round(type_weighted),
            "type_weighted_cpi": _round(_safe(type_weighted, actual)),
            "average_type_factor": _round(_safe(type_weighted, earned)),
            "share_of_team_time": _round(_safe(actual, total_actual)),
            "projects_worked": len(worked),
            "average_mm_per_project": _round(_safe(actual, len(worked) or None)),
            "projects": worked,
        }
    return out


def _by_status(projects) -> List[Dict[str, Any]]:
    """The portfolio split by project status -- the part-to-whole view."""
    out: List[Dict[str, Any]] = []
    for status in cfg.PROJECT_STATUSES:
        rows = [p for p in projects if p["status"] == status and p["live"]]
        if not rows:
            continue
        out.append({
            "status": status,
            "projects": len(rows),
            "budget_mm": _round(sum(p["budget_mm"] for p in rows), 2),
            "planned_mm": _round(sum(p["planned_mm"] or 0.0 for p in rows), 2),
            "actual_mm": _round(sum(p["actual_mm"] or 0.0 for p in rows), 2),
            "earned_mm": _round(sum(p["earned_mm"] or 0.0 for p in rows), 2),
            "remaining_mm": _round(sum(p["remaining_mm"] or 0.0 for p in rows), 2),
            "profit_mm": _round(sum(p["lifetime_profit_mm"] or 0.0 for p in rows), 2),
            "in_scope": status in cfg.PROJECT_IN_SCOPE_STATUSES,
        })
    return out


def _quarterly(index, quarters, engineers, hours_per_mm
               ) -> List[Dict[str, Any]]:
    """Actual MM per engineer per quarter -- the shape of the workload over time."""
    out: List[Dict[str, Any]] = []
    for quarter in quarters:
        if quarter.opening:
            continue
        row: Dict[str, Any] = {"label": quarter.label, "year": quarter.year}
        total = 0.0
        for engineer in engineers:
            hours = sum(
                r["hours"] for r in index.by_engineer.get(engineer, ())
                if r["date"]
                and quarter.start <= r["date"] <= quarter.end
            )
            value = hours / hours_per_mm if hours_per_mm else 0.0
            row[engineer] = _round(value)
            total += value
        row["total"] = _round(total)
        if total:
            out.append(row)
    return out


def _delivery_mix(index, hours_per_mm, period) -> List[Dict[str, Any]]:
    """Where the delivered hours came from in this period.

    Counted over the chosen period like everything else on the page, so the mix
    cannot quietly be a decade of history sitting beside a single year's KPIs.
    """
    start, end = period.start, period.end
    team_hours = sum(
        r["hours"] for r in index.rows
        if r["date"] and start and end and start <= r["date"] <= end
    )
    hours = _round(team_hours, 1)
    return [{"source": "This team (from timesheet)", "hours": hours,
             "man_months": _round(team_hours / hours_per_mm if hours_per_mm else 0),
             "share": _round(_safe(hours, hours), 4)}]


# -- the scorecard ---------------------------------------------------------

def _scorecard(per_engineer: Dict[str, Dict[str, Any]], engineers: Sequence[str],
               definitions: Sequence[Dict[str, Any]]) -> Dict[str, Any]:
    """Rank the team on the factors and weights the Scorecard sheet defines."""
    factors: List[Dict[str, Any]] = []
    scores: Dict[str, float] = {name: 0.0 for name in engineers}

    for factor in definitions:
        label = factor["factor"]
        key = factor.get("key")
        weight = factor.get("weight") or 0.0
        direction = factor.get("direction") or "higher"
        target = factor.get("target")
        values = {
            name: ((per_engineer[name].get(key) or 0.0) if key else 0.0)
            for name in engineers
        }
        best = max(values.values()) if values else 0.0
        row_scores: Dict[str, float] = {}
        for name, value in values.items():
            if direction == "higher":
                score = (value / best * 100.0) if best else 0.0
            else:
                reference = target or 1.0
                score = max(0.0, (1 - min(1.0, abs(value - reference) / reference)) * 100.0)
            row_scores[name] = score
            scores[name] += score * weight
        factors.append({
            "factor": label, "weight": weight, "direction": direction,
            "target": target, "key": key, "how": factor.get("how", ""),
            "values": {k: _round(v) for k, v in values.items()},
            "best": _round(best),
            "scores": {k: _round(v, 1) for k, v in row_scores.items()},
        })

    ranking = sorted(engineers, key=lambda name: -scores[name])
    strongest: Dict[str, str] = {}
    weakest: Dict[str, str] = {}
    for name in engineers:
        ordered = sorted(factors, key=lambda f: f["scores"][name])
        weakest[name] = ordered[0]["factor"] if ordered else ""
        strongest[name] = ordered[-1]["factor"] if ordered else ""
    return {
        "factors": factors,
        "totals": {name: _round(scores[name], 1) for name in engineers},
        "ranking": [
            {"rank": position + 1, "engineer": name,
             "score": _round(scores[name], 1),
             "strongest": strongest[name], "weakest": weakest[name]}
            for position, name in enumerate(ranking)
        ],
    }


# --------------------------------------------------------------------------
# hero of the month
# --------------------------------------------------------------------------

def _months_in(period: Period) -> List[Tuple[str, _dt.date, _dt.date]]:
    """Each calendar month the period covers, as (label, first day, last day)."""
    start, end = period.start, period.end
    if start is None or end is None:
        return []
    start = max(start, _dt.date(2000, 1, 1))
    out: List[Tuple[str, _dt.date, _dt.date]] = []
    year, month = start.year, start.month
    while (year, month) <= (end.year, end.month):
        first = _dt.date(year, month, 1)
        last = (_dt.date(year + (month == 12), (month % 12) + 1, 1)
                - _dt.timedelta(days=1))
        out.append((first.strftime("%Y-%m"), first, last))
        year, month = (year + (month == 12), (month % 12) + 1)
    return out


def _monthly_scores(wb, index, projects, engineers, period, as_at, hours_per_mm,
                    days_booked) -> List[Dict[str, Any]]:
    """Run the scorecard month by month, so each finished month has a winner.

    Only months that have finished are scored: a month still in progress would
    rank whoever happens to have booked most so far.
    """
    factors = wb.scorecard_factors()
    availability = {e.short_name: e for e in wb.engineers()}
    by_project = {p["number"]: p for p in projects}

    # Bucket the timesheet once: month -> engineer -> job -> hours, and the
    # same hours by what they went on.
    buckets: Dict[str, Dict[str, Dict[str, float]]] = defaultdict(
        lambda: defaultdict(lambda: defaultdict(float)))
    kinds: Dict[str, Dict[str, Dict[str, float]]] = defaultdict(
        lambda: defaultdict(lambda: defaultdict(float)))
    non_project = wb.non_project_codes()
    project_numbers = set(by_project)
    for row in index.rows:
        date = row["date"]
        if date is None:
            continue
        month = f"{date.year:04d}-{date.month:02d}"
        buckets[month][row["engineer"]][row["job_number"]] += row["hours"]
        kinds[month][row["engineer"]][
            charge_kind(row, non_project, project_numbers)] += row["hours"]

    # Reports frozen on a day count that day as done: frozen on 30 September,
    # September is a finished month. On the live date, today is still going.
    frozen = wb.as_at() is not None
    away = typed_away(wb)
    out: List[Dict[str, Any]] = []
    for label, first, last in _months_in(period):
        if last > as_at or (last == as_at and not frozen):
            continue                      # not finished yet, so not scored
        per: Dict[str, Dict[str, Any]] = {}
        empty = _empty_days(days_booked, first, last, away=away)
        for name in engineers:
            jobs = buckets.get(label, {}).get(name, {})
            # Project work only, the way the period figures count it: leave
            # and codes outside the register are not effort on a project.
            project_hours = sum(hours for job, hours in jobs.items()
                                if job in by_project)
            actual = project_hours / hours_per_mm if hours_per_mm else 0.0
            earned = type_weighted = planned = 0.0
            worked = 0
            for job, hours in jobs.items():
                project = by_project.get(job)
                if not project or not hours:
                    continue
                worked += 1
                lifetime = project["lifetime_actual_mm"] or 0.0
                month_mm = hours / hours_per_mm if hours_per_mm else 0.0
                value = ((month_mm / lifetime) * (project["lifetime_earned_mm"] or 0.0)
                         if lifetime else 0.0)
                earned += value
                type_weighted += value * (project["type_factor"] or 1.0)
            for project in projects:
                share = (project["shares"] or {}).get(name) or 0.0
                if not share:
                    continue
                start = _parse(project["start"])
                end = _parse(project["end"])
                if start and end and project["budget_mm"]:
                    days = (end - start).days + 1
                    overlap = max(0, (min(end, last) - max(start, first)).days + 1)
                    planned += project["budget_mm"] * overlap / days * share
            engineer = availability.get(name)
            # one month of availability
            capacity = (engineer.availability.get(first.year, 1.0)
                        if engineer else 1.0)
            per[name] = {
                "actual_mm": _round(actual),
                "earned_mm": _round(earned),
                "type_weighted_earned_mm": _round(type_weighted),
                "type_weighted_cpi": _round(_safe(type_weighted, actual)),
                "cpi": _round(_safe(earned, actual)),
                # Busy on real work, as the period counts it.
                **_busy(kinds.get(label, {}).get(name, {}), capacity,
                        hours_per_mm, empty.get(name, 0)),
                "plan_adherence": _round(_safe(actual, planned)),
                "planned_mm": _round(planned),
                "capacity_mm": _round(capacity),
                "projects_worked": worked,
            }
        board = _scorecard(per, engineers, factors)
        winner = board["ranking"][0] if board["ranking"] else None
        out.append({
            "month": label,
            "label": first.strftime("%B %Y"),
            "per_engineer": per,
            "scores": board["totals"],
            "hero": winner["engineer"] if winner else None,
            "hero_score": winner["score"] if winner else None,
            "hero_strongest": winner["strongest"] if winner else "",
            "booked": _round(sum(p["actual_mm"] or 0.0 for p in per.values())),
        })
    return out


def _champion(projects: Sequence[Dict[str, Any]], period: Period
              ) -> Optional[Dict[str, Any]]:
    """The project of the period: finished, and earned the most per MM spent.

    Only projects with real effort booked in the period are eligible, so a job
    finalised years ago cannot win a year it took no part in, and two hours of
    touch-up cannot outrank a year's work on a ratio.
    """
    candidates = [
        p for p in projects
        if p["status"] == "Finalized" and p["cpi"] is not None
        and (p["actual_mm"] or 0) >= cfg.CHAMPION_MIN_ACTUAL_MM
    ]
    if not candidates:
        return None
    best = max(candidates, key=lambda p: (p["cpi"], p["earned_mm"] or 0))
    return {
        "number": best["number"],
        "name": best["name"],
        "cpi": best["cpi"],
        "budget_mm": best["budget_mm"],
        "actual_mm": best["actual_mm"],
        "earned_mm": best["earned_mm"],
        "profit_mm": best["profit_mm"],
        "finalists": len(candidates),
        "period_label": period.label,
    }


def _heroes(monthly: Sequence[Dict[str, Any]], scorecard: Dict[str, Any],
            period: Period) -> Dict[str, Any]:
    """The most recent month's winner, and the year's."""
    scored = [m for m in monthly if m["booked"]]
    latest = scored[-1] if scored else None

    # The year's hero is whoever tops the period's own scorecard; the count of
    # months won is the tie-breaker a reader will look for next.
    wins: Dict[str, int] = defaultdict(int)
    for month in scored:
        if month["hero"]:
            wins[month["hero"]] += 1
    ranking = scorecard.get("ranking") or []
    champion = ranking[0] if ranking else None
    return {
        "month": latest,
        "months_scored": len(scored),
        "wins": dict(wins),
        "year": {
            "engineer": champion["engineer"],
            "score": champion["score"],
            "strongest": champion["strongest"],
            "months_won": wins.get(champion["engineer"], 0),
        } if champion else None,
        "period_label": period.label,
    }
