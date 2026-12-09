# Penjelasan Struktur Kode — Kantah Sampang (Digitasi Bidang Tanah)

Aplikasi web **Kantah Sampang — Digitasi Bidang Tanah** untuk mendeteksi garis batas bidang tanah (garis kuning maupun garis tinta hitam tebal) secara otomatis dari file gambar peta (`.png`, `.jpg`, `.jpeg`, `.tif`, `.tiff`, `.bmp`, `.webp`), mengedit poligon secara interaktif, mengkalibrasi skala & CRS (bawaan **Sampang, Jawa Timur — `EPSG:23836`**), serta mengekspornya ke format GIS/CAD (`.geojson`, Shapefile `.zip`, `.gpkg`, `.dxf`) **tanpa memerlukan database**.

Aplikasi ini mendukung dua mode jalan:
- **Server Lokal (FastAPI + Python):** Menggunakan pemrosesan gambar `NumPy + SciPy + Pillow + Shapely` serta ekspor penuh ke GeoJSON, Shapefile (`.zip`), GeoPackage (`.gpkg`), dan DXF (`.dxf`).
- **Hosting Statis (Netlify):** Secara otomatis menjalankan deteksi gambar dan ekspor DXF/GeoJSON langsung di browser ketika tidak ada backend Python lokal.

---

## 1. Struktur Direktori & File

```text
KW4Digitasiotomatis/
├── main.py                              # Server FastAPI utama (/health, /api/digitize/upload, /api/export, /api/exports/*) & penyaji frontend/dist
├── requirements.txt                     # Daftar dependensi Python (fastapi, uvicorn, numpy, scipy, pillow, shapely, pyproj, geopandas, ezdxf)
├── netlify.toml                         # Konfigurasi build & redirect SPA untuk deployment statis di Netlify
├── Penjelasan.md                        # Dokumentasi struktur folder, kegunaan setiap file, alur kerja, & cara menjalankan
├── SKILL.md                             # Panduan ringkas aturan proyek & perintah verifikasi pengembangan
├── .gitignore                           # Daftar file/folder yang diabaikan oleh Git
├── services/                            # Modul logika backend Python (visi komputer & ekspor GIS/CAD)
│   ├── __init__.py                      # Penanda paket Python untuk folder services
│   ├── pdf_vision_service.py            # Deteksi garis batas kuning & hitam tebal berbasis NumPy/SciPy/Pillow/Shapely + line snapping PCA
│   └── cad_export_service.py            # Proyeksi koordinat ke meter (CRS Sampang/BPN) & ekspor ke GeoJSON, Shapefile (.zip), GeoPackage (.gpkg), dan DXF
├── storage/                             # Folder penyimpanan sementara file upload (uploads/) dan file hasil ekspor server (exports/)
├── output/                              # Salinan otomatis hasil ekspor (GeoJSON, Shapefile .zip, GeoPackage, DXF) agar mudah diambil pengguna
└── frontend/                            # Antarmuka Web berbasis React + TypeScript + Vite
    ├── package.json                     # Daftar dependensi & skrip build/dev frontend (npm run build, npm run dev)
    ├── vite.config.ts                   # Konfigurasi bundler Vite
    ├── dist/                            # Hasil build produksi frontend (disajikan oleh main.py dan dipublikasikan ke Netlify)
    └── src/
        ├── main.tsx                     # Titik masuk (entry point) React yang me-render komponen utama App ke DOM
        ├── App.tsx                      # Alur utama 4 langkah (Digitasi Otomatis + Editor, Kalibrasi & CRS, Export Data, Hasil Export) & manajemen state sesi
        ├── index.css                    # Styling tampilan aplikasi (sidebar amber/slate, toolbar editor, kartu metrik, tabel, dan preview transparan)
        ├── vite-env.d.ts                # Deklarasi tipe bawaan Vite untuk TypeScript
        ├── api/
        │   └── client.ts                # Klien API hybrid: memanggil backend FastAPI saat di lokal, atau otomatis beralih ke utilitas browser saat di Netlify
        ├── types/
        │   └── geospatial.ts            # Definisi tipe TypeScript (WorkflowStep, DetectedObjectItem, ParcelAttributes, ExportResponse, dll.)
        ├── components/
        │   ├── InteractivePolygonOverlay.tsx  # Kanvas ganda (Gambar Asli + Editor Poligon), zoom, kecerahan/kontras, mode edit vertex, metrik px², & validasi
        │   ├── ExportPreviewLayout.tsx        # Layout pratinjau file .dxf / .dwg hasil ekspor dengan latar belakang transparan
        │   └── MapViewer.tsx                  # Komponen viewer peta berbasis Leaflet
        └── utils/
            ├── clientVision.ts          # Algoritma deteksi poligon berbasis Canvas/JS murni untuk mode browser statis (Netlify)
            └── clientCad.ts             # Generator & parser file DXF langsung di browser untuk mode statis (Netlify)
```

---

## 2. Alur Kerja Aplikasi (4 Langkah)

1. **Digitasi Otomatis & Polygon Editor**:
   - Pengguna mengunggah gambar peta bidang tanah (`.png`, `.jpg`, `.jpeg`, `.tif`, `.tiff`, `.bmp`, `.webp`).
   - Sistem mendeteksi **1 poligon terbaik** (garis batas kuning maupun garis tinta hitam paling tebal).
   - Langsung di halaman yang sama, pengguna melihat **Gambar Asli (Belum Didigitasi)** di sebelah kiri dan **Hasil Deteksi & Editor Poligon** di sebelah kanan, lengkap dengan kontrol **Kecerahan**, **Kontras**, **Zoom**, **Mode Edit** (`Geser vertex`, `Tambah vertex`, `Hapus vertex`, `Hanya lihat`, `Klik Titik Manual`), slider **Toleransi klik vertex**, status **VALID**, metrik `Vertex` & `Luas (px²)`, serta **Undo / Reset polygon / Perbaiki otomatis / Hapus polygon**.
2. **Kalibrasi & CRS**:
   - Pengguna memasukkan **Luas resmi di dokumen (m²)** agar skala `m/px` dihitung otomatis.
   - Pengguna memilih **Zona koordinat (CRS)** (bawaan `EPSG:23836 — TM-3 zona 49.2 (DGN95) — Jawa Timur / Sampang`) dan lokasi (**Perkiraan sekitar Sampang (sementara)** atau **Isi koordinat titik acuan**), lalu klik **Terapkan kalibrasi**.
3. **Export Data**:
   - Pengguna dapat mengisi **Keterangan bidang (opsional)** (`Nama pemilik`, `No. Hak`, `NIB`, `Desa/Kelurahan`, `Kecamatan`, `Keterangan`).
   - Tersedia **Pratinjau Sebelum Ekspor** berlatar transparan untuk memeriksa bentuk garis poligon dan keterangan sebelum mengunduh.
   - Pengguna dapat mengganti **Nama file hasil export**, melihat panduan format (**QGIS**, **ArcGIS**, **AutoCAD**), lalu menekan salah satu tombol ekspor (**Buat GeoJSON**, **Buat Shapefile (.zip)**, **Buat GeoPackage**, atau **Buat DXF**). File otomatis terunduh dan tersimpan di folder `output/`.
4. **Hasil Export (`POST /api/exports/preview-upload`)**:
   - Pengguna dapat memilih file `.dxf` / `.dwg` hasil ekspor untuk melihat pratinjau garis poligonnya secara terpisah pada kanvas transparan.

---

## 3. Cara Menjalankan Aplikasi

### Opsi A: Cukup 1 Terminal (Direkomendasikan)
Karena hasil build `frontend/dist` sudah disajikan langsung oleh FastAPI:

```powershell
uvicorn main:app --host 127.0.0.1 --port 8501
```
Buka browser ke: **`http://127.0.0.1:8501`** (atau gunakan port `8000` jika tidak dipakai proses lain).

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
