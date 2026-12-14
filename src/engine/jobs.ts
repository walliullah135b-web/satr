import { ALL_FORMATS, BlobSource, Input } from 'mediabunny';
import type { Clip } from '../types';
import type { ExportMessage, ExportRequest } from './export.worker';
import type { ScanMessage, ScanRequest, ScanResult } from './scan.worker';

export async function readClip(file: File): Promise<Clip> {
  if (!('VideoDecoder' in window)) {
    throw new Error('This browser can’t decode video frames. Try a current version of Chrome, Edge or Safari.');
  }
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const video = await input.getPrimaryVideoTrack().catch(() => null);
    if (!video) throw new Error('No video found in that file. MP4, MOV, WebM and MKV work.');
    if (!(await video.canDecode())) throw new Error('This browser can’t decode that video’s format. Exporting it as H.264 MP4 first will fix it.');
    return {
      file,
      url: URL.createObjectURL(file),
      width: await video.getDisplayWidth(),
      height: await video.getDisplayHeight(),
      duration: await video.computeDuration(),
    };
  } finally {
    input.dispose();
  }
}

/** One worker stays alive between scans so the network only loads once. */
let scanner: Worker | null = null;

const stopped = () => new DOMException('Stopped', 'AbortError');

export function scan(req: ScanRequest, signal: AbortSignal, onUpdate: (m: ScanMessage) => void): Promise<ScanResult> {
  return new Promise((resolve, reject) => {
    scanner ??= new Worker(new URL('./scan.worker.ts', import.meta.url), { type: 'module' });
    const w = scanner;
    const drop = () => { w.terminate(); if (scanner === w) scanner = null; };
    signal.addEventListener('abort', () => { drop(); reject(stopped()); }, { once: true });
    w.onmessage = ({ data }: MessageEvent<ScanMessage>) => {
      if (data.type === 'done') { console.debug('Satr scan', data.stats); resolve(data.result); }
      else if (data.type === 'error') { drop(); reject(new Error(data.message)); }
      else onUpdate(data);
    };
    w.onerror = (e) => { drop(); reject(new Error(e.message || 'The scanner could not start.')); };
    w.postMessage(req);
  });
}

export function exportClip(req: ExportRequest, signal: AbortSignal, onUpdate: (done: number, fps: number) => void): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL('./export.worker.ts', import.meta.url), { type: 'module' });
    const end = () => w.terminate();
    signal.addEventListener('abort', () => { end(); reject(stopped()); }, { once: true });
    w.onmessage = ({ data }: MessageEvent<ExportMessage>) => {
      if (data.type === 'progress') return onUpdate(data.done, data.fps);
      end();
      if (data.type === 'done') { console.debug('Satr export', data.frames, 'frames in', data.seconds, 's'); resolve(data.file); }
      else reject(new Error(data.message));
    };
    w.onerror = (e) => { end(); reject(new Error(e.message || 'The exporter could not start.')); };
    w.postMessage(req);
  });
}
