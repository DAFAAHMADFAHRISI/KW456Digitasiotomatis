# Penjelasan Struktur Kode — Kantah Sampang (Digitasi Bidang Tanah)

Aplikasi web **Kantah Sampang — Digitasi Bidang Tanah** untuk mendeteksi garis batas bidang tanah (garis kuning maupun garis tinta hitam tebal) secara otomatis dari file gambar peta (`.png`, `.jpg`, `.jpeg`, `.tif`, `.tiff`, `.bmp`, `.webp`), mengedit poligon secara interaktif, mengkalibrasi skala & CRS (bawaan **Sampang, Jawa Timur — `EPSG:23836`**), serta mengekspornya ke format GIS/CAD (`.geojson`, Shapefile `.zip`, `.gpkg`, `.dxf`) **tanpa memerlukan database**.

Aplikasi ini mendukung dua mode jalan:
- **Server Lokal (FastAPI + Python):** Convert Foto berjalan di browser. Server menyediakan dekode cadangan TIFF, deteksi untuk klien lama `/api/digitize/upload`, dan ekspor penuh ke GeoJSON, Shapefile (`.zip`), GeoPackage (`.gpkg`), dan DXF (`.dxf`).
- **Hosting Statis (Netlify):** Deteksi dan ekspor GeoJSON, Shapefile, serta DXF berjalan di browser. Pilihan GeoPackage menghasilkan GeoJSON dan menampilkan keterangan karena pembuatan `.gpkg` memerlukan backend Python.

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
            ├── clientVision.ts          # Deteksi poligon dari raster hasil preprocessing di browser
            └── clientCad.ts             # Generator & parser file DXF langsung di browser untuk mode statis (Netlify)
```

---

## 2. Alur Kerja Aplikasi (4 Langkah)

1. **Digitasi Otomatis & Polygon Editor**:
   - Pengguna mengunggah gambar peta bidang tanah (`.png`, `.jpg`, `.jpeg`, `.tif`, `.tiff`, `.bmp`, `.webp`).
   - Saat diunggah, foto otomatis dianalisis dan ditingkatkan jika perlu. Klik **Convert Foto** untuk mendeteksi bidang tertutup. Editor dan deteksi menggunakan raster yang sama; gambar asli tetap tersedia secara internal untuk memverifikasi jejak garis.
   - Alur Convert Foto berjalan di browser pada FastAPI maupun hosting statis. TIFF yang tidak dapat dibaca di browser bisa didekode oleh server FastAPI lokal; pada hosting statis, konversikan varian tersebut ke PNG terlebih dahulu.
     - Gunakan **scroll** pada editor untuk zoom ke kursor. Drag area kosong pada mode **Geser vertex**, atau gunakan **Space + drag** / tombol tengah di semua mode.
     - Geser vertex lewat hitbox 12 px. Cincin hijau berarti vertex menempel persis ke vertex bidang lain dalam toleransi 10 px. Tahan **Alt** untuk melewati snapping. **Hapus Bidang** atau penghapusan vertex pada segitiga menghapus seluruh bidang. Bidang terkunci meminta konfirmasi; **Undo / Redo** memulihkan perubahan beserta datanya.
    - **Klik Titik Manual** menambah bidang. **Gambar ulang** mengganti geometri bidang aktif. Gunakan **Pilih Bidang** untuk klik beberapa bidang berturut-turut dan akhiri dengan **Selesai Pilih Bidang** atau **Escape**.
2. **Kalibrasi & CRS**:
   - **Simpan Luas** pertama menetapkan faktor bersama `luas resmi / luas piksel²`. Luas resmi berikutnya dipakai sebagai pembanding; penguncian melindungi nilai tersimpan per bidang tanpa menggeser batas. Jika bidang acuan dihapus, skala terakhir dipertahankan sampai luas bidang acuan baru disimpan.
     - Pilih **Zona koordinat (CRS)** (bawaan `EPSG:23836`) dan, jika diketahui, masukkan X/Y untuk **titik acuan piksel** yang ditampilkan. Titik acuan ini berasal dari vertex awal bidang pertama pada gambar. Lokasi tanpa X/Y memakai perkiraan Sampang.
3. **Export Data**:
    - Klik **Ekspor hasil digitasi** dari editor. Di bawah pratinjau, centang bidang yang diperlukan, pilih format, lalu klik **Unduh pilihan**. Pratinjau langsung mengikuti centang. Gunakan **Unduh bidang aktif** untuk satu bidang, atau **Unduh semua bidang** jika ada beberapa bidang.
    - Untuk mengubah bidang aktif dan mengisi atributnya, gunakan pemilih di dalam **Keterangan bidang**. Isi **Nama file** bila perlu. Setiap unduhan menghasilkan satu dataset: satu kumpulan fitur GeoJSON, satu layer Shapefile di dalam ZIP, satu layer GeoPackage, atau satu gambar DXF berisi poligon dan teks keterangan. Panduan format tersedia di bagian paling bawah. FastAPI juga menyimpan salinan di `output/`.
    - Semua bidang pada satu gambar memakai CRS, skala, dan titik acuan yang sama, sehingga vertex bersama tetap identik. DXF menyimpan tampilan awal Model yang berpusat pada batas bidang pilihan. Untuk DXF lama yang terlihat kosong di AutoCAD, buka tab **Model**, jalankan `_ZOOM` lalu `_Extents`, atau ekspor ulang dari aplikasi. Shapefile menggunakan nama kolom maksimal 10 karakter (contoh `nama_pemil`); gunakan GeoPackage atau GeoJSON bila membutuhkan nama lengkap atau nilai teks di atas 254 byte.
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
