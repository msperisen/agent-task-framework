// Voice input for the terminals ([web] speech): a language and a microphone button in a
// terminal's header, and a draft under the terminal the spoken words go into. They are not
// typed into the program while one speaks: the recognizer changes its last words until a
// sentence ends, and what a program has read cannot be taken back. ⏎ hands the draft over, as
// a paste: to a coordinator or agent it is sent, in a shell it waits at the prompt (a misheard
// command must not run by itself).

import { h, api, toast, menu } from '../util.js';
import { Voice } from './voice.js';
import { Dictation } from './dictation.js';
import { oneLine, chosen } from './text.js';

const MIC = '<svg viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><rect x="7.5" y="2.5" width="5" height="9" rx="2.5"/><path d="M4.5 9.5a5.5 5.5 0 0 0 11 0M10 15v2.5"/></svg>';

/**
 * `terms`: the terminals (terms.js). `kind(id)`: 'agent' (coordinators, too), 'shell', or null
 * when it has ended. `openSettings()`: where the models are downloaded.
 */
export function createSpeech({ terms, kind, openSettings }) {
  let S = null; // /api/speech: {on, lang, words, rev, languages}
  let target = null; // the terminal spoken to
  const drafts = new Map(); // terminal id -> {el, ta, hint, into: Dictation}
  const buttons = new Map(); // a header's buttons -> their terminal
  const voice = new Voice({
    onWords: (words) => dictated(words),
    onState: () => update(),
    onError: (text, kind = 'error') => toast(text, kind === 'error'),
  });
  addEventListener('pagehide', () => voice.stop());

  const lang = () => chosen(S, navigator.language);

  async function load() {
    try { S = await api('speech'); } catch { S = null; } // an atf-web without it, or not reachable: no buttons
    if (!S?.on) { voice.stop(); for (const id of [...drafts.keys()]) discard(id); }
    update();
  }

  // ---- the header's buttons: the language, the microphone
  function buttonsFor(id) {
    const keep = (e) => e.preventDefault(); // the keyboard stays where it is
    const l = h('button', { class: 'icon sp-lang', onmousedown: keep, onclick: (e) => (e.stopPropagation(), pickLang(e)) });
    const m = h('button', { class: 'icon sp-mic', onmousedown: keep, onclick: (e) => (e.stopPropagation(), toggle(id)) });
    m.innerHTML = MIC; // constant markup above
    const el = h('span', { class: 'sp-btns' }, l, m);
    buttons.set(el, id);
    paint(el, id);
    return el;
  }
  function paint(el, id) {
    el.hidden = !S?.on;
    if (el.hidden) return;
    const [l, m] = el.children;
    const now = lang(), st = id === target ? voice.state : 'off';
    l.textContent = (now?.id ?? '?').toUpperCase();
    l.title = `You speak ${now?.name ?? '?'} (click: another language)`;
    m.className = `icon sp-mic ${st}`;
    m.setAttribute('aria-pressed', String(st === 'on' || st === 'loading'));
    m.title = { off: `voice input: speak to this terminal (${now?.name ?? 'no language'})`, loading: 'listening; the recognizer still loads (click: stop)', on: 'listening (click or esc: stop)', ending: 'the last words…' }[st];
  }
  function update() {
    for (const [el, id] of buttons) el.isConnected ? paint(el, id) : buttons.delete(el);
    for (const [id, d] of drafts) hint(id, d);
    if (voice.state === 'off' && again) { const id = again; again = null; start(id); }
  }
  let again = null; // the terminal to go on with, in another language
  async function pickLang(e) {
    await load(); // downloaded from another window meanwhile?
    if (!S?.on) return;
    menu(e, [
      ...S.languages.map((l) => ({ label: `${l.id === lang()?.id ? '● ' : ''}${l.name}`, key: l.installed ? null : `${l.mb} MB, not here yet`, run: () => (l.installed ? setLang(l.id) : openSettings()) })),
      null,
      { label: 'Voice input settings…', run: openSettings },
    ]);
  }
  async function setLang(id) {
    try {
      const r = await api('settings', { scope: 'user', changes: [{ path: ['web', 'speech_language'], value: id }] });
      if (r.error) throw new Error(r.error);
    } catch (e) { return toast(e.message, true); }
    await load();
    if (voice.active) { again = target; voice.stop(); }
  }

  // ---- speaking
  function toggle(id) {
    if (voice.active) {
      const same = target === id;
      voice.stop();
      if (same) return;
    }
    if (voice.state !== 'off') { again = id; return; } // the last words for the other terminal first
    start(id);
  }
  function start(id) {
    if (!S?.on) return openSettings();
    if (!kind(id)) return toast('this terminal has ended', true);
    const l = lang();
    if (!l?.installed) { toast(`voice input: download ${l?.name ?? 'a language'} first (${l?.mb ?? '?'} MB)`); return openSettings(); }
    target = id;
    const d = draftOf(id);
    sync();
    d.ta.focus();
    d.into = new Dictation(d.ta);
    voice.start({ lang: l.id, model: l.model, words: S.words || '', rev: S.rev });
  }
  function dictated(words) {
    const d = drafts.get(target);
    const to = d?.into?.update(words, d.ta);
    if (!to) return;
    d.ta.value = to.value;
    d.ta.setSelectionRange(to.start, to.end);
    if (to.end === to.value.length) d.ta.scrollTop = d.ta.scrollHeight;
  }

  // ---- the draft
  function draftOf(id) {
    let d = drafts.get(id);
    if (d) return d;
    const ta = h('textarea', { class: 'sp-text', rows: 3, 'data-vi': 'off', 'aria-label': 'what you say, before it goes to the terminal', placeholder: 'Speak, or type…' });
    const note = h('span', { class: 'sp-hint' });
    d = { ta, note, into: null, el: h('div', { class: 'sp-draft' }, ta, note) };
    ta.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); hand(id, !e.shiftKey && kind(id) === 'agent'); }
      else if (e.key === 'Escape') {
        e.preventDefault(); e.stopPropagation();
        if (target === id && voice.active && ta.value.trim()) return voice.stop(); // first the microphone: the text stays
        discard(id);
        terms.focus(id);
      }
    });
    drafts.set(id, d);
    hint(id, d);
    clearInterval(timer);
    timer = setInterval(sync, 300);
    return d;
  }
  function hint(id, d) {
    const on = target === id && voice.active;
    d.note.textContent = `${kind(id) === 'agent' ? '⏎ send · ⇧⏎ only insert' : '⏎ insert (it does not run)'} · esc ${on ? 'stop listening' : 'discard'}`;
  }
  /** The draft into its terminal, as a paste; `submit`: and sent. */
  function hand(id, submit) {
    const d = drafts.get(id);
    const text = oneLine(d.ta.value);
    if (!text) return;
    if (!kind(id)) return toast('this terminal has ended: the text stays here', true);
    terms.paste(id, text);
    if (submit) setTimeout(() => terms.input(id, '\r'), 200); // the program reads the paste before the ⏎
    if (submit && target === id && voice.active) {
      // still listening: what is said now is the next message
      d.ta.value = '';
      voice.reset();
      d.into = new Dictation(d.ta);
      return;
    }
    discard(id);
    terms.focus(id);
  }
  function discard(id) {
    const d = drafts.get(id);
    if (!d) return;
    if (target === id) { voice.cancel(); target = null; }
    d.el.parentNode?.classList.remove('sp-has');
    d.el.remove();
    drafts.delete(id);
    if (!drafts.size) clearInterval(timer);
    update();
  }
  let timer = null;
  /** Each draft under its terminal, wherever that shows now; off screen, nobody listens. */
  function sync() {
    const hosts = new Set();
    for (const [id, d] of drafts) {
      const host = terms.shownIn(id), was = d.el.parentNode;
      if (was !== host) {
        was?.classList.remove('sp-has');
        if (host) host.append(d.el);
        else d.el.remove();
      }
      if (host) hosts.add(host);
      else if (target === id && voice.active) voice.stop();
    }
    for (const x of hosts) x.classList.add('sp-has');
  }

  return { load, buttons: buttonsFor, toggle, sync, on: () => !!S?.on };
}
