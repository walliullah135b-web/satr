/** The website's own photos and words, which the owner manages. Nothing here ever touches a visitor's video. */
export interface Photo { file: string; width: number; height: number; alt: string }
export interface SitePhotos { hero: Photo | null; banner: Photo | null; gallery: Photo[]; text: Words }
/** The home page's words. An empty one means the built-in words below. */
export interface Words { headline: string; headline2: string; intro: string; tagline: string }
export const BUILT_IN: Words = {
  headline: 'Blur the wrong.',
  headline2: 'Keep it halal.',
  intro: 'Satr finds each person in your video and covers their exact outline. You decide who stays visible, then save the finished video.',
  tagline: 'Blur the wrong. Keep it halal.',
};
const NO_WORDS: Words = { headline: '', headline2: '', intro: '', tagline: '' };
/** A headline of the owner's own may be one line, so the built-in second line never joins it. */
export const words = (t: Words = NO_WORDS): Words => ({
  headline: t.headline || BUILT_IN.headline,
  headline2: t.headline2 || (t.headline ? '' : BUILT_IN.headline2),
  intro: t.intro || BUILT_IN.intro,
  tagline: t.tagline || BUILT_IN.tagline,
});
export interface LibraryPhoto extends Photo { id: string; name: string; bytes: number; added: string }
export interface Draft { hero: string | null; banner: string | null; gallery: string[]; text?: Words }
export interface OwnerState { photos: LibraryPhoto[]; draft: Draft; preview: SitePhotos; waiting: boolean; publishedAt: string | null }

export const NO_PHOTOS: SitePhotos = { hero: null, banner: null, gallery: [], text: NO_WORDS };
export const photoUrl = (p: Photo) => `/api/photo?file=${encodeURIComponent(p.file)}`;

export class Refused extends Error { constructor(message: string, public status: number) { super(message); } }

export async function call<T>(path: string, method = 'GET', body?: object | Blob): Promise<T> {
  let r: Response;
  try {
    r = await fetch(path, {
      method, credentials: 'same-origin',
      ...(body instanceof Blob ? { body } : body ? { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } } : {}),
    });
  } catch { throw new Refused('Satr could not reach the server. Check your connection.', 0); }
  const data = await r.json().catch(() => null);
  if (!r.ok || !data) throw new Refused(data?.error ?? 'The server did not answer properly.', r.status);
  return data as T;
}

export const isPreview = () => new URLSearchParams(location.search).get('preview') === 'draft';

/** What to show on the home page. Without a server, for example on plain static hosting, the built-in pictures stay. */
export async function sitePhotos(): Promise<SitePhotos> {
  try {
    if (isPreview()) return (await call<OwnerState>('/api/admin')).preview;
    const s = await call<SitePhotos>('/api/site');
    return Array.isArray(s.gallery) ? s : NO_PHOTOS;
  } catch { return NO_PHOTOS; }
}

/** Shrinks a photo here, before it is sent. Redrawing it also drops hidden details such as where it was taken. */
export async function prepare(file: File): Promise<{ blob: Blob; width: number; height: number }> {
  let picture: ImageBitmap;
  try { picture = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { throw new Error(`${file.name} is not a photo this browser can open.`); }
  for (const [long, quality] of [[2560, 0.86], [2048, 0.8], [1600, 0.72]]) {
    const k = Math.min(1, long / Math.max(picture.width, picture.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(picture.width * k));
    canvas.height = Math.max(1, Math.round(picture.height * k));
    const pen = canvas.getContext('2d')!;
    pen.imageSmoothingQuality = 'high';
    pen.drawImage(picture, 0, 0, canvas.width, canvas.height);
    const save = (type: string) => new Promise<Blob | null>((ok) => canvas.toBlob(ok, type, quality));
    let blob = await save('image/webp');
    // Safari cannot write WebP and quietly gives a PNG instead.
    if (blob?.type !== 'image/webp') {
      pen.globalCompositeOperation = 'destination-over';
      pen.fillStyle = '#fff';
      pen.fillRect(0, 0, canvas.width, canvas.height);
      blob = await save('image/jpeg');
    }
    if (blob && blob.size < 3_800_000) { picture.close(); return { blob, width: canvas.width, height: canvas.height }; }
  }
  throw new Error(`${file.name} is too large, even after shrinking it.`);
}
