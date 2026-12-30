/* Selecao+ (Workload) — single page front end.
 * The server owns every workbook rule; this file renders state and posts changes.
 */
'use strict';

const state = {
  reference: null,
  status: null,
  overview: null,
  projects: [],
  projectMetrics: [],
  year: null,
  stagedImport: null,
  detail: null,          // the project currently open, with its deliverables
  referenceDraft: null,
  projectSort: { key: null, dir: 1 },   // null = the register's own order
  tasks: null,           // the task list, its settings and the load it makes
  access: null,          // who on the team has a read-only account
  me: null,              // the signed-in account
  units: [],
  resourcing: null,      // teams, people and the balance between them
  resourcingYear: undefined,
  resourcingView: 'balance',
  map: null,             // the same unit as circles and threads
  admin: null,           // the account list, on the Admin tab
  passwords: null,       // null until an administrator asks to see them
};

/* ---------------------------------------------------------------- helpers
 * ($, setChildren, BASE, toastError and the date helpers are in common.js.) */

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'html') node.innerHTML = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

const fmt = {
  mm: (v) => (v === null || v === undefined ? '—' : Number(v).toFixed(2)),
  hours: (v) => (v === null || v === undefined ? '—'
    : Number(v).toLocaleString(undefined, { maximumFractionDigits: 1 })),
  pct: (v) => (v === null || v === undefined ? '—' : `${(Number(v) * 100).toFixed(1)}%`),
  pct0: (v) => (v === null || v === undefined ? '—' : `${Math.round(Number(v) * 100)}%`),
  ratio: (v) => (v === null || v === undefined ? '—' : `${Number(v).toFixed(2)}×`),
  int: (v) => (v === null || v === undefined ? '—' : Number(v).toLocaleString()),
  /** Every date on screen is day-first, DD/MM/YYYY, whatever the phone's locale. */
  date: (v) => dayFirst(v),
  /** "2026-10" as "Oct 2026". */
  month: (v) => monthLabel(v),
};

/** "2026-10" as "Oct 2026"; anything else as it came. */
function monthLabel(v) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(v ?? ''));
  return m ? `${MONTH_NAMES[Number(m[2]) - 1]} ${m[1]}` : (v ?? '');
}

/** Percentages are held as fractions in the workbook and shown as whole numbers. */
const toPercent = (v) => (v === null || v === undefined || v === '' ? ''
  : Math.round(Number(v) * 1000) / 10);
const fromPercent = (v) => (v === null || v === undefined || v === '' ? null
  : Number(v) / 100);

/* ------------------------------------------------------------ tone rules
 *
 * One place decides what counts as bad, so a loss looks the same wherever it
 * appears. Colour is never the only signal: the number itself is always there,
 * and a loss keeps its minus sign.
 */
/** The right band for "Busy on real work": a person's grade's own, if it
 *  was set on Team > Scoring rules, else 85% to 105%. */
function utilBand(who) {
  if (who && typeof state !== 'undefined') {
    const person = (state.people || []).find((p) => p.name === who);
    const band = person && (state.targets || {})[person.grade];
    if (band && band.low !== undefined) return [band.low, band.high];
  }
  return [0.85, 1.05];
}

const tone = {
  /** Money and man-months: below zero is a loss. */
  amount: (v) => (v === null || v === undefined ? ''
    : v < -0.0001 ? 'bad' : v > 0.0001 ? 'ok' : ''),
  /** Earned per man-month spent. Below 1.00 means costing more than it earns. */
  cpi: (v) => (v === null || v === undefined ? ''
    : v >= 1 ? 'ok' : v >= 0.8 ? 'warn' : 'bad'),
  /** Busy on real work — over is as much a problem as under. */
  utilisation: (v, who) => {
    if (v === null || v === undefined) return '';
    const [low, high] = utilBand(who);
    return v > high + 1e-9 ? 'bad' : v >= low - 1e-9 ? 'ok' : v >= low - 0.15 ? 'warn' : 'bad';
  },
  /** Distance from a target of 1.00, either side. */
  target: (v) => {
    if (v === null || v === undefined) return '';
    const off = Math.abs(v - 1);
    return off <= 0.15 ? 'ok' : off <= 0.3 ? 'warn' : 'bad';
  },
  /** How far a project has got. */
  progress: (v) => (v === null || v === undefined ? ''
    : v >= 1 ? 'ok' : ''),
  score: (v) => (v === null || v === undefined ? ''
    : v >= 80 ? 'ok' : v >= 60 ? 'warn' : 'bad'),
};

/** A number with its tone applied — as a class, so print keeps it too. */
function toned(value, kind, format = num) {
  const cls = typeof kind === 'function' ? kind(value) : kind;
  return el('span', { class: cls ? `v-${cls}` : '' }, format(value));
}

/** A figure on a card: what it is, the number (toned), and a line under it. */
function figureCard(label, value, sub, cls) {
  return el('div', { class: 'card' },
    el('div', { class: 'label' }, label),
    el('div', { class: cls ? `value v-${cls}` : 'value' }, value),
    el('div', { class: 'sub' }, sub));
}

/** A progress bar with its percentage beside it. */
function progressCell(value) {
  if (value === null || value === undefined) return '—';
  const pct = Math.max(0, Math.min(100, Math.round(value * 100)));
  return el('span', { class: 'progress-cell' },
    el('span', { class: `progress-track ${tone.progress(value)}` },
      el('span', { style: `width:${pct}%` })),
    el('span', { class: 'progress-value' }, `${pct}%`));
}

function toast(message, kind = '') {
  // The kit's message bar: an icon and a word with the colour, and a close.
  if (window.kit) return window.kit.toast(message, kind);
  const node = el('div', { class: `toast ${kind}` }, message);
  $('#toasts').append(node);
  setTimeout(() => {
    node.style.opacity = '0';
    node.style.transition = 'opacity .3s';
    setTimeout(() => node.remove(), 320);
  }, kind === 'bad' ? 8000 : 3800);
}

async function api(path, { quiet = false, ...options } = {}) {
  // Anything slow brings up the loading ship, so a wait never looks stuck;
  // the background refreshes ask to stay quiet.
  const done = quiet ? () => {} : voyage.trip(
    voyage.labelFor(path, options.method), voyage.keyFor(path, options.method));
  let response;
  let payload = {};
  const reading = !options.method || options.method === 'GET';
  try {
    // A read that never got an answer (the host restarting a worker, a
    // dropped connection) is asked again, twice, before it is reported.
    // Writes are never repeated: one that was lost may still have landed.
    for (let attempt = 0; ; attempt += 1) {
      try {
        response = await fetch(BASE + path, {
          headers: { 'Content-Type': 'application/json' },
          ...options,
          body: options.body ? JSON.stringify(options.body) : undefined,
        });
        break;
      } catch (error) {
        if (!reading || attempt >= 2) {
          const lost = new Error('The server did not answer. Check the connection and try again.');
          lost.errors = [lost.message];
          lost.network = true;
          throw lost;
        }
        await new Promise((resolve) => setTimeout(resolve, 1000 * (attempt + 1)));
      }
    }
    try { payload = await response.json(); } catch { /* empty body */ }
  } finally {
    // Only answered requests teach the ship how long this kind of work takes.
    done(!(response && response.ok));
  }
  if (!response.ok) {
    if (response.status === 401 && !path.startsWith('/api/auth/')) {
      // The session has ended -- somewhere else, or by simply expiring.
      window.location.href = `${BASE}/login.html`;
    }
    const error = new Error(payload.error || `Request failed (${response.status})`);
    error.errors = payload.errors || [error.message];
    error.status = response.status;
    throw error;
  }
  return payload;
}

function markSaved(save) {
  const badge = $('#save-state');
  if (!save) return;
  if (save.saved) {
    badge.textContent = 'saved';
    badge.className = 'pill pill-ok';
  } else if (save.pending) {
    badge.textContent = 'unsaved';
    badge.className = 'pill pill-warn';
  }
}

/* ------------------------------------------------------------- chooser */

function showShell(open) {
  $('#chooser').hidden = open;
  for (const id of ['topbar', 'tabs', 'main']) $(`#${id}`).hidden = !open;
  // The Admin tab is an administrator's; the routes behind it refuse anyone
  // else in any case, so this is about not showing a door that will not open.
  // Inside a larger site, accounts are that site's business: there is no
  // username or password here for this tab to manage.
  $('#tab-admin').hidden = !(state.me || {}).is_admin || Boolean(state.site);
}

/** The way back to the site this is a tab of, and its own sign-out. */
function applySite() {
  const site = state.site;
  for (const link of $$('.site-home')) {
    link.hidden = !site;
    if (site) {
      link.href = site.home;
      link.textContent = `← ${site.label}`;
      link.title = `Back to ${site.label}, and its other applications`;
    }
  }
}

async function renderChooser() {
  const data = await api('/api/units');
  const units = data.units || [];
  state.units = units;

  $('#chooser-user').textContent = state.me
    ? `Signed in as ${state.me.display_name}` : '';

  const parts = [
    el('h3', {}, units.length ? 'Your units' : 'No units yet'),
    units.length
      ? el('div', { class: 'unit-grid' }, units.map((unit) => el('div', {
          class: `unit-card ${unit.exists ? '' : 'missing'}`,
        },
        el('button', {
          class: 'unit-open', type: 'button', disabled: !unit.exists,
          onclick: () => openUnit(unit),
        },
          el('b', {}, unit.name),
          el('span', { class: 'muted' },
            unit.exists ? `${unit.size_mb} MB` : 'its data is missing'),
          el('span', { class: 'muted' },
            unit.opened_at ? `last opened ${fmt.date(unit.opened_at)}`
              : `created ${fmt.date(unit.created_at)}`)),
        el('div', { class: 'unit-tools' },
          el('button', {
            class: 'btn btn-ghost btn-sm', type: 'button', title: 'Rename this unit',
            onclick: () => renameUnit(unit),
          }, '✎'),
          el('button', {
            class: 'btn btn-ghost btn-sm', type: 'button',
            title: 'Download everything in this unit as a spreadsheet',
            onclick: () => downloadUnit(unit),
          }, '⭳'),
          el('button', {
            class: 'btn btn-ghost btn-sm', type: 'button',
            title: 'Delete this unit',
            onclick: () => deleteUnit(unit),
          }, '✕')))))
      : el('p', { class: 'muted' },
          'Start one below from your team\'s timesheet exports. Everything '
          + 'the app shows is worked out from them.'),
  ];
  if (state.site && !units.length) {
    // Somebody who used Workload at its own address has units there already,
    // under a username this sign-in knows nothing about.
    parts.push(el('div', { class: 'msg msg-info' },
      el('b', {}, 'Used Workload before it moved here? '),
      'Your units are still there. ',
      el('button', { class: 'btn btn-sm', type: 'button', onclick: openLinkModal },
        'Bring my units across')));
  }
  if (data.limit && units.length >= data.limit) {
    parts.push(el('div', { class: 'msg msg-warn' },
      `An account holds up to ${data.limit} units.`));
  }
  setChildren($('#unit-list'), ...parts);
}

function chooserError(messages) {
  setChildren($('#chooser-error'), 
    ...messages.map((m) => el('div', { class: 'msg msg-bad' }, m)));
}

async function openUnit(unit) {
  try {
    // One voyage from the click to the unit on screen, not one per request.
    await voyage.during(`Opening ${unit.name || 'the unit'}`, async () => {
      await api(`/api/units/${unit.id}/open`, { method: 'POST' });
      await enterApp();
    }, 'open the unit');
  } catch (error) {
    chooserError(error.errors || [error.message]);
  }
}

async function newUnit() {
  const files = [...$('#unit-timesheets').files];
  if (!files.length) {
    chooserError(['Choose your team\'s timesheet exports first.']);
    return;
  }
  const name = $('#unit-name').value.trim();
  const button = $('#btn-new-unit');
  button.disabled = true;
  chooserError([]);
  setChildren($('#chooser-error'), el('p', { class: 'muted' },
    el('span', { class: 'spin' }),
    ` Reading ${files.length} file(s) and setting the unit up…`));
  try {
    const result = await voyage.during('Uploading your files', async () => {
      const made = await api('/api/units/from-timesheets', {
        method: 'POST',
        body: { name, files: await filesBase64(files) },
      });
      await enterApp();
      return made;
    });
    const made = result.imported || {};
    toast(`${fmt.int(made.rows_written)} rows, ${(made.people || []).length} people `
      + `and ${(made.projects_added || []).length} projects read from the timesheets.`,
      'ok');
    // Nobody is dropped quietly: somebody with hours here who is not on the
    // team still counts, and the data check on Timesheets keeps saying so.
    if ((made.people_outside_workbook || []).length) {
      toast(outsideNote(made.people_outside_workbook), 'bad');
    }
    // Budgets and a drawing list chosen with the exports came in after them.
    for (const step of result.brought_in || []) {
      toast(`${step.kind === 'budgets' ? 'Budgets' : 'Drawing list'}: ${step.said}`,
        step.ok ? 'ok' : 'bad');
    }
  } catch (error) {
    chooserError(error.errors || [error.message]);
  } finally {
    button.disabled = false;
  }
}

/** A line for the people with hours here who are not on the team. */
function outsideNote(names) {
  return `${names.join(', ')} ${names.length === 1 ? 'has' : 'have'} hours here but `
    + `${names.length === 1 ? 'is' : 'are'} not on the team. Their hours count `
    + 'toward the projects and in Team staffing; add them on Team to give them a '
    + 'KPI line and a share of a deliverable.';
}

/** Each chosen file as { filename, content_base64 }, for an upload. */
async function filesBase64(files) {
  return Promise.all(files.map(async (file) => ({
    filename: file.name, content_base64: await readFileBase64(file),
  })));
}

async function renameUnit(unit) {
  const name = window.prompt('Name this unit', unit.name);
  if (!name || name === unit.name) return;
  try {
    await api(`/api/units/${unit.id}`, { method: 'PUT', body: { name } });
    await renderChooser();
  } catch (error) {
    chooserError(error.errors || [error.message]);
  }
}

async function deleteUnit(unit) {
  if (!window.confirm(
    `Delete "${unit.name}"?\n\nIts data is removed from the server. The dated `
    + 'copies kept of it stay with your account for an administrator to put '
    + 'back. Download it first if you want a copy of your own.')) return;
  try {
    await api(`/api/units/${unit.id}`, { method: 'DELETE' });
    await renderChooser();
  } catch (error) {
    chooserError(error.errors || [error.message]);
  }
}

/** Hand the unit back as a spreadsheet, so the account is never a trap. */
async function downloadUnit(unit) {
  try {
    const result = await voyage.during('Preparing the download',
      () => api(`/api/units/${unit.id}/download`));
    downloadBase64(result.content_base64, result.filename);
  } catch (error) {
    chooserError(error.errors || [error.message]);
  }
}

/** Hand base64 content to the browser as a file to save; planner.js and weekly.js use it too. */
function downloadBase64(content, filename,
  type = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') {
  const bytes = Uint8Array.from(atob(content), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const link = el('a', { href: url, download: filename });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

function readFileBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = () => reject(new Error('Could not read the file.'));
    reader.readAsDataURL(file);
  });
}

/* ------------------------------------------------------------- account */

/** Sign out of the site this is a tab of, then go to its front door. */
async function leaveSite(site) {
  try {
    if (site.logout) await fetch(site.logout, { method: 'POST' });
  } finally {
    window.location.href = site.home;
  }
}

async function signOut() {
  if (state.site) {
    // One sign-in for the whole site, so one sign-out too.
    await leaveSite(state.site);
    return;
  }
  try {
    await api('/api/auth/logout', { method: 'POST' });
  } finally {
    window.location.href = `${BASE}/login.html`;
  }
}

/** Tie the account from Workload's own address to the sign-in used here. */
function openLinkModal() {
  openModal('Bring my units across', [
    { name: 'username', label: 'Your old Workload username', full: true,
      hint: 'the one you typed at Workload\u2019s own address, before it became a '
        + 'tab here' },
    { name: 'password', label: 'Its password', type: 'password', full: true,
      hint: 'asked once. After this you only ever sign in to the site.' },
  ], async () => {
    const result = await api('/api/auth/link', { method: 'POST', body: modalValues() });
    closeModal();
    state.me = result.user;
    toast(result.linked
      ? `Done: ${result.units} unit${result.units === 1 ? '' : 's'} brought across.`
      : 'That is already the account you are in.', 'ok');
    await renderChooser();
  });
}

function openAccountModal() {
  const me = state.me || {};
  openModal(`Account · ${me.display_name || me.username}`, [
    { name: 'current_password', label: 'Current password', type: 'password',
      full: true },
    { name: 'new_password', label: 'New password', type: 'password', full: true,
      hint: 'at least 10 characters, and one an administrator of this app may '
        + 'read, so never a password you use anywhere else' },
    { name: 'again', label: 'New password again', type: 'password', full: true },
  ], async () => {
    const body = modalValues();
    if ((body.new_password || '') !== (body.again || '')) {
      // Thrown, not shown and returned: a Save that returns closes the modal,
      // and the message would go with it before anybody could read it.
      throw new Error('Those two passwords are not the same.');
    }
    await api('/api/auth/password', { method: 'POST', body });
    closeModal();
    toast('Password changed. Every other session was signed out.', 'ok');
  });
}


/* -- resourcing ----------------------------------------------------------

   Timesheets say where the hours went; the establishment says where the
   people are. This tab is the two put together: the findings first, because
   they are the answer, and the tables underneath because somebody will want
   to disagree with them and needs the numbers to do it.
*/

const GRADE_ORDER = ['manager', 'senior', 'engineer', 'junior', 'bim', 'drafter'];
const GRADE_HEADS = ['Manager', 'Senior', 'Engineer', 'Junior', 'BIM', 'Draftsman'];

const RESOURCING_VIEWS = [['balance', 'Teams and people'], ['map', 'Map of teams and jobs']];

async function loadResourcing() {
  const year = state.resourcingYear === undefined ? state.year : state.resourcingYear;
  const suffix = year ? `?year=${year}` : '';
  if (state.resourcingView === 'map') {
    state.map = await api(`/api/portfolio-map${suffix}`);
  } else {
    state.resourcing = await api(`/api/resourcing${suffix}`);
  }
  renderResourcing();
}

function renderSubtabs() {
  setChildren($('#resourcing-subtabs'), ...RESOURCING_VIEWS.map(([key, label]) =>
    el('button', {
      class: `subtab ${state.resourcingView === key ? 'is-active' : ''}`,
      type: 'button',
      onclick: () => { state.resourcingView = key; loadResourcing(); },
    }, label)));
}

function utilisationPill(value) {
  if (value === null || value === undefined) {
    return el('span', { class: 'muted' }, '—');
  }
  const tone = value > 1 ? 'pill-bad' : value < 0.75 ? 'pill-info' : 'pill-ok';
  return el('span', { class: `pill ${tone}` }, fmt.pct0(value));
}

function renderResourcing() {
  renderSubtabs();
  const onMap = state.resourcingView === 'map';
  $('#resourcing-body').hidden = onMap;
  $('#map-body').hidden = !onMap;
  if (onMap) { renderMap(); return; }

  const data = state.resourcing;
  if (!data) return;

  fillResourcingYears(data);

  setChildren($('#resourcing-body'),
    renderFindings(data), renderTeams(data), renderTeamTrend(data),
    renderPeople(data), renderProjectSpread(data));
}

/** The year picker shared by the balance and the map. */
function fillResourcingYears(data) {
  setChildren($('#resourcing-year'),
    el('option', { value: '' }, 'All years'),
    ...(data.available_years || []).map((y) => el('option', {
      value: String(y), selected: String(y) === String(data.year) }, String(y))));
}

/* -- the picture -------------------------------------------------------- */

function renderMap() {
  const data = state.map;
  if (!data) return;

  fillResourcingYears(data);

  const colours = portfolioMap.teamColours(data.teams || []);
  const canvas = el('div', { class: 'map-canvas' });

  setChildren($('#map-body'),
    el('div', { class: 'panel' },
      el('p', { class: 'muted' },
        'Every circle is a project and its area is the effort still to spend '
        + 'to finish it, so the big ones are the work ahead and the finished '
        + 'ones shrink away. Its colour is whether the effort going in matches '
        + 'the work left. A person sits between the projects they charge to, '
        + 'and '
        + 'projects that share people pull together, so somebody on two of '
        + 'them ends up in the overlap. Drag anything to rearrange it.'),
      el('div', { class: 'map-legend' },
        el('span', { class: 'map-key map-bad' }, 'crowded'),
        el('span', { class: 'map-key map-ok' }, 'steady'),
        el('span', { class: 'map-key map-warn' }, 'starved'),
        el('span', { class: 'map-key map-done' }, 'finished'),
        el('span', { class: 'map-sep' }, ''),
        ...(data.teams || []).map((team) => el('span', { class: 'map-team' },
          el('span', { class: 'swatch', style: `background:${colours[team.id]}` }),
          `${team.name} (${team.members.length})`))),
      canvas,
      el('p', { class: 'muted' },
        `Effort is the last ${data.thresholds.window} month(s)`
        + (data.recent_months.length ? `, ${data.recent_months.map(monthLabel).join(', ')}.` : '.')
        + ' A project with budget left and nobody charging to it reads as '
        + 'starved, which is the point: it is the one nobody has noticed.')),
    el('div', { class: 'panel', id: 'map-detail' },
      el('p', { class: 'muted' }, 'Click a circle or a person for the detail.')));

  portfolioMap.render(canvas, data, { onPick: (node) => showMapDetail(node, data) });
}

function showMapDetail(node, data) {
  const host = $('#map-detail');
  if (node.kind === 'project') {
    const p = node.data;
    setChildren(host,
      el('h3', {}, `${p.number} · ${p.name}`),
      el('div', { class: 'cards cards-3' },
        ...[['Budget left', `${fmt.mm(p.remaining_mm)} MM`,
             `of ${fmt.mm(p.budget_mm)} · ${p.status}`],
            ['Recent effort', `${fmt.hours(p.recent_hours)} h`,
             `${fmt.pct0(p.effort_share)} of the team's hours`],
            ['Share of work left', fmt.pct0(p.need_share),
             p.load === null ? '—' : `effort is ${Number(p.load).toFixed(2)}× that`],
        ].map(([label, value, sub]) => figureCard(label, value, sub))),
      el('p', { class: `msg msg-${p.state === 'crowded' ? 'bad'
        : p.state === 'starved' ? 'warn' : 'ok'}` },
        portfolioMap.STATE_WORD[p.state] || ''),
      el('div', { class: 'table-wrap' }, el('table', {},
        el('thead', {}, el('tr', {},
          ['Who', 'Grade', 'Team', 'Hours'].map((h) => el('th', {}, h)))),
        el('tbody', {}, p.members.map((m) => {
          const person = (data.people || []).find((x) => x.name === m.name) || {};
          return el('tr', {},
            el('td', {}, el('b', {}, m.name)),
            el('td', {}, person.grade_label || ''),
            el('td', {}, person.team_name || '—'),
            el('td', { class: 'num' }, fmt.hours(m.hours)));
        })))));
    return;
  }
  const person = node.data;
  setChildren(host,
    el('h3', {}, `${person.name} · ${person.grade_label}`),
    el('p', { class: 'muted' },
      person.team_name ? `In ${person.team_name}.` : 'Not in a team.'),
    el('div', { class: 'row-actions' },
      ...person.projects.map((number) => {
        const project = (data.projects || []).find((p) => p.number === number);
        return el('span', {
          class: `pill ${project && project.state === 'crowded' ? 'pill-bad'
            : project && project.state === 'starved' ? 'pill-warn' : 'pill-ok'}`,
        }, number);
      })),
    person.shared
      ? el('p', { class: 'muted' },
          `On ${person.projects.length} projects at once, which is why they sit `
          + 'between those circles.')
      : null);
}

function renderFindings(data) {
  const findings = data.findings || [];
  return el('div', { class: 'panel' },
    el('h3', {}, 'What to do about it'),
    el('p', { class: 'muted' },
      `Judged on the last ${data.thresholds.window} month(s) of booked hours`
      + (data.recent_months.length
        ? `, ${data.recent_months.map(monthLabel).join(', ')}. ` : '. ')
      + 'Booked hours are history, not a forecast: this says what has been '
      + 'happening, and the decision stays yours.'),
    findings.length
      ? el('div', { class: 'findings' }, findings.map((f) => el('div', {
          class: `finding finding-${f.level}`,
        },
        el('b', {}, dayFirstText(f.headline)),
        el('p', { class: 'muted' }, dayFirstText(f.detail)),
        f.kind === 'move' && f.person
          ? el('button', {
              class: 'btn btn-sm', type: 'button',
              onclick: () => moveToTeamNamed(f.person, f.team),
            }, `Move ${f.person} now`)
          : null)))
      : el('p', { class: 'muted' },
          'Nothing to flag: no team is over its capacity, and nobody is '
          + 'carrying much more than the people beside them.'));
}

function renderTeams(data) {
  return el('div', { class: 'panel' },
    el('h3', {}, 'Teams'),
    el('div', { class: 'table-wrap' }, el('table', {},
      el('thead', {}, el('tr', {}, ['Team', 'Lead', 'People', ...GRADE_HEADS, 'Hours', 'Capacity/month', 'Recent', 'Over since', '']
        .map((h) => el('th', {}, h)))),
      el('tbody', {}, (data.teams || []).map((team) => el('tr', {},
        el('td', {}, el('b', {}, team.name)),
        el('td', {}, team.lead || ''),
        el('td', { class: 'num' }, fmt.int(team.headcount)),
        ...GRADE_ORDER.map((g) => el('td', { class: 'num' },
          team.by_grade[g] ? fmt.int(team.by_grade[g]) : '')),
        el('td', { class: 'num' }, fmt.hours(team.hours)),
        el('td', { class: 'num' }, fmt.hours(team.monthly_capacity)),
        el('td', {}, utilisationPill(team.recent_utilisation)),
        el('td', { 'data-sort': team.over_since || '' }, team.over_since
          ? el('span', { class: 'pill pill-warn' }, monthLabel(team.over_since)) : ''),
        el('td', { class: 'row-actions' },
          team.id === '__none__' ? null : el('button', {
            class: 'btn btn-sm btn-ghost', type: 'button', title: 'Rename, or set the lead',
            onclick: () => editTeam(team) }, '✎'),
          team.id === '__none__' ? null : el('button', {
            class: 'btn btn-sm btn-danger', type: 'button',
            title: 'Delete the team; its people stay, without one',
            onclick: () => deleteTeam(team) }, '✕'))))))));
}

/** Month by month, each team against the capacity it actually has.
    "Since when" as a picture, next to the same answer in words above. */
function renderTeamTrend(data) {
  const months = data.months || [];
  const teams = (data.teams || []).filter((t) => t.headcount);
  if (months.length < 2 || !teams.length) return null;
  const series = teams.map((team) => ({
    label: team.name,
    values: months.map((m) => team.by_month[m] || 0),
  }));
  // One line across all of them only makes sense when the teams are the same
  // size; when they are not, the capacity is per team and belongs in the table.
  const sameSize = new Set(teams.map((t) => t.monthly_capacity)).size === 1;
  return el('div', { class: 'panel' },
    charts.groupedBars(months.map(shortMonth), series, {
      title: 'Hours booked by team, month by month',
      note: sameSize
        ? `The line is each team's capacity: ${fmt.hours(teams[0].monthly_capacity)} h a month.`
        : 'Teams are different sizes, so each one\'s capacity is in the table above.',
      unit: 'h',
      target: sameSize ? teams[0].monthly_capacity : null,
    }));
}

function renderPeople(data) {
  const teams = (data.roster || {}).teams || [];
  const grades = ((data.roster || {}).grades || []);
  const members = data.members || [];
  return el('div', { class: 'panel' },
    el('div', { class: 'panel-head' },
      el('h3', {}, 'People'),
      el('div', { class: 'row-actions' },
        el('span', { class: 'muted', id: 'people-chosen' }, 'none chosen'),
        el('select', { id: 'move-target' },
          el('option', { value: '' }, 'Move chosen to…'),
          ...teams.map((t) => el('option', { value: t.id }, t.name)),
          el('option', { value: '__clear__' }, 'No team')),
        el('button', { class: 'btn btn-sm btn-primary', type: 'button',
          onclick: () => moveChosen() }, 'Move'))),
    el('p', { class: 'muted' },
      'Everyone the timesheets know about, whether or not they have been given '
      + 'a team. Change a grade or a team and it saves at once.'),
    el('div', { class: 'table-wrap' }, el('table', {},
      el('thead', {}, el('tr', {},
        el('th', {}, ''), ...['Name', 'Grade', 'Team', 'Hours', 'Months',
          'Projects', 'Capacity/month', 'Recent'].map((h) => el('th', {}, h)))),
      el('tbody', {}, members.map((person) => el('tr', {},
        el('td', {}, el('input', {
          type: 'checkbox', class: 'person-pick', value: person.name,
          onchange: () => countChosen() })),
        el('td', {}, el('b', {}, person.name)),
        el('td', {}, el('select', {
          onchange: (event) => savePerson(person.name, { grade: event.target.value }),
        }, ...grades.map(([key, label]) => el('option', {
          value: key, selected: key === person.grade }, label)))),
        el('td', {}, el('select', {
          onchange: (event) => savePerson(person.name,
            { team_id: event.target.value || null }),
        }, el('option', { value: '', selected: !person.team_id }, '— none —'),
           ...teams.map((t) => el('option', {
             value: t.id, selected: t.id === person.team_id }, t.name)))),
        el('td', { class: 'num' }, fmt.hours(person.hours)),
        el('td', { class: 'num' }, fmt.int(person.months_booked)),
        el('td', { class: 'num' }, fmt.int(person.projects)),
        el('td', { class: 'num' }, fmt.hours(person.monthly_capacity)),
        el('td', {}, utilisationPill(person.recent_utilisation))))))));
}

function renderProjectSpread(data) {
  const projects = (data.projects || []).slice(0, 20);
  if (!projects.length) return null;
  return el('div', { class: 'panel' },
    el('h3', {}, 'Which teams carry which projects'),
    el('p', { class: 'muted' },
      'The twenty projects with the most hours behind them. A project split '
      + 'across teams is where a move costs the least.'),
    el('div', { class: 'table-wrap' }, el('table', {},
      el('thead', {}, el('tr', {},
        ['Project', 'Hours', 'Carried by'].map((h) => el('th', {}, h)))),
      el('tbody', {}, projects.map((project) => el('tr', {},
        el('td', {}, el('code', {}, project.job_number)),
        el('td', { class: 'num' }, fmt.hours(project.hours)),
        el('td', {}, el('span', { class: 'row-actions' },
          ...project.teams.map((t) => el('span', { class: 'pill pill-info' },
            `${t.name} ${t.percent}%`))))))))));
}

function chosenPeople() {
  return $$('.person-pick').filter((box) => box.checked).map((box) => box.value);
}

function countChosen() {
  const n = chosenPeople().length;
  const label = $('#people-chosen');
  if (label) label.textContent = n ? `${n} chosen` : 'none chosen';
}

async function savePerson(name, body) {
  try {
    await api(`/api/people/${encodeURIComponent(name)}`, { method: 'PUT', body });
    await loadResourcing();
  } catch (error) {
    toastError(error);
  }
}

async function moveChosen() {
  const names = chosenPeople();
  const target = $('#move-target').value;
  if (!names.length) { toast('Choose somebody to move first.', 'warn'); return; }
  if (!target) { toast('Choose the team to move them to.', 'warn'); return; }
  await movePeople(names, target === '__clear__' ? null : target);
}

async function moveToTeamNamed(person, teamName) {
  const team = ((state.resourcing.roster || {}).teams || [])
    .find((t) => t.name === teamName);
  if (!team) { toast(`There is no team called ${teamName}.`, 'bad'); return; }
  await movePeople([person], team.id);
}

async function movePeople(names, teamId) {
  try {
    const result = await api('/api/people/move',
      { method: 'POST', body: { names, team_id: teamId } });
    toast(`${result.moved} moved to ${result.team || 'no team'}.`, 'ok');
    await loadResourcing();
  } catch (error) {
    toastError(error);
  }
}

async function addTeam() {
  const name = window.prompt('Name the team');
  if (!name) return;
  try {
    await api('/api/teams', { method: 'POST', body: { name } });
    await loadResourcing();
  } catch (error) {
    toastError(error);
  }
}

async function editTeam(team) {
  const name = window.prompt('Name of the team', team.name);
  if (name === null) return;
  const lead = window.prompt(
    `Who leads ${name}? (they are never the one suggested for a move)`,
    team.lead || '');
  if (lead === null) return;
  try {
    await api(`/api/teams/${team.id}`, { method: 'PUT', body: { name, lead } });
    await loadResourcing();
  } catch (error) {
    toastError(error);
  }
}

async function deleteTeam(team) {
  if (!window.confirm(
    `Delete the team "${team.name}"?\n\nIts ${team.headcount} people stay, `
    + 'they just stop being in a team. No timesheet row is touched.')) return;
  try {
    await api(`/api/teams/${team.id}`, { method: 'DELETE' });
    await loadResourcing();
  } catch (error) {
    toastError(error);
  }
}

/* -- administration ------------------------------------------------------

   The Admin tab. Only an administrator has it: the tab button is hidden for
   everybody else, and the routes behind it refuse anyone else regardless, so
   the hiding is tidiness rather than the lock.
*/

async function loadAdmin() {
  // An open password list is fetched again with the accounts, or a reset or
  // a new account would still show the old password, or none.
  const [admin, passwords] = await Promise.all([
    api('/api/admin/users'),
    state.passwords ? api('/api/admin/passwords') : null,
  ]);
  state.admin = admin;
  if (passwords) state.passwords = passwords.passwords || {};
  renderAdmin();
}

/** Fetch every password, or put them away again. */
async function togglePasswords() {
  if (state.passwords) {
    state.passwords = null;
  } else {
    state.passwords = (await api('/api/admin/passwords')).passwords || {};
  }
  renderAdmin();
}

function passwordCell(user) {
  if (!state.passwords) {
    return el('span', { class: 'muted' }, user.password_stored ? '••••••••' : '—');
  }
  const password = state.passwords[String(user.id)];
  if (!password) {
    return el('span', { class: 'muted',
      title: 'Made before passwords were kept readable, or sealed under a '
        + 'different key. Reset it and the new one shows here.' }, 'not stored');
  }
  return el('span', { class: 'row-actions' },
    el('code', { class: 'password-cell' }, password),
    el('button', {
      class: 'btn btn-sm btn-ghost', type: 'button', title: 'Copy',
      onclick: async (event) => {
        try {
          await navigator.clipboard.writeText(password);
          toast(`Password for ${user.username} copied.`, 'ok');
        } catch (error) {
          // No clipboard (an insecure origin, or the browser said no):
          // select it instead so it can be copied by hand.
          const node = event.target.parentNode.querySelector('code');
          window.getSelection().selectAllChildren(node);
        }
      },
    }, '⧉'));
}

function renderAdmin() {
  const data = state.admin;
  if (!data) return;
  const showing = Boolean(state.passwords);
  $('#btn-show-passwords').textContent = showing ? 'Hide passwords' : 'Show passwords';
  $('#btn-show-passwords').classList.toggle('btn-primary', showing);

  setChildren($('#admin-body'), el('div', {},
    el('p', { class: 'muted' },
      'Accounts can only be made here. There is no public sign-up. A new '
      + 'account starts with no units and sees nothing of anyone else\'s.'),
    el('div', { class: 'table-wrap' }, el('table', { class: 'admin-table' },
      el('thead', {}, el('tr', {},
        ['Username', 'Name', 'Kind', 'Password', 'Units', 'Last seen', 'Role', '']
          .map((h) => el('th', {}, h)))),
      el('tbody', {}, data.users.map((user) => el('tr', {},
        el('td', {}, el('b', {}, user.username)),
        el('td', {}, user.display_name),
        el('td', {}, el('span', {
          class: `pill ${user.role === 'member' ? 'pill-info' : 'pill-ok'}`,
          title: user.role === 'member'
            ? 'Sees one person\'s own figures, read-only'
            : 'Owns units and edits them',
        }, user.role === 'member' ? 'team member' : 'manager')),
        el('td', {}, passwordCell(user)),
        el('td', { class: 'num' }, fmt.int(user.units || 0)),
        el('td', { 'data-sort': user.last_seen ? String(user.last_seen).slice(0, 10) : '' },
          user.last_seen ? fmt.date(user.last_seen) : 'never'),
        el('td', {}, user.is_admin
          ? el('span', { class: 'pill pill-info' }, 'administrator') : ''),
        el('td', { class: 'row-actions' },
          el('button', { class: 'btn btn-sm', type: 'button',
            onclick: () => resetPassword(user) }, 'Reset password'),
          user.role === 'member' ? null
            : el('button', { class: 'btn btn-sm btn-ghost', type: 'button',
              title: user.is_admin ? 'Take away administrator' : 'Make administrator',
              onclick: () => toggleAdmin(user) }, user.is_admin ? '↓' : '↑'),
          user.id === (state.me || {}).id ? null
            : el('button', { class: 'btn btn-sm btn-danger', type: 'button',
              onclick: () => deleteAccount(user) }, '✕'))))))),
    el('p', { class: 'muted note' },
      'Passwords are kept so you can read them back here. They are sealed '
      + 'under a key file that sits beside the database and never inside it, '
      + 'and only an administrator can ask for them. Tell your team that you '
      + 'can see the password on their account, so nobody reuses a personal '
      + 'one.')));
}

async function newAccount() {
  openModal('New account', [
    { name: 'username', label: 'Username', full: true,
      hint: 'letters, digits, dot, dash or underscore' },
    { name: 'display_name', label: 'Name shown in the app', full: true },
    { name: 'role', label: 'Kind of account', type: 'select', full: true,
      hint: 'a manager owns units and edits them; a team member only sees '
        + 'their own figures, and is given them from a manager\'s Team tab',
      options: [{ value: 'manager', label: 'Manager: runs a team' },
        { value: 'member', label: 'Team member: read-only' }] },
    { name: 'password', label: 'Password', type: 'password', full: true,
      hint: 'leave blank and one is generated for you' },
    { name: 'is_admin', label: 'May manage accounts', type: 'checks', full: true,
      options: [{ value: 'yes', label: 'Administrator (managers only)' }] },
  ], async () => {
    const body = modalValues();
    body.is_admin = (body.is_admin || []).length > 0 && body.role !== 'member';
    const result = await api('/api/admin/users', { method: 'POST', body });
    closeModal();
    toast(`Account ${result.user.username} created.`, 'ok');
    await loadAdmin();
  }, { role: 'manager' });
}

async function resetPassword(user) {
  openModal(`Reset the password for ${user.username}`, [
    { name: 'password', label: 'New password', type: 'password', full: true,
      hint: 'leave blank and one is generated for you' },
  ], async () => {
    await api(`/api/admin/users/${user.id}/password`,
      { method: 'POST', body: modalValues() });
    closeModal();
    toast(`Password changed for ${user.username}.`, 'ok');
    await loadAdmin();
  });
}

async function toggleAdmin(user) {
  try {
    await api(`/api/admin/users/${user.id}/admin`,
      { method: 'POST', body: { is_admin: !user.is_admin } });
    await loadAdmin();
  } catch (error) {
    toastError(error);
  }
}

async function deleteAccount(user) {
  if (!window.confirm(
    `Delete the account ${user.username}?\n\nEvery unit it holds goes `
    + 'with it. This cannot be undone.')) return;
  try {
    await api(`/api/admin/users/${user.id}`, { method: 'DELETE' });
    toast(`${user.username} deleted.`, 'ok');
    await loadAdmin();
  } catch (error) {
    toastError(error);
  }
}

async function enterApp() {
  showShell(true);
  state.reference = await api('/api/reference');
  if (state.year === null) state.year = state.reference.plan_year;
  await refreshAll();
  switchView('overview');
  openViewFromAddress();
  // Opening the app offers the paths first (paths.js), unless a link named a view.
  if (window.paths) window.paths.opened();
}

/* A notification on the phone opens the app at the view it is about:
   "#weekly", "#checkins" and so on. */
function openViewFromAddress() {
  const wanted = window.location.hash.replace(/^#/, '');
  if (wanted && $(`.tab[data-view="${CSS.escape(wanted)}"]`)) switchView(wanted);
}
window.addEventListener('hashchange', () => { if (!$('#main').hidden) openViewFromAddress(); });
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('message', (event) => {
    const url = event.data && event.data.open;
    if (!url) return;
    const hash = new URL(url, window.location.href).hash;
    if (hash && hash !== window.location.hash) window.location.hash = hash;
    else openViewFromAddress();
  });
}

/* --------------------------------------------------------------- modal */

let modalSubmit = null;

/** A choice given as a plain string, or as { value, label }. */
function optionParts(option) {
  return typeof option === 'string' ? [option, option] : [option.value, option.label];
}

function openModal(title, fields, onSubmit, values = {}) {
  $('#modal-title').textContent = title;
  const form = $('#modal-form');
  form.innerHTML = '';
  $('#modal-errors').innerHTML = '';

  for (const field of fields) {
    const id = `f-${field.name}`;
    let input;
    if (field.type === 'select') {
      input = el('select', { id, name: field.name });
      for (const option of field.options) {
        const [value, label] = optionParts(option);
        input.append(el('option', { value }, label));
      }
      input.value = values[field.name] ?? field.value ?? '';
    } else if (field.type === 'textarea') {
      input = el('textarea', { id, name: field.name });
      input.value = values[field.name] ?? '';
    } else if (field.type === 'checks') {
      // A task can be shared, so its people are a set rather than a choice.
      const chosen = new Set(values[field.name] ?? field.value ?? []);
      input = el('div', { class: 'check-group', 'data-group': field.name },
        field.options.map((option) => {
          const [value, label] = optionParts(option);
          const box = el('input', { type: 'checkbox', value });
          box.checked = chosen.has(value);
          return el('label', { class: 'check-chip' }, box, el('span', {}, label));
        }));
    } else {
      input = el('input', {
        id, name: field.name, type: field.type || 'text',
        step: field.step, min: field.min, max: field.max,
        placeholder: field.placeholder,
      });
      const raw = values[field.name];
      input.value = raw === null || raw === undefined ? '' : raw;
    }
    form.append(el('label', { class: `field ${field.full ? 'full' : ''}` },
      el('span', {}, field.label,
        field.hint ? el('span', { class: 'hint' }, `, ${field.hint}`) : null),
      input));
  }

  modalSubmit = onSubmit;
  $('#modal-submit').hidden = false;
  $('#modal-cancel').textContent = 'Cancel';
  $('#modal-backdrop').hidden = false;
  const first = form.querySelector('input, select, textarea');
  if (first) first.focus();
}

/** The modal, used for a screen rather than a form: no Save button. */
function openPanel(title, content) {
  $('#modal-title').textContent = title;
  const form = $('#modal-form');
  setChildren(form, content);
  $('#modal-errors').innerHTML = '';
  modalSubmit = null;
  $('#modal-submit').hidden = true;
  $('#modal-cancel').textContent = 'Close';
  $('#modal-backdrop').hidden = false;
}

function openAccountPanel() {
  const me = state.me || {};
  openPanel('Account', el('div', { class: 'account-panel' },
    el('p', {}, el('b', {}, me.display_name || me.username),
      me.is_admin ? el('span', { class: 'pill pill-info', style: 'margin-left:8px' },
        'administrator') : null),
    el('p', { class: 'muted' },
      `Signed in as ${state.site ? (me.site_login || me.display_name) : me.username}. `
      + 'Your units are yours alone; nobody else can open '
      + 'them. A team member sees their own figures only once you give them '
      + 'access from the Team tab.'),
    state.site ? el('p', { class: 'muted' },
      `Your password is the one you use for ${state.site.label}; change it there.`)
      : null,
    el('div', { class: 'row-actions' },
      state.site
        ? el('button', { class: 'btn', type: 'button', onclick: openLinkModal },
          'Bring units from my old Workload account')
        : el('button', { class: 'btn', type: 'button', onclick: openAccountModal },
          'Change password'),
      me.is_admin && !state.site
        ? el('button', { class: 'btn', type: 'button',
          onclick: () => { closeModal(); switchView('admin'); } }, 'Accounts')
        : null,
      el('button', { class: 'btn btn-danger', type: 'button', onclick: signOut },
        'Sign out'))));
}

function closeModal() {
  $('#modal-backdrop').hidden = true;
  modalSubmit = null;
}

function modalValues() {
  const out = {};
  for (const node of $$('#modal-form [name]')) {
    out[node.name] = node.value.trim() === '' ? null : node.value.trim();
  }
  for (const group of $$('#modal-form [data-group]')) {
    out[group.dataset.group] = $$('input:checked', group).map((box) => box.value);
  }
  return out;
}

function showModalErrors(errors) {
  setChildren($('#modal-errors'), 
    el('ul', {}, errors.map((e) => el('li', {}, e))));
}

/* ------------------------------------------------------------ overview */

function renderOverview() {
  const data = state.overview;
  const report = state.report;
  if (!data || !report) return;

  const yearSelect = $('#overview-year');
  if (yearSelect.options.length === 0) {
    yearSelect.append(el('option', { value: 'all' }, 'All years'));
    for (const year of (report.periods.years || []).slice().reverse()) {
      yearSelect.append(el('option', { value: year }, year));
    }
    yearSelect.value = state.year === null ? 'all' : String(state.year);
  }

  const t = report.team;
  const inHand = report.by_status
    .filter((s) => s.in_scope)
    .reduce((sum, s) => sum + (s.budget_mm || 0), 0);
  const label = report.period.label;

  // Everything here is for the period chosen above, not life-to-date.
  const cards = [
    ['Budget in hand', num(inHand), '', `active and not started, ${label.toLowerCase()}`],
    ['Planned MM', num(t.planned_mm), '', 'what we said we would burn'],
    ['Actual MM booked', num(t.actual_mm), '',
      `${fmt.hours(t.actual_mm * report.hours_per_man_month)} hours`],
    ['Earned MM', num(t.earned_mm), '', 'value delivered'],
    ['Profit / (loss)', num(t.profit_mm), tone.amount(t.profit_mm), 'earned − actual'],
    ['Busy on real work', fmt.pct(t.utilisation), tone.utilisation(t.utilisation),
      `projects and proposals ${countedTo(report).short}; 85 to 105% is right`
      + notFilled(t, '; ')],
    ['Efficiency (CPI)', fmt.ratio(t.cpi), tone.cpi(t.cpi),
      t.cpi >= 1 ? 'earning above cost; 1.00 or more is good' : 'earning below cost; 1.00 or more is good'],
    ['Active projects', fmt.int(t.projects_active), '',
      `${t.projects_not_started} not started · ${t.projects_live} live in the period`],
  ];
  setChildren($('#overview-cards'), ...cards.map(([label_, value, cls, sub]) =>
    figureCard(label_, value, sub, cls)));

  renderFormation(report);
  renderHeroes(report);
  renderOverviewTrend(data, report);

  setChildren($('#engineer-cards'), 
    ...report.engineers.map((name) => engineerBlock(name, report, data)));

  renderDataCheck(data.data_check);
  renderIssues(data.issues || []);
  renderDefinitions(report.definitions || []);
}

/** The month's and the year's top performer, by the same weighted scorecard. */
function renderHeroes(report) {
  const heroes = report.heroes || {};
  const month = heroes.month;
  const year = heroes.year;
  const strip = $('#hero-strip');
  const champion = report.champion;
  if (!month && !year && !champion) { setChildren(strip); return; }

  const wins = heroes.wins || {};
  strip.className = 'hero-strip';
  setChildren(strip, 
    month
      ? el('div', { class: 'hero' },
          el('span', { class: 'medal', html: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="9" r="6"/><path d="M8.2 13.6 7 22l5-3 5 3-1.2-8.4"/></svg>' }),
          el('div', { class: 'who' },
            el('div', { class: 'label' }, `Top of ${month.label}`),
            el('div', { class: 'name' }, month.hero || '—'),
            el('div', { class: 'why' },
              `scored ${num(month.hero_score, 1)} of 100 · strongest on `
              + `${(month.hero_strongest || '').toLowerCase()}`)))
      : el('div', { class: 'hero' },
          el('span', { class: 'medal', html: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="9" r="6"/><path d="M8.2 13.6 7 22l5-3 5 3-1.2-8.4"/></svg>' }),
          el('div', { class: 'who' },
            el('div', { class: 'label' }, 'Top of the month'),
            el('div', { class: 'hero-empty' },
              'No completed month with booked time in this period yet.'))),
    year
      ? el('div', { class: 'hero hero-year' },
          el('span', { class: 'medal', html: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0z"/><path d="M17 5h3v2a3 3 0 0 1-3 3M7 5H4v2a3 3 0 0 0 3 3"/></svg>' }),
          el('div', { class: 'who' },
            el('div', { class: 'label' }, `Top of ${periodName(report.period)}`),
            el('div', { class: 'name' }, year.engineer || '—'),
            el('div', { class: 'why' },
              `scored ${num(year.score, 1)} of 100 · `
              + `won ${year.months_won} of ${heroes.months_scored} month(s) scored`)))
      : null,
    champion
      ? el('div', { class: 'hero hero-project' },
          el('span', { class: 'medal', html: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3h10l-3 7h-4z"/><circle cx="12" cy="15.5" r="5"/><path d="m12 13 .9 1.8 2 .3-1.4 1.4.3 2-1.8-.9-1.8.9.3-2-1.4-1.4 2-.3z"/></svg>' }),
          el('div', { class: 'who' },
            el('div', { class: 'label' }, `Project of ${periodName(report.period)}`),
            el('div', { class: 'name' }, champion.number),
            el('div', { class: 'why', title: champion.name },
              `${trim(champion.name, 64)}, finalized, CPI `
              + `${fmt.ratio(champion.cpi)} on ${num(champion.actual_mm)} MM `
              + `spent, best of ${champion.finalists} finished`)))
      : null,
    Object.keys(wins).length
      ? el('div', { class: 'hero', style: '--edge: var(--series-3)' },
          el('span', { class: 'medal', html: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4M8 14h2M12 14h2M16 14h.5M8 17h2M12 17h2"/></svg>' }),
          el('div', { class: 'who' },
            el('div', { class: 'label' }, 'Months on top'),
            el('div', { class: 'why', style: 'margin-top:4px' },
              Object.entries(wins)
                .sort((a, b) => b[1] - a[1])
                .map(([name, count]) => `${name} ${count}`).join(' · '))))
      : null);
}

/** "Ahmed" as "A", "Nour El-Din" as "NE". */
function initials(name) {
  const words = String(name || '').split(/[\s-]+/).filter(Boolean);
  return words.slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';
}

/** How far the period's utilisation counts, in words: "so far", or the day
 *  the timesheets stop when that is before today (and the report is live). */
function countedTo(report) {
  const upto = report.counted_to;
  if (!upto || upto >= report.as_at) return { short: 'so far', stale: false };
  return { short: `up to ${dateText(upto, { day: 'numeric', month: 'short' })}`, stale: true, day: upto };
}

/** The working days a timesheet still has empty, in words, or ''. */
function notFilled(e, lead = '') {
  const days = (e && e.days_not_filled) || 0;
  return days ? `${lead}${days} day${days === 1 ? '' : 's'} not filled in yet` : '';
}

/** Who has empty days on their timesheet, as a warning line, or null.
 *  Kept apart from the % so missing days never pass for an idle week. */
function unfilledNote(report) {
  const names = (report.engineers || []).filter((n) =>
    ((report.per_engineer || {})[n] || {}).days_not_filled);
  if (!names.length) return null;
  if (window.options) return window.options.gapsNote(report, names);
  const list = names.map((n) => `${n} ${notFilled(report.per_engineer[n]).replace(' not filled in yet', '')}`);
  return el('p', { class: 'msg msg-warn', style: 'margin-top:6px' },
    `Timesheets not filled in yet: ${list.join(', ')}. `
    + 'Ask them to fill these days in; until they do, those days pull their % down.');
}

/** One person's hours in the period, by what they went on. */
function hoursSplit(h) {
  if (!h) return '';
  return [['projects', 'projects'], ['proposals', 'proposals'],
    ['general', 'general and department'], ['time_off', 'leave and holidays']]
    .filter(([key]) => h[key]).map(([key, label]) => `${fmt.hours(h[key])} h ${label}`)
    .join(' · ') + (h.overtime ? ` (${fmt.hours(h.overtime)} h of it overtime)` : '');
}

/** The team in formation: one row per grade, the most senior at the back,
 *  each person ringed by how busy they were on real work so far.
 *  Choosing someone opens their own report. */
function renderFormation(report) {
  const host = $('#formation');
  const names = report.engineers || [];
  if (!names.length) { setChildren(host); host.hidden = true; return; }
  host.hidden = false;
  const people = new Map((state.people || []).map((p) => [p.name, p]));
  const gradeOf = (name) => (people.get(name) || {}).grade || '';
  const grades = GRADE_ORDER.filter((g) => names.some((n) => gradeOf(n) === g));
  const ungraded = names.filter((n) => !GRADE_ORDER.includes(gradeOf(n)));
  const labelOf = (g) => {
    const someone = names.find((n) => gradeOf(n) === g);
    return (people.get(someone) || {}).grade_label || g;
  };
  const teamOf = (name) => (people.get(name) || {}).team_name || '';
  const upto = countedTo(report);
  const byTeam = (a, b) => teamOf(a).localeCompare(teamOf(b)) || a.localeCompare(b);

  const node = (name) => {
    const e = report.per_engineer[name] || {};
    const p = people.get(name) || {};
    const util = e.utilisation;
    const toneName = tone.utilisation(util, name);
    const esc = charts.escape;
    return {
      id: name, name, initials: initials(name), color: engineerColor(name),
      value: util, tone: toneName, group: p.team_id || null,
      caption: util === null || util === undefined ? '—' : `${Math.round(util * 100)}%`,
      tip: `<b>${esc(name)}</b><br>${esc([p.grade_label, p.team_name].filter(Boolean).join(' · ') || 'No grade or team yet')}`
        + `<br>${fmt.pct(util)} busy on real work ${esc(upto.short)}`
        + (e.days_not_filled ? `<br>${esc(notFilled(e))}` : '')
        + (e.hours ? `<br>${esc(hoursSplit(e.hours))}` : '')
        + `<br>${num(e.actual_mm)} MM on projects · ${num(e.earned_mm)} MM earned · CPI ${fmt.ratio(e.cpi)}`,
    };
  };
  const rows = grades.map((g) => ({
    label: labelOf(g),
    nodes: names.filter((n) => gradeOf(n) === g).sort(byTeam).map(node),
  }));
  if (ungraded.length) {
    rows.push({ label: grades.length ? 'No grade' : '', nodes: ungraded.sort(byTeam).map(node) });
  }
  const teams = [];
  for (const p of state.people || []) {
    if (p.team_id && names.includes(p.name) && !teams.some((t) => t.id === p.team_id)) {
      teams.push({ id: p.team_id, label: p.team_name });
    }
  }

  setChildren(host,
    el('div', { class: 'panel-head' },
      el('div', {},
        el('h3', {}, 'Each person, by grade and team', meaningButton('utilisation')),
        el('p', { class: 'muted' },
          `The % is how busy each person was on real work in ${periodName(report.period)}, ${upto.short}: `
          + 'hours on projects and proposals against the hours they were there to work (leave and holidays taken out). '
          + 'Hours on general and department codes are the gap. Over 100% is overtime. '
          + 'Most senior at the back, teammates joined. Choose someone to open their profile.'),
        unfilledNote(report),
        upto.stale ? el('p', { class: 'msg msg-warn', style: 'margin-top:6px' },
          `The timesheets stop on ${dateText(upto.day, { day: 'numeric', month: 'short', year: 'numeric' })}, `
          + 'so the days since are not counted yet. Bring in the latest timesheets to bring it up to date.') : null),
      el('span', { class: 'legend formation-key' },
        ...[['ok', 'on plan 85 to 105%'], ['warn', 'light 70 to 85%'], ['bad', 'over 105% or under 70%']].map(
          ([key, label]) => el('span', { class: 'legend-item' },
            el('span', { class: `swatch ring-swatch ring-${key}` }), label)))),
    charts.formation(rows, {
      groups: teams,
      onPick: (picked) => {
        if (window.showcase) { window.showcase.profile(picked.id); return; }
        state.reportView = 'member';
        state.reportMember = picked.id;
        switchView('reports');
        renderReports();
      },
    }));
}

/** "2026-03" as "Mar ’26", short enough to sit under a column. The apostrophe
 *  keeps it from reading as the 26th of March. */
function shortMonth(month) {
  const [year, m] = String(month).split('-');
  return m ? `${MONTH_NAMES[Number(m) - 1]} ’${year.slice(2)}` : String(month);
}

/** One engineer's booked months, from the overview, oldest first. */
function monthsOf(overview, name) {
  const e = (overview && overview.engineers || {})[name] || {};
  return (e.months || []).slice().sort((a, b) => (a.month < b.month ? -1 : 1));
}

/** Every month anyone booked, oldest first, at most the last `limit`. */
function teamMonths(overview, limit = 12) {
  const all = new Set();
  for (const name of Object.keys((overview && overview.engineers) || {})) {
    for (const m of monthsOf(overview, name)) all.add(m.month);
  }
  return Array.from(all).sort().slice(-limit);
}

/** The team's hours month by month, a column per month split by person,
 *  against the capacity the team had that month. */
function renderOverviewTrend(overview, report) {
  const host = $('#overview-trend');
  const months = teamMonths(overview);
  if (!months.length) { setChildren(host); host.hidden = true; return; }
  host.hidden = false;
  const capacity = months.map((month) => report.engineers.reduce((sum, name) => {
    const row = monthsOf(overview, name).find((m) => m.month === month);
    return sum + (row ? row.capacity || 0 : 0);
  }, 0));
  setChildren(host, charts.stackedColumns(
    months.map(shortMonth),
    report.engineers.map((name) => ({
      label: name,
      color: engineerColor(name),
      values: months.map((month) => {
        const row = monthsOf(overview, name).find((m) => m.month === month);
        return row ? row.total : 0;
      }),
    })),
    {
      title: 'The team, month by month',
      note: 'hours booked by each person; the dashed line is what the team had available',
      unit: 'h', height: 230, target: capacity, wide: true,
    }));
}

/** A period's name, short enough for a card's heading. */
function periodName(period) {
  return period.kind === 'all' ? 'all time' : period.label.toLowerCase();
}

/** Cut a long project name to something a card can hold. */
function trim(text, limit) {
  const value = text || '';
  return value.length > limit ? `${value.slice(0, limit - 1)}…` : value;
}

/** The measures in plain words: the app's own meanings first, then any the
 *  unit wrote itself that they do not already cover. */
function renderDefinitions(definitions) {
  const own = ['utilisation', 'capacity', 'planned_mm', 'actual_mm', 'earned_mm',
    'profit', 'cpi', 'plan_adherence', 'hours_kind', 'not_filled'].map((key) => MEANINGS[key]);
  const extra = definitions.filter((d) =>
    !meaningFor(String(d.field || '').replace(/\s*(—\s*)?in period$/i, '')));
  setChildren($('#definitions-body'),
    el('div', { class: 'defs' },
      own.map((m) => el('div', { class: 'def' },
        el('b', {}, m.title),
        el('p', {}, m.what),
        el('p', { class: 'how' }, m.how),
        m.good ? el('p', { class: 'how' }, `Good: ${m.good}`) : null)),
      extra.map((d) => el('div', { class: 'def' },
        el('b', {}, d.field),
        el('p', {}, d.means),
        d.how ? el('p', { class: 'how' }, d.how) : null))));
}

/** One engineer's standing in the period, in the workbook's own measures.
 *
 *  Raw hours say very little on their own; man-months against capacity, and
 *  value earned against effort spent, are what the workbook is built on.
 */
function engineerBlock(name, report, overview) {
  const e = report.per_engineer[name];
  const hours = overview.engineers[name] || {};
  const util = e.utilisation;
  const utilTone = tone.utilisation(util, name);
  const pill = util === null ? 'pill-info' : `pill-${utilTone || 'info'}`;
  const [bandLow, bandHigh] = utilBand(name);
  const won = (report.heroes && report.heroes.wins && report.heroes.wins[name]) || 0;

  const measure = (label, value, hint, cls = '') => el('div', { class: 'measure' },
    el('span', { class: 'measure-label', title: hint }, label),
    el('span', { class: `measure-value ${cls ? `v-${cls}` : ''}` }, value));

  const months = monthsOf(overview, name).slice(-12);
  const trend = months.length > 1
    ? el('div', { class: 'eng-trend' },
        charts.sparkline(months.map((m) => m.total), {
          labels: months.map((m) => shortMonth(m.month)),
          target: hours.available_hours_per_month || null,
          color: engineerColor(name),
        }),
        el('div', { class: 'eng-trend-labels' },
          el('span', {}, shortMonth(months[0].month)),
          el('span', {}, `hours a month · ${shortMonth(months[months.length - 1].month)}`)))
    : null;

  return el('div', { class: 'eng' },
    el('div', { class: 'eng-head' },
      el('span', { class: 'eng-name' },
        el('span', { class: 'swatch', style: `background:${engineerColor(name)}` }),
        name,
        won ? el('span', { class: 'pill pill-info', title: 'months won in this period' },
          `top in ${won} month${won === 1 ? '' : 's'}`) : null),
      el('span', { class: `pill ${pill}`, title: `hours on projects and proposals against the hours they were there to work; ${Math.round(bandLow * 100)} to ${Math.round(bandHigh * 100)}% is right` },
        `${fmt.pct(util)} busy on real work`)),

    el('div', { class: 'meter' },
      el('span', {
        style: `width:${Math.min(100, Math.round((util || 0) * 100))}%;`
          + `background:${util > bandHigh + 1e-9 ? 'var(--bad)' : 'var(--ok)'}`,
      })),

    el('div', { class: 'measures' },
      measure('Actual MM', num(e.actual_mm), 'Effort really spent in this period'),
      measure('Capacity MM', num(e.capacity_to_date_mm),
        'A full timesheet for the working days so far, in man-months'),
      measure('Earned MM', num(e.earned_mm), 'Value delivered, budget × progress'),
      measure('CPI', fmt.ratio(e.cpi), 'Earned ÷ actual. Above 1.00 is good',
        tone.cpi(e.cpi)),
      measure('Plan adherence', fmt.pct(e.plan_adherence),
        'Actual against what was planned to date', tone.target(e.plan_adherence)),
      measure('Projects', fmt.int(e.projects_worked), 'Projects booked to in this period')),

    trend,

    el('div', { class: 'muted', style: 'margin-top:6px' },
      `${fmt.hours(hours.total_hours)} h booked in total`
      + (hours.absence_hours ? ` · ${fmt.hours(hours.absence_hours)} h absence` : '')
      + (hours.overtime_hours ? ` · ${fmt.hours(hours.overtime_hours)} h overtime` : '')
      + notFilled(e, ' · ')));
}

function renderDataCheck(check) {
  const kind = check.all_time_rows === 0 ? 'msg-warn'
    : check.rows_not_matching_pattern ? 'msg-bad'
      : (check.people_outside_workbook || []).length ? 'msg-warn' : 'msg-ok';
  const unknown = check.unknown_job_numbers || [];
  // The counts follow the year chosen above; the sheets themselves hold every
  // year at once, so the whole-file totals stay beside them.
  const year = check.year;
  const scope = year ? `in ${year}` : 'all time';
  setChildren($('#data-check'), 
    el('div', { class: `msg ${kind}` }, check.verdict),
    el('dl', { class: 'kv' },
      el('dt', {}, `Rows ${scope}`),
      el('dd', {}, fmt.int(check.rows)
        + (year ? ` · of ${fmt.int(check.all_time_rows)} ${check.source === 'database'
          ? 'in this unit' : 'on the sheets'}` : '')),
      el('dt', {}, `Hours ${scope}`),
      el('dd', {}, fmt.hours(check.hours)
        + (year ? ` · of ${fmt.hours(check.all_time_hours)} all time` : '')),
      el('dt', {}, 'First date'), el('dd', {}, fmt.date(check.first_date)),
      el('dt', {}, 'Last date'), el('dd', {}, fmt.date(check.last_date)),
      ...Object.entries(check.per_engineer).flatMap(([name, e]) => [
        el('dt', {}, name),
        el('dd', {}, `${fmt.int(e.rows)} rows · ${fmt.hours(e.hours)} h ${scope}`
          + ` · to ${fmt.date(e.last_date)}`),
      ])),
    unknown.length
      ? el('div', { class: 'msg msg-warn', style: 'margin-top:12px' },
          el('strong', {},
            `${unknown.length} job number(s) charged ${scope} but not in the register: `),
          unknown.slice(0, 8).map((u) => `${u.code} (${u.rows})`).join(', ')
            + (unknown.length > 8 ? `, and ${unknown.length - 8} more` : ''))
      : null);
}

/** A register issue's level as a message tone. */
function issueTone(level) {
  return level === 'error' ? 'bad' : level === 'warning' ? 'warn' : 'info';
}

function renderIssues(issues) {
  if (issues.length === 0) {
    setChildren($('#issues'), el('div', { class: 'msg msg-ok' },
      'Every project accounts for 100% of its scope, every deliverable splits '
      + '100% between the team, and every deliverable has a TS Phase.'));
    return;
  }
  setChildren($('#issues'), ...issues.map((issue) => {
    const level = issueTone(issue.level);
    // Anything that names a project gets a way straight to it.
    const project = issue.project
      || state.projects.find((p) => issue.message.includes(p.number))?.number;
    return el('div', { class: `msg msg-${level} msg-action` },
      el('span', {}, el('strong', {}, `${issue.where}: `), dayFirstText(issue.message)),
      project
        ? el('button', { class: 'btn btn-sm', type: 'button',
            onclick: () => openProject(project) }, 'Fix')
        : null);
  }));
}

/* ----------------------------------------------------------- timesheets */

function renderTimesheets() {
  const check = state.overview ? state.overview.data_check : null;
  if (!check) return;

  renderTimesheetMix(state.overview);

  const people = Object.keys(check.per_engineer).length;
  const cards = $('#ts-cards');
  cards.className = 'cards cards-balanced';
  cards.style.setProperty('--cols', people <= 5 ? people : people % 3 === 0 ? 3 : 4);
  setChildren(cards, ...Object.entries(check.per_engineer).map(([name, e]) => {
    const months = monthsOf(state.overview, name).slice(-12);
    const capacity = ((state.overview.engineers || {})[name] || {}).available_hours_per_month;
    return el('div', { class: 'card' },
      el('div', { class: 'card-head' },
        el('span', { class: 'label eng-name' },
          el('span', { class: 'swatch', style: `background:${engineerColor(name)}` }),
          name)),
      el('div', { class: 'value' }, fmt.int(e.all_time_rows),
        el('span', { class: 'value-unit' }, ' rows')),
      el('div', { class: 'sub' },
        `${fmt.hours(e.all_time_hours)} h · `
        + `${fmt.date(e.first_date)} → ${fmt.date(e.last_date)}`),
      months.length > 1
        ? el('div', { class: 'card-spark' }, charts.sparkline(months.map((m) => m.total), {
            labels: months.map((m) => shortMonth(m.month)),
            target: capacity || null, color: engineerColor(name), height: 40,
          }))
        : null,
      e.rows_not_matching_pattern
        ? el('div', { class: 'msg msg-bad', style: 'margin-top:8px' },
            `${e.rows_not_matching_pattern} row(s) belong to someone else`)
        : null);
  }));
  renderNightly();
}

/* ----------------------------------------------------- nightly import */

/** When the PC last sent an export, and whether it went in. */
async function renderNightly() {
  const box = $('#ts-nightly-state');
  if (!box) return;
  let status = null;
  try {
    status = await api('/api/import-key');
  } catch {
    setChildren(box);
    return;
  }
  const info = status.key;
  const source = status.source || {};
  if (document.activeElement !== $('#nightly-folder')) {
    $('#nightly-folder').value = source.shared_folder || '';
  }
  $('#nightly-capture').placeholder = source.set
    ? `Saved (${source.host}). Paste a new one only if BISpark changes.`
    : 'Paste it here';
  $('#btn-nightly-kit').disabled = !source.set;
  $('#btn-nightly-team').disabled = !source.set || !source.shared_folder;
  $('#btn-nightly-stop').hidden = !info;
  // Each step shows a tick once it is done, so the next one is plain to see.
  const done = [source.set, source.shared_folder, info, info && info.last_result];
  done.forEach((ok, i) => {
    const step = $(`#nightly-step-${i + 1}`);
    if (step) step.classList.toggle('is-done', Boolean(ok));
  });
  if (!info) {
    setChildren(box, el('div', { class: 'msg' }, source.set
      ? 'Ready. Download the kit for your PC and run setup.bat on it.'
      : 'Not set up yet.'));
    return;
  }
  const last = info.last_result;
  if (!last) {
    setChildren(box, el('div', { class: 'msg msg-warn' },
      `Kit made ${fmt.date(info.created_at)}. Nothing has arrived from your PC yet.`));
    return;
  }
  const when = new Date(info.last_used);
  const stale = Date.now() - when.getTime() > 36 * 3600 * 1000;
  const at = `${fmt.date(todayLocal(when))} ${when.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
  if (!last.ok) {
    setChildren(box, el('div', { class: 'msg msg-bad' },
      `The last import did not go in (${at}): ${last.error}`,
      ...(last.errors || []).map((e) => el('div', { class: 'small' }, e))));
    return;
  }
  setChildren(box, el('div', { class: stale ? 'msg msg-warn' : 'msg msg-ok' },
    `${stale ? 'Nothing new since' : 'Last import'} ${at}: ${fmt.int(last.rows)} rows from `
    + `${(last.people || []).length} people, up to ${fmt.date(last.last_date)}.`
    + (stale ? ' Check that your PC has been on and connected to Dar.' : ''),
    (last.late || []).length
      ? el('div', { class: 'small' }, `No fresh export from ${last.late.join(', ')}: their PC has not been on the Dar network.`)
      : null));
}

async function saveNightlySource() {
  try {
    await api('/api/import-key/source', {
      method: 'PUT',
      body: { capture: $('#nightly-capture').value, shared_folder: $('#nightly-folder').value },
    });
    $('#nightly-capture').value = '';
  } catch (error) {
    alert((error.errors || [error.message]).join('\n'));
  }
  renderNightly();
}

function saveZip(result) {
  downloadBase64(result.kit_base64, result.filename, 'application/zip');
}

async function downloadNightlyKit() {
  if ($('#btn-nightly-stop').hidden === false
      && !confirm('A new kit for your PC stops the old one working. Carry on?')) return;
  try {
    saveZip(await api('/api/import-key', {
      method: 'POST', body: { app_url: window.location.origin + BASE },
    }));
  } catch (error) {
    alert((error.errors || [error.message]).join('\n'));
  }
  renderNightly();
}

async function downloadTeamKit() {
  try {
    saveZip(await api('/api/import-key/team-kit', { method: 'POST' }));
  } catch (error) {
    alert((error.errors || [error.message]).join('\n'));
  }
}

async function stopNightly() {
  if (!confirm('Stop nightly imports? Your PC kit stops working until you download a new one.')) return;
  try {
    await api('/api/import-key', { method: 'DELETE' });
  } catch (error) {
    alert((error.errors || [error.message]).join('\n'));
  }
  renderNightly();
}

/** What the imported hours were spent on, month by month, the whole team
 *  together: project work, proposals, leave and the rest. */
function renderTimesheetMix(overview) {
  const host = $('#ts-mix');
  if (!host) return;
  const months = teamMonths(overview);
  const names = Object.keys((overview && overview.engineers) || {});
  if (!months.length) { setChildren(host); host.hidden = true; return; }
  host.hidden = false;
  const sum = (month, key) => names.reduce((total, name) => {
    const row = monthsOf(overview, name).find((m) => m.month === month);
    return total + (row ? row[key] || 0 : 0);
  }, 0);
  const kinds = [
    ['projects', 'Project work', 'var(--series-1)'],
    ['proposals', 'Proposals', 'var(--series-4)'],
    ['other', 'General and department', 'var(--series-5)'],
    ['absence', 'Leave and absence', 'var(--series-3)'],
  ];
  setChildren(host, charts.stackedColumns(
    months.map(shortMonth),
    kinds.map(([key, label, color]) => ({
      label, color, values: months.map((month) => sum(month, key)) }))
      .filter((series) => series.values.some((v) => v)),
    {
      title: 'Where the hours went',
      note: 'everyone together, month by month; the dashed line is the team’s capacity',
      unit: 'h', height: 220, target: months.map((month) => sum(month, 'capacity')),
      wide: true,
    }));
}

async function checkTimesheetFile() {
  const files = [...$('#ts-file').files];
  if (!files.length) { toast('Choose one or more export files first.', 'bad'); return; }

  const result = $('#ts-result');
  setChildren(result, el('p', { class: 'muted' },
    el('span', { class: 'spin' }), ` Reading ${files.length} file(s)…`));

  try {
    const staged = await voyage.during('Uploading', async () => api(
      '/api/timesheets/exports/stage',
      { method: 'POST', body: { files: await filesBase64(files) } }));
    state.stagedImport = staged;
    renderImportResult(staged);
  } catch (error) {
    setChildren(result, ...(error.errors || [error.message]).map(
      (message) => el('div', { class: 'msg msg-bad' }, message)));
  }
}

function renderImportResult(staged) {
  const blocked = (staged.errors || []).length > 0 || !staged.rows;
  const newPeople = (staged.people || []).filter((p) => p.new);
  const outside = new Set(staged.people_outside_workbook || []);
  const projects = staged.new_projects || [];
  const leftOut = staged.projects_left_out || [];

  setChildren($('#ts-result'),
    ...(staged.errors || []).map((m) => el('div', { class: 'msg msg-bad' }, m)),
    ...(staged.warnings || []).map((m) => el('div', { class: 'msg msg-warn' }, m)),
    el('div', { class: 'msg msg-info' },
      el('strong', {}, `${fmt.int(staged.rows)} rows from ${staged.files.length} file(s). `),
      `${fmt.hours(staged.hours)} hours, `
      + `${fmt.date(staged.first_date)} → ${fmt.date(staged.last_date)}.`),
    el('div', { class: 'table-wrap' },
      el('table', {},
        el('thead', {}, el('tr', {},
          ['Person', 'In the app as', 'Rows', 'Hours']
            .map((h, i) => el('th', { class: i >= 2 ? 'num' : '' }, h)))),
        el('tbody', {}, ...(staged.people || []).map((p) => el('tr', {},
          el('td', {}, p.full_name),
          el('td', {}, p.name, p.new
            ? el('span', { class: 'pill pill-info', style: 'margin-left:6px' }, 'new')
            : null,
          outside.has(p.name)
            ? el('span', { class: 'pill pill-warn', style: 'margin-left:6px' },
                'no place yet')
            : null),
          el('td', { class: 'num' }, fmt.int(p.rows)),
          el('td', { class: 'num' }, fmt.hours(p.hours))))))),
    projects.length
      ? el('div', { class: 'msg msg-info' },
          el('strong', {}, `${projects.length} new project(s) will be set up: `),
          projects.slice(0, 12).map((p) => p.number).join(', ')
          + (projects.length > 12 ? `, and ${projects.length - 12} more` : '')
          + '. Each is named by its number, with a budget of the effort spent so '
          + 'far, until you confirm them on Projects.')
      : null,
    leftOut.length
      ? el('div', { class: 'msg msg-warn' },
          `${leftOut.length} older project(s) do not fit in the register and are `
          + `left out: ${leftOut.map((p) => p.number).join(', ')}. Their hours `
          + 'still count for the people who booked them.')
      : null,
    el('p', { class: 'muted', style: 'margin-top:10px' },
      'Replacing is the monthly routine: each person in these files gets exactly '
      + 'the rows the files hold for them. Anybody not in the files is left alone.'),
    el('div', { class: 'row', style: 'margin-bottom:0' },
      el('button', {
        class: 'btn btn-primary', type: 'button', disabled: blocked,
        onclick: () => applyImport('replace'),
      }, newPeople.length
        ? `Import, adding ${newPeople.length} new ${newPeople.length === 1 ? 'person' : 'people'}`
        : 'Replace their rows'),
      el('button', {
        class: 'btn', type: 'button', disabled: blocked,
        onclick: () => applyImport('append'),
      }, 'Append'),
      el('button', { class: 'btn btn-ghost', type: 'button', onclick: discardImport },
        'Discard')));
}

async function applyImport(mode) {
  const staged = state.stagedImport;
  if (!staged) return;
  const verb = mode === 'replace' ? 'Replace the rows of' : 'Append rows to';
  if (!window.confirm(
    `${verb} ${staged.people.map((p) => p.name).join(', ')} `
    + `(${staged.rows.toLocaleString()} rows)?`
    + (mode === 'replace' ? '\n\nA dated copy of the unit is kept first.' : ''))) return;
  try {
    const result = await api('/api/timesheets/exports/apply', {
      method: 'POST', body: { token: staged.token, mode },
    });
    markSaved(result.save);
    state.stagedImport = null;
    $('#ts-file').value = '';
    const added = result.projects_added || [];
    setChildren($('#ts-result'),
      el('div', { class: 'msg msg-ok' },
        `${fmt.int(result.rows_written)} rows imported for `
        + `${result.people.join(', ')}. ${result.data_check.verdict}`),
      result.people_added.length
        ? el('div', { class: 'msg msg-info' },
            `New on the team: ${result.people_added.join(', ')}.`)
        : null,
      // The verdict above names them itself, unless it has worse news first.
      (result.people_outside_workbook || []).length
        && result.data_check.rows_not_matching_pattern
        ? el('div', { class: 'msg msg-warn' }, outsideNote(result.people_outside_workbook))
        : null,
      added.length
        ? el('div', { class: 'msg msg-info' },
            `${added.length} project(s) set up from the timesheets: `
            + `${added.join(', ')}. Confirm their names, budgets and progress on Projects.`)
        : null,
      ...(result.projects_failed || []).map((f) => el('div', { class: 'msg msg-warn' },
        `${f.number} could not be set up: ${f.errors.join(' ')}`)));
    toast(`${fmt.int(result.rows_written)} rows imported.`, 'ok');
    await refreshAll();
  } catch (error) {
    toastError(error);
  }
}

async function discardImport() {
  state.stagedImport = null;
  $('#ts-file').value = '';
  setChildren($('#ts-result'));
}

/* -------------------------------------------------------------- projects */

function statusPill(status) {
  if (status === 'Active') return 'pill-ok';
  if (status === 'Not Started') return 'pill-info';
  if (status === 'On Hold') return 'pill-warn';
  if (status === 'Cancelled') return 'pill-bad';
  return 'pill-neutral';
}

/** A project the timesheets set up that nobody has confirmed yet. */
function fromTimesheets(project) {
  return (project.notes || '').includes('Set up from timesheets');
}

/** The sortable columns, in the order the table shows them.
 *
 *  Each one knows how to read its own value, so sorting and rendering cannot
 *  disagree about what a column holds.
 */
const PROJECT_COLUMNS = [
  { key: null, label: '#', num: true },
  { key: 'number', label: 'Number', text: true, of: (p) => p.number },
  { key: 'name', label: 'Name', text: true, of: (p) => p.name },
  { key: 'status', label: 'Status', text: true, of: (p) => p.status },
  { key: 'budget_mm', label: 'Budget MM', num: true, of: (p) => p.budget_mm },
  { key: 'progress', label: 'Progress', num: true, of: (p, m) => m.progress },
  { key: 'actual_mm', label: 'Actual MM', num: true, of: (p, m) => m.actual_mm },
  { key: 'earned_mm', label: 'Earned MM', num: true, of: (p, m) => m.earned_mm },
  { key: 'profit_mm', label: 'Profit MM', num: true, of: (p, m) => m.profit_mm },
  { key: 'cpi', label: 'CPI', num: true, of: (p, m) => m.cpi },
  { key: 'deliverables', label: 'Deliverables', num: true,
    of: (p, m) => m.deliverables || 0 },
  { key: 'drawings', label: 'Drawings', num: true,
    of: (p) => (drawingsOf(p.number) || {}).total ?? null },
];

/** A project's drawings, where any of its deliverables has a count. */
function drawingsOf(number) {
  return state.projectDrawings ? state.projectDrawings.get(number) : null;
}

/** Sort the filtered rows in place. Nulls sink, whichever way the sort runs. */
function sortProjects(rows, byNumber) {
  const { key, dir } = state.projectSort;
  const column = PROJECT_COLUMNS.find((c) => c.key === key);
  if (!column || !column.of) return;          // the register's own order
  rows.sort((a, b) => {
    const left = column.of(a, byNumber.get(a.number) || {});
    const right = column.of(b, byNumber.get(b.number) || {});
    const leftMissing = left === null || left === undefined || left === '';
    const rightMissing = right === null || right === undefined || right === '';
    if (leftMissing || rightMissing) return leftMissing - rightMissing;
    if (column.text) return dir * String(left).localeCompare(String(right));
    return dir * (left - right);
  });
}

function projectHeader(column) {
  if (column.key === null) {
    // The row number is the position in the table, so it never sorts itself;
    // clicking it puts the register's own order back.
    const ordered = state.projectSort.key === null;
    return el('th', {
      class: `num sortable${ordered ? ' sorted' : ''}`,
      title: 'Back to the order the register holds them in',
      onclick: () => { state.projectSort = { key: null, dir: 1 }; renderProjects(); },
    }, column.label);
  }
  const active = state.projectSort.key === column.key;
  const arrow = active ? (state.projectSort.dir === 1 ? ' ▲' : ' ▼') : '';
  return el('th', {
    class: `${column.num ? 'num' : ''} sortable${active ? ' sorted' : ''}`,
    'aria-sort': active
      ? (state.projectSort.dir === 1 ? 'ascending' : 'descending')
      : 'none',
    title: `Sort by ${column.label.toLowerCase()}`,
    onclick: () => sortProjectsBy(column),
  }, `${column.label}${arrow}`);
}

/** Click once to sort, again to reverse. Numbers open on their largest. */
function sortProjectsBy(column) {
  const current = state.projectSort;
  state.projectSort = current.key === column.key
    ? { key: column.key, dir: -current.dir }
    : { key: column.key, dir: column.num ? -1 : 1 };
  renderProjects();
}

function renderProjects() {
  const projectSelect = $('#project-filter');
  const chosen = projectSelect.value || 'all';
  setChildren(projectSelect, 
    el('option', { value: 'all' }, `All projects (${state.projects.length})`),
    ...state.projects.map((p) => el('option', { value: p.number },
      `${p.number} · ${p.name}`)));
  projectSelect.value = state.projects.some((p) => p.number === chosen) ? chosen : 'all';

  const statusSelect = $('#project-status-filter');
  const chosenStatus = statusSelect.value || 'all';
  const statuses = (state.reference.statuses || []).filter(
    (name) => state.projects.some((p) => p.status === name));
  setChildren(statusSelect, 
    el('option', { value: 'all' }, 'Any status'),
    ...statuses.map((name) => el('option', { value: name },
      `${name} (${state.projects.filter((p) => p.status === name).length})`)));
  statusSelect.value = statuses.includes(chosenStatus) ? chosenStatus : 'all';

  const filter = $('#project-search').value.trim().toLowerCase();
  const byNumber = new Map(state.projectMetrics.map((m) => [m.number, m]));
  const rows = state.projects.filter((p) => {
    if (projectSelect.value !== 'all' && p.number !== projectSelect.value) return false;
    if (statusSelect.value !== 'all' && p.status !== statusSelect.value) return false;
    return !filter || `${p.number} ${p.name}`.toLowerCase().includes(filter);
  });

  sortProjects(rows, byNumber);
  renderProjectSummary(byNumber);

  setChildren($('#projects-table'), 
    el('thead', {}, el('tr', {}, [
      ...PROJECT_COLUMNS.map((column) => projectHeader(column)),
      el('th', {}, ''),
    ])),
    el('tbody', {}, rows.length === 0
      ? el('tr', {}, el('td', { colspan: 13 },
          el('div', { class: 'empty' }, 'No projects match.')))
      : rows.map((project, position) => {
        const m = byNumber.get(project.number) || {};
        const drawn = drawingsOf(project.number);
        return el('tr', { class: 'clickable', onclick: () => openProject(project.number) },
          el('td', { class: 'num muted' }, position + 1),
          el('td', { class: 'code' }, project.number),
          el('td', { class: 'wide' }, project.name,
            fromTimesheets(project)
              ? el('span', {
                  class: 'pill pill-warn', style: 'margin-left:6px',
                  title: 'Set up from the timesheets. The name, budget and '
                    + 'progress are estimates until you open it and save it.',
                }, 'to confirm')
              : null),
          el('td', {}, el('span', { class: `pill ${statusPill(project.status)}` },
            project.status || '—')),
          el('td', { class: 'num' }, fmt.mm(project.budget_mm)),
          el('td', { class: 'num' }, progressCell(m.progress)),
          el('td', { class: 'num' }, fmt.mm(m.actual_mm)),
          el('td', { class: 'num' }, fmt.mm(m.earned_mm)),
          el('td', { class: 'num' }, toned(m.profit_mm, tone.amount, fmt.mm)),
          el('td', { class: 'num' }, m.cpi === null || m.cpi === undefined
            ? '—' : toned(m.cpi, tone.cpi, fmt.ratio)),
          el('td', { class: 'num' }, m.deliverables
            ? (m.weight_ok
                ? fmt.int(m.deliverables)
                : el('span', { class: 'pill pill-bad',
                    title: `Phase weights total ${fmt.pct(m.weight_total)}, not 100%` },
                    `${m.deliverables} · ${fmt.pct(m.weight_total)}`))
            : el('span', { class: 'pill pill-warn' }, 'none yet')),
          el('td', { class: 'num', 'data-sort': String((drawn || {}).total ?? '') },
            drawn
              ? el('span', { title: `${fmt.int(Math.round(drawn.done))} done, `
                  + `${fmt.int(Math.round(drawn.left))} left` },
                `${fmt.int(Math.round(drawn.done))} / ${fmt.int(drawn.total)}`)
              : el('span', { class: 'muted' }, '—')),
          el('td', {}, el('span', { class: 'chevron' }, '›')));
      })));
}

/** The register at a glance: how many projects sit in each status, and how
 *  far each live one has spent into its budget against what it has earned. */
function renderProjectSummary(byNumber) {
  const host = $('#projects-summary');
  if (!host) return;
  const projects = state.projects;
  if (!projects.length) { setChildren(host); return; }
  const statuses = (state.reference.statuses || []).filter(
    (name) => projects.some((p) => p.status === name));
  const live = projects
    .filter((p) => ['Active', 'On Hold'].includes(p.status))
    .map((p) => ({ p, m: byNumber.get(p.number) || {} }))
    .sort((a, b) => (b.p.budget_mm || 0) - (a.p.budget_mm || 0))
    .slice(0, 8);

  setChildren(host,
    el('section', { class: 'panel' }, charts.donut(
      statuses.map((name) => ({
        label: name, color: statusColor(name),
        value: projects.filter((p) => p.status === name).length,
      })),
      { title: 'Projects by status', unit: 'projects', size: 150, digits: 0 })),
    live.length
      ? el('section', { class: 'panel' }, charts.budgetBars(
          live.map(({ p, m }) => ({
            label: p.number, title: `${p.number} · ${p.name}`,
            budget: p.budget_mm || 0, actual: m.actual_mm || 0, earned: m.earned_mm || 0,
          })),
          { title: 'Spent against budget', note: 'active and on-hold projects, largest first' }))
      : null);
}

/* --------------------------------------------------- one project's page */

async function openProject(number) {
  try {
    state.detail = await api(`/api/projects/${encodeURIComponent(number)}`);
  } catch (error) {
    toast(error.message, 'bad');
    return;
  }
  state.detail.draft = {
    project: { ...state.detail.project },
    deliverables: state.detail.deliverables.map((d) => ({ ...d })),
  };
  showProjectDetail();
}

function newProject() {
  state.detail = {
    project: null,
    draft: {
      project: {
        number: '', name: '', budget_mm: null, status: 'Active',
        start: null, end: null, notes: '',
      },
      deliverables: [],
    },
  };
  showProjectDetail();
}

/** Swap the register for the project in state.detail. */
function showProjectDetail() {
  renderDetail();
  $('#projects-list').hidden = true;
  $('#project-detail').hidden = false;
  window.scrollTo(0, 0);
}

function closeDetail() {
  const changed = state.detail && state.detail.changed;
  if (state.detail && state.detail.saveTimer) {
    clearTimeout(state.detail.saveTimer);
    autoSave();                      // what was typed last still goes
  }
  state.detail = null;
  $('#project-detail').hidden = true;
  $('#projects-list').hidden = false;
  if (changed) refreshAll().catch(toastError);
}

/* A project that is already in the register saves itself as it is edited,
   a moment after the typing stops: there is no Save step to forget. The one
   thing that holds a save back is the weights, which have to make 100%. */
function scheduleSave() {
  const detail = state.detail;
  if (!detail || !detail.project) return;
  clearTimeout(detail.saveTimer);
  showSaveState('typing');
  detail.saveTimer = setTimeout(autoSave, 700);
}

function showSaveState(kind, words) {
  const node = $('#detail-saved');
  if (!node) return;
  const text = {
    typing: 'Saving…', saving: 'Saving…', saved: words || 'All changes saved',
    held: words, bad: words,
  }[kind];
  node.className = `save-chip is-${kind}`;
  node.textContent = text;
}

async function autoSave() {
  const detail = state.detail;
  if (!detail || !detail.project) return;
  detail.saveTimer = null;
  const total = weightTotal();
  if (detail.draft.deliverables.length && Math.abs(total - 1) > 1e-4) {
    showSaveState('held', `Not saved yet: the weights make ${(total * 100).toFixed(1)}%, not 100%`);
    return;
  }
  if (detail.saving) { detail.again = true; return; }
  detail.saving = true;
  showSaveState('saving');
  const { draft } = detail;
  try {
    const result = await api(`/api/projects/${encodeURIComponent(detail.project.number)}/full`, {
      method: 'PUT', body: { project: draft.project, deliverables: draft.deliverables } });
    markSaved(result.save);
    // New deliverables now have their ids, so the next save keeps them.
    result.deliverables.forEach((d, i) => { if (draft.deliverables[i]) draft.deliverables[i].row = d.row; });
    detail.project = result.project;
    detail.changed = true;
    setChildren($('#detail-errors'));
    const at = new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    if (state.detail === detail) showSaveState('saved', `All changes saved ${at}`);
    if (detail.subs) detail.subs.reload();
  } catch (error) {
    if (state.detail === detail) {
      showSaveState('bad', 'Not saved: see below');
      setChildren($('#detail-errors'),
        el('ul', {}, (error.errors || [error.message]).map((e) => el('li', {}, e))));
    }
  } finally {
    detail.saving = false;
    if (detail.again) { detail.again = false; scheduleSave(); }
  }
}

function weightTotal() {
  return state.detail.draft.deliverables.reduce(
    (sum, d) => sum + (Number(d.phase_weight) || 0), 0);
}

/** What a typed box holds: null when blank, else the fraction a percentage
 *  stands for, a number, or the trimmed text. */
function typedValue(input, { percent = false, number = false } = {}) {
  const raw = input.value.trim() === '' ? null : input.value.trim();
  if (percent) return fromPercent(raw);
  return number && raw !== null ? Number(raw) : raw;
}

function field(label, name, opts = {}) {
  const draft = state.detail.draft.project;
  const raw = opts.percent ? toPercent(draft[name]) : draft[name];
  const input = el('input', {
    type: opts.type || 'text', value: raw ?? '',
    step: opts.step, min: opts.min, max: opts.max,
    oninput: (e) => { draft[name] = typedValue(e.target, opts); scheduleSave(); },
  });
  return el('label', { class: 'field' },
    el('span', {}, label, opts.hint ? el('span', { class: 'hint' }, `, ${opts.hint}`) : null),
    input);
}

function selectField(label, name, options) {
  const draft = state.detail.draft.project;
  const select = el('select', {
    onchange: (e) => { draft[name] = e.target.value || null; scheduleSave(); },
  }, options.map((o) => {
    const [value, text] = optionParts(o);
    return el('option', { value }, text);
  }));
  select.value = draft[name] ?? '';
  return el('label', { class: 'field' }, el('span', {}, label), select);
}

function renderDetail() {
  const { project, draft, metrics: figures } = state.detail;
  const isNew = !project;

  setChildren($('#project-detail'), 
    el('div', { class: 'crumb' },
      el('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: closeDetail },
        '‹ All projects'),
      el('span', { class: 'muted' }, isNew ? 'New project' : draft.project.number)),

    el('div', { class: 'view-head' },
      el('div', {},
        el('h2', {}, isNew ? 'Add a project' : (draft.project.name || draft.project.number)),
        el('p', { class: 'muted' }, isNew
          ? 'Enter the project, then the deliverables that make up its scope.'
          : draft.project.number)),
      isNew ? null : el('button', {
        class: 'btn btn-danger', type: 'button', onclick: () => removeProject(project),
      }, 'Delete project')),

    figures ? el('div', { class: 'cards' }, [
      ['Progress', fmt.pct(figures.progress), 'weighted by rules of credit'],
      ['Actual MM', fmt.mm(figures.actual_mm), `${fmt.hours(figures.actual_hours)} hours booked`],
      ['Earned MM', fmt.mm(figures.earned_mm), 'budget × progress'],
      ['CPI', fmt.ratio(figures.cpi), figures.cpi >= 1 ? 'earning above cost' : 'earning below cost'],
    ].map(([l, v, s]) => figureCard(l, v, s))) : null,

    el('section', { class: 'panel' },
      el('h3', {}, 'Project'),
      el('div', { class: 'form-grid' },
        field('Project number', 'number', { hint: 'as it appears on the timesheet' }),
        field('Project name', 'name'),
        field('Budget (MM)', 'budget_mm', { type: 'number', step: '0.01', min: '0', number: true }),
        selectField('Status', 'status', state.reference.statuses),
        field('Start', 'start', { type: 'date' }),
        field('End', 'end', { type: 'date' }),
        field('Manual % complete', 'manual_percent', {
          type: 'number', step: '1', min: '0', max: '100', percent: true,
          hint: 'used only until the project has deliverables' }),
        field('Cost at completion override (MM)', 'cac_override', {
          type: 'number', step: '0.01', number: true,
          hint: 'leave blank to let the app work it out' }),
        el('label', { class: 'field full' },
          el('span', {}, 'Notes'),
          el('textarea', {
            oninput: (e) => { draft.project.notes = e.target.value; scheduleSave(); },
          }, draft.project.notes || '')))),

    el('section', { class: 'panel' },
      el('div', { class: 'panel-head' },
        el('div', {},
          el('h3', {}, 'Deliverables'),
          el('p', { class: 'muted' },
            'The phase weights are each deliverable’s share of this project’s scope, '
            + 'and have to account for all of it before the project can be saved. '
            + 'Works like a sheet: every change saves itself, and rows copied from Excel paste straight in.')),
        el('button', { class: 'btn btn-sm', type: 'button', onclick: addDeliverable },
          '+ Add deliverable')),
      weightBar(),
      draft.deliverables.length
        ? el('div', { class: 'table-wrap' }, deliverableSheet(el('table', { class: 'edit-table gsheet' },
            el('thead', {}, el('tr', {},
              ['#', 'Deliverable / phase', 'Type', 'Step reached', 'Weight %',
               'TS Phase', 'Drawings', ...state.reference.engineers.map((e) => `${e.short_name} %`),
               'Status date', ''].map((h, i) => el('th', {
                class: (i === 0 || (i >= 4 && i < 7 + state.reference.engineers.length)) ? 'num' : '',
              }, h)))),
            el('tbody', {}, draft.deliverables.map(deliverableRow)))))
        : el('div', { class: 'empty' },
            'No deliverables yet. Add the phases this project is measured by.')),

    isNew ? null : submissionsHere(),

    el('div', { class: 'sticky-foot' },
      el('div', { class: 'errors', id: 'detail-errors' }),
      el('div', { class: 'foot-actions' },
        isNew ? null : el('span', { class: 'save-chip is-saved', id: 'detail-saved' }, 'All changes saved'),
        isNew
          ? el('button', { class: 'btn btn-ghost', type: 'button', onclick: closeDetail }, 'Cancel')
          : null,
        isNew
          ? el('button', {
            class: 'btn btn-primary', type: 'button', id: 'detail-save', onclick: saveDetail,
          }, 'Create project')
          : el('button', { class: 'btn btn-primary', type: 'button', onclick: closeDetail }, 'Done'))));

  refreshTotals();
}

/** This project's submissions, kept across re-draws of the page. */
function submissionsHere() {
  const detail = state.detail;
  if (!detail.subs) {
    detail.subs = submissionsPanel({ project: detail.project.number,
      onChange: () => { detail.changed = true; followSubmissions(detail); } });
  }
  return detail.subs.node;
}

/* A submission changed below: the deliverables' own dates moved with it on
   the server, so the draft (and the status dates on show) take them too, or
   the next save would put the old ones back. */
async function followSubmissions(detail) {
  try {
    const fresh = await api(`/api/projects/${encodeURIComponent(detail.project.number)}`);
    const byRow = new Map(fresh.deliverables.map((d) => [d.row, d]));
    for (const d of detail.draft.deliverables) {
      const now = byRow.get(d.row);
      if (!now) continue;
      for (const key of ['status_date', 'submitted_to_client', 'comments_received', 'resubmitted', 'completed']) {
        d[key] = now[key];
      }
      const box = document.querySelector(`#project-detail input[data-status-row="${d.row}"]`);
      if (box && document.activeElement !== box) box.value = d.status_date || '';
    }
  } catch { /* the next save says what is wrong */ }
}

/** The deliverables grid takes rows pasted beyond its end as new rows. */
function deliverableSheet(table) {
  table.gsheetAddRows = (count) => {
    for (let i = 0; i < count; i += 1) addDeliverable({ quiet: true });
    renderDetail();
    return $('#project-detail table.gsheet');
  };
  return table;
}

function weightBar() {
  return el('div', { class: 'weight-bar' },
    el('div', { class: 'meter', id: 'weight-meter' }, el('span', {})),
    el('div', { class: 'weight-note', id: 'weight-note' }));
}

/* Recompute the totals without rebuilding the table.
 *
 * Re-rendering on every keystroke would take the focus out of the cell being
 * typed into, so the grid's DOM is left alone and only the parts that depend
 * on the numbers are refreshed.
 */
function refreshTotals() {
  if (!state.detail) return;
  const draft = state.detail.draft;
  const total = weightTotal();
  const complete = draft.deliverables.length === 0 || Math.abs(total - 1) <= 1e-4;

  const meter = $('#weight-meter');
  if (meter) {
    meter.className = `meter ${complete ? '' : total > 1 ? 'bad' : 'warn'}`;
    meter.firstChild.style.width = `${Math.min(100, Math.round(total * 100))}%`;
  }
  const note = $('#weight-note');
  if (note) {
    setChildren(note, 
      el('span', { class: `pill ${complete ? 'pill-ok' : 'pill-bad'}` },
        `${(total * 100).toFixed(1)}%`),
      el('span', { class: 'muted' }, complete
        ? 'the scope is fully accounted for'
        : total > 1
          ? `over by ${((total - 1) * 100).toFixed(1)} points, reduce a weight`
          : `${((1 - total) * 100).toFixed(1)} points unaccounted for`));
  }
  const save = $('#detail-save');
  if (save && !state.detail.project) {
    save.disabled = !complete;
    save.title = complete ? '' : 'The phase weights have to total 100% first';
  }
  // Each row shows whether its own split adds up.
  $$('#project-detail .edit-table tbody tr').forEach((tr, i) => {
    const shares = draft.deliverables[i] ? draft.deliverables[i].shares || {} : {};
    const sum = Object.values(shares).reduce((a, v) => a + (Number(v) || 0), 0);
    tr.classList.toggle('row-bad', !(sum === 0 || Math.abs(sum - 1) <= 1e-4));
  });
}

function deliverableRow(d, position) {
  const draft = state.detail.draft;
  const set = (key, value) => { d[key] = value; scheduleSave(); };

  const stepOptions = (code) => [el('option', { value: '' }, '— not started —')]
    .concat(((state.reference.credit_steps || {})[code] || []).map((s) =>
      el('option', { value: s.step_no },
        `${s.step_no}. ${s.step_name} (${Math.round(s.credit * 100)}%)`)));

  const stepSelect = el('select', {
    onchange: (e) => {
      set('step_no', e.target.value === '' ? null : Number(e.target.value));
    },
  }, stepOptions(d.type_code));
  stepSelect.value = d.step_no === null || d.step_no === undefined ? '' : String(d.step_no);

  // Changing the type changes which steps are valid, so only that one list is
  // rebuilt -- the rest of the row keeps whatever is being typed into it.
  const typeSelect = el('select', {
    onchange: (e) => {
      set('type_code', e.target.value);
      set('step_no', null);
      setChildren(stepSelect, ...stepOptions(e.target.value));
      stepSelect.value = '';
    },
  }, state.reference.project_types.map((t) =>
    el('option', { value: t.code }, `${t.code} · ${t.name}`)));
  typeSelect.value = d.type_code || '';

  const num = (key, opts = {}) => el('input', {
    type: 'number', step: opts.step || '1', min: '0', max: opts.max,
    value: opts.percent ? toPercent(d[key]) : (d[key] ?? ''),
    oninput: (e) => {
      set(key, typedValue(e.target, { percent: opts.percent, number: true }));
      refreshTotals();
    },
  });

  // The split is keyed by engineer name, so it follows whoever this unit's
  // team happens to be rather than three fixed columns.
  const shareInput = (name) => el('input', {
    type: 'number', step: '1', min: '0', max: '100',
    value: toPercent((d.shares || {})[name]),
    oninput: (e) => {
      d.shares = { ...(d.shares || {}), [name]: typedValue(e.target, { percent: true }) };
      refreshTotals();
      scheduleSave();
    },
  });

  return el('tr', {},
    el('td', { class: 'num muted' }, position + 1),
    el('td', {}, el('input', {
      type: 'text', value: d.name || '', placeholder: 'e.g. Detailed Design',
      oninput: (e) => set('name', e.target.value),
    })),
    el('td', {}, typeSelect),
    el('td', {}, stepSelect),
    el('td', { class: 'num' }, num('phase_weight', {
      percent: true, step: '0.1', max: '100' })),
    el('td', { class: 'num' }, num('ts_phase')),
    el('td', { class: 'num', title: 'How many drawings this deliverable is' }, num('drawings')),
    ...state.reference.engineers.map((e) => el('td', { class: 'num' },
      shareInput(e.short_name))),
    el('td', {}, el('input', {
      type: 'date', value: d.status_date || '', 'data-status-row': d.row || null,
      onchange: (e) => set('status_date', e.target.value || null),
    })),
    el('td', {}, el('button', {
      class: 'btn btn-sm btn-danger', type: 'button',
      title: 'Remove this deliverable',
      onclick: () => {
        draft.deliverables.splice(position, 1);
        renderDetail();
        scheduleSave();
      },
    }, '✕')));
}

function addDeliverable({ quiet = false } = {}) {
  const draft = state.detail.draft;
  const remaining = Math.max(0, 1 - weightTotal());
  const shares = {};
  for (const e of state.reference.engineers) shares[e.short_name] = null;
  draft.deliverables.push({
    row: null, name: '', type_code: state.reference.project_types[0].code,
    step_no: null, phase_weight: remaining || null, ts_phase: null,
    status_date: null, notes: '', shares,
  });
  if (quiet) return;
  renderDetail();
  scheduleSave();
}

async function saveDetail() {
  const { project, draft } = state.detail;
  const button = $('#detail-save');
  button.disabled = true;
  try {
    const path = project
      ? `/api/projects/${encodeURIComponent(project.number)}/full`
      : '/api/projects/full';
    const result = await api(path, {
      method: project ? 'PUT' : 'POST',
      body: { project: draft.project, deliverables: draft.deliverables },
    });
    markSaved(result.save);
    toast(`${result.project.number} saved with ${result.deliverables.length} deliverable(s). From now on it saves itself as you edit.`, 'ok');
    await refreshAll();
    await openProject(result.project.number);
  } catch (error) {
    setChildren($('#detail-errors'), 
      el('ul', {}, (error.errors || [error.message]).map((e) => el('li', {}, e))));
    button.disabled = false;
  }
}

async function removeProject(project) {
  const count = state.detail.draft.deliverables.length;
  const extra = count ? `\n\nIts ${count} deliverable(s) go with it.` : '';
  if (!window.confirm(`Remove ${project.number} from the register?${extra}`)) return;
  clearTimeout(state.detail.saveTimer);
  state.detail.saveTimer = null;
  try {
    const result = await api(
      `/api/projects/${encodeURIComponent(project.number)}?cascade=true`,
      { method: 'DELETE' });
    markSaved(result.save);
    toast(`${project.number} removed.`, 'ok');
    closeDetail();
    await refreshAll();
  } catch (error) {
    toastError(error);
  }
}

/* ------------------------------------------------------------ reference */

function renderReference() {
  const unlocked = state.status && state.status.reference_unlocked;
  setChildren($('#reference-lock'), unlocked
    ? el('div', { class: 'row', style: 'margin:0' },
        el('span', { class: 'pill pill-warn' }, 'unlocked for editing'),
        el('button', { class: 'btn btn-sm', type: 'button', onclick: lockReference }, 'Lock the rules'),
        el('button', { class: 'btn btn-primary btn-sm', type: 'button', onclick: saveReference },
          'Save changes'))
    : el('button', { class: 'btn', type: 'button', onclick: unlockReference },
        el('span', { class: 'ico-inline', html: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>' }),
        'Unlock to edit'));

  if (!state.referenceDraft) {
    state.referenceDraft = {
      project_types: (state.reference.project_types || []).map((t) => ({ ...t })),
      credit_steps: Object.entries(state.reference.credit_steps || {})
        .flatMap(([code, steps]) => steps.map((s) => ({ ...s, type_code: code }))),
      scorecard_factors: (state.reference.scorecard_factors || [])
        .map((f) => ({ ...f })),
    };
  }
  const draft = state.referenceDraft;

  const cell = (obj, key, opts = {}) => unlocked
    ? el('input', {
        type: opts.type || 'text', step: opts.step, min: opts.min, max: opts.max,
        value: opts.percent ? toPercent(obj[key]) : (obj[key] ?? ''),
        oninput: (e) => { obj[key] = typedValue(e.target, opts); },
      })
    : (opts.percent ? fmt.pct0(obj[key]) : (obj[key] ?? '—'));

  setChildren($('#reference-body'), 
    unlocked
      ? el('div', { class: 'msg msg-warn' },
          'These tables decide how every deliverable earns credit. A change here '
          + 'moves the progress and CPI of every project that uses the type.')
      : el('div', { class: 'msg msg-info' },
          'Read-only. Unlock to change how project types are weighted or how much '
          + 'credit each step earns.'),

    el('section', { class: 'panel' },
      el('h3', {}, 'Project types'),
      el('div', { class: 'table-wrap' }, el('table', { class: unlocked ? 'edit-table' : '' },
        el('thead', {}, el('tr', {},
          ['Type code', 'Project type', 'Measurement basis', 'Earning trigger',
           'Portfolio weight', 'In CPI?', 'Notes'].map((h, i) =>
            el('th', { class: i === 4 ? 'num' : '' }, h)))),
        el('tbody', {}, draft.project_types.map((t) => el('tr', {},
          el('td', { class: 'code' }, cell(t, 'code')),
          el('td', {}, cell(t, 'name')),
          el('td', {}, cell(t, 'basis')),
          el('td', {}, cell(t, 'trigger')),
          el('td', { class: 'num' }, cell(t, 'portfolio_weight',
            { type: 'number', step: '0.05', number: true })),
          el('td', {}, cell(t, 'include_in_cpi')),
          el('td', { class: 'wide' }, cell(t, 'notes'))))))),
      unlocked ? null : charts.scoreBars(draft.project_types
        .filter((t) => t.portfolio_weight !== null && t.portfolio_weight !== undefined)
        .map((t) => ({ label: t.code, value: Number(t.portfolio_weight) * 100,
          color: 'var(--series-1)' })), {
        title: 'How much each type counts',
        note: 'Portfolio weight against a man-month of plain detailed design (100%). '
          + 'A heavier type counts for more in the rankings.',
        max: 100, suffix: '%',
      })),

    el('section', { class: 'panel' },
      el('div', { class: 'panel-head' },
        el('h3', {}, 'Rules of credit'),
        unlocked
          ? el('div', { class: 'row', style: 'margin:0;align-items:center' },
              el('span', { class: 'muted' },
                `${draft.credit_steps.length} steps`),
              el('button', {
                class: 'btn btn-sm', type: 'button',
                onclick: () => {
                  draft.credit_steps.push({
                    type_code: draft.project_types[0]?.code || '', step_no: null,
                    step_name: '', credit: null, data_source: '' });
                  renderReference();
                },
              }, '+ Add step'))
          : null),
      el('div', { class: 'table-wrap' }, el('table', { class: unlocked ? 'edit-table' : '' },
        el('thead', {}, el('tr', {},
          ['Type', 'Step', 'Step name', 'Cumulative credit', 'Data source', '']
            .map((h, i) => el('th', { class: [1, 3].includes(i) ? 'num' : '' }, h)))),
        el('tbody', {}, draft.credit_steps.map((s, i) => el('tr', {},
          el('td', { class: 'code' }, cell(s, 'type_code')),
          el('td', { class: 'num' }, cell(s, 'step_no', { type: 'number', number: true })),
          el('td', { class: 'wide' }, cell(s, 'step_name')),
          el('td', { class: 'num' }, cell(s, 'credit',
            { type: 'number', percent: true, step: '1', min: '0', max: '100' })),
          el('td', {}, cell(s, 'data_source')),
          el('td', {}, unlocked
            ? el('button', { class: 'btn btn-sm btn-danger', type: 'button',
                onclick: () => { draft.credit_steps.splice(i, 1); renderReference(); } }, '✕')
            : ''))))))),

    window.options ? window.options.targetsPanel() : null,
    scorecardPanel(draft, unlocked, cell));
}

/** The factors the team scorecard ranks on — weights, scoring and targets. */
function scorecardPanel(draft, unlocked, cell) {
  const factors = draft.scorecard_factors || [];
  const total = factors.reduce((sum, f) => sum + (Number(f.weight) || 0), 0);
  const balanced = Math.abs(total - 1) <= 1e-4;

  const directionCell = (factor) => unlocked
    ? (() => {
        const select = el('select', {
          onchange: (e) => { factor.direction = e.target.value; renderReference(); },
        },
          el('option', { value: 'higher' }, 'vs best performer'),
          el('option', { value: 'target' }, 'vs a target'));
        select.value = factor.direction || 'higher';
        return select;
      })()
    : (factor.direction === 'target' ? 'vs a target' : 'vs best performer');

  return el('section', { class: 'panel' },
    el('div', { class: 'panel-head' },
      el('div', {},
        el('h3', {}, 'Scorecard factors'),
        el('p', { class: 'muted' },
          'What the team ranking is built from, and how much each factor counts. '
          + 'The weights have to total 100% or one period\u2019s ranking cannot be '
          + 'read against another\u2019s.')),
      el('span', { class: `pill ${balanced ? 'pill-ok' : 'pill-bad'}` },
        `weights ${fmt.pct(total)}`)),
    el('div', { class: 'table-wrap' }, el('table', { class: unlocked ? 'edit-table' : '' },
      el('thead', {}, el('tr', {},
        ['Factor', 'Weight', 'Scored', 'Target', 'Measured on']
          .map((h, i) => el('th', { class: [1, 3].includes(i) ? 'num' : '' }, h)))),
      el('tbody', {}, factors.map((factor) => el('tr', {},
        el('td', { class: 'wide' }, cell(factor, 'factor')),
        el('td', { class: 'num' }, cell(factor, 'weight',
          { type: 'number', percent: true, step: '5', min: '0', max: '100' })),
        el('td', {}, directionCell(factor)),
        el('td', { class: 'num' }, factor.direction === 'target'
          ? cell(factor, 'target', { type: 'number', step: '0.05', number: true })
          : '—'),
        el('td', { class: 'muted' }, factor.key || '—')))))));
}

async function unlockReference() {
  const password = window.prompt('Password to edit the reference tables:');
  if (password === null) return;
  try {
    await api('/api/reference/unlock', { method: 'POST', body: { password } });
    state.status = await api('/api/status');
    renderReference();
    toast('Scoring rules unlocked.', 'ok');
  } catch (error) {
    toast(error.message, 'bad');
  }
}

async function lockReference() {
  await api('/api/reference/lock', { method: 'POST' });
  state.status = await api('/api/status');
  state.referenceDraft = null;
  state.reference = await api('/api/reference');
  renderReference();
}

async function saveReference() {
  try {
    const result = await api('/api/reference', {
      method: 'PUT', body: state.referenceDraft,
    });
    markSaved(result.save);
    toast(`Saved ${result.project_types} types, ${result.credit_steps} steps `
      + `and ${result.factors} scorecard factor(s).`, 'ok');
    state.referenceDraft = null;
    state.reference = await api('/api/reference');
    await refreshAll();
    renderReference();
  } catch (error) {
    toastError(error);
  }
}

/* ------------------------------------------------------------- wiring */

async function refreshAll() {
  const status = await api('/api/status');
  state.status = status;
  if (!status.open) { showShell(false); await renderChooser(); return; }

  const yearParam = state.year === null ? 'all' : state.year;
  // Everything the first screen needs is asked for at once, not in turn.
  const [overview, projects, people, firstReport] = await Promise.all([
    api(`/api/overview?year=${yearParam}`),
    api('/api/projects'),
    // Grades and teams, for the formation on the Overview. Without them the
    // team still shows, in one row.
    api('/api/people').catch(() => ({ people: [] })),
    state.report ? null : api('/api/reports?period=year'),
  ]);
  state.overview = overview;
  state.people = people.people || [];
  state.targets = people.targets || {};
  state.projects = projects.projects;
  state.projectMetrics = projects.metrics;
  state.projectDrawings = new Map((projects.drawings || []).map((d) => [d.number, d]));

  $('#unit-title').textContent = status.unit ? status.unit.name : 'Selecao+';
  document.title = status.unit ? `${status.unit.name} · Selecao+` : 'Selecao+';
  // The file lives on the server now, so its path is nobody's business but
  // the administrator's; what a person needs is which unit they are in.
  $('#workbook-path').textContent =
    `${(state.me || {}).display_name || ''}${state.me ? ' · ' : ''}`
    + `${status.projects} project(s) · ${status.deliverables} deliverable(s)`;
  $('#workbook-path').title = 'Switch unit to open another one';
  // Every change is written as it is made.
  markSaved({ saved: true });

  renderTimesheets();
  renderProjects();
  renderReference();
  await setupReports(firstReport);
  if (state.team) await loadTeam();
  if (state.tasks) await loadTasks();
  if (window.planner) window.planner.afterRefresh();
  if (window.checkins) window.checkins.summary();
  if (window.bringin) window.bringin.startHere();
}

async function setupReports(prefetched) {
  const periods = state.report ? state.report.periods : null;
  if (!periods) {
    // First load: fetch once to learn which years the workbook covers.
    const first = prefetched || await api('/api/reports?period=year');
    state.report = first;
    state.year = first.period.year;
    if (!state.reportMember) state.reportMember = first.engineers[0];
    const yearSelect = $('#report-year');
    setChildren(yearSelect, ...first.periods.years.map(
      (y) => el('option', { value: y }, y)));
    yearSelect.value = String(first.periods.plan_year);
    setChildren($('#report-quarter'), ...first.periods.quarters.map(
      (q) => el('option', { value: q }, q)));
    $('#report-quarter-field').hidden = true;
    renderReports();
    renderOverview();
  } else {
    await loadReport();
    renderOverview();
  }
}

function switchView(view) {
  if (view === 'team' && !state.team) loadTeam();
  if (view === 'tasks' && !state.tasks) loadTasks();
  if (view === 'admin') loadAdmin();
  if (view === 'resourcing') loadResourcing();
  if (view === 'planner' && window.planner) window.planner.load();
  if (view === 'checkins' && window.checkins) window.checkins.load();
  if (view === 'weekly' && window.weekly) window.weekly.load();
  if (view === 'growth' && window.growth) window.growth.load();
  if (view === 'budgets' && window.budgets) window.budgets.load();
  if (view === 'guide' && window.guide) window.guide.load();
  if (view === 'video' && window.video) window.video.load();
  if (view === 'bringin' && window.bringin) window.bringin.load();
  if (view === 'team' && window.showcase) window.showcase.teamCards();
  for (const tab of $$('.tab')) tab.classList.toggle('is-active', tab.dataset.view === view);
  for (const section of $$('.view')) {
    section.classList.toggle('is-active', section.id === `view-${view}`);
  }
  if (view !== 'projects') closeDetail();
}

function wire() {
  for (const tab of $$('.tab')) {
    tab.addEventListener('click', () => switchView(tab.dataset.view));
  }
  $('#overview-year').addEventListener('change', async (event) => {
    // One year drives both the portfolio figures and the workload charts, so
    // the page can never show one year's effort beside another's budget.
    const value = event.target.value;
    state.year = value === 'all' ? null : Number(value);
    const query = value === 'all' ? 'period=all' : `period=year&year=${value}`;
    [state.overview, state.report] = await Promise.all([
      api(`/api/overview?year=${value}`),
      api(`/api/reports?${query}`),
    ]);
    $('#report-period').value = value === 'all' ? 'all' : 'year';
    if (value !== 'all') $('#report-year').value = value;
    renderOverview();
    renderTimesheets();
    renderReports();
  });
  $('#project-search').addEventListener('input', renderProjects);
  $('#project-filter').addEventListener('change', renderProjects);
  $('#project-status-filter').addEventListener('change', renderProjects);
  $('#btn-new-project').addEventListener('click', newProject);
  $('#btn-ts-check').addEventListener('click', checkTimesheetFile);
  $('#btn-nightly-kit').addEventListener('click', downloadNightlyKit);
  $('#btn-nightly-stop').addEventListener('click', stopNightly);
  $('#btn-nightly-save').addEventListener('click', saveNightlySource);
  $('#btn-nightly-team').addEventListener('click', downloadTeamKit);
  $('#btn-add-engineer').addEventListener('click', () => openEngineerModal(null));
  $('#btn-add-task').addEventListener('click', () => openTaskModal(null));
  $('#btn-task-settings').addEventListener('click', openWorkingDayModal);
  $('#btn-task-submissions').addEventListener('click', openSubmissionModal);
  $('#btn-task-meeting').addEventListener('click', openMeetingModal);
  for (const id of ['#task-engineer', '#task-project', '#task-status-filter',
    '#task-show-done']) {
    $(id).addEventListener('change', () => renderTaskTable(state.tasks));
  }
  $('#task-search').addEventListener('input', () => renderTaskTable(state.tasks));
  $('#btn-new-unit').addEventListener('click', newUnit);
  $('#btn-signout-chooser').addEventListener('click', signOut);
  $('#btn-add-team').addEventListener('click', () => addTeam());
  $('#resourcing-year').addEventListener('change', (event) => {
    state.resourcingYear = event.target.value ? Number(event.target.value) : null;
    loadResourcing();
  });
  $('#btn-show-passwords').addEventListener('click', () => togglePasswords());
  $('#btn-new-account').addEventListener('click', () => newAccount());
  $('#btn-account-chooser').addEventListener('click', openAccountPanel);
  $('#btn-account').addEventListener('click', openAccountPanel);
  $('#unit-name').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') newUnit();
  });

  $('#btn-change').addEventListener('click', async () => {
    await api('/api/units/close', { method: 'POST' });
    state.referenceDraft = null;
    state.detail = null;
    showShell(false);
    await renderChooser();
  });
  // reports
  $('#report-period').addEventListener('change', () => {
    $('#report-quarter-field').hidden = $('#report-period').value !== 'quarter';
    $('#report-year').disabled = $('#report-period').value === 'all';
    loadReport();
  });
  $('#report-year').addEventListener('change', loadReport);
  $('#report-quarter').addEventListener('change', loadReport);
  $('#btn-print').addEventListener('click', () => window.print());

  $('#modal-close').addEventListener('click', closeModal);
  $('#modal-cancel').addEventListener('click', closeModal);
  $('#modal-submit').addEventListener('click', async () => {
    if (!modalSubmit) return;
    const button = $('#modal-submit');
    button.disabled = true;
    try {
      await modalSubmit();
      closeModal();
    } catch (error) {
      showModalErrors(error.errors || [error.message]);
    } finally {
      button.disabled = false;
    }
  });
  $('#modal-form').addEventListener('submit', (e) => e.preventDefault());
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('#modal-backdrop').hidden) closeModal();
  });
}

(async function start() {
  wire();
  try {
    const who = await api('/api/auth/me');
    if (!who.user) { window.location.href = `${BASE}/login.html`; return; }
    state.me = who.user;
    state.site = who.site || null;
    applySite();
    const status = await api('/api/status');
    state.status = status;
    if (status.open) await enterApp();
    else { showShell(false); await renderChooser(); }
  } catch (error) {
    document.body.prepend(el('div', { class: 'msg msg-bad', style: 'margin:20px' },
      `Could not start: ${error.message}`));
  } finally {
    voyage.ready();
  }
})();

/* ------------------------------------------------------------- reports */

// Reports answers "how is each person scoring?", so it opens on the
// scorecard; the team's dials are Overview's answer and wait under Dashboard.
const REPORT_VIEWS = [
  ['scorecard', 'Scorecard'],
  ['engineers', 'Each person\'s figures'],
  ['member', 'One person'],
  ['dashboard', 'Team totals'],
  ['review', 'Summary for management'],
];

state.report = null;
state.reportView = 'scorecard';
state.reportMember = null;

function num(value, digits = 2) {
  return value === null || value === undefined ? '—' : Number(value).toFixed(digits);
}

/** A table under every chart: the light-mode series colours sit below 3:1, so
 *  the numbers have to be readable without relying on the colour. */
function table(headers, rows, opts = {}) {
  const numeric = opts.numeric || [];
  // A KPI matrix reads across: its rows are measures, not records, so it is
  // neither sorted nor cut short.
  return el('div', { class: 'table-wrap' }, el('table', { 'data-plain': opts.plain || null },
    el('thead', {}, el('tr', {}, headers.map((h, i) =>
      el('th', { class: numeric.includes(i) ? 'num' : '' }, h)))),
    el('tbody', {}, rows.map((row) => el('tr', { class: row.__class || '' },
      row.cells.map((cell, i) =>
        el('td', { class: numeric.includes(i) ? 'num' : (cell && cell.wide ? 'wide' : '') },
          cell && cell.node ? cell.node : cell)))))));
}

/** Columns that leave no card stranded on a row of its own. */
function balancedColumns(count) {
  if (count <= 6) return count;
  return count % 4 === 0 ? 4 : count % 3 === 0 ? 3 : 4;
}

function kpiCards(items) {
  return el('div', {
    class: 'cards cards-balanced', style: `--cols:${balancedColumns(items.length)}`,
  }, items.map(([label, value, sub, cls]) => figureCard(label, value, sub, cls)));
}

async function loadReport() {
  const period = $('#report-period').value;
  const year = $('#report-year').value;
  const quarter = $('#report-quarter').value;
  const query = period === 'all' ? 'period=all'
    : `period=${period}&year=${year}${period === 'quarter' ? `&quarter=${quarter}` : ''}`;
  state.report = await api(`/api/reports?${query}`);
  if (!state.reportMember) state.reportMember = state.report.engineers[0];
  renderReports();
}

function renderReports() {
  const data = state.report;
  if (!data) return;

  setChildren($('#report-subtabs'), ...REPORT_VIEWS.map(([key, label]) =>
    el('button', {
      class: `subtab ${state.reportView === key ? 'is-active' : ''}`, type: 'button',
      onclick: () => { state.reportView = key; renderReports(); },
    }, label)));

  setChildren($('#report-header'), 
    el('div', { class: 'print-head' },
      el('h1', {}, data.unit ? data.unit.name : 'Selecao+'),
      el('p', {}, `${REPORT_VIEWS.find(([k]) => k === state.reportView)[1]}`
        + ` · ${data.period.label} · as at ${fmt.date(data.as_at)}`)));

  const body = $('#report-body');
  const views = {
    dashboard: renderDashboard, engineers: renderEngineerKpis,
    member: renderTeamMember, scorecard: renderScorecard, review: renderReview,
  };
  setChildren(body, views[state.reportView](data));
}

/* -- Dashboard ---------------------------------------------------------- */

/** A colour per status, fixed by the register's own status order so a status
 *  keeps the same colour across every chart and period. */
function statusColor(status) {
  const order = (state.reference && state.reference.statuses) || [];
  const index = order.indexOf(status);
  return `var(--series-${(index < 0 ? 0 : index % 6) + 1})`;
}

/** A colour per engineer, fixed by the team's order on Work Calendar. */
function engineerColor(name) {
  const order = state.report ? state.report.engineers
    : Object.keys((state.overview && state.overview.engineers) || {});
  const index = order.indexOf(name);
  return `var(--series-${(index < 0 ? 0 : index % 6) + 1})`;
}

function renderDashboard(data) {
  const t = data.team;
  const statuses = data.by_status;
  return el('div', {},
    el('h3', { class: 'report-title' }, `Team totals · ${data.period.label}`),
    kpiCards([
      ['Planned MM', num(t.planned_mm), 'full period plan'],
      ['Actual MM', num(t.actual_mm), 'what was burned'],
      ['Earned MM', num(t.earned_mm), 'value delivered'],
      ['Profit / (loss)', num(t.profit_mm), 'earned − actual', tone.amount(t.profit_mm)],
      ['Busy on real work', fmt.pct(t.utilisation),
        `projects and proposals ${countedTo(data).short}; 85 to 105% is right${notFilled(t, '; ')}`,
        tone.utilisation(t.utilisation)],
      ['Efficiency (CPI)', fmt.ratio(t.cpi),
        t.cpi >= 1 ? 'earning above cost' : 'earning below cost', tone.cpi(t.cpi)],
      ['Plan adherence', fmt.pct(t.plan_adherence),
        `vs ${num(t.planned_to_date_mm)} MM planned to date`,
        tone.target(t.plan_adherence)],
      ['Active projects', fmt.int(t.projects_active),
        `${t.projects_not_started} not started · ${t.projects_live} live`],
    ]),

    el('div', { class: 'report-grid' },
      el('section', { class: 'panel' },
        charts.donut(statuses.map((s) => ({
          label: s.status, value: s.budget_mm, color: statusColor(s.status) })), {
          title: 'Budget by project status',
          note: 'projects live in this period', unit: 'MM',
        })),
      el('section', { class: 'panel' },
        charts.donut(statuses.map((s) => ({
          label: s.status, value: s.actual_mm, color: statusColor(s.status) })), {
          title: 'Effort spent by project status',
          note: 'actual MM booked in this period', unit: 'MM',
        }))),

    el('section', { class: 'panel' },
      el('h3', {}, 'Portfolio by status'),
      el('p', { class: 'muted' },
        'Only projects live in this period, which is why these total less than '
        + 'the headline figures above. Those cover every project in the register.'),
      table(['Status', 'Projects', 'Budget MM', 'Planned MM', 'Actual MM',
             'Earned MM', 'Remaining MM', 'In scope?'],
        statuses.map((s) => ({
          cells: [s.status, fmt.int(s.projects), num(s.budget_mm), num(s.planned_mm),
                  num(s.actual_mm), num(s.earned_mm), num(s.remaining_mm),
                  s.in_scope ? 'Yes' : '—'],
        })).concat([{
          __class: 'total-row',
          cells: ['TOTAL (live in period)',
            fmt.int(statuses.reduce((a, s) => a + s.projects, 0)),
            num(statuses.reduce((a, s) => a + s.budget_mm, 0)),
            num(statuses.reduce((a, s) => a + s.planned_mm, 0)),
            num(statuses.reduce((a, s) => a + s.actual_mm, 0)),
            num(statuses.reduce((a, s) => a + s.earned_mm, 0)),
            num(statuses.reduce((a, s) => a + s.remaining_mm, 0)), ''],
        }]), { numeric: [1, 2, 3, 4, 5, 6] })),

    el('section', { class: 'panel' },
      el('h3', {}, 'Project detail'),
      el('p', { class: 'muted' }, 'Projects live in the selected period.'),
      table(['Project', 'Status', 'Budget', '% compl.', 'Planned', 'Actual',
             'Earned', 'CPI', 'Cost at compl.', 'Remaining', 'Profit'],
        data.projects.filter((p) => p.live)
          .sort((a, b) => (b.actual_mm || 0) - (a.actual_mm || 0))
          .map((p) => ({
            cells: [p.number, p.status, num(p.budget_mm),
              { node: progressCell(p.progress) },
              num(p.planned_mm), num(p.actual_mm), num(p.earned_mm),
              p.cpi === null ? '—' : toned(p.cpi, tone.cpi, fmt.ratio),
              num(p.cost_at_completion_mm), num(p.remaining_mm),
              toned(p.lifetime_profit_mm, tone.amount, num)],
          })), { numeric: [2, 3, 4, 5, 6, 7, 8, 9, 10] })));
}

/* -- Engineer KPIs ------------------------------------------------------ */

function renderEngineerKpis(data) {
  const names = data.engineers;
  const per = data.per_engineer;
  const rows = [
    ['Actual MM booked', 'actual_mm', num, null],
    ['Planned MM to date', 'planned_to_date_mm', num, null],
    ['Earned MM', 'earned_mm', num, null],
    ['Profit / (loss) MM', 'profit_mm', num, tone.amount],
    ['Capacity MM to date', 'capacity_to_date_mm', num, null],
    ['Busy on real work', 'utilisation', fmt.pct, tone.utilisation],
    ['Days not filled in yet', 'days_not_filled', fmt.int, null],
    ['Plan adherence', 'plan_adherence', fmt.pct, tone.target],
    ['Efficiency (CPI)', 'cpi', fmt.ratio, tone.cpi],
    ['Type-weighted earned MM', 'type_weighted_earned_mm', num, null],
    ['Type-weighted CPI', 'type_weighted_cpi', fmt.ratio, tone.cpi],
    ['Share of team time', 'share_of_team_time', fmt.pct, null],
    ['Remaining on hand', 'remaining_mm', num, null],
    ['Projects worked', 'projects_worked', (v) => fmt.int(v), null],
    ['Average MM per project', 'average_mm_per_project', num, null],
    // Hours never show how much of the work had to be done again.
    ['Submissions made', 'submissions', (v) => fmt.int(v), null],
    ['Resubmissions to finalise', 'revisions', (v) => fmt.int(v), null],
    ['Resubmissions per submission', 'revisions_per_submission',
      (v) => (v === null || v === undefined ? '—' : Number(v).toFixed(2)),
      // Fewer is better, so the usual "under target is bad" tone is inverted.
      (v) => (v === null || v === undefined ? '' : v <= 0.5 ? 'ok'
        : v <= 1.5 ? 'warn' : 'bad')],
    ['Right first time', 'first_time_right', fmt.pct,
      (v) => (v === null || v === undefined ? '' : v >= 0.7 ? 'ok'
        : v >= 0.4 ? 'warn' : 'bad')],
  ];

  const worked = {};
  for (const name of names) {
    for (const project of per[name].projects) {
      worked[project.number] = worked[project.number]
        || { number: project.number, name: project.name, status: project.status, by: {} };
      worked[project.number].by[name] = project.actual_mm;
    }
  }
  const workedRows = Object.values(worked)
    .map((p) => ({ ...p, total: names.reduce((s, n) => s + (p.by[n] || 0), 0) }))
    .sort((a, b) => b.total - a.total);

  return el('div', {},
    el('h3', { class: 'report-title' }, `Each person's figures · ${data.period.label}`),
    el('div', { class: 'report-grid' },
      el('section', { class: 'panel' },
        charts.groupedBars(names, [
          { label: 'Planned to date', values: names.map((n) => per[n].planned_to_date_mm) },
          { label: 'Actual', values: names.map((n) => per[n].actual_mm) },
          { label: 'Earned', values: names.map((n) => per[n].earned_mm) },
        ], { title: 'Planned, actual and earned', note: 'man-months' })),
      el('section', { class: 'panel' },
        charts.groupedBars(names, [
          { label: 'Actual MM', values: names.map((n) => per[n].actual_mm) },
        ], {
          title: 'Effort against capacity',
          note: 'the dashed line is capacity to date',
          target: Math.max(...names.map((n) => per[n].capacity_to_date_mm || 0)),
        }))),

    el('section', { class: 'panel' },
      el('h3', {}, 'KPIs by engineer'),
      kpiTable(data, rows, { scores: true })),

    el('section', { class: 'panel' },
      el('h3', {}, 'Who worked on what'),
      el('p', { class: 'muted' }, 'Actual MM booked in the period.'),
      table(['Project', 'Status', ...names, 'Total'],
        workedRows.map((p) => ({
          cells: [p.number, p.status, ...names.map((n) => num(p.by[n] || 0)),
            num(p.total)],
        })), { numeric: names.map((_n, i) => i + 2).concat([names.length + 2]) })));
}

/** The KPI grid used by both Engineer KPIs and Management Review.
 *
 *  ``scores`` adds the weighted scorecard total as a closing row, so the table
 *  ends on who is ahead rather than leaving the reader to work it out.
 */
function kpiTable(data, rows, { scores = false } = {}) {
  const names = data.engineers;
  const per = data.per_engineer;
  const body = rows.map(([label, key, format, toneOf]) => ({
    cells: [label,
      ...names.map((n) => (toneOf
        ? toned(per[n][key], toneOf, format)
        : format(per[n][key]))),
      (toneOf ? toned(teamValue(data, key), toneOf, format)
        : format(teamValue(data, key)))],
  }));

  if (scores) {
    const totals = (data.scorecard && data.scorecard.totals) || {};
    const best = Math.max(...names.map((n) => totals[n] || 0));
    body.push({
      __class: 'total-row',
      cells: ['Weighted score (out of 100)',
        ...names.map((n) => el('span', {
          class: `v-${tone.score(totals[n])}`,
          title: (totals[n] || 0) >= best ? 'best in the team' : '',
        }, `${num(totals[n], 1)}${(totals[n] || 0) >= best ? ' \u2605' : ''}`)),
        '—'],
    });
  }
  return table(['KPI', ...names, 'Team'], body,
    { numeric: names.map((_n, i) => i + 1).concat([names.length + 1]), plain: true });
}

function teamValue(data, key) {
  const per = data.per_engineer;
  const names = data.engineers;
  const sum = (k) => names.reduce((a, n) => a + (per[n][k] || 0), 0);
  const projects = () => new Set(names.flatMap((n) => per[n].projects.map((p) => p.number))).size;
  if (['utilisation', 'plan_adherence', 'cpi', 'days_not_filled'].includes(key)) return data.team[key];
  if (key === 'type_weighted_cpi') {
    return sum('actual_mm') ? sum('type_weighted_earned_mm') / sum('actual_mm') : null;
  }
  if (key === 'share_of_team_time') return 1;
  if (key === 'projects_worked') return projects();
  if (key === 'average_mm_per_project') {
    const count = projects();
    return count ? sum('actual_mm') / count : null;
  }
  // Rates, not totals: adding "0.5 each" across three people is meaningless.
  // A shared submission counts once per person on it, which is what weighting
  // the team rate by who was actually involved amounts to.
  if (key === 'revisions_per_submission') {
    return sum('submissions') ? sum('revisions') / sum('submissions') : null;
  }
  if (key === 'first_time_right') {
    if (!sum('submissions')) return null;
    const right = names.reduce(
      (a, n) => a + (per[n].first_time_right || 0) * (per[n].submissions || 0), 0);
    return right / sum('submissions');
  }
  return sum(key);
}

/* -- Team Member -------------------------------------------------------- */

function renderTeamMember(data) {
  const names = data.engineers;
  const chosen = names.includes(state.reportMember) ? state.reportMember : names[0];
  const person = data.per_engineer[chosen];
  const quarters = data.quarterly;

  return el('div', {},
    el('div', { class: 'report-head' },
      el('h3', { class: 'report-title' }, `${chosen} · ${data.period.label}`),
      el('div', { class: 'subtabs no-print' }, names.map((name) =>
        el('button', {
          class: `subtab ${name === chosen ? 'is-active' : ''}`, type: 'button',
          onclick: () => { state.reportMember = name; renderReports(); },
        }, name)))),

    kpiCards([
      ['Actual MM', num(person.actual_mm), `${person.projects_worked} project(s) worked`],
      ['Earned MM', num(person.earned_mm), 'value delivered'],
      ['Busy on real work', fmt.pct(person.utilisation),
        (person.hours ? hoursSplit(person.hours) : `projects and proposals ${countedTo(data).short}`)
          + notFilled(person, ' · '),
        tone.utilisation(person.utilisation, chosen)],
      ['Efficiency (CPI)', fmt.ratio(person.cpi), 'earned ÷ actual',
        tone.cpi(person.cpi)],
      ['Plan adherence', fmt.pct(person.plan_adherence),
        `vs ${num(person.planned_to_date_mm)} MM planned`,
        tone.target(person.plan_adherence)],
      ['Remaining on hand', num(person.remaining_mm), 'still allocated'],
    ]),

    el('div', { class: 'report-grid' },
      el('section', { class: 'panel' },
        charts.donut(person.projects.map((p) => ({ label: p.number, value: p.actual_mm })), {
          title: `Where ${chosen}'s time went`, note: 'actual MM by project', unit: 'MM',
        })),
      el('section', { class: 'panel' },
        charts.stackedColumns(quarters.map((q) => q.label),
          names.map((name) => ({
            label: name, color: engineerColor(name),
            values: quarters.map((q) => q[name]),
          })),
          { title: 'Team effort by quarter', note: 'actual MM booked' }))),

    el('section', { class: 'panel' },
      el('h3', {}, `Projects ${chosen} worked on`),
      person.projects.length
        ? table(['Project', 'Name', 'Status', 'Actual MM', 'Share of their time'],
            person.projects.map((p) => ({
              cells: [p.number, { node: el('span', {}, p.name), wide: true }, p.status,
                num(p.actual_mm),
                fmt.pct(person.actual_mm ? p.actual_mm / person.actual_mm : null)],
            })), { numeric: [3, 4] })
        : el('div', { class: 'empty' }, `No hours booked by ${chosen} in this period.`)));
}

/* -- Scorecard ---------------------------------------------------------- */

function renderScorecard(data) {
  const board = data.scorecard;
  const names = data.engineers;

  return el('div', {},
    el('h3', { class: 'report-title' }, `Team scorecard · ${data.period.label}`),
    el('p', { class: 'muted' },
      'A weighted ranking. "Higher is better" factors score against the best '
      + 'performer; target factors score 100 on target and fall away either side.'),

    el('div', { class: 'report-grid' },
      el('section', { class: 'panel' },
        charts.scoreBars(board.ranking.map((r) => ({
          label: r.engineer, value: r.score, color: engineerColor(r.engineer),
        })), { title: 'Weighted score', note: 'out of 100' })),
      el('section', { class: 'panel' },
        charts.groupedBars(names, board.factors.map((f) => ({
          label: f.factor.replace(/\s*\(.*\)/, ''),
          values: names.map((n) => f.scores[n]),
        })).slice(0, 3), { title: 'Top-weighted factors', note: 'normalised score', unit: '' }))),

    el('section', { class: 'panel' },
      el('h3', {}, 'Ranking'),
      table(['Rank', 'Engineer', 'Weighted score', 'Strongest factor', 'Weakest factor'],
        board.ranking.map((r) => ({
          cells: [r.rank <= 3
            ? { node: el('span', { class: `rank-medal rank-${r.rank}` }, String(r.rank)) } : r.rank, r.engineer,
            toned(r.score, tone.score, (v) => num(v, 1)),
            { node: el('span', {}, r.strongest), wide: true },
            { node: el('span', {}, r.weakest), wide: true }],
        })), { numeric: [0, 2] })),

    el('section', { class: 'panel' },
      el('h3', {}, 'How the score is made up'),
      table(['Factor', 'Weight', 'Scored', ...names.map((n) => `${n} value`),
             ...names.map((n) => `${n} score`)],
        board.factors.map((f) => ({
          cells: [f.factor, fmt.pct0(f.weight),
            f.direction === 'higher' ? 'vs best' : `target ${f.target}`,
            ...names.map((n) => num(f.values[n])),
            ...names.map((n) => num(f.scores[n], 1))],
        })), { numeric: [1, ...names.map((_n, i) => i + 3),
                         ...names.map((_n, i) => i + 3 + names.length)] })));
}

/* -- Management Review -------------------------------------------------- */

function renderReview(data) {
  const t = data.team;
  const names = data.engineers;
  const per = data.per_engineer;
  const mix = data.delivery_mix;
  const issues = data.issues || [];

  return el('div', {},
    el('h3', { class: 'report-title' }, `Summary for management · ${data.period.label}`),
    kpiCards([
      ['Planned MM', num(t.planned_mm), 'what we said we would burn'],
      ['Actual MM', num(t.actual_mm), 'what we actually burned'],
      ['Earned MM', num(t.earned_mm), 'value delivered'],
      ['Profit / (loss)', num(t.profit_mm), 'earned − actual', tone.amount(t.profit_mm)],
      ['Busy on real work', fmt.pct(t.utilisation),
        `projects and proposals ${countedTo(data).short}${notFilled(t, '; ')}`,
        tone.utilisation(t.utilisation)],
      ['Plan adherence', fmt.pct(t.plan_adherence), 'actual vs planned to date',
        tone.target(t.plan_adherence)],
    ]),

    el('div', { class: 'report-grid' },
      el('section', { class: 'panel' },
        charts.donut(names.map((n) => ({
          label: n, value: per[n].actual_mm, color: engineerColor(n) })), {
          title: 'Share of team time booked', note: 'actual MM by engineer', unit: 'MM',
        })),
      el('section', { class: 'panel' },
        charts.groupedBars(names, [
          { label: 'Actual MM', values: names.map((n) => per[n].actual_mm) },
          { label: 'Earned MM', values: names.map((n) => per[n].earned_mm) },
        ], { title: 'Effort against value delivered', note: 'man-months' }))),

    el('section', { class: 'panel' },
      el('h3', {}, 'Team KPIs'),
      kpiTable(data, [
        ['Actual MM booked', 'actual_mm', num, null],
        ['Planned MM to date', 'planned_to_date_mm', num, null],
        ['Earned MM', 'earned_mm', num, null],
        ['Profit / (loss) MM', 'profit_mm', num, tone.amount],
        ['Busy on real work', 'utilisation', fmt.pct, tone.utilisation],
        ['Days not filled in yet', 'days_not_filled', fmt.int, null],
        ['Plan adherence', 'plan_adherence', fmt.pct, tone.target],
        ['Type-weighted CPI', 'type_weighted_cpi', fmt.ratio, tone.cpi],
        ['Average type factor', 'average_type_factor', (v) => num(v, 2), null],
        ['Remaining on hand', 'remaining_mm', num, null],
      ], { scores: true })),

    el('section', { class: 'panel' },
      el('h3', {}, 'Where the hours went'),
      el('p', { class: 'muted' },
        `Where the delivered hours came from over ${data.period.label.toLowerCase()}.`),
      table(['Source', 'Hours', 'Man-months', 'Share'],
        mix.map((row) => ({
          cells: [row.source, fmt.hours(row.hours), num(row.man_months),
            fmt.pct(row.share)],
        })), { numeric: [1, 2, 3] })),

    el('section', { class: 'panel' },
      el('h3', {}, 'Gaps in the project list'),
      issues.length
        ? el('div', {}, issues.map((issue) => el('div', {
            class: `msg msg-${issueTone(issue.level)}`,
          }, el('strong', {}, `${issue.where}: `), dayFirstText(issue.message))))
        : el('div', { class: 'msg msg-ok' },
            'Every project accounts for 100% of its scope and every deliverable '
            + 'splits 100% between the team.')));
}

/* ---------------------------------------------------------------- team */

state.team = null;

async function loadTeam() {
  const [team, access, me, roster] = await Promise.all([
    api('/api/team'),
    api('/api/team/access').catch(() => ({ members: [] })),
    api('/api/team/me').catch(() => ({ me: '' })),
    api('/api/people').catch(() => ({ people: [], grades: [] })),
  ]);
  state.team = team;
  state.access = access;
  state.myself = me.me || '';
  state.teamRoster = roster;
  renderTeam();
}

function renderTeam() {
  const data = state.team;
  if (!data) return;
  const years = data.years || [];
  setChildren($('#team-body'), 
    el('div', { class: 'msg msg-info' },
      'Adding someone gives them a KPI line, a share of any deliverable and a '
      + 'row in the availability table. Anybody new on a timesheet export is '
      + 'added for you.'),

    teamUseChart(data),

    el('div', { class: 'table-wrap' }, el('table', {},
      el('thead', {}, el('tr', {},
        ['#', 'Engineer', 'Name on the timesheet', 'Hours / month',
         ...years.map(String), 'Timesheet rows', 'Last 12 months', 'Their sign-in', '']
          .map((h, i) =>
          el('th', { class: i === 0 || (i >= 3 && i < years.length + 5) ? 'num' : '' }, h)))),
      el('tbody', {}, data.engineers.map(
        (person, position) => engineerRow(person, position, years))))),

    el('p', { class: 'muted' },
      'A sign-in lets that person see their own workload, projects, hours and '
      + 'tasks, and nothing else in the unit. They cannot change anything.'));
}

/** How much of each person's hours went on booked work over the last year. */
function teamUseChart(data) {
  const rows = data.engineers.map((person) => {
    const months = monthsOf(state.overview, person.short_name).slice(-12);
    const booked = months.reduce((sum, m) => sum + (m.total || 0), 0);
    const capacity = months.reduce((sum, m) => sum + (m.capacity || 0), 0);
    return { label: person.short_name, value: capacity ? (booked / capacity) * 100 : 0,
      color: engineerColor(person.short_name) };
  }).filter((row) => row.value > 0);
  if (!rows.length) return null;
  return el('section', { class: 'panel' }, charts.scoreBars(rows, {
    title: 'Hours booked against hours available',
    note: 'The last twelve months of timesheets, per person. Past 100% is overtime.',
    max: 100, suffix: '%',
  }));
}

function engineerRow(person, position, years) {
  const actions = el('div', { class: 'row-actions' },
    el('button', {
      class: 'btn btn-sm', type: 'button',
      onclick: () => openEngineerModal(person),
    }, 'Edit'),
    el('button', {
      class: 'btn btn-sm btn-danger', type: 'button',
      onclick: () => removeEngineer(person),
    }, 'Remove'));

  return el('tr', {},
    el('td', { class: 'num muted', title: `slot ${person.slot}` }, position + 1),
    el('td', {}, el('span', { class: 'eng-name' },
      el('span', {
        class: 'swatch',
        style: `background:var(--series-${(person.slot % 6) + 1})`,
      }),
      el('b', {}, person.short_name),
      person.short_name === state.myself
        ? el('span', { class: 'pill pill-ok', title: 'You' }, 'You') : null)),
    el('td', { class: 'code' }, person.pattern),
    el('td', { class: 'num' }, fmt.int(person.available_hours)),
    ...years.map((year) => el('td', { class: 'num' },
      fmt.pct0((person.availability || {})[year]))),
    el('td', { class: 'num' },
      el('span', {}, fmt.int(timesheetRows(person)))),
    el('td', { class: 'spark-cell' }, engineerSpark(person.short_name)),
    el('td', {}, accessCell(person)),
    el('td', {}, actions));
}

/** Rows held for this engineer. Once a unit keeps its timesheet in the
 *  database the sheet itself is empty, so the data check's count is the one
 *  that means something. */
function timesheetRows(person) {
  const check = state.overview && state.overview.data_check;
  const own = check && check.source === 'database'
    ? (check.per_engineer || {})[person.short_name] : null;
  return own ? own.all_time_rows : person.rows;
}

/** A person's last twelve months of booked hours, small enough for a row. */
function engineerSpark(name) {
  const months = monthsOf(state.overview, name).slice(-12);
  if (months.length < 2) return el('span', { class: 'muted' }, '—');
  const e = ((state.overview && state.overview.engineers) || {})[name] || {};
  return charts.sparkline(months.map((m) => m.total), {
    labels: months.map((m) => shortMonth(m.month)),
    target: e.available_hours_per_month || null,
    color: engineerColor(name), width: 120, height: 26,
  });
}

/** Who, if anyone, signs in as this engineer. */
function accessCell(person) {
  const granted = ((state.access || {}).members || []).find(
    (m) => m.engineer === person.short_name);
  const email = ((state.access || {}).emails || {})[person.short_name];
  if (!granted && email && state.site) {
    return el('div', { class: 'who' },
      el('span', { class: 'muted', title: `linked when ${email} signs in` },
        'Waiting for first sign-in'));
  }
  if (!granted) {
    return el('button', {
      class: 'btn btn-sm', type: 'button',
      onclick: () => openAccessModal(person),
    }, 'Give a sign-in');
  }
  return el('div', { class: 'who' },
    el('span', { class: 'who-chip',
      title: `signs in as ${granted.site_login || granted.username}` },
      granted.display_name || granted.username),
    el('button', {
      class: 'btn btn-sm btn-ghost', type: 'button', title: 'Take the access away',
      onclick: () => revokeAccess(person, granted),
    }, '✕'));
}

/** Inside a larger site: access goes to somebody who signs in there. */
function openSiteAccessModal(person) {
  const people = ((state.access || {}).site || {}).people || [];
  const taken = new Set(((state.access || {}).members || [])
    .map((m) => m.site_key).filter(Boolean));
  const free = people.filter((p) => !taken.has(p.id));
  if (!free.length) {
    openPanel(`Give ${person.short_name} access`, el('div', {},
      el('p', {}, people.length
        ? 'Everybody who can open Selecao+ on this site already has access to '
          + 'this unit as somebody.'
        : 'Nobody else on this site has been given Selecao+ yet.'),
      el('p', { class: 'muted' },
        'Ask the administrator to make them an account with Selecao+ ticked. '
        + 'They will then be in this list, and need no password from you.')));
    return;
  }
  const guess = free.find((p) => (p.name || '').toLowerCase()
    .includes(person.short_name.toLowerCase()));
  openModal(`Give ${person.short_name} access`, [
    { name: 'person', label: 'Who is this on the site?', type: 'select', full: true,
      options: free.map((p) => ({ value: p.id,
        label: p.name && p.login && p.name !== p.login
          ? `${p.name} · ${p.login}` : (p.name || p.login) })),
      hint: 'everyone who can open Selecao+ on this site. They need no new '
        + 'password: they sign in as they always do, and see their own figures '
        + 'in this unit and nothing else.' },
  ], async () => {
    const body = { ...modalValues(), engineer: person.short_name };
    const result = await api('/api/team/access', { method: 'POST', body });
    closeModal();
    toast(`${result.user.display_name} now sees ${person.short_name}\u2019s own `
      + 'figures in this unit, and nothing else.', 'ok');
    await loadTeam();
  }, { person: (guess || free[0]).id });
}

function openAccessModal(person) {
  if (state.site) { openSiteAccessModal(person); return; }
  openModal(`Give ${person.short_name} a sign-in`, [
    { name: 'username', label: 'Username', full: true,
      hint: 'what they type to sign in: letters, digits, dot, dash, underscore' },
    { name: 'display_name', label: 'Their name', full: true },
    { name: 'password', label: 'Password', type: 'password', full: true,
      hint: 'leave blank and one is generated for you' },
  ], async () => {
    const body = { ...modalValues(), engineer: person.short_name };
    const result = await api('/api/team/access', { method: 'POST', body });
    closeModal();
    if (result.password) {
      window.alert(`${person.short_name} can now sign in.\n\n`
        + `Username: ${result.user.username}\nPassword: ${result.password}\n\n`
        + 'Write it down now. It cannot be read back. They see only their own '
        + 'figures, and can change nothing.');
    } else {
      toast(`${result.user.username} now signs in as ${person.short_name}.`, 'ok');
    }
    await loadTeam();
  }, {
    username: person.short_name.toLowerCase().replace(/[^a-z0-9._-]/g, ''),
    display_name: person.short_name,
  });
}

async function revokeAccess(person, granted) {
  if (!window.confirm(
    `Take away ${granted.display_name || granted.username}'s access as ${person.short_name}?\n\n`
    + 'The account stays, but it can no longer see this unit. If they were '
    + 'linked by their email, the email comes off too.')) return;
  try {
    await api(`/api/team/access/${granted.user_id}`, { method: 'DELETE' });
    toast('Access taken away.', 'ok');
    await loadTeam();
  } catch (error) {
    toastError(error);
  }
}

function openEngineerModal(person) {
  const years = state.team.years || [];
  const editing = Boolean(person);
  const roster = state.teamRoster || {};
  const grades = roster.grades || [];
  const known = editing
    ? (roster.people || []).find((p) => p.name === person.short_name) : null;
  const fields = [
    { name: 'short_name', label: 'Short name',
      hint: 'also names their timesheet sheet' },
    { name: 'pattern', label: 'Name on the timesheet',
      hint: 'matched against FullName in the export, e.g. *Nadia*' },
    { name: 'available_hours', label: 'Available hours per month',
      type: 'number', step: '1', min: '1' },
    ...(state.site ? [{
      name: 'email', label: 'Email', type: 'email', full: true,
      hint: 'the one they sign in with. They are linked to this row by '
        + 'themselves the first time they open Selecao+',
    }] : []),
    ...years.map((year) => ({
      name: `availability_${year}`, label: `Availability ${year} %`,
      type: 'number', step: '5', min: '0', max: '200',
    })),
    ...(editing && known && grades.length ? [{
      name: 'grade', label: 'Grade', type: 'select',
      hint: 'a Manager keeps time each day for leading the team',
      options: grades.map(([value, label]) => ({ value, label })),
    }] : []),
    ...(editing && known ? [{
      name: 'skills', label: 'Good at', full: true,
      hint: 'skills, with commas between, e.g. piles, sheet piles, Revit. Find (Ctrl K) then finds who knows what',
    }] : []),
    ...(editing ? [{
      name: 'is_me', label: 'This is me', type: 'select',
      hint: 'marks them as you across the unit',
      options: [{ value: 'no', label: 'No' }, { value: 'yes', label: 'Yes' }],
    }] : []),
  ];
  const values = editing ? {
    short_name: person.short_name, pattern: person.pattern,
    available_hours: person.available_hours,
    email: ((state.access || {}).emails || {})[person.short_name] || '',
    ...Object.fromEntries(years.map((y) => [
      `availability_${y}`, toPercent((person.availability || {})[y])])),
    grade: known ? known.grade : '',
    skills: known ? (known.skills || []).join(', ') : '',
    is_me: person.short_name === state.myself ? 'yes' : 'no',
  } : {
    available_hours: 185,
    ...Object.fromEntries(years.map((y) => [`availability_${y}`, 100])),
  };

  openModal(editing ? `Edit ${person.short_name}` : 'Add engineer', fields,
    async () => {
      const raw = modalValues();
      const body = {
        short_name: raw.short_name, pattern: raw.pattern,
        available_hours: raw.available_hours,
        availability: Object.fromEntries(years.map((y) => [
          y, fromPercent(raw[`availability_${y}`])])),
      };
      if (state.site) body.email = (raw.email || '').trim();
      const result = editing
        ? await api(`/api/team/${encodeURIComponent(person.short_name)}`,
            { method: 'PUT', body })
        : await api('/api/team', { method: 'POST', body });
      if (editing) {
        const name = result.engineer || person.short_name;
        const personChange = {};
        if (known && raw.grade && raw.grade !== known.grade) personChange.grade = raw.grade;
        if (known && (raw.skills || '') !== (known.skills || []).join(', ')) personChange.skills = raw.skills || '';
        if (Object.keys(personChange).length) {
          await api(`/api/people/${encodeURIComponent(name)}`,
            { method: 'PUT', body: personChange });
        }
        const wasMe = person.short_name === state.myself;
        if ((raw.is_me === 'yes') !== wasMe || (wasMe && name !== person.short_name)) {
          await api('/api/team/me', { method: 'PUT',
            body: { me: raw.is_me === 'yes' ? name : '' } });
        }
      }
      markSaved(result.save);
      toast(editing
        ? `${result.engineer} updated.`
        : `${result.engineer} added.`, 'ok');
      state.reportMember = null;
      await refreshAll();
      await loadTeam();
      if (window.showcase) window.showcase.teamCards();
    }, values);
}

async function removeEngineer(person) {
  if (!window.confirm(
    `Remove ${person.short_name} from this unit?\n\n`
    + 'They come out of every deliverable\'s split. Their '
    + `${fmt.int(person.rows)} timesheet rows stay, and still count toward `
    + 'the projects they were booked to.\n\nA dated copy of the unit is kept first.')) return;
  try {
    const result = await api(`/api/team/${encodeURIComponent(person.short_name)}`,
      { method: 'DELETE' });
    markSaved(result.save);
    toast(`${result.engineer} removed (${result.deliverables_cleared} `
      + 'deliverable split(s) cleared).', 'ok');
    state.reportMember = null;
    await refreshAll();
    await loadTeam();
  } catch (error) {
    toastError(error);
  }
}

/* --------------------------------------------------------------- tasks */
/*
 * The one tab that stands apart. Nothing here is read by the workbook: no
 * actual MM, no progress, no CPI. It is the plan — what has to be done, who
 * shares it, and whether it fits in the hours the days actually hold.
 */

async function loadTasks() {
  state.tasks = await api('/api/tasks');
  renderTasks();
}

function renderTasks() {
  const data = state.tasks;
  if (!data) return;

  fillFilter($('#task-engineer'), 'Everyone',
    data.engineers.map((name) => ({ value: name, label: name })));
  fillFilter($('#task-project'), 'Every project',
    data.projects.map((p) => ({ value: p.number, label: `${p.number} · ${p.name}` })));
  fillFilter($('#task-status-filter'), 'Any status',
    data.statuses.map((name) => ({ value: name, label: name })));

  renderTaskLoad(data);
  renderTaskTable(data);
}

/** Keep a filter's chosen value across a re-render. */
function fillFilter(select, allLabel, options) {
  const chosen = select.value;
  setChildren(select, 
    el('option', { value: 'all' }, allLabel),
    ...options.map((o) => el('option', { value: o.value }, o.label)));
  select.value = options.some((o) => o.value === chosen) ? chosen : 'all';
}

/** Who is overloaded, against the hours a working day actually holds. */
function renderTaskLoad(data) {
  const load = data.load;
  const settings = data.settings;
  const window_ = `${fmt.date(load.from)} → ${fmt.date(load.to)}`;
  const verdictTone = { overloaded: 'bad', 'on plan': 'ok', underloaded: 'warn' };

  setChildren($('#task-load'), el('section', { class: 'panel' },
    el('h3', {}, 'Who is loaded, and who is not'),
    el('p', { class: 'muted' },
      `Open work due in the next ${load.weeks} week(s), ${window_}, against `
      + `${fmt.int(load.working_days)} working days of `
      + `${num(load.hours_per_day)} hours (${settings.day_start} to ${settings.day_end}), `
      + `so ${fmt.hours(load.capacity_hours)} hours each. A shared task counts `
      + 'only its share against each person. Overdue work is counted too; '
      + 'anything past the window is not.'),
    el('div', { class: 'load-grid' },
      data.engineers.map((name) => {
        const e = load.per_engineer[name] || {};
        const pct = Math.round((e.load || 0) * 100);
        const tone_ = verdictTone[e.verdict] || '';
        return el('div', { class: 'load-card' },
          el('div', { class: 'load-head' },
            el('span', { class: 'eng-name' },
              el('span', { class: 'swatch', style: `background:${engineerColor(name)}` }),
              name),
            el('span', { class: `pill pill-${tone_ || 'info'}` }, e.verdict || '—')),
          el('span', { class: `progress-track ${tone_}`,
            style: 'width:100%;height:9px' },
            el('span', { style: `width:${Math.min(100, pct)}%` })),
          el('div', { class: 'load-figures' },
            el('span', {}, el('b', { class: tone_ ? `v-${tone_}` : '' },
              `${pct}%`), ' of capacity'),
            el('span', {}, `${fmt.hours(e.hours + e.overdue_hours)} h · `
              + `${num(e.days)} day(s)`)),
          el('div', { class: 'load-detail' },
            e.overtime_hours
              ? el('div', { class: 'v-bad' },
                  `${fmt.hours(e.overtime_hours)} h beyond the working day, `
                  + 'overtime, or work that has to move')
              : el('div', { class: 'muted' },
                  `${fmt.hours(e.spare_hours)} h still free`),
            el('div', { class: 'muted' },
              `${fmt.int(e.tasks)} due · ${fmt.int(e.overdue_tasks)} overdue`
              + ` · ${fmt.int(e.undated_tasks)} with no date`
              + ` · ${fmt.hours(e.later_hours)} h later on`),
            e.actual_hours
              ? el('div', { class: 'muted' },
                  `${fmt.hours(e.actual_hours)} h actually spent so far`)
              : null));
      })),
    load.unassigned.tasks
      ? el('div', { class: 'msg msg-warn' },
          `${fmt.int(load.unassigned.tasks)} task(s) worth `
          + `${fmt.hours(load.unassigned.hours)} h belong to nobody yet.`)
      : null));
}

function taskFilters() {
  return {
    engineer: $('#task-engineer').value,
    project: $('#task-project').value,
    status: $('#task-status-filter').value,
    search: $('#task-search').value.trim().toLowerCase(),
    showDone: $('#task-show-done').checked,
  };
}

function renderTaskTable(data) {
  const f = taskFilters();
  const rows = data.tasks.filter((t) => {
    if (!f.showDone && t.done) return false;
    if (f.engineer !== 'all' && !t.assignees.includes(f.engineer)) return false;
    if (f.project !== 'all' && t.project_number !== f.project) return false;
    if (f.status !== 'all' && t.status !== f.status) return false;
    if (!f.search) return true;
    return `${t.name} ${t.definition} ${t.deliverable_name} ${t.project_number}`
      .toLowerCase().includes(f.search);
  }).sort(taskOrder);

  const hidden = data.tasks.filter((t) => t.done).length;
  const statusPillFor = (status) => (
    status === 'Done' ? 'pill-ok'
      : status === 'Blocked' ? 'pill-bad'
        : status === 'In progress' ? 'pill-warn' : 'pill-info');

  const today = todayLocal();
  const count = (test) => data.tasks.filter(test).length;
  const strip = [
    ['Not started', count((t) => t.status === 'Not started'), 'info', 'Not started'],
    ['In progress', count((t) => t.status === 'In progress'), 'warn', 'In progress'],
    ['Blocked', count((t) => t.status === 'Blocked'), 'bad', 'Blocked'],
    ['Overdue', count((t) => !t.done && t.due && t.due < today), 'bad', null],
    ['Done', count((t) => t.done), 'ok', 'Done'],
  ];

  setChildren($('#task-body'), 
    el('div', { class: 'stat-strip' }, strip.map(([label, n, toneName, status]) =>
      el('button', {
        type: 'button',
        class: `stat stat-${toneName}${status && f.status === status ? ' is-active' : ''}`,
        disabled: !status,
        title: status ? `Show only ${label.toLowerCase()} tasks` : 'Past their due date and not done',
        onclick: status ? () => {
          const select = $('#task-status-filter');
          select.value = select.value === status ? 'all' : status;
          if (status === 'Done') $('#task-show-done').checked = true;
          renderTaskTable(data);
        } : null,
      },
      el('span', { class: 'stat-value' }, fmt.int(n)),
      el('span', { class: 'stat-label' }, label)))),
    el('p', { class: 'muted' },
      `${fmt.int(rows.length)} task(s) shown`
      + (f.showDone || !hidden ? '' : ` · ${fmt.int(hidden)} done and hidden`)),
    el('div', { class: 'table-wrap' }, el('table', { class: 'tasks-table' },
      el('thead', {}, el('tr', {},
        ['Task', 'For', 'Assigned to', 'Required (h)', 'Actual (h)', 'Progress',
          'Due', 'Status', '']
          .map((h, i) => el('th', { class: i >= 3 && i <= 4 ? 'num' : '' }, h)))),
      el('tbody', {}, rows.length === 0
        ? el('tr', {}, el('td', { colspan: 9 },
            el('div', { class: 'empty' },
              data.tasks.length ? 'No task matches these filters.'
                : 'No tasks yet. Add one, or let a deliverable date fill in its week.')))
        : rows.map((task) => el('tr', {
            class: `clickable ${task.done ? 'row-done' : ''}`,
            onclick: () => openTaskModal(task),
          },
          el('td', {},
            el('div', { class: 'task-name' }, task.name,
              task.kind !== 'Task'
                ? el('span', { class: 'pill pill-info tag' }, task.kind) : null),
            task.definition
              ? el('div', { class: 'muted small' }, task.definition) : null),
          el('td', { class: 'wide' },
            task.project_number
              ? el('div', { class: 'code' }, task.project_number) : null,
            task.deliverable_name
              ? el('div', { class: 'muted small' }, task.deliverable_name) : null),
          el('td', {},
            el('div', { class: 'who' }, task.assignees.length
              ? task.assignees.map((name) => el('span', { class: 'who-chip' },
                  el('span', { class: 'swatch', style: `background:${engineerColor(name)}` }),
                  name))
              : el('span', { class: 'pill pill-warn' }, 'nobody')),
            task.shared
              ? el('div', { class: 'muted small' },
                  `shared · ${num(task.hours_each)} h each`)
              : null),
          el('td', { class: 'num' }, task.required_hours === null
            ? '—' : fmt.hours(task.required_hours)),
          // Actual against required only means something once the work is
          // finished; until then it is simply how far along it is.
          el('td', { class: 'num' }, task.actual_hours === null ? '—'
            : (task.done && task.required_hours
              ? toned(task.actual_hours - task.required_hours,
                (v) => (v > 0.01 ? 'bad' : 'ok'),
                () => fmt.hours(task.actual_hours))
              : fmt.hours(task.actual_hours))),
          el('td', {}, taskProgressCell(task)),
          el('td', {}, dueCell(task)),
          el('td', {}, el('span', { class: `pill ${statusPillFor(task.status)}` },
            task.status)),
          el('td', { class: 'row-actions' },
            el('button', {
              class: 'btn btn-sm', type: 'button',
              onclick: (event) => { event.stopPropagation(); toggleTaskDone(task); },
            }, task.done ? 'Reopen' : 'Done'),
            el('button', {
              class: 'btn btn-sm btn-ghost', type: 'button',
              onclick: (event) => { event.stopPropagation(); deleteTask(task); },
            }, '✕')))))))); 
}

/** Overdue first, then by date, then the undated. */
function taskOrder(a, b) {
  if (a.done !== b.done) return a.done ? 1 : -1;
  if (!a.due && !b.due) return a.id - b.id;
  if (!a.due) return 1;
  if (!b.due) return -1;
  return a.due < b.due ? -1 : a.due > b.due ? 1 : a.id - b.id;
}

/** A day as YYYY-MM-DD where the user is. toISOString() gives the UTC day,
    which east of Greenwich is still yesterday for the first hours of the day. */
function todayLocal(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function dueCell(task) {
  if (!task.due) return el('span', { class: 'muted' }, 'no date');
  const today = todayLocal();
  const late = !task.done && task.due < today;
  return el('span', { class: late ? 'v-bad' : '' }, fmt.date(task.due),
    late ? el('span', { class: 'muted small' }, ' overdue') : null,
    late && window.options ? el('button', {
      class: 'btn btn-sm opt-newdate', type: 'button', title: 'Give it a new date, or mark it done',
      onclick: (event) => { event.stopPropagation(); window.options.moveTasks([task], event.currentTarget); },
    }, 'New date') : null);
}

/* -- editing ----------------------------------------------------------- */

/** How far along, and -- on hover -- why that is the number. */
function taskProgressCell(task) {
  const value = task.progress || 0;
  const tone = value >= 1 ? 'ok' : value >= 0.8 ? 'warn' : '';
  return el('div', { class: 'task-progress', title: task.progress_why || '' },
    el('div', { class: `meter ${tone}` },
      el('span', { style: `width:${Math.round(value * 100)}%` })),
    el('div', { class: 'muted small' },
      `${Math.round(value * 100)}%`,
      task.progress_mode === 'workflow'
        ? ` · ${task.stage_label || ''}` : ' · pro rata',
      task.review_code
        ? el('span', { class: `pill tag ${task.review_code === 'C' ? 'pill-bad'
            : task.review_code === 'B' ? 'pill-warn' : 'pill-ok'}` },
          `Code ${task.review_code}`)
        : null,
      task.revisions
        ? el('span', { class: 'pill tag pill-info' },
          `${task.revisions} resub${task.revisions === 1 ? '' : 's'}`)
        : null));
}

function taskFields(data) {
  const deliverables = data.deliverables.map((d) => ({
    value: String(d.row),
    label: `${d.project_number} · ${d.name}${d.date ? ` (${fmt.date(d.date)})` : ''}`,
  }));
  return [
    { name: 'name', label: 'Task', full: true },
    { name: 'definition', label: 'What it is', type: 'textarea', full: true,
      hint: 'the definition of the task' },
    { name: 'assignees', label: 'Assigned to', type: 'checks', full: true,
      options: data.engineers,
      hint: 'more than one shares the hours between them' },
    { name: 'required_hours', label: 'Required hours', type: 'number', step: '0.5',
      min: '0' },
    { name: 'actual_hours', label: 'Actual hours taken', type: 'number', step: '0.5',
      min: '0', hint: 'typed here, not from the timesheet' },
    { name: 'project_number', label: 'Project', type: 'select',
      options: [{ value: '', label: '—' },
        ...data.projects.map((p) => ({ value: p.number, label: p.number }))] },
    { name: 'deliverable_row', label: 'Feeds deliverable', type: 'select',
      options: [{ value: '', label: '—' }, ...deliverables] },
    { name: 'start', label: 'Start', type: 'date' },
    { name: 'due', label: 'Due', type: 'date' },
    { name: 'status', label: 'Status', type: 'select', options: data.statuses },
    { name: 'kind', label: 'Kind', type: 'select', options: data.kinds },
    { name: 'progress_mode', label: 'Measured', type: 'select', full: true,
      options: (data.progress_modes || []).map(([value, label]) => ({ value, label })),
      hint: 'workflow is by the stage reached; pro rata is by the effort done' },
    { name: 'pro_rata', label: 'Progress %', type: 'number', step: '1',
      min: '0', max: '100', hint: 'pro-rata tasks only' },
    { name: 'stage', label: 'Stage reached', type: 'select',
      options: (data.stages || []).map((st) => ({
        value: st.key, label: `${st.label} · ${Math.round(st.value * 100)}%` })),
      hint: 'workflow tasks only' },
    { name: 'review_code', label: 'Review code', type: 'select',
      options: (data.review_codes || []).map((c) => ({ value: c.key, label: c.label })),
      hint: 'once submitted: A finishes it, B goes to 90%, C stays at 80%' },
    { name: 'revisions', label: 'Resubmissions', type: 'number', step: '1',
      min: '0', hint: 'each one adds 1%, capped at 89% for C and 99% for B' },
    { name: 'notes', label: 'Notes', type: 'textarea', full: true },
  ];
}

function openTaskModal(task) {
  const data = state.tasks;
  const values = task ? {
    ...task,
    deliverable_row: task.deliverable_row === null ? '' : String(task.deliverable_row),
    project_number: task.project_number || '',
  } : { status: data.statuses[0], kind: data.kinds[0],
        progress_mode: 'pro_rata', stage: 'not_started', review_code: '' };
  if (task && task.pro_rata !== null && task.pro_rata !== undefined) {
    // Held as a fraction, typed as a percentage.
    values.pro_rata = Math.round(task.pro_rata * 100);
  }

  openModal(task ? `Task ${task.id}` : 'New task', taskFields(data),
    async () => {
      const body = modalValues();
      // Typed as a percentage, sent as the fraction it is held as: the server
      // reads 1 as a whole (100%), so 1% typed as "1" would come back finished.
      // Outside 0 to 100 it goes as typed, for the server to turn down.
      const typed = body.pro_rata === null ? NaN : Number(body.pro_rata);
      if (typed >= 0 && typed <= 100) {
        body.pro_rata = typed / 100;
      }
      const chosen = data.deliverables.find(
        (d) => String(d.row) === String(body.deliverable_row));
      body.deliverable_name = chosen ? chosen.name : '';
      if (chosen && !body.project_number) body.project_number = chosen.project_number;
      const path = task ? `/api/tasks/${task.id}` : '/api/tasks';
      const result = await api(path, { method: task ? 'PUT' : 'POST', body });
      markSaved(result.save);
      closeModal();
      toast(task ? 'Task updated.' : 'Task added.', 'ok');
      await loadTasks();
    }, values);
}

async function toggleTaskDone(task) {
  try {
    const result = await api(`/api/tasks/${task.id}`, {
      method: 'PUT',
      body: { ...task, status: task.done ? 'In progress' : 'Done' },
    });
    markSaved(result.save);
    await loadTasks();
  } catch (error) {
    toastError(error);
  }
}

async function deleteTask(task) {
  const series = task.series
    && window.confirm(
      `${task.name}\n\nThis task is part of a generated series `
      + `(${task.series}). Delete the whole series?\n\n`
      + 'Cancel deletes only this one.');
  try {
    const result = series
      ? await api('/api/tasks/series/delete',
        { method: 'POST', body: { series: task.series } })
      : await api(`/api/tasks/${task.id}`, { method: 'DELETE' });
    markSaved(result.save);
    toast(series ? `${result.deleted} task(s) deleted.` : 'Task deleted.', 'ok');
    await loadTasks();
  } catch (error) {
    toastError(error);
  }
}

/* -- the things nobody should type fifty times ------------------------- */

function openWorkingDayModal() {
  const data = state.tasks;
  const settings = data.settings;
  openModal('The working day', [
    { name: 'day_start', label: 'Day starts', type: 'time' },
    { name: 'day_end', label: 'Day ends', type: 'time',
      hint: 'anything past this is overtime, so it is not counted as capacity' },
    { name: 'work_days', label: 'Working days', type: 'checks', full: true,
      options: data.weekdays.map((name, index) => ({ value: String(index), label: name })) },
    { name: 'horizon_weeks', label: 'Load window (weeks)', type: 'number', min: '1',
      max: '52' },
    { name: 'submission_lead_days', label: 'Run-up to a deliverable (days)',
      type: 'number', min: '1', max: '60' },
    { name: 'submission_hours_each', label: 'Preparation hours a day, each person',
      type: 'number', step: '0.5', min: '0', hint: 'leave empty for their whole working day' },
    { name: 'planned_share', label: 'Part of the budget to plan on (%)', type: 'number',
      min: '10', max: '100', hint: 'preparation is planned on this part of each budget; the rest is kept for comments and profit' },
    { name: 'meeting_hours', label: 'Weekly meeting hours', type: 'number',
      step: '0.5', min: '0' },
    { name: 'meeting_weeks', label: 'Meeting series (weeks)', type: 'number',
      min: '1', max: '104' },
  ], async () => {
    const body = modalValues();
    body.work_days = (body.work_days || []).map(Number);
    const result = await api('/api/tasks/settings', { method: 'PUT', body });
    markSaved(result.save);
    closeModal();
    toast('Working day saved.', 'ok');
    await loadTasks();
  }, { ...settings, work_days: (settings.work_days || []).map(String) });
}

function openSubmissionModal() {
  const data = state.tasks;
  const dated = data.deliverables.filter((d) => d.date);
  openModal('Submission tasks', [
    { name: 'deliverable_row', label: 'Deliverable', type: 'select', full: true,
      hint: 'or leave on every deliverable still ahead',
      options: [{ value: '', label: 'Every deliverable still ahead' },
        ...dated.map((d) => ({
          value: String(d.row), label: `${d.project_number} · ${d.name} (${fmt.date(d.date)})`,
        }))] },
    { name: 'include_past', label: 'Include dates already past', type: 'checks',
      full: true, options: [{ value: 'yes', label: 'Yes, generate for past dates too' }] },
  ], async () => {
    const body = modalValues();
    body.include_past = (body.include_past || []).length > 0;
    const result = await api('/api/tasks/generate/submissions',
      { method: 'POST', body });
    markSaved(result.save);
    closeModal();
    toast(result.added
      ? `${result.added} task(s) added across ${result.deliverables} deliverable(s).`
      : (result.past_deliverables
        ? `Nothing to add: every dated deliverable is already past `
          + `(${result.past_deliverables} of them). Tick the box to include those.`
        : 'Nothing to add: every dated deliverable already has its week.'),
    result.added ? 'ok' : 'warn');
    await loadTasks();
  }, { deliverable_row: '' });
}

function openMeetingModal() {
  const data = state.tasks;
  const settings = data.settings;
  openModal('Weekly meeting', [
    { name: 'project_number', label: 'For', type: 'select', full: true,
      options: [{ value: '', label: 'The unit as a whole' },
        ...data.projects.map((p) => ({
          value: p.number, label: `${p.number} · ${p.name}`,
        }))] },
    { name: 'weekday', label: 'Every', type: 'select',
      options: data.weekdays.map((name, index) => ({
        value: String(index), label: name,
      })) },
    { name: 'hours', label: 'Hours', type: 'number', step: '0.5', min: '0' },
    { name: 'weeks', label: 'For how many weeks', type: 'number', min: '1',
      max: '104' },
    { name: 'start', label: 'Starting', type: 'date',
      hint: 'the series starts on the first such day from here' },
  ], async () => {
    const result = await api('/api/tasks/generate/meetings',
      { method: 'POST', body: modalValues() });
    markSaved(result.save);
    closeModal();
    toast(result.added
      ? `${result.added} weekly meeting(s) added from ${fmt.date(result.from)}.`
      : 'That series is already in the list.', result.added ? 'ok' : 'warn');
    await loadTasks();
  }, {
    project_number: '',
    weekday: String(settings.meeting_weekday),
    hours: settings.meeting_hours,
    weeks: settings.meeting_weeks,
    start: todayLocal(),
  });
}
