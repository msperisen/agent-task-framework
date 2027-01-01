// Small decisions of voice input, without a page (tests).

/** A draft as one line: a line break would send or run it early in some programs. */
export const oneLine = (s) => String(s).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/ {2,}/g, ' ').trim();

/** The language spoken: the setting, else the browser's if it is offered, else English. */
export function chosen(s, browser = '') {
  const all = s?.languages ?? [];
  const of = (id) => all.find((l) => l.id === id);
  return of(s?.lang) || of(String(browser).slice(0, 2).toLowerCase()) || of('en') || null;
}
