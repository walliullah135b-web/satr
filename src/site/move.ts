import { gsap } from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { type Person, Street } from './street';

gsap.registerPlugin(ScrollTrigger);
type Covered = Record<string, boolean>;
export interface Move { cover(next: Covered): void; measure(): void; stop(): void }

const HIDDEN = 'inset(-12% 101% -22% -2%)', OPEN = 'inset(-12% -2% -22% -2%)', GONE = 'inset(-12% -2% -22% 101%)';

/** Everything that moves on the home page. The page reads and works without it. */
export function start(root: HTMLElement, onCover: (c: Covered) => void, { still, flat, opening }: { still: boolean; flat: boolean; opening: boolean }): Move {
  const $ = <T extends HTMLElement>(q: string) => root.querySelector<T>(q)!;
  const tale = $('.tale'), pin = $('.pin'), hero = $('.hero'), main = $('main'), bar = $('.bar');
  const street = new Street($<HTMLCanvasElement>('.pin .street')), end = new Street($<HTMLCanvasElement>('.last .street'));
  street.still = end.still = still;
  // A phone shows two or three people at a time, so the one who is not covered starts in view.
  if (street.canvas.clientWidth < 700) street.gather('Speaker', 0.3);
  const off = new AbortController(), on = { signal: off.signal };

  const put = (p: Person, covered: boolean, delay = 0, fast = false) => {
    p.covered = covered;
    if (still) gsap.set(p, { cover: +covered });
    else gsap.to(p, { cover: +covered, duration: fast ? 0.45 : 0.8, delay, ease: 'power3.inOut', overwrite: true });
  };
  const state = (): Covered => Object.fromEntries(street.people.filter((p) => p.figure.kind !== 'cat').map((p) => [p.name, p.covered]));
  // The first thing a visitor sees happen: the screen lifts, but stays on everyone, and then leaves the speaker too.
  for (const p of street.people) if (p.figure.kind !== 'cat') { p.covered = p.name !== 'Speaker'; p.cover = 1; if (!p.covered) put(p, false, opening && !flat ? 1.5 : 0.3); }
  for (const p of end.people) if (p.figure.kind !== 'cat') { p.covered = true; p.cover = 1; }

  /** People are as tall as the room under the words allows, whatever the owner has written there. */
  const tall = { hero: 0.4, act: 0.5 };
  const under = (box: HTMLElement, words: string[], most: number) => {
    const top = box.getBoundingClientRect().top, h = box.clientHeight;
    const low = Math.max(...words.map((q) => $(q).getBoundingClientRect().bottom - top));
    return Math.min(most, Math.max(0.2, (h * 0.955 - low - 14) / (h * 1.03)));
  };
  const fit = () => {
    if (flat) { end.view.tall = 0.42; return; }
    tall.hero = under(pin, root.querySelector('.trouble') ? ['.start', '.trouble'] : ['.start'], 0.46);
    tall.act = under(pin, ['.covers p', '.fits p', '.picks p'], 0.56);
    end.view.tall = under($('.last'), ['.end .pick', '.meaning'], 0.46);
  };

  let story: gsap.core.Timeline | null = null, sealed = false, waiting = false;
  const LIFT = 5;
  const slot = () => {
    const s = $('.slot').getBoundingClientRect(), p = pin.getBoundingClientRect();
    street.slot = { x: s.left - p.left, y: s.top - p.top, w: s.width, h: s.height };
  };

  fit();
  const made = gsap.context(() => {
    if (flat) {
      Object.assign(street.view, { drop: 0, tight: 1, shrink: 0, tall: 0.88 });
      street.bare = 0;
      return;
    }
    street.view = Object.assign(street.view, { drop: 0, tight: 0, shrink: 0, tall: tall.hero });
    street.bare = end.bare = 0.46;
    const parts = (act: string) => gsap.utils.toArray<HTMLElement>(`${act} > *`, root);
    const t = (story = gsap.timeline({ defaults: { ease: 'power2.inOut' }, scrollTrigger: { trigger: tale, start: 'top top', end: 'bottom bottom', scrub: 0.6, invalidateOnRefresh: true, onRefresh: () => { slot(); fit(); } } }));
    const enter = (act: string, at: number) => t.fromTo(parts(act), { clipPath: HIDDEN }, { clipPath: OPEN, duration: 0.42, stagger: 0.1, ease: 'power2.out' }, at);
    const leave = (act: string, at: number) => t.fromTo(parts(act), { clipPath: OPEN }, { clipPath: GONE, duration: 0.25, stagger: 0.03, ease: 'power2.in', immediateRender: false }, at);
    const v = street.view;
    t.to(v, { drop: 1, duration: 1.15, ease: 'power1.inOut' }, 0);
    enter('.covers', 0.95); leave('.covers', 2);
    t.to(v, { tight: 1, duration: 1.3, ease: 'power1.inOut' }, 2.2);
    enter('.fits', 3.05); leave('.fits', 4.25);
    enter('.picks', 4.55); leave('.picks', 6.1);
    t.to(v, { shrink: 1, duration: 1.1, ease: 'power3.inOut' }, 6.25);
    enter('.saves', 7); t.to({}, { duration: 0.9 });

    // The nought grows until its middle is the next page.
    const ring = $('.ring'), disc = $('.disc'), limits = $('.limits'), hold = $('.hold'), zoom = { near: 0.6, k: 1, far: 1 };
    const grow = () => {
      const r = ring.getBoundingClientRect(), h = hold.getBoundingClientRect();
      const x = r.left - h.left + r.width / 2, y = r.top - h.top + r.height / 2, rx = r.width / 2, ry = r.height / 2;
      zoom.far = Math.hypot(Math.max(x, h.width - x) / (rx * 0.5), Math.max(y, h.height - y) / (ry * 0.64)) * 1.04;
      const k = zoom.k <= 1 ? zoom.near : 1 + (zoom.k - 1) * (zoom.far - 1);
      disc.style.clipPath = `ellipse(${rx * k}px ${ry * k}px at ${x}px ${y}px)`;
      limits.style.clipPath = `ellipse(${rx * 0.5 * k}px ${ry * 0.64 * k}px at ${x}px ${y}px)`;
    };
    grow();
    gsap.to(zoom, { near: 1, ease: 'power2.out', onUpdate: grow, scrollTrigger: { trigger: hold, start: 'top 80%', end: 'top top', scrub: 0.6, onRefresh: grow } });
    const through = gsap.timeline({ scrollTrigger: { trigger: '.zero', start: 'top top', end: () => `+=${$('.zero').offsetHeight - innerHeight * 2}`, scrub: 0.6, invalidateOnRefresh: true } });
    through.to({}, { duration: 0.35 })
      .fromTo(zoom, { k: 1 }, { k: 2, duration: 1.1, ease: 'power2.in', onUpdate: grow, immediateRender: false })
      .fromTo(limits, { backgroundColor: '#ffffff' }, { backgroundColor: '#b8321f', duration: 0.4, ease: 'power1.in' }, 0.35)
      .fromTo(gsap.utils.toArray<HTMLElement>('.limits > *', root), { clipPath: HIDDEN }, { clipPath: OPEN, duration: 0.4, stagger: 0.12, ease: 'power2.out', immediateRender: true }, 1.42)
      .to({}, { duration: 0.35 });

    gsap.fromTo(gsap.utils.toArray<HTMLElement>('.none > *, .count .unit', root), { clipPath: HIDDEN }, { clipPath: OPEN, duration: 1, stagger: 0.14, ease: 'expo.out', scrollTrigger: { trigger: hold, start: 'top 55%' } });

    // The chosen speed covers its own word as fast as it works, starting when it is first seen.
    const speeds = $('.speeds');
    gsap.fromTo(gsap.utils.toArray<HTMLElement>('.speeds legend, .speeds label', root), { clipPath: HIDDEN }, { clipPath: OPEN, duration: 1, stagger: 0.09, ease: 'expo.out', clearProps: 'clipPath', scrollTrigger: { trigger: speeds, start: 'top 45%', onEnter: () => speeds.classList.add('seen') } });
    return () => { story = null; speeds.classList.remove('seen'); disc.style.clipPath = limits.style.clipPath = hero.style.clipPath = ''; };
  });

  // The owner's pictures arrive after the page, and each is uncovered once as it is reached.
  const seen = new WeakSet<Element>();
  const uncover = () => {
    if (!flat) made.add(() => gsap.utils.toArray<HTMLElement>('.owner-banner, .owner-gallery img', root).forEach((p) => {
      if (seen.has(p)) return;
      seen.add(p);
      gsap.fromTo(p, { clipPath: 'inset(0 0 100% 0)' }, { clipPath: 'inset(0 0 0% 0)', duration: 1.1, ease: 'expo.out', scrollTrigger: { trigger: p, start: 'top 82%' } });
    }));
  };

  const tick = (_: number, ms: number) => {
    const view = innerHeight, edge = main.getBoundingClientRect().bottom;
    if (story) {
      const v = street.view, full = v.drop >= 1 && v.tight <= 0;
      // While the screen hides the whole street, everyone behind it is covered, ready for it to tighten.
      if (full && !sealed) { for (const p of street.people) if (p.figure.kind !== 'cat') { gsap.killTweensOf(p); p.covered = true; p.cover = 1; } street.gather('Speaker', 0.42); onCover(state()); waiting = true; }
      sealed = full;
      street.empty = v.drop < 1 && !!root.querySelector('.owner-hero');
      street.follow = v.drop >= 1 ? 'Speaker' : null;
      v.tall = v.drop >= 1 ? tall.act : tall.hero;
      if (waiting && story.time() > LIFT) { waiting = false; put(street.people.find((p) => p.name === 'Speaker')!, false); onCover(state()); }
      const y = v.drop * (pin.clientHeight + 90) - 62;
      hero.style.clipPath = v.drop > 0 ? `inset(${Math.max(0, y)}px 0 0 0)` : '';
      hero.inert = v.drop >= 1;
    } else hero.inert = false;
    if (tale.getBoundingClientRect().bottom > 0 && street.sees()) street.draw(ms / 1000);
    if (edge < view + 80 || (flat && end.sees())) end.draw(ms / 1000);
  };
  gsap.ticker.add(tick);

  // Pressing a person covers or shows them, by their outline.
  const over = (s: Street, e: PointerEvent) => { const r = s.canvas.getBoundingClientRect(); return s.at(e.clientX - r.left, e.clientY - r.top); };
  const free = () => { if (street.empty) return false; const v = street.view; return v.tight >= 1 || v.drop <= 0; };
  street.canvas.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse') street.canvas.style.cursor = free() && over(street, e) ? 'pointer' : ''; }, on);
  street.canvas.addEventListener('click', (e) => {
    const p = free() && over(street, e as PointerEvent);
    if (!p) return;
    waiting = false;
    put(p, !p.covered, 0, true);
    onCover(state());
  }, on);
  // In the last street the pointer lifts the cover from whoever it is on.
  let lifted: Person | null = null;
  const lift = (p: Person | null) => { if (p === lifted) return; if (lifted) put(lifted, true, 0, true); lifted = p; if (p) put(p, false, 0, true); };
  end.canvas.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse') lift(over(end, e)); }, on);
  end.canvas.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') lift(null); }, on);
  end.canvas.addEventListener('click', (e) => { if ((e as PointerEvent).pointerType !== 'mouse') lift(over(end, e as PointerEvent)); }, on);

  // The bar leaves on the way down and comes back on the way up.
  let y = scrollY;
  bar.classList.remove('away', 'solid');
  addEventListener('scroll', () => {
    if (Math.abs(scrollY - y) > 6 || scrollY < 10) { bar.classList.toggle('away', scrollY > y && scrollY > 80); y = scrollY; }
    bar.classList.toggle('solid', scrollY > innerHeight * 0.5);
  }, { passive: true, ...on });

  // Pinned scenes sit on top of each other, so links and the Tab key need to be told where each one is.
  const ACTS: [string, number][] = [['.hero', 0], ['.covers', 1.7], ['.fits', 3.9], ['.picks', 5.5], ['.saves', 8.4]];
  const go = (time: number, smooth: boolean) => { const s = story!.scrollTrigger!; scrollTo({ top: s.start + (s.end - s.start) * (time / story!.duration()), behavior: smooth ? 'smooth' : 'instant' }); };
  root.addEventListener('click', (e) => { if (story && (e.target as Element).closest('a[href="#how"]')) { e.preventDefault(); go(1.7, true); } }, on);
  root.addEventListener('focusin', (e) => {
    const t = e.target as Element;
    if (!story || !t.matches(':focus-visible')) return;
    const act = ACTS.find(([q]) => t.closest(q));
    if (act && Math.abs(story.time() - act[1]) > 0.5) go(act[1], false);
    else if (t.closest('.last')) scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' });
  }, on);

  const measure = () => { uncover(); street.resize(); end.resize(); fit(); ScrollTrigger.refresh(); };
  const watch = new ResizeObserver(() => { street.resize(); end.resize(); });
  watch.observe(street.canvas); watch.observe(end.canvas);
  void document.fonts.ready.then(() => { if (!off.signal.aborted) measure(); });
  return {
    cover(next) { waiting = false; for (const p of street.people) if (p.name in next && p.covered !== next[p.name]) put(p, next[p.name], 0, true); },
    measure,
    stop() { off.abort(); watch.disconnect(); gsap.ticker.remove(tick); made.revert(); gsap.killTweensOf([...street.people, ...end.people]); hero.inert = false; },
  };
}
