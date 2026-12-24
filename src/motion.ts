import { flushSync } from 'react-dom';

/*
 * Whether things may move. The device's own setting decides, until the visitor says otherwise on the home page.
 * Style sheets read the answer from data-motion on the page.
 */
const KEY = 'satr-motion';
const calm = matchMedia('(prefers-reduced-motion: reduce)');
let choice: string | null = null;
try { choice = localStorage.getItem(KEY); } catch { /* storage is blocked, so the choice lasts for this visit */ }
const heard = new Set<() => void>();

export const isStill = () => (choice ? choice === 'off' : calm.matches);
const tell = () => { document.documentElement.dataset.motion = isStill() ? 'off' : 'on'; heard.forEach((f) => f()); };
export function setMotion(on: boolean) {
  choice = on ? 'on' : 'off';
  try { localStorage.setItem(KEY, choice); } catch { /* as above */ }
  tell();
}
export const onMotion = (f: () => void) => { heard.add(f); return () => { heard.delete(f); }; };
calm.addEventListener('change', tell);
tell();

/** Swap the home page and the editor, one coming down over the other where the browser can do that. */
export function handover(way: 'open' | 'leave', change: () => void) {
  if (isStill() || !document.startViewTransition || document.hidden) { change(); return; }
  const page = document.documentElement;
  page.dataset.way = way;
  const t = document.startViewTransition(() => flushSync(change));
  // A skipped animation is not a failure: the page has changed either way.
  t.ready.catch(() => {});
  void t.finished.catch(() => {}).then(() => { delete page.dataset.way; });
}
