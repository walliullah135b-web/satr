import { useEffect, useState, type ReactNode } from 'react';
import type { Mode } from '../engine/pace';
import { MODES } from '../modes';
import { isPreview, photoUrl, sitePhotos, words, type Photo, type SitePhotos } from './photos';
import { Scene } from './Scene';
import './home.css';

const Picture = ({ photo, className, eager }: { photo: Photo; className: string; eager?: boolean }) => (
  <img className={className} src={photoUrl(photo)} width={photo.width} height={photo.height} alt={photo.alt} loading={eager ? 'eager' : 'lazy'} fetchPriority={eager ? 'high' : 'auto'} decoding="async" />
);

export function Home({ mode, onMode, picker, error, drop }: {
  mode: Mode; onMode: (m: Mode) => void; picker: (label: string, className: string) => ReactNode; error: string | null; drop: object;
}) {
  const [photos, setPhotos] = useState<SitePhotos | null>(null);
  // The headline waits a moment for the owner's words, so it does not change while someone reads it.
  const [late, setLate] = useState(false);
  useEffect(() => {
    void sitePhotos().then(setPhotos);
    const id = setTimeout(() => setLate(true), 1500);
    return () => clearTimeout(id);
  }, []);
  const text = words(photos?.text);
  const wait = !photos && !late ? ' wait' : '';

  return (
    <div className="home" {...drop}>
      <div className="top">
        <nav aria-label="Main">
          <a className="brand" href="/" aria-label="Satr, home"><img src="/icon.svg" alt="" width="28" height="28" />Satr</a>
          <a href="#how">How it works</a>
          <a href="#privacy">Privacy</a>
        </nav>
        <main className="hero">
          <div className="pitch">
            <h1 className={wait}>{text.headline} {text.headline2 && <span>{text.headline2}</span>}</h1>
            <p className={`lead${wait}`}>{text.intro}</p>
            <div className="start">
              <div className="drop">
                {picker('Choose a video', 'primary big')}
                <span>or drop one anywhere on this page</span>
              </div>
              <fieldset className="modes">
                <legend>Scan</legend>
                <div>
                  {MODES.map((m) => (
                    <label key={m.mode}><input type="radio" name="mode" value={m.mode} checked={mode === m.mode} onChange={() => onMode(m.mode)} /><span>{m.name}</span></label>
                  ))}
                </div>
                <p>{MODES.find((m) => m.mode === mode)!.about}</p>
              </fieldset>
            </div>
            {error && <p className="error" role="alert">{error}</p>}
            <p className="quiet">Your video stays on this device. Nothing is uploaded.</p>
          </div>
          <div className="sight">{photos && (photos.hero ? <Picture photo={photos.hero} className="hero-photo" eager /> : <Scene />)}</div>
        </main>
      </div>

      {photos?.banner && <Picture photo={photos.banner} className="banner" />}

      <section className="how" id="how">
        <h2>Start with everyone covered. Show only who you choose.</h2>
        <ol>
          <li>
            <div><h3>Satr scans the video</h3><p>Until it has finished, the whole picture stays blurred, so you never see what you came to hide.</p></div>
            <div className="shot" aria-hidden="true"><p>Finding people<span>64%</span></p><i className="meter"><b /></i></div>
          </li>
          <li>
            <div><h3>You choose who to show</h3><p>Cover everyone, women, men or no one, then switch any person yourself. Draw a cover by hand wherever you want one.</p></div>
            <div className="shot rows" aria-hidden="true"><p>Person 1<b>Shown</b></p><p>Person 2<b className="on">Covered</b></p><p>Person 3<b className="on">Covered</b></p></div>
          </li>
          <li>
            <div><h3>You save the finished video</h3><p>It keeps its original size and sound. Watch it through once before you publish.</p></div>
            <div className="shot" aria-hidden="true"><p>street-interview-covered.mp4<span>1920 × 1080</span></p></div>
          </li>
        </ol>
      </section>

      {!!photos?.gallery.length && (
        <section className="gallery" aria-label="Pictures of Satr">{photos.gallery.map((p) => <Picture key={p.file} photo={p} className="" />)}</section>
      )}

      <section className="privacy" id="privacy">
        <h2>Your video never leaves this device</h2>
        <div>
          <p>Every frame is read, covered and saved inside your browser. There is no account and no upload. Satr downloads its detector once and keeps it on your device.</p>
          <p>No detector is perfect, and telling women from men is a guess made from faces. Anyone Satr is not sure about stays covered, and the last look is always yours.</p>
        </div>
      </section>

      <footer>
        <a className="brand" href="/"><img src="/icon.svg" alt="" width="24" height="24" />Satr</a>
        <p className={wait}>{text.tagline}</p>
        {!isPreview() && <a className="admin-link" href="/admin" rel="nofollow">Admin login</a>}
      </footer>
    </div>
  );
}
