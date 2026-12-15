import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Icon } from '../Icon';
import { BUILT_IN, call, photoUrl, prepare, Refused, type Draft, type LibraryPhoto, type OwnerState, type Words } from './photos';
import './admin.css';

type Slot = 'hero' | 'banner' | 'gallery';
const SLOTS: { slot: Slot; name: string; about: string }[] = [
  { slot: 'hero', name: 'Hero image', about: 'The large picture beside the headline. Without one, visitors see the built-in drawing.' },
  { slot: 'banner', name: 'Banner', about: 'A wide picture under the top of the page. Without one, the space is not there.' },
  { slot: 'gallery', name: 'Promotional images and screenshots', about: 'Up to 8, shown in this order.' },
];
const TEXTS: { key: keyof Words; name: string; most: number; long?: boolean }[] = [
  { key: 'headline', name: 'Headline', most: 60 },
  { key: 'headline2', name: 'Headline, second line in gold', most: 60 },
  { key: 'intro', name: 'Introduction under the headline', most: 300, long: true },
  { key: 'tagline', name: 'Tagline at the bottom of the page', most: 100 },
];
const MOST_GALLERY = 8;
const places = (d: Draft, id: string) => [d.hero === id && 'Hero', d.banner === id && 'Banner', d.gallery.includes(id) && 'Promotional'].filter(Boolean).join(', ');
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

function Login({ onDone, note }: { onDone: () => void; note: string }) {
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(note);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError('');
    try {
      await call('/api/session', 'POST', { name: form.get('username'), password: form.get('password') });
      onDone();
    } catch (x) { setError(message(x)); setBusy(false); }
  };
  return (
    <main className="login">
      <form onSubmit={submit}>
        <a className="brand" href="/"><img src="/icon.svg" alt="" width="28" height="28" />Satr</a>
        <h1>Admin login</h1>
        <label>Username or email<input name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} required autoFocus maxLength={200} /></label>
        <label>Password
          <span className="secret">
            <input name="password" type={shown ? 'text' : 'password'} autoComplete="current-password" autoCapitalize="none" spellCheck={false} required maxLength={200} />
            <button type="button" aria-pressed={shown} aria-label={shown ? 'Hide password' : 'Show password'} onClick={() => setShown(!shown)}>{shown ? 'Hide' : 'Show'}</button>
          </span>
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary" disabled={busy}>{busy ? 'Checking' : 'Log in'}</button>
        <a className="back" href="/">Back to Satr</a>
      </form>
    </main>
  );
}

function Pick({ label, className, multiple, disabled, onFiles }: { label: string; className: string; multiple?: boolean; disabled?: boolean; onFiles: (f: File[]) => void }) {
  return (
    <label className={`${className}${disabled ? ' off' : ''}`}>{label}
      <input type="file" accept="image/jpeg,image/png,image/webp,image/avif,image/heic" multiple={multiple} disabled={disabled} onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ''; if (f.length) onFiles(f); }} />
    </label>
  );
}

/** The home page's words. Leaving a field empty brings back the built-in words, which show as a hint. */
function Texts({ saved, locked, onChanged, onSave }: { saved: Words; locked: boolean; onChanged: (changed: boolean) => void; onSave: (w: Words) => void }) {
  const [text, setText] = useState(saved);
  const changed = TEXTS.some(({ key }) => text[key].trim() !== saved[key]);
  useEffect(() => { onChanged(changed); return () => onChanged(false); }, [changed, onChanged]);
  return (
    <form className="slot texts" onSubmit={(e) => { e.preventDefault(); onSave(text); }}>
      <div className="words">
        <h2>Headline and tagline</h2>
        <p>Leave a field empty to use the built-in words shown in grey. If you write your own headline, the second line is optional.</p>
        <button className={changed ? 'primary' : 'secondary'} disabled={locked || !changed}>Save text</button>
      </div>
      <div className="fields">
        {TEXTS.map(({ key, name, most, long }) => {
          const props = { value: text[key], maxLength: most, placeholder: key === 'headline2' && text.headline.trim() ? 'No second line' : BUILT_IN[key], onChange: (e: { target: { value: string } }) => setText({ ...text, [key]: e.target.value }) };
          return <label key={key}><span>{name}<small>{text[key].length} of {most}</small></span>{long ? <textarea rows={3} {...props} /> : <input {...props} />}</label>;
        })}
      </div>
    </form>
  );
}

export function Admin() {
  const [owner, setOwner] = useState<boolean | null>(null);
  const [note, setNote] = useState('');
  const [state, setState] = useState<OwnerState | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [unsaved, setUnsaved] = useState(false);
  const [choosing, setChoosing] = useState<Slot | null>(null);
  const [preview, setPreview] = useState<'computer' | 'phone' | null>(null);
  const library = useRef<HTMLElement>(null);

  useEffect(() => { document.title = 'Satr admin'; }, []);

  /** Every change waits for the one before it, then shows what the server really saved. */
  const run = useCallback(async (what: string, fn: () => Promise<OwnerState | null>) => {
    setBusy(what);
    setError('');
    try { const next = await fn(); if (next) setState(next); } catch (e) {
      if (e instanceof Refused && e.status === 401) { setOwner(false); setState(null); setNote('You were logged out. Log in again.'); }
      else setError(message(e));
    } finally { setBusy(''); }
  }, []);
  const open = useCallback(() => { setOwner(true); setNote(''); void run('Loading', () => call<OwnerState>('/api/admin')); }, [run]);
  useEffect(() => {
    call<{ owner: boolean }>('/api/session').then((s) => (s.owner ? open() : setOwner(false))).catch((e) => { setNote(message(e)); setOwner(false); });
  }, [open]);

  const arrange = (draft: Draft) => call<OwnerState>('/api/admin', 'PUT', { do: 'arrange', draft });
  const send = async (file: File, replace?: string) => {
    const { blob, width, height } = await prepare(file);
    return call<OwnerState>(`/api/admin?${new URLSearchParams({ name: file.name, width: String(width), height: String(height), ...(replace && { replace }) })}`, 'POST', blob);
  };
  const put = (d: Draft, slot: Slot, ids: string[]): Draft =>
    slot === 'gallery' ? { ...d, gallery: [...new Set([...d.gallery, ...ids])].slice(0, MOST_GALLERY) } : { ...d, [slot]: ids[0] };

  const upload = (files: File[], slot?: Slot) => run(files.length > 1 ? `Uploading ${files.length} photos` : 'Uploading', async () => {
    const ids: string[] = [];
    let last: OwnerState | null = null;
    for (const f of slot && slot !== 'gallery' ? files.slice(0, 1) : files) { last = await send(f); ids.push(last.photos[0].id); setState(last); }
    return slot && last ? arrange(put(last.draft, slot, ids)) : last;
  });
  const choose = (slot: Slot) => { setChoosing(slot); library.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
  const publish = () => run('Publishing', () => call<OwnerState>('/api/admin', 'PUT', { do: 'publish' }));
  const logout = async () => { await call('/api/session', 'DELETE').catch(() => {}); setState(null); setOwner(false); };

  if (owner === null) return <main className="login" aria-busy="true" />;
  if (!owner) return <Login onDone={open} note={note} />;
  if (!state) return <main className="login"><p>{error || 'Loading'}</p>{error && <button className="secondary" onClick={open}>Try again</button>}</main>;

  const { photos, draft } = state;
  const photo = (id: string) => photos.find((p) => p.id === id)!;
  const locked = !!busy;
  const status = busy || (unsaved ? 'Text not saved yet' : state.waiting ? 'Changes not published yet' : 'Everything is published');

  if (preview) {
    return (
      <div className="previewing">
        <header>
          <button className="secondary" onClick={() => setPreview(null)}>Back</button>
          <div className="seg" role="group" aria-label="Preview size">
            {(['computer', 'phone'] as const).map((s) => <button key={s} aria-pressed={preview === s} onClick={() => setPreview(s)}>{s === 'computer' ? 'Computer' : 'Phone'}</button>)}
          </div>
          <span role="status">{status}</span>
          <button className="primary" disabled={locked || unsaved || !state.waiting} onClick={publish}>Publish</button>
        </header>
        {error && <p className="error" role="alert">{error}</p>}
        <iframe className={preview} src="/?preview=draft" title="Preview of the home page" />
      </div>
    );
  }

  const tile = (p: LibraryPhoto) => <img src={photoUrl(p)} width={p.width} height={p.height} alt={p.alt} loading="lazy" />;
  return (
    <div className="admin">
      <header>
        <a className="brand" href="/"><img src="/icon.svg" alt="" width="24" height="24" />Satr</a>
        <span className={(state.waiting || unsaved) && !busy ? 'waiting' : ''} role="status">{status}</span>
        <button className="secondary" disabled={unsaved} onClick={() => setPreview('computer')}>Preview</button>
        <button className="primary" disabled={locked || unsaved || !state.waiting} onClick={publish}>Publish</button>
        <button className="plain-text" onClick={() => void logout()}>Log out</button>
      </header>
      <main>
        <h1>Home page</h1>
        {error && <p className="error" role="alert">{error}</p>}
        <Texts key={JSON.stringify(state.preview.text)} saved={state.preview.text} locked={locked} onChanged={setUnsaved} onSave={(text) => void run('Saving', () => call<OwnerState>('/api/admin', 'PUT', { do: 'write', text }))} />
        {SLOTS.map(({ slot, name, about }) => {
          const ids = slot === 'gallery' ? draft.gallery : draft[slot] ? [draft[slot]] : [];
          const full = slot === 'gallery' && ids.length >= MOST_GALLERY;
          return (
            <section key={slot} className={`slot in-${slot}`}>
              <div className="words">
                <h2>{name}</h2>
                <p>{about}</p>
                <div className="acts">
                  <Pick label={ids.length && slot !== 'gallery' ? 'Upload another' : 'Upload'} className="secondary" multiple={slot === 'gallery'} disabled={locked || full} onFiles={(f) => void upload(f, slot)} />
                  <button className="secondary" disabled={locked || full || !photos.length} onClick={() => choose(slot)}>Choose from library</button>
                  {slot !== 'gallery' && !!ids.length && <button className="plain-text" disabled={locked} onClick={() => void run('Saving', () => arrange({ ...draft, [slot]: null }))}>Remove</button>}
                </div>
              </div>
              <div className="now">
                {!ids.length && <p className="none">No photo set</p>}
                {ids.map((id, i) => (
                  <figure key={id}>
                    {tile(photo(id))}
                    {slot === 'gallery' && (
                      <figcaption>
                        {([[-1, 'Move earlier', 'back'], [1, 'Move later', 'next']] as const).map(([by, label, icon]) => (
                          <button key={by} className="plain" aria-label={label} title={label} disabled={locked || !ids[i + by]} onClick={() => void run('Saving', () => { const g = [...ids]; [g[i], g[i + by]] = [g[i + by], g[i]]; return arrange({ ...draft, gallery: g }); })}><Icon name={icon} /></button>
                        ))}
                        <button className="plain-text" disabled={locked} onClick={() => void run('Saving', () => arrange({ ...draft, gallery: ids.filter((g) => g !== id) }))}>Remove</button>
                      </figcaption>
                    )}
                  </figure>
                ))}
              </div>
            </section>
          );
        })}

        <section className="library" ref={library}>
          <div className="bar">
            <h2>{choosing ? `Choose a photo: ${SLOTS.find((s) => s.slot === choosing)!.name.toLowerCase()}` : 'Photo library'}</h2>
            {choosing ? <button className="secondary" onClick={() => setChoosing(null)}>Cancel</button> : <Pick label="Upload photos" className="secondary" multiple disabled={locked} onFiles={(f) => void upload(f)} />}
          </div>
          {!photos.length && <p className="none">Photos you upload appear here. They are shrunk to a good size for the web, and hidden details such as location are removed.</p>}
          <ul>
            {photos.map((p) => (
              <li key={p.id}>
                {choosing
                  ? <button className="choose" disabled={locked} aria-label={`Use ${p.name}`} onClick={() => { const slot = choosing; setChoosing(null); void run('Saving', () => arrange(put(draft, slot, [p.id]))); }}>{tile(p)}</button>
                  : tile(p)}
                <p><strong title={p.name}>{p.name}</strong><small>{p.width} × {p.height}, {Math.max(1, Math.round(p.bytes / 1000))} KB{places(draft, p.id) && `. ${places(draft, p.id)}`}</small></p>
                {!choosing && (
                  <>
                    <input
                      key={p.alt} defaultValue={p.alt} placeholder="Describe the photo" aria-label={`Description of ${p.name}, read aloud to blind visitors`} maxLength={200}
                      onBlur={(e) => { const alt = e.target.value.trim(); if (alt !== p.alt) void run('Saving', () => call<OwnerState>('/api/admin', 'PUT', { do: 'describe', id: p.id, alt })); }}
                    />
                    <div className="acts">
                      <Pick label="Replace" className="plain-text" disabled={locked} onFiles={([f]) => void run('Replacing', () => send(f, p.id))} />
                      <button
                        className="plain-text danger" disabled={locked}
                        onClick={() => { if (confirm(`Delete ${p.name}? This cannot be undone. If it is on the site, it stays there until you publish.`)) void run('Deleting', () => call<OwnerState>(`/api/admin?id=${encodeURIComponent(p.id)}`, 'DELETE')); }}
                      >Delete</button>
                    </div>
                  </>
                )}
              </li>
            ))}
          </ul>
        </section>
      </main>
    </div>
  );
}
