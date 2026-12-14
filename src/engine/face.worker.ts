import { loadFaces, type Face } from './faces';

export interface FaceRequest { id: number; image: ImageBitmap; full: boolean }
export interface FaceReply { id: number; face: Face | null }

const reader = loadFaces();
const canvas = new OffscreenCanvas(256, 256);

self.onmessage = async ({ data }: MessageEvent<FaceRequest>) => {
  let face: Face | null = null;
  try {
    canvas.getContext('2d')!.drawImage(data.image, 0, 0);
    data.image.close();
    face = await (await reader)(canvas, data.full);
  } catch (e) { console.warn('Satr: could not read a face.', e); }
  (self as unknown as Worker).postMessage({ id: data.id, face } satisfies FaceReply);
};
