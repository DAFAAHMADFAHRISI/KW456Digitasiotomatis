import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { DIGITIZING, type ImagePoint } from "../utils/digitizingGeometry";

type Camera = { zoom: number; offset: ImagePoint };
const INITIAL_CAMERA: Camera = { zoom: 1, offset: [0, 0] };

export function useDigitizingViewport(imageWidth: number, imageHeight: number) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<ImagePoint>([0, 0]);
  const [camera, setCamera] = useState(INITIAL_CAMERA);
  const [width, height] = size;
  const fit = Math.min(width / imageWidth, height / imageHeight);

  function geometry(view: Camera) {
    const scale = fit * view.zoom;
    return {
      scale,
      x: (width - imageWidth * scale) / 2 + view.offset[0],
      y: (height - imageHeight * scale) / 2 + view.offset[1],
    };
  }

  const clampOffset = useCallback(([x, y]: ImagePoint, zoom: number): ImagePoint => {
    const stageWidth = imageWidth * fit * zoom;
    const stageHeight = imageHeight * fit * zoom;
    // Permit some movement even at fitted zoom, without losing the image offscreen.
    const limitX = Math.max(Math.min(stageWidth, width) * 0.15, (stageWidth - width) / 2);
    const limitY = Math.max(Math.min(stageHeight, height) * 0.15, (stageHeight - height) / 2);
    return [Math.max(-limitX, Math.min(limitX, x)), Math.max(-limitY, Math.min(limitY, y))];
  }, [fit, width, height, imageWidth, imageHeight]);

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const measure = () => {
      const { width, height } = viewport.getBoundingClientRect();
      setSize([width, height]);
    };
    const observer = new ResizeObserver(measure);
    measure();
    observer.observe(viewport);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    setCamera((prev) => ({ ...prev, offset: clampOffset(prev.offset, prev.zoom) }));
  }, [clampOffset]);

  const zoomAt = useCallback((factor: number, client?: ImagePoint) => {
    const rect = viewportRef.current?.getBoundingClientRect();
    if (!rect) return;
    const focusX = client ? client[0] - rect.left - width / 2 : 0;
    const focusY = client ? client[1] - rect.top - height / 2 : 0;
    setCamera((prev) => {
      const zoom = Math.max(DIGITIZING.minZoom, Math.min(DIGITIZING.maxZoom, prev.zoom * factor));
      if (zoom === prev.zoom) return prev;
      const ratio = zoom / prev.zoom;
      const offset: ImagePoint = [focusX + (prev.offset[0] - focusX) * ratio, focusY + (prev.offset[1] - focusY) * ratio];
      return { zoom, offset: clampOffset(offset, zoom) };
    });
  }, [clampOffset, height, width]);

  const { scale, x, y } = geometry(camera);
  return {
    viewportRef, zoomAt, scale, x, y, zoom: camera.zoom, offset: camera.offset,
    reset: () => setCamera(INITIAL_CAMERA),
    panTo: (offset: ImagePoint) => setCamera((prev) => ({ ...prev, offset: clampOffset(offset, prev.zoom) })),
    toImage: (client: ImagePoint): ImagePoint | null => {
      const rect = viewportRef.current?.getBoundingClientRect();
      if (!rect || !scale) return null;
      return [(client[0] - rect.left - x) / scale, (client[1] - rect.top - y) / scale];
    },
  };
}
