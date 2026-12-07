# Penjelasan Struktur Kode — Land Digitizer

Aplikasi web **Land Digitizer** untuk mendeteksi garis batas bidang tanah (garis kuning) secara otomatis dari file gambar peta (`.png`, `.jpg`, `.jpeg`, `.tif`, `.tiff`, `.bmp`, `.webp`), mengedit poligon secara interaktif, lalu mengekspornya ke format CAD (`.dxf` / `.dwg`) **tanpa memerlukan database**.

---

## 1. Struktur Folder & File

```text
KW4Digitasiotomatis/
├── main.py                              # Server FastAPI utama + penyaji frontend (frontend/dist)
├── requirements.txt                     # Daftar dependensi Python
├── Penjelasan.md                        # Dokumentasi struktur & cara menjalankan aplikasi
├── services/
│   ├── pdf_vision_service.py            # Ekstrak gambar terakhir PDF & deteksi poligon kuning OpenCV
│   └── cad_export_service.py            # Export poligon ke DXF/DWG (ezdxf) & kalkulasi metrik (Shapely/PyProj)
├── storage/                             # Folder sementara file upload & hasil export (otomatis dibuat)
└── frontend/                            # Antarmuka Web (React + TypeScript + Vite + Leaflet)
    ├── package.json
    ├── vite.config.ts
    ├── dist/                            # Hasil build produksi frontend (disajikan oleh main.py)
    └── src/
        ├── App.tsx                      # Alur utama 6 langkah & manajemen state sesi
        ├── api/client.ts                # Pemanggil REST API ke FastAPI
        ├── types/geospatial.ts          # Definisi tipe TypeScript
        ├── index.css                    # Styling UI
        └── components/
            ├── InteractivePolygonOverlay.tsx  # Editor garis biru interaktif (geser/tambah/hapus sudut)
            ├── MapViewer.tsx                  # Peta interaktif Leaflet untuk preview CRS
            └── ExportPreviewLayout.tsx        # Layout preview CAD (.dwg / .dxf) dari file yang dipilih
```

---

## 2. Alur Kerja Aplikasi

1. **Upload & Deteksi (`POST /api/digitize/upload`)**:
   - Menerima file gambar peta (`.png`, `.jpg`, `.jpeg`, `.tif`, `.tiff`, `.bmp`, `.webp`).
   - `detect_land_parcels` mencari batas garis kuning paling tebal & berongga, lalu membentuk kandidat poligon biru.
2. **Edit Garis Interaktif**:
   - Pengguna dapat menggeser titik sudut, menambah sudut baru, atau menghapus sudut langsung di atas gambar pada `InteractivePolygonOverlay.tsx`.
3. **Export CAD (`POST /api/export`)**:
   - Koordinat poligon dikonversi ke koordinat metrik proyeksi (`EPSG:32748` / UTM) lalu diekspor sebagai `LWPOLYLINE` biru pada layer `PARCEL_BOUNDARY` (`.dxf` atau `.dwg` jika `ODAFileConverter.exe` terpasang).
4. **Lihat Hasil (`POST /api/exports/preview-upload`)**:
   - Pengguna memilih file `.dwg`/`.dxf` hasil export untuk melihat preview garis poligonnya pada kanvas CAD.

---

## 3. Cara Menjalankan Aplikasi

### Opsi A: Cukup 1 Terminal (Direkomendasikan)
Karena hasil build `frontend/dist` sudah disajikan langsung oleh FastAPI:

```powershell
uvicorn main:app --reload --host 127.0.0.1 --port 8000
```
Buka browser ke: **`http://127.0.0.1:8000`**

### Opsi B: Mode Development (2 Terminal — Jika Mengedit Kode Frontend)
- **Terminal 1 (Backend FastAPI)**:
  ```powershell
  uvicorn main:app --reload --host 127.0.0.1 --port 8000
  ```
- **Terminal 2 (Frontend Vite)**:
  ```powershell
  cd frontend
  npm run dev
  ```
  Buka browser ke **`http://127.0.0.1:5173`**.


weckrjvnuehryewbru