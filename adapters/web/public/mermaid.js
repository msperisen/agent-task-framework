// Mermaid diagrams in rendered Markdown (```mermaid blocks): drawn as SVG wherever Markdown is
// shown (renderMarkdown). Third-party: mermaid (MIT), in vendor/, loaded the first time a
// diagram is shown (it is large). A document from a repository must never run script in a
// page that acts as the human: mermaid runs in its strict mode (no click handlers, its own
// sanitizer), without HTML labels, and what it draws is cleaned again here (no script, no
// foreignObject, no event attributes, no links or styles that load anything).

const SRC = './vendor/mermaid/mermaid.min.js';
const MAX_TEXT = 50_000; // a diagram's source beyond this is shown as code
const drawn = new Map(); // `${theme}\n${source}` → {svg} | {error}: a redraw shows it at once
const DRAWN_MAX = 200;

// ---------------------------------------------------------------- pure (tested)

/** Mermaid's settings for a theme: its colours from the page's CSS variables ({name: value}). */
export function mermaidConfig(v, font = 'JetBrains Mono, monospace') {
  const c = (n, d) => (v[n] || d || '').trim();
  return {
    startOnLoad: false,
    securityLevel: 'strict',
    htmlLabels: false,
    flowchart: { htmlLabels: false, useMaxWidth: false },
    theme: 'base',
    darkMode: isDark(c('base', '#24273a')),
    fontFamily: font,
    themeVariables: {
      fontFamily: font,
      fontSize: '13px',
      darkMode: isDark(c('base', '#24273a')),
      background: c('base'),
      mainBkg: c('surface0'),
      primaryColor: c('surface0'),
      primaryTextColor: c('text'),
      primaryBorderColor: c('blue'),
      secondaryColor: c('surface1'),
      secondaryTextColor: c('text'),
      secondaryBorderColor: c('mauve'),
      tertiaryColor: c('mantle'),
      tertiaryTextColor: c('text'),
      tertiaryBorderColor: c('overlay0'),
      lineColor: c('overlay1'),
      textColor: c('text'),
      nodeTextColor: c('text'),
      titleColor: c('text'),
      edgeLabelBackground: c('base'),
      clusterBkg: c('mantle'),
      clusterBorder: c('surface2'),
      noteBkgColor: c('surface1'),
      noteTextColor: c('text'),
      noteBorderColor: c('yellow'),
      actorBkg: c('surface0'),
      actorBorder: c('blue'),
      actorTextColor: c('text'),
      signalColor: c('text'),
      signalTextColor: c('text'),
      labelBoxBkgColor: c('surface0'),
      labelTextColor: c('text'),
      errorBkgColor: c('red'),
      errorTextColor: c('crust'),
    },
  };
}

/** Whether a colour (#rgb, #rrggbb) is dark. */
export function isDark(hex) {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(hex).trim());
  if (!m) return true;
  const s = m[1].length === 3 ? [...m[1]].map((x) => x + x).join('') : m[1];
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(s.slice(i, i + 2), 16));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 128;
}

/**
 * CSS from a drawn diagram, made unable to load anything: @import rules gone, url(…) kept only
 * for references inside the diagram (url(#id)), expression() and behaviours gone.
 */
export function cleanCss(css) {
  return String(css)
    .replace(/@import[^;]*;?/gi, '')
    .replace(/url\(\s*(['"]?)\s*(?!#)[^)]*\)/gi, 'none')
    .replace(/expression\s*\(/gi, '(')
    .replace(/(-moz-binding|behavior)\s*:[^;}]*/gi, '');
}

// ---------------------------------------------------------------- in the page

let loading = null;
/** mermaid, loaded once (a script of its own: it sets globalThis.mermaid). */
function load() {
  return (loading ??= new Promise((ok, fail) => {
    if (globalThis.mermaid) return ok(globalThis.mermaid);
    const s = document.createElement('script');
    s.src = SRC;
    s.onload = () => (globalThis.mermaid ? ok(globalThis.mermaid) : fail(new Error('mermaid did not load')));
    s.onerror = () => ((loading = null), fail(new Error('mermaid could not be loaded')));
    document.head.append(s);
  }));
}

const VARS = ['base', 'mantle', 'crust', 'surface0', 'surface1', 'surface2', 'overlay0', 'overlay1', 'text', 'blue', 'mauve', 'red', 'yellow'];
/** The theme now: its name (the stylesheet) and its colours. */
function theme() {
  const cs = getComputedStyle(document.documentElement);
  const vars = Object.fromEntries(VARS.map((n) => [n, cs.getPropertyValue(`--${n}`)]));
  const font = cs.getPropertyValue('--mono').trim() || 'JetBrains Mono, monospace';
  return { key: `${document.getElementById('theme')?.getAttribute('href') || ''} ${VARS.map((n) => vars[n].trim()).join(',')}`, vars, font };
}

let seq = 0;
let queue = Promise.resolve(); // mermaid draws one diagram at a time
let configured = '';
/** A diagram drawn: {svg} (cleaned markup) or {error}. */
function draw(text, th) {
  const key = `${th.key}\n${text}`;
  if (drawn.has(key)) return Promise.resolve(drawn.get(key));
  const job = queue.then(async () => {
    if (drawn.has(key)) return drawn.get(key);
    let out;
    try {
      const m = await load();
      if (configured !== th.key) m.initialize(mermaidConfig(th.vars, th.font)), (configured = th.key);
      const { svg } = await m.render(`atf-mmd-${++seq}`, text);
      out = { svg: cleanSvg(svg) };
    } catch (e) {
      out = { error: String(e?.message || e).split('\n').slice(0, 6).join('\n') };
      document.getElementById(`datf-mmd-${seq}`)?.remove(); // what mermaid leaves behind on an error
    }
    if (drawn.size >= DRAWN_MAX) drawn.delete(drawn.keys().next().value);
    drawn.set(key, out);
    return out;
  });
  queue = job.catch(() => {});
  return job;
}

const DROP = new Set(['script', 'foreignobject', 'iframe', 'object', 'embed', 'image', 'audio', 'video', 'animate', 'set', 'animatemotion', 'animatetransform', 'handler', 'listener']);
/** SVG markup from mermaid, cleaned (see the top), as markup again. */
function cleanSvg(markup) {
  const doc = new DOMParser().parseFromString(markup, 'image/svg+xml'); // inert
  const svg = doc.documentElement;
  if (svg.nodeName.toLowerCase() !== 'svg' || doc.querySelector('parsererror')) throw new Error('the diagram could not be drawn');
  const walk = (el) => {
    for (const c of [...el.children]) {
      if (DROP.has(c.localName.toLowerCase())) {
        c.remove();
        continue;
      }
      for (const a of [...c.attributes]) {
        const n = a.name.toLowerCase();
        const v = a.value.trim();
        if (n.startsWith('on')) c.removeAttribute(a.name);
        else if ((n === 'href' || n === 'xlink:href' || n === 'src') && !v.startsWith('#')) c.removeAttribute(a.name);
        else if (n === 'style' || /url\(/i.test(v)) c.setAttribute(a.name, cleanCss(v));
      }
      if (c.localName.toLowerCase() === 'a') c.replaceWith(...c.childNodes); // no links out of a diagram
      if (c.localName.toLowerCase() === 'style') c.textContent = cleanCss(c.textContent);
      walk(c);
    }
  };
  for (const a of [...svg.attributes]) if (a.name.toLowerCase().startsWith('on')) svg.removeAttribute(a.name);
  walk(svg);
  return new XMLSerializer().serializeToString(svg);
}

/** An SVG element from cleaned markup: as wide as its box at most (its own width kept in --w). */
function svgNode(markup) {
  const doc = new DOMParser().parseFromString(markup, 'image/svg+xml');
  const svg = document.importNode(doc.documentElement, true);
  const vb = (svg.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number);
  const w = vb.length === 4 && vb[2] > 0 ? vb[2] : parseFloat(svg.getAttribute('width')) || 0;
  svg.removeAttribute('width');
  svg.removeAttribute('height');
  svg.removeAttribute('style');
  if (w) svg.style.setProperty('--w', `${Math.ceil(w)}px`);
  return svg;
}

/**
 * The ```mermaid blocks in rendered Markdown (`root`) drawn: each becomes a diagram (the
 * source stays a click away: "source"), one mermaid cannot draw shows its source and why.
 * Drawn diagrams are kept per theme: a redraw of the page shows them at once, in place.
 */
export function drawDiagrams(root) {
  const blocks = root.querySelectorAll('pre > code.language-mermaid');
  if (!blocks.length) return;
  const th = theme();
  for (const code of blocks) {
    const pre = code.parentElement;
    const text = code.textContent;
    if (text.length > MAX_TEXT) continue;
    const box = document.createElement('div');
    box.className = 'mmd';
    const fig = document.createElement('div');
    fig.className = 'mmd-fig';
    const tools = document.createElement('div');
    tools.className = 'mmd-tools';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'mmd-src';
    btn.textContent = 'source';
    btn.title = 'show the diagram’s source (again: the diagram)';
    btn.onclick = (e) => {
      e.stopPropagation();
      const on = box.classList.toggle('src');
      btn.textContent = on ? 'diagram' : 'source';
    };
    const size = document.createElement('button');
    size.type = 'button';
    size.className = 'mmd-src';
    size.textContent = 'actual size';
    size.title = 'the diagram at its own size, scrolled sideways (again: fitted to the width)';
    size.onclick = (e) => {
      e.stopPropagation();
      const on = box.classList.toggle('full');
      size.textContent = on ? 'fit' : 'actual size';
    };
    tools.append(size, btn);
    pre.replaceWith(box);
    box.append(tools, fig, pre);
    const show = (r) => {
      if (r.svg) {
        fig.replaceChildren(svgNode(r.svg));
        box.classList.remove('wait');
        box.title = '';
      } else {
        const err = document.createElement('div');
        err.className = 'mmd-err';
        err.textContent = `This diagram could not be drawn: ${r.error}`;
        fig.replaceChildren(err);
        box.classList.add('bad', 'src');
        tools.remove();
        box.classList.remove('wait');
      }
    };
    const key = `${th.key}\n${text}`;
    if (drawn.has(key)) show(drawn.get(key));
    else {
      box.classList.add('wait', 'src'); // its source until it is drawn
      draw(text, th).then((r) => (box.classList.remove('src'), show(r)));
    }
  }
}
