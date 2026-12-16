import { useEffect, useRef, useState } from 'react';
import { createPhotoConversion } from '../utils/photoConversion';
import type { ImagePoint } from '../utils/digitizingGeometry';

export function usePhotoConversion() {
  const worker = useRef<ReturnType<typeof createPhotoConversion> | null>(null);
  const loadingWorker = useRef<ReturnType<typeof createPhotoConversion> | null>(null);
  const [photo, setPhoto] = useState<{ file: File; width: number; height: number; url: string } | null>(null);

  useEffect(() => () => { worker.current?.close(); loadingWorker.current?.close(); worker.current = null; }, []);
  useEffect(() => () => { if (photo) URL.revokeObjectURL(photo.url); }, [photo]);

  async function load(file: File) {
    const next = createPhotoConversion();
    loadingWorker.current = next;
    try {
      const { width, height, source, enhanced } = await next.load(file);
      worker.current?.close();
      worker.current = next;
      setPhoto({ file, width, height, url: URL.createObjectURL(enhanced ?? source) });
    } catch (error) {
      next.close();
      throw error;
    } finally {
      loadingWorker.current = null;
    }
  }

  async function detect(point?: ImagePoint, existing?: ImagePoint[][]) {
    const session = worker.current;
    if (!session) throw new Error('Unggah gambar terlebih dahulu.');
    const result = await session.detect(point, existing);
    if (session !== worker.current) throw new Error('Foto telah berubah. Silakan coba lagi.');
    return result;
  }

  return { photo, load, detect };
}
