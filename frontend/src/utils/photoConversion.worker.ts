import { createParcelDetector, type PhotoDetection } from './clientVision';
import { rasterStrokeSignal, strokeStrength, type StrokeSignal } from './autoParcelGeometry';
import type { ImagePoint } from './digitizingGeometry';
import { enhancePhoto, type PhotoScan } from './photoEnhancement';

export type PhotoCommand =
  | { type: 'load'; file: Blob }
  | { type: 'detect'; point?: ImagePoint; existing?: ImagePoint[][]; trace?: boolean };

export type LoadedPhoto = { width: number; height: number; enhanced: Blob | null };
export type DetectionResponse = PhotoDetection & { runtime?: {
  algorithm: string; functions: string[]; workerUrl: string;
  sourceSize: [number, number]; workingSize: [number, number];
  fitRaster: string; enhanced: boolean; reusedDetection: boolean; mode: 'automatic' | 'pick';
} };
export type PhotoResponse = LoadedPhoto | DetectionResponse;

const MAX_SIDE = 1600;
const MAX_PIXELS = 1_450_000;
let raster: { original: PhotoScan; processed: PhotoScan; source?: ImageBitmap } | undefined;
let detector: ReturnType<typeof createParcelDetector> | undefined;
let automaticDetection: PhotoDetection | undefined;

function nativeStrokeSignal(source: ImageBitmap): StrokeSignal {
  // Read only tiles touched by the detector's cross-stroke profiles. Keep
  // memory bounded independently of decoded photo dimensions.
  const size = 128, capacity = 64;
  const canvas = new OffscreenCanvas(size, size);
  const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true })!;
  const tiles = new Map<number, Uint8ClampedArray>();
  const columns = Math.ceil(source.width / size);
  let lastKey = -1;
  let lastTile: Uint8ClampedArray;
  return rasterStrokeSignal((x, y, highlighted) => {
    const col = Math.floor(x / size), row = Math.floor(y / size);
    const key = row * columns + col;
    if (key !== lastKey) {
      let tile = tiles.get(key);
      if (tile) tiles.delete(key);
      else {
        const left = col * size, top = row * size;
        const width = Math.min(size, source.width - left), height = Math.min(size, source.height - top);
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, size, size);
        ctx.drawImage(source, left, top, width, height, 0, 0, width, height);
        tile = ctx.getImageData(0, 0, size, size).data;
        if (tiles.size >= capacity) tiles.delete(tiles.keys().next().value!);
      }
      tiles.set(key, tile);
      lastKey = key;
      lastTile = tile;
    }
    const i = ((y % size) * size + x % size) * 4;
    return strokeStrength(lastTile[i], lastTile[i + 1], lastTile[i + 2], highlighted);
  }, source.width, source.height);
}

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
      if (data !== original.data) {
        const pixels = ctx.createImageData(w, h);
        pixels.data.set(data);
        ctx.putImageData(pixels, 0, 0);
        enhanced = await canvas.convertToBlob({ type: 'image/png' });
      }
      raster?.source?.close();
      raster = { original, processed: { ...original, data }, source: w === width && h === height ? undefined : bitmap };
      detector = undefined;
      automaticDetection = undefined;
      return { width, height, enhanced };
    } finally {
      if (raster?.source !== bitmap) bitmap.close();
    }
  }
  if (!raster) throw new Error('Unggah gambar terlebih dahulu.');
  detector ??= createParcelDetector(raster.processed, raster.original.data, raster.source && nativeStrokeSignal(raster.source));
  const automatic = !command.point && !command.existing?.length;
  const reusedDetection = automatic && automaticDetection !== undefined;
  const detection = automatic ? (automaticDetection ??= detector()) : detector(command.point, command.existing, command.trace);
  if (!command.trace) return detection;
  const { w, h, originalWidth, originalHeight, data } = raster.original;
  return { ...detection, runtime: {
    algorithm: 'adaptive-boundary-v1', functions: ['createParcelDetector', 'restoreCorners'], workerUrl: self.location.href,
    sourceSize: [originalWidth, originalHeight], workingSize: [w, h], fitRaster: 'original-pixels',
    enhanced: data !== raster.processed.data, reusedDetection, mode: automatic ? 'automatic' : 'pick',
  } };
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
