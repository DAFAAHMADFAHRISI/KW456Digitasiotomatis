import type { BatchExportPayload } from "../types/geospatial";
import { exportInBrowser } from "./browserExport";

self.onmessage = async (event: MessageEvent<BatchExportPayload>) => {
  try {
    self.postMessage(await exportInBrowser(event.data));
  } catch (err) {
    self.postMessage({ error: err instanceof Error ? err.message : "Gagal mengekspor bidang di browser." });
  }
};
