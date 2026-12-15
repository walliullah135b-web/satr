import { randomUUID } from 'node:crypto';
import { Refusal } from './http.js';
import { store } from './store.js';

/**
 * One small file holds everything the owner can change:
 * photos: the library. draft: which photo goes where, not public yet. live: what visitors see.
 * Both also hold `text`, the home page's words. An empty one means the built-in words.
 * `live` keeps its own copy of each photo's details, so edits never show before they are published.
 */
const FILE = 'site.json';
export const MOST_GALLERY = 8;
const MOST_PHOTOS = 100;
/** The words the owner can change, and the longest each may be. */
const WORDS = { headline: 60, headline2: 60, intro: 300, tagline: 100 };
const wordsOf = (from) => Object.fromEntries(Object.entries(WORDS).map(([k, most]) => [k, String(from?.[k] ?? '').replace(/\s+/g, ' ').trim().slice(0, most)]));
const blank = () => ({ photos: [], draft: { hero: null, banner: null, gallery: [], text: wordsOf() }, live: { hero: null, banner: null, gallery: [], text: wordsOf() }, publishedAt: null });

export async function load() {
  const s = await store();
  const found = await s.read(FILE, true);
  return { state: found ? JSON.parse(found.body.toString('utf8')) : blank(), tag: found ? found.tag : null };
}

const photoName = (file) => `photos/${file}`;
const filesIn = (state) => new Set([...state.photos, state.live.hero, state.live.banner, ...state.live.gallery].filter(Boolean).map((p) => p.file));

/** Read, change, save. Files nothing points to any more are deleted last, so a failure part way never breaks the site. */
async function change(fn) {
  const { state, tag } = await load();
  const before = filesIn(state);
  const extra = await fn(state);
  const s = await store();
  await s.write(FILE, Buffer.from(JSON.stringify(state)), 'application/json', tag);
  const after = filesIn(state);
  const gone = [...before].filter((f) => !after.has(f));
  if (gone.length) await s.remove(gone.map(photoName)).catch((e) => console.error('Satr could not delete old photos', e));
  return extra ?? state;
}

const find = (state, id) => state.photos.find((p) => p.id === id) ?? (() => { throw new Refusal(404, 'That photo is gone. Reload to see the latest.'); })();
const copy = ({ file, width, height, alt }) => ({ file, width, height, alt });
const resolve = (state) => {
  const pick = (id) => (id ? copy(find(state, id)) : null);
  return { hero: pick(state.draft.hero), banner: pick(state.draft.banner), gallery: state.draft.gallery.map(pick), text: wordsOf(state.draft.text) };
};

/** What the dashboard shows. `waiting` says whether the draft differs from what visitors see. */
export const forOwner = (state) => {
  const draft = resolve(state);
  return { photos: state.photos, draft: state.draft, preview: draft, publishedAt: state.publishedAt, waiting: JSON.stringify(draft) !== JSON.stringify(state.live) };
};

export const arrange = (draft) => change((state) => {
  const one = (id) => (id == null ? null : find(state, String(id)).id);
  const gallery = Array.isArray(draft.gallery) ? draft.gallery : [];
  if (gallery.length > MOST_GALLERY) throw new Refusal(400, `The gallery holds up to ${MOST_GALLERY} photos.`);
  state.draft = { ...state.draft, hero: one(draft.hero), banner: one(draft.banner), gallery: [...new Set(gallery.map(one).filter(Boolean))] };
});

export const describe = (id, alt) => change((state) => { find(state, id).alt = String(alt ?? '').trim().slice(0, 200); });

export const write = (text) => change((state) => { state.draft.text = wordsOf(text); });

export const publish = () => change((state) => { state.live = resolve(state); state.publishedAt = new Date().toISOString(); });

export const remove = (id) => change((state) => {
  find(state, id);
  state.photos = state.photos.filter((p) => p.id !== id);
  const { hero, banner, gallery } = state.draft;
  state.draft = { ...state.draft, hero: hero === id ? null : hero, banner: banner === id ? null : banner, gallery: gallery.filter((g) => g !== id) };
});

/** The type comes from the file's own first bytes, never from what the sender says. SVG is left out because it can carry scripts. */
function typeOf(b) {
  if (b.length > 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b.length > 8 && b.readUInt32BE(0) === 0x89504e47) return 'png';
  return null;
}
export const TYPES = { webp: 'image/webp', jpg: 'image/jpeg', png: 'image/png' };

/** Adds a photo, or swaps the picture behind an existing one, keeping its places on the site. */
export async function addPhoto(body, { name, width, height, replace }) {
  const kind = typeOf(body);
  if (!kind) throw new Refusal(415, 'Use a JPEG, PNG or WebP photo.');
  const size = (v) => (Number.isInteger(+v) && +v > 0 && +v <= 10_000 ? +v : null);
  if (!size(width) || !size(height)) throw new Refusal(400, 'That photo could not be read.');
  const file = `${randomUUID()}.${kind}`;
  const s = await store();
  await s.write(photoName(file), body, TYPES[kind]);
  try {
    return await change((state) => {
      const details = { file, name: String(name ?? 'Photo').slice(0, 120), width: size(width), height: size(height), bytes: body.length, added: new Date().toISOString() };
      if (replace) Object.assign(find(state, replace), details);
      else {
        if (state.photos.length >= MOST_PHOTOS) throw new Refusal(400, `The library holds up to ${MOST_PHOTOS} photos. Delete some first.`);
        state.photos.unshift({ id: randomUUID(), alt: '', ...details });
      }
    });
  } catch (e) {
    await s.remove([photoName(file)]).catch(() => {});
    throw e;
  }
}

export async function readPhoto(file) {
  return (await store()).read(photoName(file), false);
}
