import { createParcelDetector, type PhotoDetection } from './clientVision';
import type { ImagePoint } from './digitizingGeometry';
import { enhancePhoto, type PhotoScan } from './photoEnhancement';

export type PhotoCommand =
  | { type: 'load'; file: Blob }
  | { type: 'detect'; point?: ImagePoint; existing?: ImagePoint[][] };

export type LoadedPhoto = { width: number; height: number; enhanced: Blob | null };
export type PhotoResponse = LoadedPhoto | PhotoDetection;

const MAX_SIDE = 1600;
const MAX_PIXELS = 1_450_000;
let raster: { original: PhotoScan; processed: PhotoScan } | undefined;
let detector: ReturnType<typeof createParcelDetector> | undefined;
let automaticDetection: PhotoDetection | undefined;

async function run(command: PhotoCommand): Promise<PhotoResponse> {
  if (command.type === 'load') {
    const bitmap = await createImageBitmap(command.file);
    try {
      const { width, height } = bitmap;
      const scale = Math.min(1, MAX_SIDE / Math.max(width, height), Math.sqrt(MAX_PIXELS / (width * height)));
      const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));
      const canvas = new OffscreenCanvas(w, h);
      const ctx = canvas.getContext('2d', { alpha: false })!;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(bitmap, 0, 0, w, h);
      const original = { data: ctx.getImageData(0, 0, w, h).data, w, h, originalWidth: width, originalHeight: height };
      const { data } = enhancePhoto(original);
      let enhanced: Blob | null = null;
      if (data !== original.data || w !== width || h !== height) {
        if (data !== original.data) {
          const pixels = ctx.createImageData(w, h);
          pixels.data.set(data);
          ctx.putImageData(pixels, 0, 0);
        }
        enhanced = await canvas.convertToBlob({ type: 'image/png' });
      }
      raster = { original, processed: { ...original, data } };
      detector = undefined;
      automaticDetection = undefined;
      return { width, height, enhanced };
    } finally {
      bitmap.close();
    }
  }
  if (!raster) throw new Error('Unggah gambar terlebih dahulu.');
  detector ??= createParcelDetector(raster.processed, raster.original.data);
  if (!command.point && !command.existing?.length) return automaticDetection ??= detector();
  return detector(command.point, command.existing);
}

// Serialize requests: PNG encoding is asynchronous and must finish before a
// queued detection can see the new raster.
let queue = Promise.resolve();
self.onmessage = (event: MessageEvent<PhotoCommand & { id: number }>) => {
  const command = event.data;
  queue = queue.then(async () => {
    try {
      self.postMessage({ id: command.id, result: await run(command) });
    } catch (error) {
      self.postMessage({ id: command.id, error: error instanceof Error ? error.message : 'Gagal memproses gambar.' });
    }
  });
};
