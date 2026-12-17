import { API_BASE_URL } from '../api/client';
import type { ImagePoint } from './digitizingGeometry';
import type { DetectionResponse, LoadedPhoto, PhotoCommand, PhotoResponse } from './photoConversion.worker';

export function createPhotoConversion() {
  const trace = new URLSearchParams(window.location.search).get('digitasiTrace') === '1';
  const worker = new Worker(new URL('./photoConversion.worker.ts', import.meta.url), { type: 'module' });
  const pending = new Map<number, { resolve: (result: PhotoResponse) => void; reject: (error: Error) => void }>();
  const controller = new AbortController();
  let sequence = 0, closed = false;

  function close(message = 'Pemrosesan foto dibatalkan.') {
    closed = true;
    controller.abort();
    worker.terminate();
    for (const { reject } of pending.values()) reject(new Error(message));
    pending.clear();
  }

  worker.onmessage = ({ data }: MessageEvent<{ id: number; result: PhotoResponse; error?: string }>) => {
    const request = pending.get(data.id);
    pending.delete(data.id);
    if (data.error) request?.reject(new Error(data.error));
    else request?.resolve(data.result);
  };
  worker.onerror = () => close('Pemroses foto di browser gagal dimulai.');
  worker.onmessageerror = () => close('Browser tidak dapat membaca hasil pemrosesan foto.');

  function send<T extends PhotoResponse>(command: PhotoCommand) {
    if (closed) return Promise.reject<T>(new Error('Pemroses foto tidak tersedia. Pilih ulang foto.'));
    return new Promise<PhotoResponse>((resolve, reject) => {
      const id = ++sequence;
      pending.set(id, { resolve, reject });
      worker.postMessage({ ...command, id });
    }) as Promise<T>;
  }

  async function load(file: File) {
    let source: Blob = file;
    let loaded: LoadedPhoto;
    try {
      loaded = await send<LoadedPhoto>({ type: 'load', file });
    } catch (originalError) {
      if (closed || !/\.tiff?$/i.test(file.name)) throw originalError;
      try {
        const { decodeTiff, encodePng } = await import('image-js');
        const image = decodeTiff(new Uint8Array(await file.arrayBuffer()));
        const png = encodePng(image.bitDepth === 16 ? image.convertBitDepth(8) : image);
        source = new Blob([new Uint8Array(png)], { type: 'image/png' });
        loaded = await send<LoadedPhoto>({ type: 'load', file: source });
      } catch {
        // Pillow remains the decoder for TIFF compression variants that the
        // browser codec cannot read. It does not run detection or enhancement.
        if (closed) throw originalError;
        const form = new FormData();
        form.append('file', file);
        const response = await fetch(`${API_BASE_URL}/api/digitize/decode`, { method: 'POST', body: form, signal: controller.signal });
        if (!response.ok || !response.headers.get('content-type')?.startsWith('image/png')) {
          throw new Error('Varian TIFF ini tidak dapat dibuka di browser. Gunakan PNG atau buka aplikasi melalui server lokal.');
        }
        source = await response.blob();
        loaded = await send<LoadedPhoto>({ type: 'load', file: source });
      }
    }
    return { ...loaded, source };
  }

  return { close, load,
    detect: async (point?: ImagePoint, existing?: ImagePoint[][]) => {
      const { runtime, ...result } = await send<DetectionResponse>({ type: 'detect', point, existing, trace });
      if (runtime) console.info('[digitasi:detector]', JSON.stringify({ ...runtime, failure: result.failure, attempts: result.attempts }));
      return result;
    } };
}
