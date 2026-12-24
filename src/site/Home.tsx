import '@fontsource-variable/kufam';
import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react';
import type { Mode } from '../engine/pace';
import { Icon } from '../Icon';
import { MODES } from '../modes';
import { isStill, onMotion, setMotion } from '../motion';
import { Screen, Star } from '../Screen';
import type { Move } from './move';
import { isPreview, photoUrl, sitePhotos, words, type Photo, type SitePhotos } from './photos';
import { crowd, falls, type Rule } from './street';
import './home.css';

const Picture = ({ photo, className, eager }: { photo: Photo; className: string; eager?: boolean }) => (
  <img className={className} src={photoUrl(photo)} width={photo.width} height={photo.height} alt={photo.alt} loading={eager ? 'eager' : 'lazy'} fetchPriority={eager ? 'high' : 'auto'} decoding="async" />
);
/** The lower edge of the screen: a row of pointed arches. */
const Hem = ({ id }: { id: string }) => (
  <svg className="hem" aria-hidden="true"><defs><pattern id={id} width="74" height="62" patternUnits="userSpaceOnUse"><path d="M0-1V0C0 34 27 45 37 62 47 45 74 34 74 0V-1Z" fill="currentColor" /></pattern></defs><rect width="100%" height="62" fill={`url(#${id})`} /></svg>
);
/** Words of a headline, each of which can be covered on its own. */
const Words = ({ text }: { text: string }) => text.split(/(\s+)/).map((w, i) => (w.trim() ? <i key={i}>{w}</i> : w));
/** Without room for words above the street, the page is laid out as plain blocks, as it is without movement. */
const short = matchMedia('(max-height: 599px)');
const onShort = (f: () => void) => { short.addEventListener('change', f); return () => short.removeEventListener('change', f); };
/** The screen lifts off the page once per visit, not every time someone comes back from the editor. */
let opened = false;
const RULES: [Rule, string][] = [['everyone', 'Everyone'], ['women', 'Women'], ['men', 'Men'], ['no one', 'No one']];
/** Everyone in the drawing except the cat, in the order the player lists them. */
const CROWD = crowd().filter((p) => p.figure.kind !== 'cat');
const START: Record<string, boolean> = Object.fromEntries(CROWD.map((p) => [p.name, p.name !== 'Speaker']));
const ROWS = ['Speaker', 'Woman in red', 'Child', 'Courier'];

export function Home({ mode, onMode, picker, error, drop }: {
  mode: Mode; onMode: (m: Mode) => void; picker: (label: string, className: string) => ReactNode; error: string | null; drop: object;
}) {
  const [photos, setPhotos] = useState<SitePhotos | null>(null);
  // The headline waits a moment for the owner's words, so it does not change while someone reads it.
  const [late, setLate] = useState(false);
  const [covered, setCovered] = useState(START);
  const still = useSyncExternalStore(onMotion, isStill);
  const flat = useSyncExternalStore(onShort, () => short.matches) || still;
  const [opening, setOpening] = useState(!opened);
  const [moving, setMoving] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const move = useRef<Move>(null);
  /** The screen waits for the street behind it, but never longer than a moment. */
  const ready = late || (!!photos && moving);
  useEffect(() => {
    void sitePhotos().then(setPhotos);
    const id = setTimeout(() => setLate(true), 1500);
    return () => clearTimeout(id);
  }, []);
  useEffect(() => {
    let gone = false;
    // The movement arrives after the page itself, so a slow connection still gets the words and the button at once.
    void import('./move').then(({ start }) => { if (gone) return; setCovered(START); move.current = start(root.current!, setCovered, { still, flat, opening }); setMoving(true); });
    return () => { gone = true; move.current?.stop(); move.current = null; };
  }, [still, flat, opening]);
  useEffect(() => { if (ready) opened = true; }, [ready]);
  const switchMotion = () => { scrollTo({ top: 0, behavior: 'instant' }); if (still) setOpening(true); setMotion(still); };
  // The owner's photos change how tall the page is.
  useEffect(() => { if (ready) requestAnimationFrame(() => move.current?.measure()); }, [ready, photos]);

  // A file can be chosen from anywhere on the page, but what went wrong is said under the headline.
  useEffect(() => { move.current?.measure(); if (error) scrollTo({ top: 0, behavior: 'instant' }); }, [error]);

  const text = words(photos?.text);
  const choose = (next: Record<string, boolean>) => { setCovered(next); move.current?.cover(next); };
  const rule = RULES.find(([r]) => CROWD.every((p) => covered[p.name] === falls(p.figure, r)))?.[0];
  /** Long headlines of the owner's own get smaller letters, so the button stays on the first screen. */
  const long = Math.max(text.headline.length, text.headline2.length);

  return (
    <div className={`home${ready ? ' told' : ''}${flat ? ' flat' : ''}`} ref={root} {...drop}>
      {opening && !flat && <Screen className="opening" />}
      <header className="bar">
        <a className="name" href="/" aria-label="Satr, home"><Star />Satr</a>
        <nav aria-label="Main"><a href="#how">How it works</a><a href="#privacy">Privacy</a></nav>
        <button type="button" className="motion" onClick={switchMotion} aria-label={still ? 'Play movement' : 'Pause movement'}><Icon name={still ? 'play' : 'pause'} /><span>{still ? 'Play movement' : 'Pause'}</span></button>
        {picker('Choose a video', 'pick small')}
      </header>

      <main>
        <section className="tale">
          <div className="pin">
            <canvas className="street" aria-hidden="true" />
            <div className="hero">
              <h1 style={{ '--long': Math.max(15, long) } as CSSProperties}><span><Words text={text.headline} /></span> {text.headline2 && <span><Words text={text.headline2} /></span>}</h1>
              <div className="start">
                <div className="go">
                  {picker('Choose a video', 'pick')}
                  <p><span className="by-mouse">or drop one anywhere. </span>It stays on this device.</p>
                </div>
                <p className="intro">{text.intro}</p>
              </div>
              {error && <p className="trouble" role="alert">{error}</p>}
              {photos?.hero && <Picture photo={photos.hero} className="owner-hero" eager />}
            </div>
            <div className="act covers" id="how">
              <h2>First, everything is covered</h2>
              <p>Until Satr has looked at every frame, the whole picture stays hidden. You never see what you came to hide.</p>
            </div>
            <div className="act fits">
              <h2>Then the cover fits each person</h2>
              <p>It follows their exact outline as they move. The street stays clear, and so does the cat.</p>
            </div>
            <div className="act picks">
              <h2>You choose who to show</h2>
              <fieldset className="rules">
                <legend>Cover</legend>
                {RULES.map(([r, name]) => <label key={r}><input type="radio" name="rule" checked={rule === r} onChange={() => choose(Object.fromEntries(CROWD.map((p) => [p.name, falls(p.figure, r)])))} /><span>{name}</span></label>)}
              </fieldset>
              <p>Or press anyone in the street.</p>
            </div>
            <div className="act saves">
              <h2>Save it, same size, same sound</h2>
              <div className="player">
                <div className="slot" />
                <div className="tracks">
                  {ROWS.map((name, i) => (
                    <button key={name} type="button" aria-pressed={covered[name]} onClick={() => choose({ ...covered, [name]: !covered[name] })}>
                      <span>{name}</span><i><b className={covered[name] ? 'on' : ''} style={{ left: `${[0, 12, 15, 46][i]}%`, right: `${[0, 34, 30, 8][i]}%` }} /></i><em>{covered[name] ? 'Covered' : 'Shown'}</em>
                    </button>
                  ))}
                  <u className="head" aria-hidden="true" />
                </div>
              </div>
            </div>
          </div>
        </section>

        <section className="zero" id="privacy">
          <div className="hold">
            <div className="none">
              <h2>Your video never leaves this device</h2>
              <p>Satr reads, covers and saves every frame inside your browser. There is no account. It downloads its detector once and keeps it here.</p>
            </div>
            <p className="count"><span aria-hidden="true" className="ring" /><span className="unseen">0</span><span className="unit">videos uploaded</span></p>
            <div className="disc" aria-hidden="true" />
            <div className="limits">
              <h2>The last look is yours</h2>
              <p>No detector is perfect. Satr can miss someone, and telling women from men is a guess made from faces. Anyone it is not sure about stays covered. Watch your video through once before you publish it.</p>
            </div>
          </div>
        </section>

        <section className="speeds">
          <Hem id="hem-up" />
          <fieldset>
            <legend>How closely should Satr look?</legend>
            {MODES.map((m) => (
              <label key={m.mode}><input type="radio" name="mode" value={m.mode} checked={mode === m.mode} onChange={() => onMode(m.mode)} /><span data-word={m.name} data-mode={m.mode}>{m.name}</span><small>{m.about}</small></label>
            ))}
          </fieldset>
        </section>

        {photos?.banner && <Picture photo={photos.banner} className="owner-banner" />}
        {!!photos?.gallery.length && <section className="owner-gallery" aria-label="Pictures of Satr">{photos.gallery.map((p) => <Picture key={p.file} photo={p} className="" />)}</section>}
        <Hem id="hem-down" />
      </main>

      <footer className="last">
        <canvas className="street" aria-hidden="true" />
        <div className="end">
          <p className="tagline" style={{ '--long': Math.max(34, text.tagline.length) } as CSSProperties}>{text.tagline}</p>
          {picker('Choose a video', 'pick')}
          <p className="meaning"><bdi lang="ar">ستر</bdi> satr, Arabic for a covering</p>
        </div>
        {!isPreview() && <a className="admin-link" href="/admin" rel="nofollow">Admin login</a>}
      </footer>
    </div>
  );
}
