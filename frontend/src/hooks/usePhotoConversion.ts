import { useEffect, useRef, useState } from 'react';
import { createPhotoConversion } from '../utils/photoConversion';
import type { ImagePoint } from '../utils/digitizingGeometry';

export function usePhotoConversion() {
  const session = useRef<{ worker: ReturnType<typeof createPhotoConversion>; url?: string } | null>(null);
  const [photo, setPhoto] = useState<{ file: File; width: number; height: number; url: string } | null>(null);

  function closeSession() {
    const current = session.current;
    session.current = null;
    current?.worker.close();
    if (current?.url) URL.revokeObjectURL(current.url);
  }

  useEffect(() => closeSession, []);

  async function convert(file: File, onDetecting: () => void) {
    closeSession();
    setPhoto(null);
    if (!/\.(png|jpe?g|tiff?|bmp|webp)$/i.test(file.name)) {
      throw new Error('Gunakan file PNG, JPG, JPEG, TIFF, BMP, atau WEBP.');
    }
    const next: NonNullable<typeof session.current> = { worker: createPhotoConversion() };
    session.current = next;
    try {
      const { width, height, source, enhanced } = await next.worker.load(file);
      if (session.current !== next) return null;
      onDetecting();
      const result = await next.worker.detect();
      if (session.current !== next) return null;
      next.url = URL.createObjectURL(enhanced ?? source);
      setPhoto({ file, width, height, url: next.url });
      return result;
    } catch (error) {
      if (session.current !== next) return null;
      closeSession();
      throw error;
    }
  }

  async function detect(point: ImagePoint, existing: ImagePoint[][]) {
    const current = session.current;
    if (!current?.url) throw new Error('Unggah gambar terlebih dahulu.');
    const result = await current.worker.detect(point, existing);
    if (current !== session.current) throw new Error('Foto telah berubah. Silakan coba lagi.');
    return result;
  }

  return { photo, convert, detect };
}
