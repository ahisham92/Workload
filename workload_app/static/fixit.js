/* Selecao+ — fixit.js: "Problem or idea", on every page (styles in fixit.css).
 *
 * Anybody can say, from wherever they are, that something is wrong or could
 * work better, or send an idea or a question:
 *  - the button in the top bar opens it, and so does "Report this" on every
 *    red problem message, which fills in the message for them;
 *  - Tell us: what kind, where in the app, what happened, the steps that make
 *    it happen, what they expected, how much it gets in the way, up to three
 *    pictures (made smaller on the phone first, or pasted in), and what the
 *    app noticed by itself (shown first, with a box to leave it out). What is
 *    typed is kept on the phone until it is sent, so closing the box loses
 *    nothing. Known problems that match the words typed are offered, with
 *    Me too;
 *  - Known: problems the administrator has shown to everybody, with Me too;
 *  - My reports: where each stands and every answer, with a box to add more.
 *    While nobody has looked: Change it, Take it back. Once Done: Works now,
 *    or Still wrong (which opens it again). A dot on the button says a new
 *    answer came;
 *  - Everyone's (the site's administrator only): how many are open, stop
 *    somebody's work, are marked Do first or came back Still wrong; search,
 *    filters and order; Download for Excel; and on each one: where it stands,
 *    how soon, Show to everybody, Same as another report, ready answers,
 *    notes only administrators see, and Copy as text.
 * Talks to /api/problems (see problems.py). Nothing here is ever deleted.
 */
(function () {
  'use strict';

  const ICON = {
    flag: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 21V4"/><path d="M5 4h11l-2 4 2 4H5"/></svg>',
    close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>',
    back: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 5-7 7 7 7"/></svg>',
    photo: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="15" rx="2.5"/><circle cx="12" cy="12.5" r="3.5"/><path d="M8.5 5 10 3h4l1.5 2"/></svg>',
    wrong: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10.3 4.2 2.6 17.6A2 2 0 0 0 4.3 20.6h15.4a2 2 0 0 0 1.7-3L13.7 4.2a2 2 0 0 0-3.4 0z"/><path d="M12 9.5v4.5M12 17.2v.3"/></svg>',
    better: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20 14.5 9.5"/><path d="m13 5 1.5-2L16 5l2 1.5-2 1.5-1.5 2L13 8l-2-1.5z"/><path d="M19 13v3M17.5 14.5h3"/></svg>',
    idea: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2V16h5v-.1c0-.8.4-1.5 1-2A6 6 0 0 0 12 3z"/></svg>',
    question: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6"/><circle cx="12" cy="17.2" r=".6"/></svg>',
    copy: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>',
    plus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
    down: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>',
    search: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
  };

  /* What each kind asks, so the boxes say exactly what is wanted. */
  const ASK = {
    wrong: { what: 'What happened?', hint: 'What you did, and what the app did',
      expected: 'What did you expect instead?', steps: true, impact: 'slows' },
    better: { what: 'What could work better?', hint: 'What is slow, unclear or takes too many taps',
      expected: 'How would it be better?', steps: false, impact: 'small' },
    idea: { what: 'What would you like the app to do?', hint: 'The idea, and what it would save you',
      expected: '', steps: false, impact: 'small' },
    question: { what: 'What would you like to know?', hint: 'Ask it as you would ask a colleague',
      expected: '', steps: false, impact: 'small' },
  };
  const KIND_WORDS = { wrong: 'Something is wrong', better: 'Could work better', idea: 'A new idea', question: 'A question' };
  /* The colour and word of where a report stands (never colour alone). */
  const TONE = { new: 'info', looking: 'info', need_info: 'warn', planned: 'info', done: 'ok',
    not_doing: 'muted', same: 'muted', withdrawn: 'muted' };
  const FILTERS = [
    ['open', 'Open'], ['new', 'New'], ['stops', 'Stops work'], ['high', 'Do first'], ['still', 'Still wrong'],
    ['done', 'Done'], ['closed', 'Closed'], ['all', 'All'],
  ];
  const SORTS = [['newest', 'Newest first'], ['urgent', 'Most urgent first'], ['metoo', 'Most Me too first'], ['oldest', 'Oldest first']];
  const RANK = { stops: 0, slows: 1, small: 2, high: 0, normal: 1, low: 2 };
  const DRAFT_KEY = 'selecao.fixit.draft';
  const MAX_PICTURES = 3;

  function h(tag, attrs, ...kids) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'html') node.innerHTML = v;
      else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat(Infinity)) if (kid !== null && kid !== undefined && kid !== false) node.append(kid);
    return node;
  }
  /** Put these in place of a node's children: lists opened up, nothing for null. */
  function fill(node, ...kids) {
    node.replaceChildren(...kids.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false));
  }
  const icon = (name) => h('span', { class: 'fx-ico', html: ICON[name] });
  const say = (message, kind = '') => (window.kit ? window.kit.toast(message, kind) : null);
  const base = () => (typeof BASE === 'string' ? BASE : '');
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many || `${one}s`}`;

  async function call(path, { method = 'GET', body } = {}) {
    let response;
    try {
      response = await fetch(base() + path, {
        method, headers: { 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (_) {
      throw new Error('The server did not answer. Check the connection and try again.');
    }
    let payload = {};
    try { payload = await response.json(); } catch (_) { /* empty */ }
    if (!response.ok) {
      const error = new Error([...new Set([payload.error, ...(payload.errors || [])].filter(Boolean))].join(' ')
        || `Request failed (${response.status})`);
      error.status = response.status;
      throw error;
    }
    return payload;
  }

  /** "30/12/2026 10:54", in the phone's own time. Day first, as everywhere. */
  function when(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const two = (n) => String(n).padStart(2, '0');
    return `${two(d.getDate())}/${two(d.getMonth() + 1)}/${d.getFullYear()} ${two(d.getHours())}:${two(d.getMinutes())}`;
  }
  const label = (list, value) => ((list || []).find((x) => x.value === value) || {}).label || value;

  /* ------------------------------------------- what the app noticed itself */
  const recent = [];          // the last problem messages shown, newest last
  function remember(text) {
    const line = String(text || '').trim().slice(0, 300);
    if (!line) return;
    if (recent.length && recent[recent.length - 1].text === line) return;
    recent.push({ text: line, at: new Date().toISOString() });
    while (recent.length > 5) recent.shift();
  }
  window.addEventListener('error', (e) => remember(`Script: ${e.message || 'error'}`));
  window.addEventListener('unhandledrejection', (e) => {
    const r = e.reason;
    remember(`Script: ${(r && r.message) || r || 'error'}`);
  });

  /** The tab or page open now, as its button reads. */
  function hereNow() {
    const tab = document.querySelector('#tabs .tab.is-active');
    if (tab && !document.getElementById('tabs').hidden) return tab.textContent.replace(/\s+/g, ' ').trim();
    if (document.getElementById('member-main')) return 'My page';
    return 'Choosing a unit';
  }
  function places() {
    const seen = new Set();
    const out = [];
    for (const tab of document.querySelectorAll('#tabs .tab[data-view]')) {
      if (tab.hidden) continue;
      const name = tab.textContent.replace(/\s+/g, ' ').trim();
      if (name && !seen.has(name)) { seen.add(name); out.push(name); }
    }
    if (document.getElementById('member-main')) {
      for (const name of ['My page', 'My day', 'My week', 'My timesheet', 'Notifications']) out.push(name);
    }
    for (const name of ['Signing in', 'On the phone app', 'Somewhere else']) if (!seen.has(name)) out.push(name);
    return out;
  }
  function noticed() {
    const unit = (document.getElementById('unit-title') || document.getElementById('member-unit') || {}).textContent || '';
    const phone = window.matchMedia('(max-width: 700px)').matches;
    const standalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
    const ua = navigator.userAgent;
    return {
      tab: hereNow(),
      unit: unit.trim().slice(0, 120),
      screen: `${window.innerWidth} x ${window.innerHeight}${phone ? ', phone size' : ''}`,
      device: `${/iphone|ipad|ipod/i.test(ua) ? 'iPhone or iPad' : /android/i.test(ua) ? 'Android' : /windows/i.test(ua) ? 'Windows' : /mac/i.test(ua) ? 'Mac' : 'Other'}${standalone ? ', home-screen app' : ', browser'}`,
      browser: ua.slice(0, 300),
      dark: window.matchMedia('(prefers-color-scheme: dark)').matches,
      online: navigator.onLine,
      messages: recent.map((m) => `${when(m.at)}: ${m.text}`),
    };
  }

  /* Every red message gets "Report this", which fills in the form for them. */
  function dressToasts() {
    if (!window.kit || window.kit._fixit) return;
    const plain = window.kit.toast;
    window.kit.toast = function (message, kind = '') {
      const bar = plain(message, kind);
      if (kind === 'bad') {
        remember(message);
        if (bar) {
          const button = h('button', { type: 'button', class: 'fx-report-this' }, 'Report this');
          button.addEventListener('click', () => {
            bar.remove();
            open({ view: 'send', kind: 'wrong', impact: 'slows', what: `The app said: "${message}"\n\nWhat I was doing: ` });
          });
          const close = bar.querySelector('.infobar-close');
          bar.insertBefore(button, close || null);
        }
      }
      return bar;
    };
    window.kit._fixit = true;
  }

  /* -------------------------------------------- the draft, kept on the phone */
  function readDraft() {
    try { return JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null'); } catch (_) { return null; }
  }
  function keepDraft(d) {
    try {
      if (!d || d.editing) return;
      const worth = (d.what || '').trim() || (d.steps || '').trim() || (d.expected || '').trim();
      if (!worth) { localStorage.removeItem(DRAFT_KEY); return; }
      // Pictures stay out: they would fill the phone's small store.
      const { pictures, restored, ...rest } = d;
      localStorage.setItem(DRAFT_KEY, JSON.stringify(rest));
    } catch (_) { /* private mode: nothing kept */ }
  }
  function dropDraft() { try { localStorage.removeItem(DRAFT_KEY); } catch (_) { /* nothing */ } }

  /* ------------------------------------------------------- the top-bar button */
  let badge = null;
  function addButton() {
    const bar = document.querySelector('.topbar .topbar-actions');
    if (!bar || bar.querySelector('.fx-btn')) return;
    badge = h('span', { class: 'fx-dot', hidden: true });
    const light = !bar.closest('#topbar');      // the engineer's page has a light top bar
    const button = h('button', { type: 'button', class: `fx-btn${light ? ' fx-btn-light' : ''}`, title: 'Report a problem or send an idea', 'aria-label': 'Report a problem or send an idea' },
      icon('flag'), h('span', { class: 'fx-btn-word' }, 'Problem or idea'), badge);
    button.addEventListener('click', () => open({}));
    const find = bar.querySelector('.k-find-btn');
    if (find) find.after(button); else bar.prepend(button);
  }
  function showCount(data) {
    if (!badge) return;
    const n = (data.unread_answers || 0) + (data.unread_reports || 0);
    badge.hidden = !n;
    badge.textContent = n > 9 ? '9+' : String(n || '');
    badge.title = data.unread_reports ? `${data.unread_reports} new report(s) to read` : n ? `${n} new answer(s) to your reports` : '';
  }
  async function check() {
    try { showCount(await call('/api/problems')); } catch (_) { /* not signed in yet */ }
  }

  /* ------------------------------------------------------------- the sheet */
  let sheet = null;
  function open(start = {}) {
    if (sheet) close();
    const scrim = h('div', { class: 'fx-scrim' });
    const body = h('div', { class: 'fx-body' });
    const tabs = h('div', { class: 'fx-tabs', role: 'tablist' });
    const box = h('div', { class: 'fx-sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Problems and ideas' },
      h('div', { class: 'fx-head' }, h('h3', { class: 'fx-title' }, 'Problems and ideas'),
        h('button', { type: 'button', class: 'fx-close', 'aria-label': 'Close', title: 'Close', html: ICON.close, onclick: () => close() })),
      tabs, body);
    document.body.append(scrim, box);
    scrim.addEventListener('click', () => close());
    sheet = { scrim, box, body, tabs, data: null, view: start.view || 'send', start, filter: 'open', sort: 'newest',
      kind: '', search: '', detail: null, draft: null };
    document.addEventListener('keydown', onKey);
    load().then(() => {
      if (!sheet) return;
      if (sheet.view === 'send' || sheet.view === 'detail') drawTabs(); else go(sheet.view);
    });
    go(sheet.view);
  }
  function onKey(e) { if (e.key === 'Escape' && sheet) { e.preventDefault(); close(); } }
  function close() {
    if (!sheet) return;
    keepDraft(sheet.draft);
    sheet.scrim.remove();
    sheet.box.remove();
    sheet = null;
    document.removeEventListener('keydown', onKey);
    check();
  }
  async function load() {
    try {
      const data = await call('/api/problems');
      if (!sheet) return;
      sheet.data = data;
      showCount(data);
    } catch (error) {
      if (sheet) sheet.error = error.message;
    }
  }
  function drawTabs() {
    const data = sheet.data || {};
    const known = (data.known || []).filter((k) => !k.mine);
    const items = [['send', sheet.draft && sheet.draft.editing ? 'Change it' : 'Tell us', 0]];
    if (known.length) items.push(['known', `Known (${known.length})`, 0]);
    items.push(['mine', `My reports${data.mine ? ` (${data.mine.length})` : ''}`, data.unread_answers || 0]);
    if (data.can_read_all) items.push(['all', `Everyone's${data.counts ? ` (${data.counts.open} open)` : ''}`, data.unread_reports || 0]);
    fill(sheet.tabs, ...items.map(([key, name, n]) => {
      const b = h('button', { type: 'button', role: 'tab', class: 'fx-tab', 'data-tab': key,
        'aria-selected': String(sheet.view === key || (sheet.view === 'detail' && sheet.from === key)) },
      name, n ? h('span', { class: 'fx-tab-new' }, `${n} new`) : null);
      b.addEventListener('click', () => go(key));
      return b;
    }));
  }
  function go(view) {
    if (!sheet) return;
    if (sheet.view === 'send' && view !== 'send') keepDraft(sheet.draft);
    sheet.view = view;
    drawTabs();
    sheet.body.scrollTop = 0;
    if (view === 'send') drawSend();
    else if (view === 'known') drawKnown();
    else if (view === 'mine') drawList('mine');
    else if (view === 'all') drawList('all');
    else if (view === 'detail') drawDetail();
  }

  /* -- small parts ---------------------------------------------------------- */
  function chips(name, options, value, onPick, { icons = false } = {}) {
    const row = h('div', { class: `fx-chips${icons ? ' fx-chips-big' : ''}`, role: 'radiogroup', 'aria-label': name });
    for (const { value: v, label: text } of options) {
      const b = h('button', { type: 'button', role: 'radio', class: 'fx-chip', 'aria-checked': String(v === value), 'data-value': v },
        icons && ICON[v] ? icon(v) : null, h('span', {}, text));
      b.addEventListener('click', () => {
        for (const other of row.children) other.setAttribute('aria-checked', String(other === b));
        onPick(v);
      });
      row.append(b);
    }
    return row;
  }
  const field = (name, control, hint) => h('label', { class: 'fx-field' },
    h('span', { class: 'fx-label' }, h('span', { class: 'fx-label-text' }, name), hint ? h('small', {}, hint) : null), control);
  const statusPill = (r) => h('span', { class: `fx-status is-${TONE[r.status] || 'info'}` }, r.status_label);
  function meTooButton(item, after) {
    const b = h('button', { type: 'button', class: `btn btn-sm fx-metoo${item.voted ? ' is-on' : ''}`, 'aria-pressed': String(!!item.voted),
      title: item.voted ? 'Tap again to take your Me too off' : 'You have this too, or want it too' },
    item.voted ? 'Me too, said' : 'Me too', h('b', {}, String(item.me_too || 0)));
    b.addEventListener('click', async (e) => {
      e.stopPropagation();
      b.disabled = true;
      try {
        const out = await call(`/api/problems/${item.id}/me-too`, { method: 'POST' });
        item.voted = out.voted;
        item.me_too = out.me_too;
        say(out.voted ? 'Counted. It moves up the list.' : 'Your Me too is off.', 'ok');
        if (after) after();
      } catch (error) { say(error.message, 'warn'); b.disabled = false; }
    });
    return b;
  }
  /** Words that matter, for matching what is typed against known problems. */
  function words(text) {
    return new Set(String(text || '').toLowerCase().split(/[^a-z0-9\u0600-\u06ff]+/).filter((w) => w.length > 3));
  }

  /* -- Tell us ------------------------------------------------------------ */
  function freshDraft(s, kept) {
    if (s.what || s.kind) {
      return { kind: s.kind || 'wrong', impact: s.impact || ASK[s.kind || 'wrong'].impact, area: hereNow(),
        what: s.what || '', steps: '', expected: '', pictures: [], withDetails: true };
    }
    if (kept) return { ...kept, pictures: [], restored: true };
    return { kind: 'wrong', impact: ASK.wrong.impact, area: hereNow(), what: '', steps: '', expected: '', pictures: [], withDetails: true };
  }

  function drawSend() {
    const data = sheet.data || {};
    const s = sheet.start;
    const d = sheet.draft || (sheet.draft = freshDraft(s, readDraft()));
    d.pictures = d.pictures || [];
    const kinds = data.kinds || Object.keys(ASK).map((k) => ({ value: k, label: KIND_WORDS[k] }));
    const impacts = data.impacts || [{ value: 'stops', label: 'It stops my work' }, { value: 'slows', label: 'It slows me down' }, { value: 'small', label: 'Small thing' }];
    const save = () => keepDraft(d);

    const box = (rows, value, hint, onInput) => {
      const t = h('textarea', { rows: String(rows), maxlength: '4000', placeholder: hint });
      t.value = value || '';
      t.addEventListener('input', () => { onInput(t.value); save(); });
      return t;
    };
    const known = h('div', { class: 'fx-match', hidden: true });
    const drawMatches = () => {
      if (d.editing) return;
      const typed = words(d.what);
      const list = ((sheet.data && sheet.data.known) || []).filter((k) => !k.mine)
        .map((k) => ({ k, score: [...words(k.what)].filter((w) => typed.has(w)).length }))
        .filter((x) => x.score >= 2).sort((a, b) => b.score - a.score).slice(0, 3);
      known.hidden = !list.length;
      fill(known, h('b', {}, 'Is it one of these? Then say Me too instead.'),
        list.map(({ k }) => h('div', { class: 'fx-match-row' }, h('span', {}, k.what.split('\n')[0].slice(0, 120)),
          meTooButton(k, drawMatches))));
    };
    const whatBox = box(4, d.what, ASK[d.kind].hint, (v) => { d.what = v; drawMatches(); });
    const stepsBox = box(3, d.steps, '1. Open Planner\n2. Tap Add\n3. ...', (v) => { d.steps = v; });
    const expectedBox = box(2, d.expected, 'Optional', (v) => { d.expected = v; });
    const whatField = field(ASK[d.kind].what, whatBox);
    const stepsField = field('Steps that make it happen', stepsBox, 'Optional, one step a line');
    const expectedField = field(ASK[d.kind].expected || 'More', expectedBox);
    const fit = (k) => {
      whatField.querySelector('.fx-label-text').textContent = ASK[k].what;
      whatBox.placeholder = ASK[k].hint;
      stepsField.hidden = !ASK[k].steps;
      expectedField.hidden = !ASK[k].expected;
      expectedField.querySelector('.fx-label-text').textContent = ASK[k].expected || 'More';
    };
    const impactRow = chips('How much does it get in the way?', impacts, d.impact, (v) => { d.impact = v; d.impactPicked = true; save(); });
    const kindRow = chips('What is it?', kinds, d.kind, (v) => {
      d.kind = v;
      if (!d.impactPicked) {
        d.impact = ASK[v].impact;
        for (const b of impactRow.children) b.setAttribute('aria-checked', String(b.dataset.value === d.impact));
      }
      fit(v);
      save();
    }, { icons: true });

    const where = h('select', { 'aria-label': 'Where in the app' });
    const list = places();
    if (d.area && !list.includes(d.area)) list.unshift(d.area);
    for (const p of list) where.append(h('option', { value: p }, p));
    where.value = d.area || list[0];
    where.addEventListener('change', () => { d.area = where.value; save(); });

    // Pictures: shrunk here, so a phone screenshot is sent in a moment.
    const shots = h('div', { class: 'fx-picture' });
    const fileInput = h('input', { type: 'file', accept: 'image/*', multiple: true, class: 'fx-file', 'aria-label': 'Add screenshots or photos' });
    const drawPictures = () => {
      fill(shots, 
        d.pictures.map((src, i) => h('figure', { class: 'fx-thumb' }, h('img', { src, alt: `Picture ${i + 1}` }),
          h('button', { type: 'button', class: 'fx-thumb-off', 'aria-label': `Take picture ${i + 1} off`, title: 'Take it off', html: ICON.close,
            onclick: () => { d.pictures.splice(i, 1); drawPictures(); } }))),
        d.pictures.length < MAX_PICTURES ? h('button', { type: 'button', class: 'btn btn-sm fx-add-picture', onclick: () => fileInput.click() },
          icon(d.pictures.length ? 'plus' : 'photo'), d.pictures.length ? 'Add another' : 'Add a screenshot or photo') : null,
        h('small', { class: 'muted' }, d.pictures.length ? `${d.pictures.length} of ${MAX_PICTURES}` : `A picture of the screen shows it best. Up to ${MAX_PICTURES}, optional.`));
    };
    fileInput.addEventListener('change', async () => {
      const files = [...(fileInput.files || [])].slice(0, MAX_PICTURES - d.pictures.length);
      for (const file of files) {
        try { d.pictures.push(await shrink(file)); } catch (_) { say('That picture could not be read. Try a screenshot.', 'warn'); }
      }
      fileInput.value = '';
      drawPictures();
    });
    // A screenshot pasted straight in (Ctrl V on a computer).
    const onPaste = async (e) => {
      const file = [...((e.clipboardData && e.clipboardData.files) || [])].find((f) => f.type.startsWith('image/'));
      if (!file || d.pictures.length >= MAX_PICTURES) return;
      e.preventDefault();
      try { d.pictures.push(await shrink(file)); drawPictures(); say('Picture added.', 'ok'); } catch (_) { /* nothing */ }
    };
    drawPictures();

    // What goes with it, shown before it is sent.
    const info = noticed();
    const tick = h('input', { type: 'checkbox' });
    tick.checked = d.withDetails !== false;
    tick.addEventListener('change', () => { d.withDetails = tick.checked; save(); });
    const lines = [['Tab', info.tab], ['Unit', info.unit], ['Screen', info.screen], ['Device', info.device]].filter(([, v]) => v);
    const detailsBox = d.editing ? null : h('details', { class: 'fx-noticed' },
      h('summary', {}, h('label', { class: 'fx-tick', onclick: (e) => e.stopPropagation() }, tick,
        h('span', {}, `Send what the app noticed${info.messages.length ? ` (with ${plural(info.messages.length, 'problem message')})` : ''}`)),
      h('small', { class: 'fx-see' }, 'See it')),
      h('dl', {}, lines.map(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]),
        info.messages.length ? [h('dt', {}, 'Problem messages'), h('dd', {}, h('ul', {}, info.messages.map((m) => h('li', {}, m))))] : null),
      h('p', { class: 'muted' }, 'Nothing else is sent: no figures and no other screens.'));

    const sendB = h('button', { type: 'button', class: 'btn btn-primary fx-send' }, d.editing ? 'Save the change' : 'Send');
    sendB.addEventListener('click', async () => {
      if ((d.what || '').trim().length < 3) { say('Say in a few words what happened or what you would like.', 'warn'); whatBox.focus(); return; }
      sendB.disabled = true;
      sendB.textContent = d.editing ? 'Saving' : 'Sending';
      const fields = { kind: d.kind, impact: d.impact, area: d.area || where.value, what: d.what,
        steps: ASK[d.kind].steps ? d.steps : '', expected: ASK[d.kind].expected ? d.expected : '', pictures: d.pictures };
      try {
        const out = d.editing
          ? await call(`/api/problems/${d.editing}/mine`, { method: 'PUT', body: fields })
          : await call('/api/problems', { method: 'POST', body: { ...fields, details: d.withDetails !== false ? info : { tab: info.tab } } });
        say(d.editing ? 'Changed.' : 'Sent. You will see the answer in My reports.', 'ok');
        if (!d.editing) dropDraft();
        sheet.draft = null;
        sheet.start = {};
        await load();
        openReport(out.report.id, 'mine');
      } catch (error) {
        say(error.message, 'warn');
        sendB.disabled = false;
        sendB.textContent = d.editing ? 'Save the change' : 'Send';
      }
    });
    const clearB = (d.restored || d.editing) ? h('button', { type: 'button', class: 'btn btn-ghost' }, d.editing ? 'Leave it as it was' : 'Start again') : null;
    if (clearB) {
      clearB.addEventListener('click', () => {
        const was = d.editing;
        if (!was) dropDraft();
        sheet.draft = was ? null : freshDraft({}, null);
        sheet.start = {};
        if (was) openReport(was, 'mine'); else go('send');
      });
    }
    const knownCount = ((data.known || []).filter((k) => !k.mine)).length;

    const form = h('div', { class: 'fx-form' },
      d.editing ? h('p', { class: 'fx-lead' }, `Changing report ${d.editing}. Nobody has looked at it yet.`)
        : h('p', { class: 'fx-lead' }, 'Tell us what is wrong or what could be better. Every report is read, and the answer comes back here.',
          knownCount ? [' ', h('button', { type: 'button', class: 'fx-link', onclick: () => go('known') }, `See the ${plural(knownCount, 'known problem')} first.`)] : null),
      d.restored && !d.editing ? h('p', { class: 'fx-kept' }, 'What you typed last time is still here.') : null,
      h('div', { class: 'fx-q' }, h('span', { class: 'fx-label' }, 'What is it?'), kindRow),
      field('Where in the app?', where),
      whatField,
      known,
      stepsField,
      expectedField,
      h('div', { class: 'fx-q' }, h('span', { class: 'fx-label' }, 'How much does it get in the way?'), impactRow),
      h('div', { class: 'fx-q' }, h('span', { class: 'fx-label' }, 'Pictures'), shots, fileInput),
      detailsBox,
      h('div', { class: 'fx-actions' }, clearB, sendB));
    form.addEventListener('paste', onPaste);
    fill(sheet.body, form);
    fit(d.kind);
    drawMatches();
    if (!d.what) setTimeout(() => { if (window.matchMedia('(pointer: fine)').matches) whatBox.focus(); }, 60);
    else if (s.what) { whatBox.focus(); whatBox.setSelectionRange(whatBox.value.length, whatBox.value.length); }
  }

  /** A picture made at most 1600 wide or high, as a JPEG. */
  function shrink(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        URL.revokeObjectURL(url);
        resolve(canvas.toDataURL('image/jpeg', 0.82));
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('unreadable')); };
      img.src = url;
    });
  }

  /* -- Known ---------------------------------------------------------------- */
  function drawKnown() {
    const known = ((sheet.data && sheet.data.known) || []).filter((k) => !k.mine);
    const redraw = () => { known.sort((a, b) => b.me_too - a.me_too); drawKnown(); };
    fill(sheet.body, 
      h('p', { class: 'fx-lead' }, 'Problems and ideas already sent, shown to everybody. If you have one of these too, say Me too: the ones most people have are done first.'),
      h('div', { class: 'fx-list' }, known.length ? known.map((k) => h('div', { class: 'fx-row fx-row-static' },
        h('span', { class: `fx-row-ico is-${k.kind}` }, icon(k.kind)),
        h('span', { class: 'fx-row-main' },
          h('span', { class: 'fx-row-top' }, h('b', {}, k.kind_label), statusPill(k)),
          h('span', { class: 'fx-row-what fx-wrap' }, k.what.split('\n')[0].slice(0, 200)),
          h('small', {}, [k.area, when(k.created_at)].filter(Boolean).join(' · '))),
        meTooButton(k, redraw)))
        : h('p', { class: 'muted fx-empty' }, 'Nothing is shown to everybody yet.')),
      h('div', { class: 'fx-actions' }, h('button', { type: 'button', class: 'btn btn-primary', onclick: () => go('send') }, 'Not here? Tell us')));
  }

  /* -- the lists ---------------------------------------------------------- */
  function row(r, from) {
    const unread = from === 'mine' ? r.sender_unread : r.reader_unread;
    const b = h('button', { type: 'button', class: `fx-row${unread ? ' is-unread' : ''}` },
      h('span', { class: `fx-row-ico is-${r.kind}` }, icon(r.kind)),
      h('span', { class: 'fx-row-main' },
        h('span', { class: 'fx-row-top' }, h('b', {}, r.kind_label), statusPill(r),
          r.impact === 'stops' && r.open ? h('span', { class: 'fx-status is-bad' }, 'Stops work') : null,
          from === 'all' && r.priority === 'high' && r.open ? h('span', { class: 'fx-status is-warn' }, 'Do first') : null,
          r.verdict === 'still' && r.open ? h('span', { class: 'fx-status is-bad' }, 'Still wrong') : null,
          r.verdict === 'works' ? h('span', { class: 'fx-status is-ok' }, 'Works now') : null,
          unread ? h('span', { class: 'fx-tab-new' }, from === 'mine' ? 'New answer' : 'Unread') : null),
        h('span', { class: 'fx-row-what' }, `${from === 'all' ? `${r.id}. ` : ''}${r.what.split('\n')[0].slice(0, 140)}`),
        h('small', {}, [from === 'all' ? r.reporter : null, r.area, when(r.created_at),
          r.notes ? plural(r.notes, 'note') : null, r.pictures ? plural(r.pictures, 'picture') : null,
          r.me_too ? `${r.me_too} Me too` : null, from === 'all' && r.public ? 'shown to everybody' : null]
          .filter(Boolean).join(' · '))));
    b.addEventListener('click', () => openReport(r.id, from));
    return b;
  }

  function sorted(list) {
    const by = {
      newest: (a, b) => b.id - a.id,
      oldest: (a, b) => a.id - b.id,
      metoo: (a, b) => b.me_too - a.me_too || b.id - a.id,
      urgent: (a, b) => (b.open - a.open) || (RANK[a.priority] - RANK[b.priority])
        || ((b.verdict === 'still') - (a.verdict === 'still')) || (RANK[a.impact] - RANK[b.impact])
        || b.me_too - a.me_too || a.id - b.id,
    }[sheet.sort] || ((a, b) => b.id - a.id);
    return list.slice().sort(by);
  }

  function drawList(which) {
    const data = sheet.data;
    if (!data) {
      fill(sheet.body, h('p', { class: 'muted fx-empty' }, sheet.error || 'Opening the reports.'));
      return;
    }
    if (which === 'mine') {
      const mine = data.mine || [];
      if (data.unread_answers) call('/api/problems?seen=1').then((fresh) => { if (sheet) { sheet.data = fresh; showCount(fresh); drawTabs(); } }).catch(() => {});
      fill(sheet.body, h('div', { class: 'fx-list' },
        mine.length ? mine.map((r) => row(r, 'mine'))
          : h('div', { class: 'fx-empty' }, h('b', {}, 'Nothing sent yet.'),
            h('p', { class: 'muted' }, 'When something is wrong or could be better, Tell us. The answer comes back here.'),
            h('button', { type: 'button', class: 'btn btn-primary', onclick: () => go('send') }, 'Tell us'))));
      return;
    }
    const all = data.all || [];
    const c = data.counts || {};
    const pick = sheet.filter;
    const q = sheet.search.trim().toLowerCase();
    const shown = sorted(all.filter((r) => (pick === 'all' ? true : pick === 'open' ? r.open
      : pick === 'stops' ? r.open && r.impact === 'stops' : pick === 'high' ? r.open && r.priority === 'high'
        : pick === 'still' ? r.open && r.verdict === 'still' : pick === 'closed' ? !r.open : r.status === pick))
      .filter((r) => !sheet.kind || r.kind === sheet.kind)
      .filter((r) => !q || `${r.id} ${r.what} ${r.steps} ${r.expected} ${r.reporter} ${r.area} ${r.unit_name}`.toLowerCase().includes(q)));
    const closedCount = all.filter((r) => !r.open).length;
    const filters = h('div', { class: 'fx-chips fx-filter', role: 'radiogroup', 'aria-label': 'Show' },
      FILTERS.map(([key, name]) => {
        const n = key === 'all' ? all.length : key === 'closed' ? closedCount : c[key] || 0;
        if (!n && !['open', 'all', pick].includes(key)) return null;
        const b = h('button', { type: 'button', role: 'radio', class: 'fx-chip', 'aria-checked': String(key === pick) }, `${name} ${n}`);
        b.addEventListener('click', () => { sheet.filter = key; drawList('all'); });
        return b;
      }));
    const search = h('input', { type: 'search', placeholder: 'Search the words, a name or a number', 'aria-label': 'Search the reports', value: sheet.search });
    search.addEventListener('input', () => {
      sheet.search = search.value;
      const at = search.selectionStart;
      drawList('all');
      const again = sheet.body.querySelector('.fx-search input');
      if (again) { again.focus(); again.setSelectionRange(at, at); }
    });
    const kindPick = h('select', { 'aria-label': 'Kind' }, h('option', { value: '' }, 'Every kind'),
      (data.kinds || []).map((k) => h('option', { value: k.value }, k.label)));
    kindPick.value = sheet.kind;
    kindPick.addEventListener('change', () => { sheet.kind = kindPick.value; drawList('all'); });
    const sortPick = h('select', { 'aria-label': 'Order' }, SORTS.map(([k, name]) => h('option', { value: k }, name)));
    sortPick.value = sheet.sort;
    sortPick.addEventListener('change', () => { sheet.sort = sortPick.value; drawList('all'); });

    const copyAll = h('button', { type: 'button', class: 'btn btn-sm' }, icon('copy'), 'Copy these as text');
    copyAll.addEventListener('click', async () => {
      try {
        const full = await Promise.all(shown.slice(0, 40).map((r) => call(`/api/problems/${r.id}`).then((o) => o.report)));
        copy(full.map(asText).join('\n\n----\n\n'), `${plural(full.length, 'report')} copied. Paste them where they will be fixed.`);
      } catch (error) { say(error.message, 'warn'); }
    });
    const download = h('button', { type: 'button', class: 'btn btn-sm' }, icon('down'), 'Download for Excel');
    download.addEventListener('click', async () => {
      try {
        const file = await call('/api/problems/download');
        const bytes = Uint8Array.from(atob(file.content_base64), (ch) => ch.charCodeAt(0));
        const url = URL.createObjectURL(new Blob([bytes], { type: 'text/csv' }));
        const a = h('a', { href: url, download: file.filename });
        document.body.append(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
      } catch (error) { say(error.message, 'warn'); }
    });
    const card = (n, text, tone, filter) => {
      const b = h('button', { type: 'button', class: `fx-card${tone && n ? ` is-${tone}` : ''}`, title: 'Show these' },
        h('b', {}, String(n || 0)), h('span', {}, text));
      b.addEventListener('click', () => { sheet.filter = filter; drawList('all'); });
      return b;
    };
    fill(sheet.body, 
      h('div', { class: 'fx-cards' },
        card(c.open, 'open', '', 'open'),
        card(c.stops, 'stop somebody\'s work', 'bad', 'stops'),
        card(c.new, 'nobody has looked at', '', 'new'),
        c.still ? card(c.still, 'came back Still wrong', 'bad', 'still') : card(c.high, 'marked Do first', 'warn', 'high')),
      h('div', { class: 'fx-tools' },
        h('label', { class: 'fx-search' }, icon('search'), search),
        h('div', { class: 'fx-tools-row' }, kindPick, sortPick)),
      h('div', { class: 'fx-list-head' }, filters),
      h('div', { class: 'fx-list' }, shown.length ? shown.map((r) => row(r, 'all'))
        : h('p', { class: 'muted fx-empty' }, all.length ? 'None match. Try another filter or fewer words.' : 'Nobody has sent a report yet.')),
      all.length ? h('div', { class: 'fx-actions fx-list-foot' }, shown.length ? copyAll : null, download) : null);
  }

  /* -- one report ----------------------------------------------------------- */
  async function openReport(id, from) {
    if (!sheet) return;
    sheet.from = from;
    sheet.view = 'detail';
    drawTabs();
    fill(sheet.body, h('p', { class: 'muted fx-empty' }, 'Opening the report.'));
    try {
      const out = await call(`/api/problems/${id}`);
      if (!sheet) return;
      sheet.detail = out.report;
      sheet.canRead = out.can_read_all;
      drawDetail();
      load().then(() => { if (sheet) drawTabs(); });
    } catch (error) {
      fill(sheet.body, h('p', { class: 'fx-empty' }, error.message));
    }
  }

  function asText(r) {
    const d = r.details || {};
    const statuses = (sheet && sheet.data && sheet.data.statuses) || [];
    return [
      `${r.kind_label} (report ${r.id}), ${r.impact_label.toLowerCase()}, how soon: ${r.priority_label}`,
      `Where it stands: ${r.status_label}${r.same_as ? ` (report ${r.same_as})` : ''}${r.verdict_label ? `, sender says: ${r.verdict_label}` : ''}`,
      `From: ${r.reporter || 'unknown'}${r.unit_name ? `, ${r.unit_name}` : ''}, ${when(r.created_at)}${r.me_too ? `, ${r.me_too} Me too` : ''}`,
      `Where in the app: ${r.area || 'not said'}`,
      '',
      r.what,
      r.steps ? `\nSteps:\n${r.steps}` : '',
      r.expected ? `\nExpected: ${r.expected}` : '',
      d.screen || d.device ? `\nScreen: ${d.screen || ''}. Device: ${d.device || ''}.` : '',
      (d.messages || []).length ? `Problem messages shown:\n${d.messages.map((m) => `  ${m}`).join('\n')}` : '',
      (r.pictures || []).length ? `${plural(r.pictures.length, 'picture')} came with it (open it in the app).` : '',
      (r.notes || []).length ? `\nNotes:\n${r.notes.map((n) => `  ${when(n.created_at)} ${n.author}${n.private ? ' (administrators only)' : ''}${n.status ? ` [${label(statuses, n.status)}]` : ''}: ${n.text}`).join('\n')}` : '',
    ].filter((line) => line !== '').join('\n');
  }
  async function copy(text, done) {
    try {
      await navigator.clipboard.writeText(text);
      say(done, 'ok');
    } catch (_) {
      const area = h('textarea', { class: 'fx-copy-area', readonly: true });
      area.value = text;
      sheet.body.prepend(h('div', { class: 'fx-q' }, h('span', { class: 'fx-label' }, 'Copy this text'), area));
      area.select();
    }
  }

  async function act(path, method, body, done) {
    try {
      const out = await call(path, { method, body });
      if (!sheet) return out;
      if (out.report) sheet.detail = out.report;
      if (done) say(done, 'ok');
      await load();
      if (sheet) { drawTabs(); drawDetail(); }
      return out;
    } catch (error) { say(error.message, 'warn'); return null; }
  }

  function drawDetail() {
    const r = sheet.detail;
    if (!r) { go(sheet.from || 'mine'); return; }
    const data = sheet.data || {};
    const reader = !!sheet.canRead;
    const mine = !reader || (data.mine || []).some((m) => m.id === r.id);
    const d = r.details || {};
    const back = h('button', { type: 'button', class: 'btn btn-sm btn-ghost fx-back' }, icon('back'), sheet.from === 'all' ? 'Everyone\'s' : 'My reports');
    back.addEventListener('click', () => go(sheet.from || 'mine'));

    const facts = [['Where in the app', r.area], ['How much', r.impact_label], ['Sent', when(r.created_at)],
      reader ? ['From', `${r.reporter || 'unknown'}${r.role === 'member' ? ' (team member)' : r.role === 'manager' ? ' (manager)' : ''}`] : null,
      r.unit_name ? ['Unit', r.unit_name] : null,
      r.me_too ? ['Me too', plural(r.me_too, 'other person', 'other people')] : null,
      reader ? ['How soon', r.priority_label] : null,
      r.same_as ? ['Same as', `Report ${r.same_as}`] : null].filter(Boolean);
    const noticedLines = [['Screen', d.screen], ['Device', d.device], ['Dark look', d.dark === true ? 'Yes' : null],
      ['Connection', d.online === false ? 'Offline' : null]].filter(([, v]) => v);
    const statuses = data.statuses || [];

    const notes = h('ol', { class: 'fx-notes' }, (r.notes || []).map((n) => h('li', { class: n.private ? 'is-private' : n.by_reader ? 'is-reader' : 'is-sender' },
      h('small', {}, `${n.by_reader ? (!reader ? 'Answer' : n.author || 'Answer') : (n.author || 'Sender')}, ${when(n.created_at)}${n.private ? ', administrators only' : ''}`),
      n.status ? h('span', { class: `fx-status is-${TONE[n.status] || 'info'}` }, `Now: ${label(statuses, n.status)}`) : null,
      n.text ? h('p', {}, n.text) : null)));

    // The sender's own steps on it.
    const own = [];
    if (mine && r.can_change) {
      own.push(h('button', { type: 'button', class: 'btn btn-sm', onclick: () => {
        sheet.draft = { editing: r.id, kind: r.kind, impact: r.impact, impactPicked: true, area: r.area, what: r.what,
          steps: r.steps || '', expected: r.expected || '', pictures: (r.pictures || []).slice() };
        go('send');
      } }, 'Change it'));
    }
    if (mine && r.open) {
      own.push(h('button', { type: 'button', class: 'btn btn-sm btn-ghost', onclick: (e) => {
        const b = e.currentTarget;
        if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = 'Tap again to take it back'; return; }
        act(`/api/problems/${r.id}/take-back`, 'POST', null, 'Taken back. It stays on your list.');
      } }, 'Take it back'));
    }
    const verdictBox = mine && r.status === 'done' && !r.verdict ? (() => {
      const note = h('textarea', { rows: '2', maxlength: '4000', placeholder: 'Optional: what you see now' });
      return h('div', { class: 'fx-verdict' }, h('b', {}, 'Does it work now?'), note,
        h('div', { class: 'fx-actions' },
          h('button', { type: 'button', class: 'btn', onclick: () => act(`/api/problems/${r.id}/verdict`, 'POST', { verdict: 'still', note: note.value }, 'Opened again. It goes back to be looked at.') }, 'Still wrong'),
          h('button', { type: 'button', class: 'btn btn-primary', onclick: () => act(`/api/problems/${r.id}/verdict`, 'POST', { verdict: 'works', note: note.value }, 'Thanks. Glad it works.') }, 'Works now')));
    })() : null;

    // Adding to it: the sender says more, the administrator answers.
    const answering = reader && !mine;
    const noteBox = h('textarea', { rows: '3', maxlength: '4000',
      placeholder: answering ? 'Your answer to the sender (optional when only the status changes)' : 'Say more, or answer a question' });
    let status = r.status;
    let priority = r.priority;
    const privateTick = h('input', { type: 'checkbox' });
    const ready = reader && (data.ready_answers || []).length ? h('div', { class: 'fx-chips fx-ready', 'aria-label': 'Ready answers' },
      data.ready_answers.map((text) => h('button', { type: 'button', class: 'fx-chip', title: text, onclick: () => {
        noteBox.value = noteBox.value.trim() ? `${noteBox.value.trim()} ${text}` : text;
        noteBox.focus();
      } }, text.length > 34 ? `${text.slice(0, 32)}...` : text))) : null;
    const others = reader ? (data.all || []).filter((o) => o.id !== r.id && o.status !== 'same' && o.status !== 'withdrawn') : [];
    const samePick = reader && r.open && others.length ? h('select', { 'aria-label': 'Same as another report' },
      h('option', { value: '' }, 'Not the same as another'),
      others.map((o) => h('option', { value: String(o.id) }, `${o.id}. ${o.what.split('\n')[0].slice(0, 70)}`))) : null;
    const publicTick = h('input', { type: 'checkbox' });
    publicTick.checked = r.public;
    publicTick.addEventListener('change', () => act(`/api/problems/${r.id}`, 'PUT', { public: publicTick.checked },
      publicTick.checked ? 'Shown to everybody. They can say Me too.' : 'Shown only to the sender again.'));

    const saveB = h('button', { type: 'button', class: 'btn btn-primary' }, answering ? 'Save and tell the sender' : 'Add the note');
    saveB.addEventListener('click', async () => {
      const text = noteBox.value.trim();
      const body = {};
      if (reader && priority !== r.priority) body.priority = priority;
      if (samePick && samePick.value) body.same_as = samePick.value;
      else if (reader && (status !== r.status || (answering && text && !privateTick.checked))) { body.status = status; body.note = text; }
      const noteOnly = text && !('status' in body);
      if (!Object.keys(body).length && !text) { say(reader ? 'Nothing changed yet.' : 'Write something first.', 'warn'); return; }
      saveB.disabled = true;
      let ok = true;
      if (Object.keys(body).length) ok = !!(await act(`/api/problems/${r.id}`, 'PUT', body, null));
      if (ok && noteOnly) ok = !!(await act(`/api/problems/${r.id}/notes`, 'POST', { text, private: privateTick.checked }, null));
      if (ok) say(privateTick.checked && noteOnly ? 'Kept for administrators only.' : answering ? 'Saved. The sender sees it in My reports.' : 'Added.', 'ok');
      else saveB.disabled = false;
    });
    const copyB = h('button', { type: 'button', class: 'btn btn-sm' }, icon('copy'), 'Copy as text');
    copyB.addEventListener('click', () => copy(asText(r), 'Copied. Paste it where it will be fixed.'));
    const readerStatuses = data.reader_statuses || statuses;

    fill(sheet.body, h('article', { class: 'fx-detail' },
      h('div', { class: 'fx-detail-top' }, back, reader ? copyB : null),
      h('div', { class: 'fx-row-top' }, h('span', { class: `fx-row-ico is-${r.kind}` }, icon(r.kind)), h('b', { class: 'fx-detail-kind' }, r.kind_label), statusPill(r),
        r.verdict_label ? h('span', { class: `fx-status is-${r.verdict === 'works' ? 'ok' : 'bad'}` }, r.verdict_label) : null,
        reader ? h('span', { class: 'fx-num' }, `Report ${r.id}`) : null),
      h('p', { class: 'fx-means' }, r.status_means),
      own.length ? h('div', { class: 'fx-own' }, own) : null,
      verdictBox,
      h('p', { class: 'fx-what' }, r.what),
      r.steps ? h('div', { class: 'fx-expected' }, h('small', {}, 'Steps that make it happen'), h('p', {}, r.steps)) : null,
      r.expected ? h('div', { class: 'fx-expected' }, h('small', {}, 'Expected'), h('p', {}, r.expected)) : null,
      (r.pictures || []).length ? h('div', { class: 'fx-shots' }, r.pictures.map((src, i) => h('a', { href: src, target: '_blank', rel: 'noopener', class: 'fx-shot' },
        h('img', { src, alt: `Picture ${i + 1} sent with the report` })))) : null,
      h('dl', { class: 'fx-facts' }, facts.map(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])),
      reader && (noticedLines.length || (d.messages || []).length) ? h('details', { class: 'fx-noticed' },
        h('summary', {}, 'What the app noticed'),
        h('dl', {}, noticedLines.map(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]),
          (d.messages || []).length ? [h('dt', {}, 'Problem messages'), h('dd', {}, h('ul', {}, d.messages.map((m) => h('li', {}, m))))] : null,
          d.browser ? [h('dt', {}, 'Browser'), h('dd', { class: 'fx-small' }, d.browser)] : null)) : null,
      (r.notes || []).length ? h('div', { class: 'fx-q' }, h('span', { class: 'fx-label' }, 'Notes'), notes) : null,
      reader ? h('div', { class: 'fx-q fx-admin' },
        h('span', { class: 'fx-label' }, 'Where it stands'),
        chips('Where it stands', readerStatuses, readerStatuses.some((x) => x.value === r.status) ? r.status : '', (v) => { status = v; }),
        h('span', { class: 'fx-label' }, 'How soon'),
        chips('How soon', data.priorities || [], r.priority, (v) => { priority = v; }),
        samePick ? field('Same as another report?', samePick, 'Closes this one; its sender counts as a Me too there') : null,
        h('label', { class: 'fx-tick fx-tick-line' }, publicTick, h('span', {}, 'Show to everybody, so others can say Me too (the sender\'s name stays hidden)'))) : null,
      r.status === 'withdrawn' || r.status === 'same' ? null : h('div', { class: 'fx-q fx-reply' },
        h('span', { class: 'fx-label' }, answering ? 'Answer' : 'Add a note'),
        ready,
        noteBox,
        reader ? h('label', { class: 'fx-tick' }, privateTick, h('span', {}, 'Only administrators see this note')) : null,
        reader ? h('small', { class: 'muted' }, 'Not doing and Needs more from you need a few words, so the sender knows why.') : null,
        h('div', { class: 'fx-actions' }, saveB))));
  }

  /* ---------------------------------------------------- now, and from a link */
  function fromAddress() {
    if (window.location.hash !== '#problems') return;
    history.replaceState(null, '', window.location.pathname + window.location.search);
    open({ view: 'mine' });
  }
  function start() {
    dressToasts();
    addButton();
    check();
    setTimeout(fromAddress, 400);
    window.addEventListener('hashchange', fromAddress);
    // A new answer while the app stays open: look again now and then.
    setInterval(() => { if (!sheet && document.visibilityState === 'visible') check(); }, 5 * 60 * 1000);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();

  window.fixit = { open, remember, asText };
}());
