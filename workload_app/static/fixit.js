/* Selecao+ — fixit.js: "Problem or idea", on every page (styles in fixit.css).
 *
 * Anybody can say, from wherever they are, that something is wrong or could
 * work better, or send an idea or a question:
 *  - the button in the top bar opens it, and so does "Report this" on every
 *    red problem message, which fills in the message for them;
 *  - they pick what kind it is, where in the app, how much it gets in the way,
 *    say what happened and what they expected, and can add a screenshot (made
 *    smaller on the phone before it is sent);
 *  - what the app noticed by itself goes with it, shown first and with a box
 *    to leave it out: the tab, the screen, the last problem messages shown;
 *  - "My reports" lists theirs, where each one stands and every answer, with
 *    a box to add more; a dot on the button says a new answer came;
 *  - the site's administrator also has "Everyone's": every report, how many
 *    are open and how many stop somebody's work, a filter, where each stands
 *    with an answer, and "Copy as text" to hand one (or all open) on.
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
  };

  /* What each kind asks, so the boxes say exactly what is wanted. */
  const ASK = {
    wrong: { what: 'What happened?', hint: 'What you did, and what the app did',
      expected: 'What did you expect instead?', impact: 'slows' },
    better: { what: 'What could work better?', hint: 'What is slow, unclear or takes too many taps',
      expected: 'How would it be better?', impact: 'small' },
    idea: { what: 'What would you like the app to do?', hint: 'The idea, and what it would save you',
      expected: '', impact: 'small' },
    question: { what: 'What would you like to know?', hint: 'Ask it as you would ask a colleague',
      expected: '', impact: 'small' },
  };
  /* The colour and word of where a report stands (never colour alone). */
  const TONE = { new: 'info', looking: 'info', need_info: 'warn', planned: 'info', done: 'ok', not_doing: 'muted' };
  const KIND_FILTERS = [
    ['open', 'Open'], ['new', 'New'], ['stops', 'Stops work'], ['done', 'Done'], ['not_doing', 'Not doing'], ['all', 'All'],
  ];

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
  const icon = (name) => h('span', { class: 'fx-ico', html: ICON[name] });
  const say = (message, kind = '') => (window.kit ? window.kit.toast(message, kind) : null);
  const base = () => (typeof BASE === 'string' ? BASE : '');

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
      const label = tab.textContent.replace(/\s+/g, ' ').trim();
      if (label && !seen.has(label)) { seen.add(label); out.push(label); }
    }
    if (document.getElementById('member-main')) {
      for (const label of ['My page', 'My day', 'My week', 'My timesheet', 'Notifications']) out.push(label);
    }
    for (const label of ['Signing in', 'On the phone app', 'Somewhere else']) if (!seen.has(label)) out.push(label);
    return out;
  }
  function noticed() {
    const unit = (document.getElementById('unit-title') || document.getElementById('member-unit') || {}).textContent || '';
    const phone = window.matchMedia('(max-width: 700px)').matches;
    const standalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
    return {
      tab: hereNow(),
      unit: unit.trim().slice(0, 120),
      screen: `${window.innerWidth} x ${window.innerHeight}${phone ? ', phone size' : ''}`,
      device: `${/iphone|ipad|ipod/i.test(navigator.userAgent) ? 'iPhone or iPad' : /android/i.test(navigator.userAgent) ? 'Android' : /windows/i.test(navigator.userAgent) ? 'Windows' : /mac/i.test(navigator.userAgent) ? 'Mac' : 'Other'}${standalone ? ', home-screen app' : ', browser'}`,
      browser: navigator.userAgent.slice(0, 300),
      dark: window.matchMedia('(prefers-color-scheme: dark)').matches,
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
    const title = data.unread_reports ? `${data.unread_reports} new report(s) to read` : n ? `${n} new answer(s) to your reports` : '';
    badge.title = title;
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
    const title = h('h3', { class: 'fx-title' }, 'Problems and ideas');
    const box = h('div', { class: 'fx-sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Problems and ideas' },
      h('div', { class: 'fx-head' }, title,
        h('button', { type: 'button', class: 'fx-close', 'aria-label': 'Close', title: 'Close', html: ICON.close, onclick: () => close() })),
      tabs, body);
    document.body.append(scrim, box);
    scrim.addEventListener('click', () => close());
    sheet = { scrim, box, body, tabs, data: null, view: start.view || 'send', start, filter: 'open', detail: null, draft: null };
    document.addEventListener('keydown', onKey);
    load().then(() => go(sheet && sheet.view));
    go(sheet.view);
  }
  function onKey(e) { if (e.key === 'Escape' && sheet) { e.preventDefault(); close(); } }
  function close() {
    if (!sheet) return;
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
    const mineNew = data.unread_answers || 0;
    const allNew = data.unread_reports || 0;
    const items = [['send', 'Tell us', 0], ['mine', `My reports${data.mine ? ` (${data.mine.length})` : ''}`, mineNew]];
    if (data.can_read_all) items.push(['all', `Everyone's${data.counts ? ` (${data.counts.open} open)` : ''}`, allNew]);
    sheet.tabs.replaceChildren(...items.map(([key, label, n]) => {
      const b = h('button', { type: 'button', role: 'tab', class: 'fx-tab', 'aria-selected': String(sheet.view === key || (sheet.view === 'detail' && sheet.from === key)) },
        label, n ? h('span', { class: 'fx-tab-new' }, `${n} new`) : null);
      b.addEventListener('click', () => go(key));
      return b;
    }));
  }
  function go(view) {
    if (!sheet) return;
    sheet.view = view;
    drawTabs();
    sheet.body.scrollTop = 0;
    if (view === 'send') drawSend();
    else if (view === 'mine') drawList('mine');
    else if (view === 'all') drawList('all');
    else if (view === 'detail') drawDetail();
  }

  /* -- Tell us ------------------------------------------------------------ */
  function chips(name, options, value, onPick, { icons = false } = {}) {
    const row = h('div', { class: `fx-chips${icons ? ' fx-chips-big' : ''}`, role: 'radiogroup', 'aria-label': name });
    for (const { value: v, label } of options) {
      const b = h('button', { type: 'button', role: 'radio', class: 'fx-chip', 'aria-checked': String(v === value), 'data-value': v },
        icons && ICON[v] ? icon(v) : null, h('span', {}, label));
      b.addEventListener('click', () => {
        for (const other of row.children) other.setAttribute('aria-checked', String(other === b));
        onPick(v);
      });
      row.append(b);
    }
    return row;
  }
  const field = (label, control, hint) => h('label', { class: 'fx-field' },
    h('span', { class: 'fx-label' }, label, hint ? h('small', {}, hint) : null), control);

  function drawSend() {
    const data = sheet.data || {};
    const s = sheet.start;
    const d = sheet.draft || (sheet.draft = {
      kind: s.kind || 'wrong', impact: s.impact || ASK[s.kind || 'wrong'].impact, area: hereNow(),
      what: s.what || '', expected: '', picture: null, withDetails: true,
    });
    const kinds = data.kinds || [{ value: 'wrong', label: 'Something is wrong' }, { value: 'better', label: 'Could work better' },
      { value: 'idea', label: 'A new idea' }, { value: 'question', label: 'A question' }];
    const impacts = data.impacts || [{ value: 'stops', label: 'It stops my work' }, { value: 'slows', label: 'It slows me down' }, { value: 'small', label: 'Small thing' }];

    const whatBox = h('textarea', { rows: '4', maxlength: '4000', placeholder: ASK[d.kind].hint });
    whatBox.value = d.what;
    whatBox.addEventListener('input', () => { d.what = whatBox.value; });
    const expectedBox = h('textarea', { rows: '2', maxlength: '4000', placeholder: 'Optional' });
    expectedBox.value = d.expected;
    expectedBox.addEventListener('input', () => { d.expected = expectedBox.value; });
    const whatField = field(ASK[d.kind].what, whatBox);
    const expectedField = field(ASK[d.kind].expected || 'More', expectedBox);
    expectedField.hidden = !ASK[d.kind].expected;
    const impactRow = chips('How much does it get in the way?', impacts, d.impact, (v) => { d.impact = v; d.impactPicked = true; });

    const kindRow = chips('What is it?', kinds, d.kind, (v) => {
      d.kind = v;
      if (!d.impactPicked) {
        d.impact = ASK[v].impact;
        for (const b of impactRow.children) b.setAttribute('aria-checked', String(b.dataset.value === d.impact));
      }
      whatField.querySelector('.fx-label').firstChild.textContent = ASK[v].what;
      whatBox.placeholder = ASK[v].hint;
      expectedField.hidden = !ASK[v].expected;
      expectedField.querySelector('.fx-label').firstChild.textContent = ASK[v].expected || 'More';
    }, { icons: true });

    const where = h('select', { 'aria-label': 'Where in the app' });
    const list = places();
    if (!list.includes(d.area)) list.unshift(d.area);
    for (const p of list) where.append(h('option', { value: p }, p));
    where.value = d.area;
    where.addEventListener('change', () => { d.area = where.value; });

    // The picture: shrunk here, so a phone screenshot is sent in a moment.
    const preview = h('div', { class: 'fx-picture' });
    const fileInput = h('input', { type: 'file', accept: 'image/*', class: 'fx-file', 'aria-label': 'Add a screenshot or photo' });
    const drawPicture = () => {
      preview.replaceChildren();
      if (d.picture) {
        preview.append(h('img', { src: d.picture, alt: 'The picture you added' }),
          h('button', { type: 'button', class: 'btn btn-sm', onclick: () => { d.picture = null; fileInput.value = ''; drawPicture(); } }, 'Take the picture off'));
      } else {
        const pickB = h('button', { type: 'button', class: 'btn btn-sm fx-add-picture' }, icon('photo'), 'Add a screenshot or photo');
        pickB.addEventListener('click', () => fileInput.click());
        preview.append(pickB, h('small', { class: 'muted' }, 'A picture of the screen shows it best. Optional.'));
      }
    };
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      try { d.picture = await shrink(file); } catch (_) { say('That picture could not be read. Try a screenshot.', 'warn'); }
      drawPicture();
    });
    drawPicture();

    // What goes with it, shown before it is sent.
    const info = noticed();
    const tick = h('input', { type: 'checkbox' });
    tick.checked = d.withDetails;
    tick.addEventListener('change', () => { d.withDetails = tick.checked; });
    const lines = [['Tab', info.tab], ['Unit', info.unit], ['Screen', info.screen], ['Device', info.device]]
      .filter(([, v]) => v);
    const detailsBox = h('details', { class: 'fx-noticed' },
      h('summary', {}, h('label', { class: 'fx-tick', onclick: (e) => e.stopPropagation() }, tick,
        h('span', {}, `Send what the app noticed${info.messages.length ? ` (with ${info.messages.length} problem message${info.messages.length > 1 ? 's' : ''})` : ''}`)),
      h('small', { class: 'fx-see' }, 'See it')),
      h('dl', {}, lines.map(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]),
        info.messages.length ? [h('dt', {}, 'Problem messages'), h('dd', {}, h('ul', {}, info.messages.map((m) => h('li', {}, m))))] : null),
      h('p', { class: 'muted' }, 'Nothing else is sent: no figures and no other screens.'));

    const sendB = h('button', { type: 'button', class: 'btn btn-primary fx-send' }, 'Send');
    sendB.addEventListener('click', async () => {
      if ((d.what || '').trim().length < 3) { say('Say in a few words what happened or what you would like.', 'warn'); whatBox.focus(); return; }
      sendB.disabled = true;
      sendB.textContent = 'Sending';
      try {
        const out = await call('/api/problems', { method: 'POST', body: {
          kind: d.kind, impact: d.impact, area: d.area, what: d.what,
          expected: ASK[d.kind].expected ? d.expected : '', picture: d.picture,
          details: d.withDetails ? info : { tab: info.tab },
        } });
        say('Sent. You will see the answer in My reports.', 'ok');
        sheet.draft = null;
        sheet.start = {};
        await load();
        openReport(out.report.id, 'mine');
      } catch (error) {
        say(error.message, 'warn');
        sendB.disabled = false;
        sendB.textContent = 'Send';
      }
    });

    sheet.body.replaceChildren(h('div', { class: 'fx-form' },
      h('p', { class: 'fx-lead' }, 'Tell us what is wrong or what could be better. Every report is read, and the answer comes back here.'),
      h('div', { class: 'fx-q' }, h('span', { class: 'fx-label' }, 'What is it?'), kindRow),
      field('Where in the app?', where),
      whatField,
      expectedField,
      h('div', { class: 'fx-q' }, h('span', { class: 'fx-label' }, 'How much does it get in the way?'), impactRow),
      h('div', { class: 'fx-q' }, h('span', { class: 'fx-label' }, 'Picture'), preview, fileInput),
      detailsBox,
      h('div', { class: 'fx-actions' }, sendB)));
    if (!d.what) setTimeout(() => { if (window.matchMedia('(pointer: fine)').matches) whatBox.focus(); }, 60);
    else { whatBox.focus(); whatBox.setSelectionRange(whatBox.value.length, whatBox.value.length); }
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

  /* -- the lists ---------------------------------------------------------- */
  const statusPill = (r) => h('span', { class: `fx-status is-${TONE[r.status] || 'info'}` }, r.status_label);

  function row(r, from) {
    const unread = from === 'mine' ? r.sender_unread : r.reader_unread;
    const b = h('button', { type: 'button', class: `fx-row${unread ? ' is-unread' : ''}` },
      h('span', { class: `fx-row-ico is-${r.kind}` }, icon(r.kind)),
      h('span', { class: 'fx-row-main' },
        h('span', { class: 'fx-row-top' }, h('b', {}, r.kind_label), statusPill(r),
          r.impact === 'stops' && r.open ? h('span', { class: 'fx-status is-bad' }, 'Stops work') : null,
          unread ? h('span', { class: 'fx-tab-new' }, from === 'mine' ? 'New answer' : 'New') : null),
        h('span', { class: 'fx-row-what' }, r.what.split('\n')[0].slice(0, 140)),
        h('small', {}, [from === 'all' ? r.reporter : null, r.area, when(r.created_at),
          r.notes ? `${r.notes} note${r.notes > 1 ? 's' : ''}` : null, r.has_picture ? 'picture' : null]
          .filter(Boolean).join(' · '))));
    b.addEventListener('click', () => openReport(r.id, from));
    return b;
  }

  function drawList(which) {
    const data = sheet.data;
    if (!data) {
      sheet.body.replaceChildren(h('p', { class: 'muted fx-empty' }, sheet.error || 'Opening your reports.'));
      return;
    }
    if (which === 'mine') {
      const mine = data.mine || [];
      if (data.unread_answers) call('/api/problems?seen=1').then((fresh) => { if (sheet) { sheet.data = fresh; showCount(fresh); drawTabs(); } }).catch(() => {});
      sheet.body.replaceChildren(h('div', { class: 'fx-list' },
        mine.length ? mine.map((r) => row(r, 'mine'))
          : h('div', { class: 'fx-empty' }, h('b', {}, 'Nothing sent yet.'),
            h('p', { class: 'muted' }, 'When something is wrong or could be better, Tell us. The answer comes back here.'),
            h('button', { type: 'button', class: 'btn btn-primary', onclick: () => go('send') }, 'Tell us'))));
      return;
    }
    const all = data.all || [];
    const c = data.counts || {};
    const pick = sheet.filter;
    const shown = all.filter((r) => (pick === 'all' ? true : pick === 'open' ? r.open
      : pick === 'stops' ? r.open && r.impact === 'stops' : r.status === pick));
    const filters = h('div', { class: 'fx-chips fx-filter', role: 'radiogroup', 'aria-label': 'Show' },
      KIND_FILTERS.map(([key, label]) => {
        const n = key === 'all' ? all.length : c[key] || 0;
        const b = h('button', { type: 'button', role: 'radio', class: 'fx-chip', 'aria-checked': String(key === pick) }, `${label} ${n}`);
        b.addEventListener('click', () => { sheet.filter = key; drawList('all'); });
        return b;
      }));
    const copyAll = h('button', { type: 'button', class: 'btn btn-sm' }, icon('copy'), 'Copy these as text');
    copyAll.addEventListener('click', async () => {
      try {
        const full = await Promise.all(shown.slice(0, 40).map((r) => call(`/api/problems/${r.id}`).then((o) => o.report)));
        copy(full.map(asText).join('\n\n----\n\n'), `${full.length} report(s) copied. Paste them where they will be fixed.`);
      } catch (error) { say(error.message, 'warn'); }
    });
    sheet.body.replaceChildren(
      h('div', { class: 'fx-cards' },
        h('div', { class: 'fx-card' }, h('b', {}, String(c.open || 0)), h('span', {}, 'open')),
        h('div', { class: `fx-card${c.stops ? ' is-bad' : ''}` }, h('b', {}, String(c.stops || 0)), h('span', {}, 'stop somebody\'s work')),
        h('div', { class: 'fx-card' }, h('b', {}, String(c.new || 0)), h('span', {}, 'nobody has looked at')),
        h('div', { class: 'fx-card' }, h('b', {}, String(c.done || 0)), h('span', {}, 'done'))),
      h('div', { class: 'fx-list-head' }, filters, shown.length ? copyAll : null),
      h('div', { class: 'fx-list' }, shown.length ? shown.map((r) => row(r, 'all'))
        : h('p', { class: 'muted fx-empty' }, all.length ? 'None here. Pick another filter above.' : 'Nobody has sent a report yet.')));
  }

  /* -- one report ----------------------------------------------------------- */
  async function openReport(id, from) {
    if (!sheet) return;
    sheet.from = from;
    sheet.view = 'detail';
    drawTabs();
    sheet.body.replaceChildren(h('p', { class: 'muted fx-empty' }, 'Opening the report.'));
    try {
      const out = await call(`/api/problems/${id}`);
      if (!sheet) return;
      sheet.detail = out.report;
      sheet.canRead = out.can_read_all;
      drawDetail();
      load().then(() => { if (sheet) drawTabs(); });
    } catch (error) {
      sheet.body.replaceChildren(h('p', { class: 'fx-empty' }, error.message));
    }
  }

  function asText(r) {
    const d = r.details || {};
    return [
      `${r.kind_label} (#${r.id}), ${r.impact_label.toLowerCase()}`,
      `Where it stands: ${r.status_label}`,
      `From: ${r.reporter || 'unknown'}${r.unit_name ? `, ${r.unit_name}` : ''}, ${when(r.created_at)}`,
      `Where in the app: ${r.area || 'not said'}`,
      '',
      r.what,
      r.expected ? `\nExpected: ${r.expected}` : '',
      d.screen || d.device ? `\nScreen: ${d.screen || ''}. Device: ${d.device || ''}.` : '',
      (d.messages || []).length ? `Problem messages shown:\n${d.messages.map((m) => `  ${m}`).join('\n')}` : '',
      r.has_picture ? 'A picture came with it (open it in the app).' : '',
      (r.notes || []).length ? `\nNotes:\n${r.notes.map((n) => `  ${when(n.created_at)} ${n.author}${n.status ? ` [${(sheet && sheet.data && (sheet.data.statuses || []).find((s) => s.value === n.status) || {}).label || n.status}]` : ''}: ${n.text}`).join('\n')}` : '',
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

  function drawDetail() {
    const r = sheet.detail;
    if (!r) { go(sheet.from || 'mine'); return; }
    const reader = !!sheet.canRead;
    const mine = !reader || (sheet.data && (sheet.data.mine || []).some((m) => m.id === r.id));
    const d = r.details || {};
    const back = h('button', { type: 'button', class: 'btn btn-sm btn-ghost fx-back' }, icon('back'), sheet.from === 'all' ? 'Everyone\'s' : 'My reports');
    back.addEventListener('click', () => go(sheet.from || 'mine'));

    const facts = [['Where in the app', r.area], ['How much', r.impact_label], ['Sent', when(r.created_at)],
      reader ? ['From', `${r.reporter || 'unknown'}${r.role === 'member' ? ' (team member)' : r.role === 'manager' ? ' (manager)' : ''}`] : null,
      r.unit_name ? ['Unit', r.unit_name] : null].filter(Boolean);
    const noticedLines = [['Screen', d.screen], ['Device', d.device], ['Dark look', d.dark === true ? 'Yes' : null]].filter(([, v]) => v);

    const notes = h('ol', { class: 'fx-notes' }, (r.notes || []).map((n) => h('li', { class: n.by_reader ? 'is-reader' : 'is-sender' },
      h('small', {}, `${n.by_reader ? (mine && !reader ? 'Answer' : n.author || 'Answer') : (n.author || 'Sender')}, ${when(n.created_at)}`),
      n.status ? h('span', { class: `fx-status is-${TONE[n.status] || 'info'}` }, `Now: ${((sheet.data && sheet.data.statuses) || []).find((s) => s.value === n.status)?.label || n.status}`) : null,
      n.text ? h('p', {}, n.text) : null)));

    // Adding to it: the sender says more, the administrator answers.
    const noteBox = h('textarea', { rows: '3', maxlength: '4000',
      placeholder: reader && !mine ? 'Your answer to the sender (optional when only the status changes)' : 'Say more, or answer a question' });
    let status = r.status;
    const statusRow = reader ? chips('Where it stands', (sheet.data && sheet.data.statuses) || [], r.status, (v) => { status = v; }) : null;
    const saveB = h('button', { type: 'button', class: 'btn btn-primary' }, reader && !mine ? 'Save and tell the sender' : 'Add the note');
    saveB.addEventListener('click', async () => {
      const text = noteBox.value.trim();
      saveB.disabled = true;
      try {
        let out;
        if (reader && (status !== r.status || !mine)) {
          out = await call(`/api/problems/${r.id}`, { method: 'PUT', body: { status, note: text } });
        } else {
          if (!text) { say('Write something first.', 'warn'); saveB.disabled = false; return; }
          out = await call(`/api/problems/${r.id}/notes`, { method: 'POST', body: { text } });
        }
        sheet.detail = out.report;
        say(reader && !mine ? 'Saved. The sender sees it in My reports.' : 'Added.', 'ok');
        await load();
        drawTabs();
        drawDetail();
      } catch (error) {
        say(error.message, 'warn');
        saveB.disabled = false;
      }
    });
    const copyB = h('button', { type: 'button', class: 'btn btn-sm' }, icon('copy'), 'Copy as text');
    copyB.addEventListener('click', () => copy(asText(r), 'Copied. Paste it where it will be fixed.'));

    sheet.body.replaceChildren(h('article', { class: 'fx-detail' },
      h('div', { class: 'fx-detail-top' }, back, reader ? copyB : null),
      h('div', { class: 'fx-row-top' }, h('span', { class: `fx-row-ico is-${r.kind}` }, icon(r.kind)), h('b', { class: 'fx-detail-kind' }, r.kind_label), statusPill(r)),
      h('p', { class: 'fx-means' }, r.status_means),
      h('p', { class: 'fx-what' }, r.what),
      r.expected ? h('div', { class: 'fx-expected' }, h('small', {}, 'Expected'), h('p', {}, r.expected)) : null,
      r.picture ? h('a', { href: r.picture, target: '_blank', rel: 'noopener', class: 'fx-shot' }, h('img', { src: r.picture, alt: 'The picture sent with the report' })) : null,
      h('dl', { class: 'fx-facts' }, facts.map(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])),
      reader && (noticedLines.length || (d.messages || []).length) ? h('details', { class: 'fx-noticed' },
        h('summary', {}, 'What the app noticed'),
        h('dl', {}, noticedLines.map(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]),
          (d.messages || []).length ? [h('dt', {}, 'Problem messages'), h('dd', {}, h('ul', {}, d.messages.map((m) => h('li', {}, m))))] : null,
          d.browser ? [h('dt', {}, 'Browser'), h('dd', { class: 'fx-small' }, d.browser)] : null)) : null,
      (r.notes || []).length ? h('div', { class: 'fx-q' }, h('span', { class: 'fx-label' }, 'Notes'), notes) : null,
      h('div', { class: 'fx-q fx-reply' },
        reader ? h('span', { class: 'fx-label' }, 'Where it stands') : null, statusRow,
        h('span', { class: 'fx-label' }, reader && !mine ? 'Answer' : 'Add a note'), noteBox,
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
