import type { Human } from '@vladmandic/human';

export interface Face { x: number; y: number; w: number; h: number; score: number; woman: number; man: number; print: number[] }

/** `full` also guesses woman or man and takes a face print, which costs several times more than finding the face. */
export type FaceReader = (image: OffscreenCanvas, full: boolean) => Promise<Face | null>;

/** Reads faces so Satr can guess woman or man, aim face-only covers, and recognise someone after a cut. */
export async function loadFaces(): Promise<FaceReader> {
  const { Human } = await import('@vladmandic/human');
  const human: Human = new Human({
    backend: 'humangl',
    modelBasePath: `${import.meta.env.BASE_URL}models/`,
    cacheSensitivity: 0,
    warmup: 'none',
    debug: false,
    filter: { enabled: false },
    gesture: { enabled: false },
    body: { enabled: false },
    hand: { enabled: false },
    object: { enabled: false },
    segmentation: { enabled: false },
    face: {
      enabled: true,
      detector: { modelPath: 'blazeface.json', rotation: false, maxDetected: 3, minConfidence: 0.35, skipFrames: 0, skipTime: 0 },
      mesh: { enabled: false }, iris: { enabled: false }, emotion: { enabled: false },
      antispoof: { enabled: false }, liveness: { enabled: false },
      description: { enabled: true, modelPath: 'faceres.json', skipFrames: 0, skipTime: 0, minConfidence: 0.1 },
    },
  });
  await human.load();
  return async (image, full) => {
    const res = await human.detect(image as unknown as HTMLCanvasElement, { face: { description: { enabled: full } } });
    if (res.error) throw new Error(res.error);
    const f = res.face.sort((a, b) => b.boxRaw[2] * b.boxRaw[3] - a.boxRaw[2] * a.boxRaw[3])[0];
    if (!f) return null;
    const s = f.genderScore ?? 0;
    return {
      x: f.boxRaw[0], y: f.boxRaw[1], w: f.boxRaw[2], h: f.boxRaw[3], score: f.score,
      woman: f.gender === 'female' ? s : 0, man: f.gender === 'male' ? s : 0, print: f.embedding ?? [],
    };
  };
}
