import {
  AnswerChecker, QuizSession, Srs, Type, blankState, isKatakana,
  parseSentences, parseWords, romajiToHiragana, toHiragana,
} from './logic.js';

const BLOCKED_APP = 'Instagram';
const UNLOCK_FILE = 'KotobaGate/unlock-minutes.txt';
/** Until this many words are marked as known, the quiz uses the whole list. */
const MIN_KNOWN = 5;
const SKIP_MINUTES = 5;
const SKIP_WAIT_SECONDS = 30;

// ---------- Saved progress and settings (this browser only) ----------

const KEY = 'kotobagate';
const store = {
  data: {
    states: {}, needed: 3, unlockMinutes: 15, shortcut: 'KotobaGate Unlock', unlockedUntil: 0,
    // Recently shown words and sentences, so a new quiz doesn't repeat what the last one just asked.
    recent: [], recentSentences: [],
  },

  load() {
    try {
      const saved = JSON.parse(localStorage.getItem(KEY) || '{}');
      Object.assign(this.data, saved);
      for (const k of ['recent', 'recentSentences']) if (!Array.isArray(this.data[k])) this.data[k] = [];
    } catch { /* private mode or blocked storage: start fresh */ }
  },
  save() {
    try { localStorage.setItem(KEY, JSON.stringify(this.data)); } catch { /* ignore */ }
  },
  /** States are stored as [known, sorted, box, due] to keep the saved data small. */
  state(id) {
    const a = this.data.states[id];
    return a ? { known: !!a[0], sorted: !!a[1], box: a[2], due: a[3] } : blankState();
  },
  update(id, s) {
    this.data.states[id] = [s.known ? 1 : 0, s.sorted ? 1 : 0, s.box, s.due];
    this.save();
  },
  set(key, value) {
    this.data[key] = value;
    this.save();
  },
};

// ---------- Data ----------

let words = [];
let sentences = new Map();
let checker;

async function loadData() {
  const [w, s] = await Promise.all(
    ['jlpt_n5.tsv', 'jlpt_n5_sentences.tsv'].map((f) => fetch(f).then((r) => {
      if (!r.ok) throw new Error(`${f}: ${r.status}`);
      return r.text();
    })),
  );
  words = parseWords(w);
  for (const x of parseSentences(s)) {
    if (!sentences.has(x.wordId)) sentences.set(x.wordId, []);
    sentences.get(x.wordId).push(x);
  }
  checker = new AnswerChecker(words);
}

/** Words the quiz draws from: the ones marked as known, or everything until enough are marked. */
function quizPool() {
  const known = words.filter((w) => store.state(w.id).known);
  return known.length >= MIN_KNOWN ? known : words;
}

// The session updates the saved history lists in place; they're written with the next answer.
const newSession = (needed) => new QuizSession({
  pool: quizPool(), sentences, state: (id) => store.state(id), needed,
  recent: store.data.recent, recentSentences: store.data.recentSentences,
});

// ---------- Tiny DOM helper ----------

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') el.className = v;
    else if (k in el) el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

const app = document.getElementById('app');
function show(...nodes) {
  app.replaceChildren(...nodes);
  window.scrollTo(0, 0);
}

const timeOf = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

// ---------- Speech ----------

function say(text) {
  if (!('speechSynthesis' in window)) return;
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'ja-JP';
  const voice = speechSynthesis.getVoices().find((v) => v.lang.replace('_', '-').startsWith('ja'));
  if (voice) u.voice = voice;
  u.rate = 0.9;
  speechSynthesis.cancel();
  speechSynthesis.speak(u);
}

// ---------- Quiz ----------

/**
 * Asks questions from `session` until it is passed, then shows `finishLabel` which calls `onFinished`.
 * `extra` is drawn under the question (used for the emergency skip on the gate).
 */
function quizScreen({ session, title, finishLabel, onFinished, extra }) {
  let question = session.next(Date.now());
  let outcome = null; // { right, note }
  let hint = null;
  let input;

  function settle(ok, note = null) {
    const now = Date.now();
    const w = question.word;
    session.record(w, ok);
    const s = store.state(w.id);
    store.update(w.id, ok ? Srs.correct(s, now) : Srs.wrong(s, now));
    outcome = { right: ok, note };
    hint = null;
    say(question.sentence?.full ?? w.readings[0]);
    render();
  }

  function submit() {
    if (outcome) return;
    const q = question;
    const v = q.type === Type.READ ? checker.checkReading(input.value, q.word) : checker.checkWritten(input.value, q.word);
    if (v.kind === 'correct') settle(true);
    else if (v.kind === 'note') settle(true, v.text);
    else if (v.kind === 'wrong') settle(false);
    else { hint = v.text; render(); input.focus(); }
  }

  function next() {
    question = session.next(Date.now());
    outcome = null;
    input.value = '';
    render();
    input.focus(); // still inside the tap, so iOS opens the keyboard
  }

  function render() {
    const typed = input?.value ?? '';
    const progress = Math.min(session.correctCount, session.needed);
    const nodes = [
      h('p', { class: 'eyebrow' }, title),
      h('div', { class: 'progress' }, h('div', { style: `width:${(progress / session.needed) * 100}%` })),
      h('p', { class: 'muted small' }, `${progress} / ${session.needed} correct`),
      prompt(question),
    ];
    if (!outcome) {
      const hintEl = h('p', { class: 'hint' }, hint ?? '');
      input = h('input', {
        class: 'answer', type: 'text', lang: 'ja', value: typed,
        autocomplete: 'off', autocapitalize: 'off', spellcheck: false, enterKeyHint: 'done',
        placeholder: question.type === Type.READ ? 'かな or romaji' : '日本語',
        onInput: () => { hint = null; hintEl.textContent = ''; },
        onKeydown: (e) => {
          // Enter during kana→kanji conversion only confirms the conversion.
          if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); submit(); }
        },
      });
      input.setAttribute('autocorrect', 'off');
      nodes.push(
        input, hintEl,
        h('div', { class: 'row' },
          h('button', { class: 'primary', onClick: submit }, 'Check'),
          h('button', { onClick: () => settle(false) }, "I don't know")),
      );
    } else {
      nodes.push(reveal(question, outcome));
      nodes.push(session.passed
        ? h('button', { class: 'primary wide', onClick: onFinished }, finishLabel)
        : h('button', { class: 'primary wide', onClick: next }, 'Next'));
    }
    if (extra) nodes.push(extra);
    show(h('main', { class: 'quiz' }, nodes));
    if (!outcome && document.activeElement !== input) input.focus();
  }

  render();
}

function prompt(q) {
  const w = q.word;
  let label, big, small;
  if (q.type === Type.WRITE) {
    label = 'Write in Japanese';
    big = w.meaning;
    const n = w.readings[0].length;
    small = isKatakana(w.word) ? `katakana · ${n} kana` : `${n} kana`;
  } else if (q.type === Type.READ) {
    label = 'Type the reading (kana or romaji)';
    big = w.word;
    small = checker.isHomograph(w) ? w.meaning : null;
  } else {
    label = 'Fill in the blank';
    big = q.sentence.withBlank;
    small = q.sentence.english;
  }
  return h('section', { class: 'prompt' },
    h('p', { class: 'label' }, label),
    h('p', { class: `big ${q.type}`, lang: q.type === Type.WRITE ? 'en' : 'ja' }, big),
    small && h('p', { class: 'muted' }, small));
}

function reveal(q, outcome) {
  const w = q.word;
  return h('section', { class: `card reveal ${outcome.right ? 'right' : 'missed'}` },
    h('p', { class: 'verdict' }, outcome.right ? '✓ Correct' : '✗ Not quite'),
    outcome.note && h('p', {}, outcome.note),
    h('div', { class: 'word-line' },
      h('span', { class: 'jp', lang: 'ja' }, w.word),
      h('div', {},
        w.word !== w.kana && h('p', { class: 'reading', lang: 'ja' }, w.readings.join('・')),
        h('p', { class: 'muted' }, w.meaning))),
    q.sentence && h('p', { class: 'sentence', lang: 'ja' }, q.sentence.full),
    q.sentence && h('p', { class: 'muted small' }, q.sentence.english),
    'speechSynthesis' in window &&
      h('button', { class: 'link', onClick: () => say(q.sentence?.full ?? w.readings[0]) }, '🔊 Listen'),
    !outcome.right && h('p', { class: 'muted small' }, 'This word will come back in a moment.'));
}

// ---------- The gate in front of Instagram ----------

let gateSession = null;

function gateScreen() {
  if (!gateSession || gateSession.passed) gateSession = newSession(store.data.needed);
  quizScreen({
    session: gateSession,
    title: `Answer ${gateSession.needed} to open ${BLOCKED_APP}`,
    finishLabel: `Open ${BLOCKED_APP}`,
    onFinished: () => unlock(store.data.unlockMinutes),
    extra: emergencySkip(),
  });
}

/** Runs the Shortcuts shortcut that saves the unlock time and opens Instagram. */
function unlock(minutes) {
  store.set('unlockedUntil', Date.now() + minutes * 60_000);
  gateSession = null;
  const name = encodeURIComponent(store.data.shortcut);
  location.href = `shortcuts://run-shortcut?name=${name}&input=text&text=${minutes}`;
  setTimeout(() => { location.hash = ''; }, 1500);
}

/** A way out in case something breaks, slow enough that it isn't tempting. */
function emergencySkip() {
  const wrap = h('div', { class: 'skip' });
  let timer = null;
  const idle = () => wrap.replaceChildren(
    h('button', { class: 'link muted', onClick: start }, `Emergency skip (${SKIP_MINUTES} min)`));
  function start() {
    let left = SKIP_WAIT_SECONDS;
    const btn = h('button', { class: 'link muted', onClick: () => { clearInterval(timer); idle(); } });
    const tick = () => { btn.textContent = `Skipping in ${left}s… tap to cancel`; };
    tick();
    wrap.replaceChildren(btn);
    timer = setInterval(() => {
      left--;
      if (left > 0) return tick();
      clearInterval(timer);
      unlock(SKIP_MINUTES);
    }, 1000);
  }
  window.addEventListener('hashchange', () => clearInterval(timer), { once: true });
  idle();
  return wrap;
}

// ---------- Home ----------

function homeScreen() {
  const d = store.data;
  const known = words.filter((w) => store.state(w.id).known).length;
  const unlocked = d.unlockedUntil > Date.now();

  show(h('main', {},
    h('h1', {}, 'KotobaGate ', h('span', { lang: 'ja' }, 'ことば門')),
    h('p', { class: 'muted' }, `A short Japanese quiz in front of ${BLOCKED_APP}. JLPT N5 vocabulary.`),

    h('section', { class: 'card' },
      h('h2', {}, unlocked ? `${BLOCKED_APP} is open until ${timeOf(d.unlockedUntil)}` : `${BLOCKED_APP} gate`),
      h('p', { class: 'muted small' }, 'The gate runs through the Shortcuts app. Set it up once on the iPhone.'),
      h('a', { class: 'button', href: '#setup' }, 'Setup guide')),

    h('section', { class: 'card' },
      h('h2', {}, `Words: ${known} of ${words.length} known`),
      known < MIN_KNOWN && h('p', { class: 'muted small' },
        `The quiz only asks words marked as known. Until at least ${MIN_KNOWN} are marked, it uses all N5 words.`),
      h('a', { class: 'button primary', href: '#words' }, 'Choose the words you know'),
      h('a', { class: 'button', href: '#list' }, 'Word list & search'),
      h('a', { class: 'button', href: '#practice' }, 'Practice now')),

    h('section', { class: 'card' },
      h('h2', {}, 'Settings'),
      stepper(`Correct answers to open ${BLOCKED_APP}`, 'needed', 1, 10, 1),
      stepper(`${BLOCKED_APP} stays open for (minutes)`, 'unlockMinutes', 5, 120, 5),
      backup()),

    h('p', { class: 'muted small' },
      'Word list based on open-anki-jlpt-decks (MIT) and tanos.co.uk (CC BY). ',
      h('a', { class: 'link', href: 'THIRD_PARTY_NOTICES.md' }, 'Credits & licenses')),
  ));
}

function stepper(label, key, min, max, step) {
  const value = h('b', { class: 'value' }, store.data[key]);
  const change = (delta) => {
    store.set(key, Math.min(max, Math.max(min, store.data[key] + delta)));
    value.textContent = store.data[key];
  };
  return h('div', { class: 'stepper' },
    h('span', {}, label),
    h('button', { 'aria-label': 'less', onClick: () => change(-step) }, '−'),
    value,
    h('button', { 'aria-label': 'more', onClick: () => change(step) }, '+'));
}

/** Progress lives in Safari's storage; this lets it be copied somewhere safe and restored. */
function backup() {
  const box = h('textarea', { rows: 3, placeholder: 'Backup text appears here, or paste one to restore.' });
  const msg = h('p', { class: 'muted small' });
  return h('details', {},
    h('summary', {}, 'Backup & restore'),
    h('p', { class: 'muted small' },
      'Progress is saved in Safari on this phone only. Copy the backup into Notes now and then.'),
    box,
    h('div', { class: 'row' },
      h('button', {
        onClick: async () => {
          box.value = JSON.stringify(store.data);
          try { await navigator.clipboard.writeText(box.value); msg.textContent = 'Copied.'; } catch { box.select(); }
        },
      }, 'Make backup'),
      h('button', {
        onClick: () => {
          try {
            store.data = { ...store.data, ...validBackup(JSON.parse(box.value)) };
            store.save();
            msg.textContent = 'Restored.';
          } catch { msg.textContent = "That doesn't look like a KotobaGate backup."; }
        },
      }, 'Restore')),
    msg);
}

/**
 * Keeps only progress and settings from pasted backup text, with sane values.
 * Never the shortcut name: a pasted backup must not change which shortcut the page runs.
 */
function validBackup(data) {
  const states = data?.states;
  if (!states || typeof states !== 'object' || Array.isArray(states)) throw new Error('no states');
  const ids = new Set(words.map((w) => w.id));
  const clean = {};
  for (const [id, a] of Object.entries(states)) {
    if (ids.has(id) && Array.isArray(a) && a.length === 4 && a.every(Number.isFinite)) clean[id] = a;
  }
  const int = (v, min, max, fallback) => (Number.isInteger(v) && v >= min && v <= max ? v : fallback);
  return {
    states: clean,
    needed: int(data.needed, 1, 10, store.data.needed),
    unlockMinutes: int(data.unlockMinutes, 5, 120, store.data.unlockMinutes),
  };
}

// ---------- Choosing known words, by category ----------

/** Category names in list order. */
const categories = () => [...new Set(words.map((w) => w.category))];
const inCategory = (i) => words.filter((w) => w.category === categories()[i]);
const knownCount = (list) => list.filter((w) => store.state(w.id).known).length;

function markAll(list, known) {
  for (const w of list) store.update(w.id, { ...store.state(w.id), sorted: true, known });
}

function categoriesScreen() {
  const rows = categories().map((name, i) => {
    const list = inCategory(i);
    const known = knownCount(list);
    const all = known === list.length;
    return h('li', {},
      h('a', { href: `#words/${i}` },
        h('span', { class: 'gloss' },
          h('span', {}, name),
          h('span', { class: 'muted small' }, `${known} of ${list.length} known`)),
        h('span', { class: 'chev', 'aria-hidden': 'true' }, '›')),
      h('button', {
        class: `chip${all ? ' on' : ''}`,
        onClick: () => {
          const y = window.scrollY;
          markAll(list, !all);
          categoriesScreen();
          window.scrollTo(0, y);
        },
      }, all ? '✓ Known' : 'Know all'));
  });
  show(h('main', {},
    h('a', { class: 'link', href: '#' }, '← Back'),
    h('h1', {}, 'Words you know'),
    h('p', { class: 'muted' },
      'Tap "Know all" for groups you already know, or open a group to tick single words. '
      + 'The quiz only asks known words, so mark a few groups before starting.'),
    h('p', { class: 'muted small' }, `${knownCount(words)} of ${words.length} known`),
    h('ul', { class: 'cats' }, rows)));
}

function categoryScreen(i) {
  const list = inCategory(i);
  if (!list.length) { location.hash = '#words'; return; }
  const count = h('p', { class: 'muted small' });
  const ul = h('ul', { class: 'words' });
  function render() {
    count.textContent = `${knownCount(list)} of ${list.length} known`;
    ul.replaceChildren(...list.map((w) => wordRow(w, render)));
  }
  show(h('main', {},
    h('a', { class: 'link', href: '#words' }, '← All groups'),
    h('h1', {}, categories()[i]),
    count,
    h('div', { class: 'row' },
      h('button', { onClick: () => { markAll(list, true); render(); } }, 'Know all'),
      h('button', { onClick: () => { markAll(list, false); render(); } }, 'Know none'),
      h('a', { class: 'button', href: `#sort/${i}` }, 'One by one')),
    ul));
  render();
}

/** Shows the group's unsorted words one at a time: "Know it" or "Not yet". */
function sortScreen(i) {
  const list = inCategory(i);
  const history = [];

  function render() {
    const word = list.find((w) => !store.state(w.id).sorted);
    const sortedCount = list.filter((w) => store.state(w.id).sorted).length;
    const mark = (known) => {
      store.update(word.id, { ...store.state(word.id), sorted: true, known, due: 0 });
      history.push(word.id);
      render();
    };
    show(h('main', { class: 'center' },
      h('p', { class: 'eyebrow' }, 'Do you know this word?'),
      h('p', { class: 'muted small' }, `${categories()[i]} · ${sortedCount} / ${list.length}`),
      word
        ? [
          h('p', { class: 'jp huge', lang: 'ja' }, word.word),
          word.word !== word.kana && h('p', { class: 'reading', lang: 'ja' }, word.readings.join('・')),
          h('p', {}, word.meaning),
          h('div', { class: 'row even' },
            h('button', { class: 'tall', onClick: () => mark(false) }, 'Not yet'),
            h('button', { class: 'tall primary', onClick: () => mark(true) }, 'Know it')),
        ]
        : [h('h2', {}, 'Group done!'), h('a', { class: 'button primary', href: '#words' }, 'Back to groups')],
      history.length > 0 && h('button', {
        class: 'link',
        onClick: () => {
          const id = history.pop();
          store.update(id, { ...store.state(id), sorted: false, known: false });
          render();
        },
      }, 'Undo'),
      h('a', { class: 'link', href: `#words/${i}` }, 'Done for now')));
  }
  render();
}

/** One word with a "known" checkbox; tapping anywhere on the row toggles it. */
function wordRow(w, onChange) {
  const box = h('input', {
    type: 'checkbox', checked: store.state(w.id).known, 'aria-label': 'known',
    onChange: () => {
      store.update(w.id, { ...store.state(w.id), known: box.checked, sorted: true });
      onChange?.();
    },
  });
  return h('li', {},
    h('label', {},
      h('span', { class: 'jp', lang: 'ja' }, w.word),
      h('span', { class: 'gloss' },
        w.word !== w.kana && h('span', { class: 'reading', lang: 'ja' }, w.readings.join('・')),
        h('span', { class: 'muted' }, w.meaning)),
      box));
}

// ---------- Word list ----------

function listScreen() {
  let query = '';
  let filter = 'all';
  const count = h('p', { class: 'muted small' });
  const list = h('ul', { class: 'words' });
  const chips = h('div', { class: 'row' });

  function matches(w) {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    if ([...w.forms].some((f) => f.includes(q))) return true;
    const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`\\b${escaped}`).test(w.meaning.toLowerCase())) return true;
    const kana = /^[a-z' -]+$/.test(q) ? romajiToHiragana(q) : toHiragana(q);
    return !!kana && w.readings.some((r) => toHiragana(r).includes(kana));
  }

  function render() {
    chips.replaceChildren(...[['all', 'All'], ['known', 'Known'], ['new', 'Not yet']].map(([f, label]) =>
      h('button', { class: `chip${filter === f ? ' on' : ''}`, onClick: () => { filter = f; render(); } }, label)));
    const shown = words.filter((w) => {
      const known = store.state(w.id).known;
      return (filter === 'all' || (filter === 'known') === known) && matches(w);
    });
    count.textContent = `${shown.length} words`;
    list.replaceChildren(...shown.map((w) => wordRow(w)));
  }

  show(h('main', {},
    h('a', { class: 'link', href: '#' }, '← Back'),
    h('input', {
      class: 'search', type: 'search', placeholder: 'Search: 日本語, kana, romaji or English',
      autocapitalize: 'off', onInput: (e) => { query = e.target.value; render(); },
    }),
    chips, count, list));
  render();
}

// ---------- Setup guide ----------

function setupScreen() {
  const gateUrl = `${location.origin}${location.pathname}#gate`;
  const d = store.data;
  const copy = (text) => h('button', {
    class: 'small', onClick: async (e) => {
      try { await navigator.clipboard.writeText(text); e.target.textContent = 'Copied'; } catch { /* ignore */ }
    },
  }, 'Copy');

  const step = (title, ...items) => h('section', { class: 'card' }, h('h2', {}, title), h('ol', {}, items.map((i) => h('li', {}, i))));

  show(h('main', { class: 'guide' },
    h('a', { class: 'link', href: '#' }, '← Back'),
    h('h1', {}, 'Set up the gate'),
    h('p', { class: 'muted' },
      `iPhones don't let apps block other apps, so the Shortcuts app does the gating: when ${BLOCKED_APP} opens, `
      + 'a shortcut checks whether it was unlocked recently and, if not, opens this quiz. Passing the quiz runs a '
      + `second shortcut that saves the unlock minutes and opens ${BLOCKED_APP}. One-time setup, about 10 minutes.`),
    h('p', { class: 'muted small' },
      'Use this page in Safari (not a home-screen web app), because progress is stored in Safari. '
      + 'A bookmark or "Add to Home Screen" from Safari is fine.'),

    step('1. Japanese keyboard',
      'Settings → General → Keyboard → Keyboards → Add New Keyboard → Japanese.',
      'Pick Kana (flick) or Romaji (QWERTY). Switch keyboards with 🌐 while answering.'),

    h('section', { class: 'card' },
      h('h2', {}, 'How to put a value into an action'),
      h('p', {}, 'Blue rounded labels in an action are variables. To put one into an action\'s field (Apple\'s wording):'),
      h('ul', {},
        h('li', {}, 'Touch and hold the field, then choose the variable from the list (Shortcut Input, Current Date).'),
        h('li', {}, 'For the result of an earlier action: tap the field, tap Select Variable, then tap the blue label under that action.'),
        h('li', {}, 'To remove a variable from a field: tap it, then tap Clear.'))),

    step(`2. Shortcut "${d.shortcut}" (saves the unlock)`,
      'Open the Shortcuts app → Shortcuts tab → + (top right).',
      ['Tap the name at the top, choose Rename, and type exactly: ', h('code', {}, d.shortcut), ' ', copy(d.shortcut)],
      'Tap ⓘ (Details) at the bottom, turn on Show in Share Sheet, tap Done. A first block appears: '
        + '"Receive Any input from Share Sheet". Leave it as it is. This is what makes Shortcut Input available.',
      'Tap the search field at the bottom, type Save File, and tap it.',
      'The action reads "Save [File] to …". Touch and hold File and choose Shortcut Input. '
        + 'It now reads "Save Shortcut Input". (The quiz sends the number of minutes, like 15.)',
      ['Tap the ▸ arrow on the action to show its options: turn off Ask Where to Save, set the folder to Shortcuts, '
        + 'set Subpath to ', h('code', {}, UNLOCK_FILE), ' ', copy(UNLOCK_FILE), ', and turn on Overwrite If File Exists.'],
      `Search for Open App, add it, tap App and choose ${BLOCKED_APP}.`,
      'Tap Done. The shortcut has exactly these: Receive input, Save File, Open App.'),

    step('3. Shortcut "KotobaGate Check" (decides whether to show the quiz)',
      'It looks at when the file was last saved and how many minutes it holds, so no dates are written or read as text.',
      ['New shortcut (+), renamed to exactly: ', h('code', {}, 'KotobaGate Check'), ' ', copy('KotobaGate Check')],
      ['Add Get File from Folder. Set the folder to Shortcuts and the path to ', h('code', {}, UNLOCK_FILE), ' ', copy(UNLOCK_FILE),
        '. Tap ▸ and turn off Error If Not Found.'],
      'Add If. Its input is File. Tap Condition and choose "does not have any value".',
      ['Inside this first If (before Otherwise), add Open URLs with the quiz address, then add Stop This Shortcut under it: ',
        h('code', { class: 'block' }, gateUrl), copy(gateUrl)],
      'Leave the Otherwise of this first If empty. This part sends her to the quiz when there is no unlock file yet, instead of stopping with an error.',
      'Below End If, add Get Numbers from Input. Tap its input → Select Variable → tap the File label under the first action.',
      'Add Get Details of Files. Tap Detail and choose Last Modified Date. Then tap its input (it says Numbers) '
        + 'and choose File instead: tap Select Variable and tap the File label under the first action.',
      'Add Get Time Between Dates. Set it to: Last Modified Date and Current Date, in Minutes '
        + '(touch and hold the date fields to pick them; tap the unit to choose Minutes).',
      'Add a second If. Its input is Time Between Dates. Tap Condition and choose "is less than". '
        + 'Tap Number, tap Select Variable, and tap the Numbers label under the second action.',
      'This second If block has three parts: If, Otherwise, End If. Leave the part under If empty.',
      'Search for Open URLs, add it, and drag it so it sits between Otherwise and End If. '
        + 'Tap its URL field and paste the quiz address:',
      [h('code', { class: 'block' }, gateUrl), copy(gateUrl)],
      'Tap Done. Order: Get File · If no value: Open URLs, Stop This Shortcut, End If · Get Numbers · Get Details · '
        + 'Get Time Between Dates · If less than: (empty), Otherwise: Open URLs, End If.'),

    step(`4. Automation: when ${BLOCKED_APP} opens`,
      'Shortcuts → Automation tab → + (top right) → App.',
      `Tap Choose, pick ${BLOCKED_APP}, tick "Is Opened" (only), and select "Run Immediately".`,
      'Tap Next and choose the KotobaGate Check shortcut.',
      'If there is a "Notify When Run" switch, turn it off.',
      'An automation from an earlier setup can stay: it only runs KotobaGate Check by name.'),

    step('5. Try it',
      `Open ${BLOCKED_APP}. Safari should switch to the quiz.`,
      `Pass the quiz and tap "Open ${BLOCKED_APP}". Safari asks to open Shortcuts: tap Open. `
        + `${BLOCKED_APP} opens and stays open for the unlock time.`,
      ['Or test step 2 alone here: ', h('button', { class: 'small', onClick: () => unlock(1) }, 'Unlock for 1 minute'),
        ` (${BLOCKED_APP} opens; after a minute it is locked again).`]),

    h('section', { class: 'card' },
      h('h2', {}, 'Updating from the earlier setup'),
      h('p', {}, 'The earlier steps saved a date as text (unlocked.txt), and iOS 27 stopped reading it back, '
        + `so ${BLOCKED_APP} bounced straight back to the quiz. Delete both KotobaGate shortcuts and follow steps 2 and 3 again. `
        + 'Keep the automation. The old unlocked.txt in Files → Shortcuts → KotobaGate can be deleted.')),

    h('section', { class: 'card' },
      h('h2', {}, 'If something goes wrong'),
      h('ul', {},
        h('li', {}, 'The quiz opens even right after unlocking: in the Files app, open Shortcuts → KotobaGate → unlock-minutes.txt. '
          + 'It should hold just the unlock minutes, like 15. If it is missing, tap "Unlock for 1 minute" in step 5 (that runs step 2 with input) '
          + 'and look again; if it is still missing, step 2 didn\'t save it: check its Save File folder and Subpath. '
          + 'If it is empty, step 2 isn\'t receiving the minutes (check that Show in Share Sheet is on and Save File saves Shortcut Input).'),
        h('li', {}, 'To see what KotobaGate Check is thinking: right after unlocking, add a Show Result action after '
          + 'Get Time Between Dates and run the shortcut with ▶. It should show a small number (minutes since unlocking), '
          + 'smaller than the number in the file. Remove Show Result afterwards.'),
        h('li', {}, 'Safari keeps opening new tabs: in Settings → Apps → Safari → Close Tabs, choose After One Day.'),
        h('li', {}, 'To pause the gate, open the automation and turn it off.'))),
  ));
}

// ---------- Routing ----------

function route() {
  const page = location.hash.slice(1);
  if (page === 'gate') return gateScreen();
  if (page === 'words') return categoriesScreen();
  if (/^words\/\d+$/.test(page)) return categoryScreen(Number(page.split('/')[1]));
  if (/^sort\/\d+$/.test(page)) return sortScreen(Number(page.split('/')[1]));
  if (page === 'list') return listScreen();
  if (page === 'setup') return setupScreen();
  if (page === 'practice') {
    return quizScreen({
      session: newSession(10), title: 'Practice', finishLabel: 'Done',
      onFinished: () => { location.hash = ''; },
    });
  }
  return homeScreen();
}

store.load();
loadData().then(() => {
  window.addEventListener('hashchange', route);
  route();
}).catch((e) => {
  show(h('main', {}, h('h1', {}, 'Could not load the word list'), h('p', { class: 'muted' }, String(e))));
});

// Some browsers load voices late; ask early so the first "Listen" has a Japanese voice.
if ('speechSynthesis' in window) speechSynthesis.getVoices();
