/* Selecao+ — options.js: quick ways to fix things where they show (styles in options.css).
 *
 *  - Late tasks: "New date" beside a late task (Tasks, Who needs help) and
 *    "Move the late ones" on the Tasks answer card. One tap moves them to the
 *    next working day, next week or a date picked, or marks them done.
 *  - Timesheet days not filled in: tap a name to see which days, copy a
 *    note to send them, or say they were away on those days (then those days
 *    count as time off, not as missing work).
 *  - Right band per grade for "Busy on real work" (Scoring rules).
 *  - Possible jobs with a chance of winning, on People needed.
 * Loaded after app.js and the tab scripts; uses their el(), api(), toast().
 */
(function () {
  'use strict';

  const phone = () => window.matchMedia('(max-width: 700px)').matches;
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const fromIso = (text) => { const [y, m, d] = text.split('-').map(Number); return new Date(y, m - 1, d); };
  const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const dayFirst = (text) => { const d = fromIso(text); return `${WEEKDAY[d.getDay()]} ${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`; };
  const plural = (n, one, many) => `${n} ${n === 1 ? one : (many || `${one}s`)}`;

  /* ---------------------------------------------------------- the pop-up */

  let open = null;
  function close() {
    if (!open) return;
    open.node.remove();
    if (open.scrim) open.scrim.remove();
    document.removeEventListener('keydown', open.key, true);
    document.removeEventListener('pointerdown', open.outside, true);
    const back = open.back;
    open = null;
    if (back && back.isConnected) back.focus();
  }

  /** A small box by the button that opened it (a sheet from the bottom on a
   *  phone): a title, what to choose, and a close button. */
  function pop(anchor, title, ...body) {
    close();
    const node = el('div', { class: 'opt-pop', role: 'dialog', 'aria-label': title },
      el('div', { class: 'opt-pop-head' },
        el('b', {}, title),
        el('button', { class: 'btn btn-sm btn-ghost opt-pop-x', type: 'button', 'aria-label': 'Close', onclick: close }, 'Close')),
      el('div', { class: 'opt-pop-body' }, ...body));
    const scrim = phone() ? el('div', { class: 'opt-scrim', onclick: close }) : null;
    if (scrim) { document.body.append(scrim); node.classList.add('is-sheet'); }
    document.body.append(node);
    if (!scrim && anchor) {
      const r = anchor.getBoundingClientRect();
      const w = node.offsetWidth;
      const h = node.offsetHeight;
      let left = Math.min(Math.max(8, r.left), window.innerWidth - w - 8);
      let top = r.bottom + 6;
      if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 6);
      node.style.left = `${left}px`;
      node.style.top = `${top}px`;
    }
    const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    const outside = (e) => { if (!node.contains(e.target) && e.target !== anchor && !(anchor && anchor.contains(e.target))
      && !e.target.closest('.pick-pop, .pick-scrim, .daypick')) close(); };
    document.addEventListener('keydown', key, true);
    setTimeout(() => document.addEventListener('pointerdown', outside, true), 0);
    open = { node, scrim, key, outside, back: anchor };
    const first = node.querySelector('.opt-pop-body button, .opt-pop-body input');
    if (first) first.focus({ preventScroll: true });
    return node;
  }

  /* ------------------------------------------------------- working days */

  let workDays = null;           // Python weekdays: Monday 0 .. Sunday 6
  async function knowWorkDays() {
    if (workDays) return workDays;
    const settings = (state.tasks && state.tasks.settings)
      || ((await api('/api/tasks', { quiet: true }).catch(() => null)) || {}).settings;
    workDays = (settings && settings.work_days) || [0, 1, 2, 3, 4];
    return workDays;
  }
  const isWorking = (d) => (workDays || [0, 1, 2, 3, 4]).includes((d.getDay() + 6) % 7);
  function nextWorking(from, skip = 1) {
    const d = new Date(from);
    let left = skip;
    while (left > 0) { d.setDate(d.getDate() + 1); if (isWorking(d)) left -= 1; }
    return d;
  }
  /** The first working day of next week (or of the week after). */
  function nextWeek(from, weeks = 1) {
    const d = new Date(from);
    const firstDay = Math.min(...(workDays || [0]).map((w) => (w + 1) % 7));   // JS weekday
    d.setDate(d.getDate() + 1);
    while (d.getDay() !== firstDay) d.setDate(d.getDate() + 1);
    d.setDate(d.getDate() + 7 * (weeks - 1));
    while (!isWorking(d)) d.setDate(d.getDate() + 1);
    return d;
  }

  /* --------------------------------------------------------- late tasks */

  async function afterTasksChanged() {
    const jobs = [];
    if (typeof loadTasks === 'function' && state.tasks) jobs.push(loadTasks().catch(() => {}));
    if (typeof loadCheckins === 'function') jobs.push(loadCheckins(true).catch(() => {}));
    await Promise.all(jobs);
    if (typeof plan !== 'undefined' && typeof loadPlanner === 'function'
      && document.querySelector('#view-planner.is-active')) loadPlanner({ quiet: true }).catch(() => {});
  }

  async function sendMove(ids, change, what) {
    try {
      const result = await api('/api/tasks/move', { method: 'POST', body: { ids, ...change } });
      if (result.save && typeof markSaved === 'function') markSaved(result.save);
      close();
      toast(what(result.moved.length), 'ok');
      await afterTasksChanged();
    } catch (error) {
      toastError(error);
    }
  }

  /** New date or done, for one late task or several. ``tasks`` are task
   *  objects, or { id, name } from a check-in. */
  async function moveTasks(tasks, anchor) {
    if (!tasks.length) return;
    await knowWorkDays();
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const ticks = new Map(tasks.map((t) => [t.id, true]));
    const chosen = () => tasks.filter((t) => ticks.get(t.id)).map((t) => t.id);
    const label = (t) => t.name + (t.due ? ` (was due ${dayFirst(t.due)})` : '');
    const list = tasks.length > 1
      ? el('div', { class: 'opt-list' }, ...tasks.map((t) => el('label', { class: 'opt-check' },
        el('input', { type: 'checkbox', checked: true, onchange: (e) => ticks.set(t.id, e.target.checked) }),
        el('span', {}, label(t)))))
      : el('p', { class: 'opt-one' }, label(tasks[0]));
    const moveTo = (day) => {
      const ids = chosen();
      if (!ids.length) { toast('Tick at least one task.', 'warn'); return; }
      sendMove(ids, { due: iso(day) }, (n) => `${plural(n, 'task')} now due ${dayFirst(iso(day))}.`);
    };
    const choice = (word, day) => el('button', { class: 'btn opt-choice', type: 'button', onclick: () => moveTo(day) },
      el('b', {}, word), el('small', {}, dayFirst(iso(day))));
    const picked = el('input', { type: 'date', 'aria-label': 'Another date', min: iso(today) });
    pop(anchor, tasks.length > 1 ? `Move ${plural(tasks.length, 'late task')}` : 'New date for this task',
      list,
      el('p', { class: 'opt-label' }, 'Move to'),
      el('div', { class: 'opt-choices' },
        choice('Today', isWorking(today) ? today : nextWorking(today)),
        choice('Next working day', nextWorking(today)),
        choice('Next week', nextWeek(today)),
        choice('In two weeks', nextWeek(today, 2))),
      el('div', { class: 'opt-row' },
        picked,
        el('button', { class: 'btn', type: 'button', onclick: () => {
          if (!picked.value) { toast('Type or pick the date first.', 'warn'); return; }
          moveTo(fromIso(picked.value));
        } }, 'Move to this date')),
      el('div', { class: 'opt-row opt-foot' },
        el('button', { class: 'btn btn-primary', type: 'button', onclick: () => {
          const ids = chosen();
          if (!ids.length) { toast('Tick at least one task.', 'warn'); return; }
          sendMove(ids, { done: true }, (n) => `${plural(n, 'task')} marked done.`);
        } }, tasks.length > 1 ? 'They are done' : 'It is done'),
        el('span', { class: 'muted small' }, 'Only the date changes. Who does it and the hours stay.')));
  }

  /** Every late, open task on the Tasks tab. */
  function moveLate(anchor) {
    const today = iso(new Date());
    const late = ((state.tasks && state.tasks.tasks) || [])
      .filter((t) => !t.done && t.due && t.due < today && !(t.kind === 'Submission' && t.series));
    if (!late.length) { toast('Nothing is late now.', 'ok'); return; }
    moveTasks(late, anchor);
  }

  /** Buttons beside a check-in that is about a task. */
  function pointActions(point) {
    if (!point.task_id || !['overdue', 'due', 'blocked', 'over_hours'].includes(point.kind)) return null;
    const task = { id: point.task_id, name: point.task_name || 'This task' };
    return el('span', { class: 'opt-acts' },
      point.kind === 'overdue' || point.kind === 'due' || point.kind === 'blocked'
        ? el('button', { class: 'btn btn-sm', type: 'button', title: 'Give it a new date, or mark it done',
          onclick: (e) => moveTasks([task], e.currentTarget) }, 'New date') : null,
      point.kind !== 'blocked'
        ? el('button', { class: 'btn btn-sm', type: 'button', title: 'It is finished: take it off the list',
          onclick: () => sendMove([task.id], { done: true }, () => `${task.name}: marked done.`) }, 'Done') : null);
  }

  /* ------------------------------------------------ timesheet days empty */

  /** Days next to each other (only days off between) as one stretch. */
  function stretches(days) {
    const out = [];
    for (const day of days.slice().sort()) {
      const last = out[out.length - 1];
      if (last) {
        const gap = fromIso(last.to);
        let joined = true;
        for (gap.setDate(gap.getDate() + 1); iso(gap) < day; gap.setDate(gap.getDate() + 1)) {
          if (isWorking(gap)) { joined = false; break; }
        }
        if (joined) { last.to = day; last.days.push(day); continue; }
      }
      out.push({ from: day, to: day, days: [day] });
    }
    return out;
  }
  const stretchText = (s) => (s.from === s.to ? dayFirst(s.from)
    : `${dayFirst(s.from)} to ${dayFirst(s.to)} (${s.days.length} days)`);

  function gapsNote(report, names) {
    return el('div', { class: 'msg msg-warn opt-gaps', style: 'margin-top:6px' },
      el('span', {}, 'Timesheets not filled in yet: '),
      ...names.map((name) => {
        const e = report.per_engineer[name] || {};
        return el('button', { class: 'btn btn-sm opt-gap', type: 'button',
          title: 'See which days, send them a note, or say they were away',
          onclick: (ev) => openGaps(name, e, ev.currentTarget) },
        `${name}: ${plural(e.days_not_filled, 'day')}`);
      }),
      el('span', {}, ' Tap a name to see the days. Until they are filled in, those days pull the % down.'));
  }

  async function openGaps(name, e, anchor) {
    await knowWorkDays();
    const days = e.days_not_filled_dates || [];
    const runs = stretches(days);
    const ticks = new Map(runs.map((r, i) => [i, true]));
    const shown = days.length < (e.days_not_filled || 0)
      ? el('p', { class: 'muted small' }, `The last ${days.length} of ${e.days_not_filled} are listed.`) : null;
    const note = `Hi ${name}, your timesheet has nothing on these days: `
      + `${runs.map(stretchText).join(', ')}. Please fill them in, leave too. Thank you.`;
    pop(anchor, `${name}: ${plural(e.days_not_filled || 0, 'day')} with nothing on the timesheet`,
      runs.length ? el('div', { class: 'opt-list' }, ...runs.map((r, i) => el('label', { class: 'opt-check' },
        el('input', { type: 'checkbox', checked: true, onchange: (ev) => ticks.set(i, ev.target.checked) }),
        el('span', {}, stretchText(r))))) : el('p', { class: 'muted' }, 'The days are not listed for this period.'),
      shown,
      el('div', { class: 'opt-row' },
        el('button', { class: 'btn', type: 'button', onclick: async () => {
          try {
            await navigator.clipboard.writeText(note);
            toast(`A note for ${name} is copied. Paste it in Teams or an email.`, 'ok');
          } catch (_) {
            window.prompt('Copy this note:', note);
          }
        } }, `Copy a note for ${name}`),
        el('button', { class: 'btn', type: 'button', title: 'They were on leave or off: count these days as time off',
          onclick: async () => {
            const chosen = runs.filter((r, i) => ticks.get(i));
            if (!chosen.length) { toast('Tick at least one day.', 'warn'); return; }
            try {
              for (const r of chosen) {
                await api('/api/absences', { method: 'POST',
                  body: { person: name, start: r.from, end: r.to, note: 'Away (said from an empty timesheet)' } });
              }
              close();
              toast(`${name}: ${plural(chosen.reduce((n, r) => n + r.days.length, 0), 'day')} now count as time off. `
                + 'Take one back on Planner, Who is off.', 'ok');
              if (typeof refreshAll === 'function') await refreshAll();
            } catch (error) {
              toastError(error);
            }
          } }, 'They were away on the ticked days')),
      el('p', { class: 'muted small' }, 'Away days are not counted as missing and come off the hours they were there to work.'));
  }

  /* ------------------------------------------------ right band per grade */

  function targetsPanel() {
    const host = el('section', { class: 'panel opt-targets' },
      el('h3', {}, 'What is the right "Busy on real work" for each grade?'),
      el('p', { class: 'muted' }, 'Green between the two numbers, amber up to 15 points under, red above or further under. '
        + 'A manager spends part of each day leading the team, so their band can be lower. '
        + 'Leave both empty for the usual 85% to 105%. Saved as you type.'),
      el('p', { class: 'muted' }, 'Loading…'));
    api('/api/people', { quiet: true }).then((roster) => {
      const grades = roster.grades || [];
      const targets = roster.targets || {};
      const count = (key) => (roster.people || []).filter((p) => p.grade === key && p.active !== false).length;
      const save = async (key, low, high) => {
        const lo = low.value.trim();
        const hi = high.value.trim();
        if ((lo === '') !== (hi === '')) return;       // wait for both ends
        try {
          const result = await api('/api/grade-targets', { method: 'PUT',
            body: { [key]: lo === '' ? null : { low: Number(lo), high: Number(hi) } } });
          state.targets = result.targets;
          toast(lo === '' ? 'Back to 85% to 105%.' : `Saved: ${lo}% to ${hi}%.`, 'ok');
        } catch (error) {
          toastError(error);
        }
      };
      host.lastChild.replaceWith(el('div', { class: 'table-wrap' }, el('table', { class: 'table compact' },
        el('thead', {}, el('tr', {}, ['Grade', 'People', 'Right from %', 'to %'].map((h) => el('th', {}, h)))),
        el('tbody', {}, ...grades.map(([key, label]) => {
          const t = targets[key] || {};
          const low = el('input', { type: 'number', step: '1', min: '0', max: '200', inputmode: 'numeric',
            placeholder: '85', value: t.set ? Math.round(t.low * 100) : '', 'aria-label': `${label}: right from %` });
          const high = el('input', { type: 'number', step: '1', min: '0', max: '200', inputmode: 'numeric',
            placeholder: '105', value: t.set ? Math.round(t.high * 100) : '', 'aria-label': `${label}: right up to %` });
          low.addEventListener('change', () => save(key, low, high));
          high.addEventListener('change', () => save(key, low, high));
          return el('tr', {}, el('td', {}, label), el('td', {}, String(count(key))),
            el('td', {}, low), el('td', {}, high));
        })))));
    }).catch(() => { host.lastChild.textContent = 'The grades could not be read.'; });
    return host;
  }

  /* ------------------------------------------------------- possible jobs */

  function monthChoices() {
    const out = [];
    const d = new Date();
    d.setDate(1);
    for (let i = 0; i < 30; i += 1) {
      out.push([`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`,
        d.toLocaleDateString('en-GB', { month: 'short', year: 'numeric' })]);
      d.setMonth(d.getMonth() + 1);
    }
    return out;
  }

  function possibleJobs(needs, reload) {
    const jobs = (needs.possible || []).map((j) => ({ ...j }));
    const months = monthChoices();
    const proposals = (needs.proposals || []).filter((p) =>
      !jobs.some((j) => j.number === p.number || j.name === `${p.number} ${p.name}`));
    let timer = null;
    const save = () => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        try {
          await api('/api/needs/possible', { method: 'PUT', body: { jobs } });
          toast('Possible jobs saved.', 'ok');
          await reload();
        } catch (error) {
          toastError(error);
        }
      }, 500);
    };
    const monthSelect = (job, key) => {
      const s = el('select', { 'aria-label': key === 'start' ? 'First month' : 'Last month' },
        ...months.map(([v, l]) => el('option', { value: v }, l)));
      if (job[key] && !months.some(([v]) => v === job[key])) s.prepend(el('option', { value: job[key] }, job[key]));
      s.value = job[key];
      s.addEventListener('change', () => { job[key] = s.value; save(); });
      return s;
    };
    const numberBox = (job, key, label, step) => {
      const box = el('input', { type: 'number', min: '0', step, value: job[key], inputmode: 'decimal', 'aria-label': label });
      box.addEventListener('change', () => { job[key] = box.value === '' ? '' : Number(box.value); save(); });
      return box;
    };
    const add = (job) => { jobs.push(job); save(); };
    const start = months[1][0];
    const end = months[Math.min(6, months.length - 1)][0];
    const total = jobs.reduce((n, j) => n + (Number(j.mm) || 0) * (Number(j.chance) || 0) / 100, 0);
    return el('details', { class: 'opt-possible', open: jobs.length ? true : null },
      el('summary', {}, jobs.length
        ? `Jobs that may come: ${jobs.length}, worth ${fmt.hours(total)} engineer-months by their chance`
        : 'Jobs that may come: add the ones you are bidding for'),
      el('p', { class: 'muted small' }, 'Each job\u2019s engineer-months are spread over the months it would run and weighted by the chance of winning it: '
        + 'a 6-month job of 12 engineer-months at 50% adds 1 engineer a month. They show as the lighter part on top of each column. Saved as you type.'),
      jobs.length ? el('div', { class: 'table-wrap' }, el('table', { class: 'table compact opt-possible-table' },
        el('thead', {}, el('tr', {}, ['Job', 'Engineer-months', 'From', 'To', 'Chance %', ''].map((h) => el('th', {}, h)))),
        el('tbody', {}, ...jobs.map((job, i) => {
          const name = el('input', { type: 'text', value: job.name, 'aria-label': 'Job name', maxlength: '80' });
          name.addEventListener('change', () => { job.name = name.value; save(); });
          return el('tr', {},
            el('td', { 'data-label': 'Job' }, name),
            el('td', { 'data-label': 'Engineer-months' }, numberBox(job, 'mm', 'Engineer-months', '0.5')),
            el('td', { 'data-label': 'From' }, monthSelect(job, 'start')),
            el('td', { 'data-label': 'To' }, monthSelect(job, 'end')),
            el('td', { 'data-label': 'Chance %' }, numberBox(job, 'chance', 'Chance of winning, %', '5')),
            el('td', {}, el('button', { class: 'btn btn-sm btn-ghost', type: 'button',
              onclick: () => { jobs.splice(i, 1); save(); } }, 'Remove')));
        })))) : null,
      el('div', { class: 'opt-row' },
        el('button', { class: 'btn btn-sm', type: 'button',
          onclick: () => add({ name: 'New possible job', mm: 6, start, end, chance: 50 }) }, 'Add a possible job'),
        proposals.length ? el('button', { class: 'btn btn-sm', type: 'button',
          title: proposals.map((p) => `${p.number} ${p.name}`).join(', '),
          onclick: () => proposals.forEach((p) => add({ name: `${p.number} ${p.name}`.slice(0, 80), number: p.number,
            mm: p.budget_mm && p.budget_mm > 0 ? p.budget_mm : 6, start, end, chance: 50 })) },
        `Add the ${plural(proposals.length, 'proposal')} from Projects`) : null));
  }

  window.options = { pop, close, moveTasks, moveLate, pointActions, gapsNote, targetsPanel, possibleJobs };
}());
