# Penjelasan Struktur Kode — Kantah Sampang (Digitasi Bidang Tanah)

Aplikasi web **Kantah Sampang — Digitasi Bidang Tanah** mendeteksi garis kuning dan tinta gelap dari gambar peta, menyediakan editor poligon, lalu menghitung geometri ukur seluruh bidang dalam satu jaringan. Hasil dapat disimpan sebagai proyek atau diekspor ke GIS/CAD tanpa database. Koordinat awal menggunakan **meter lokal**. Zona yang dipilih di formulir baru berlaku sebagai CRS absolut setelah titik kontrol dan orientasi terverifikasi.

Aplikasi ini mendukung dua mode jalan:
- **Server Lokal (FastAPI + Python):** Konversi, deteksi dan penyesuaian geometri berjalan di browser. Server menyediakan dekode cadangan TIFF, deteksi untuk klien lama `/api/digitize/upload`, dan ekspor penuh melalui `/api/export/batch` ke GeoJSON, Shapefile (`.zip`), GeoPackage (`.gpkg`), dan DXF (`.dxf`).
- **Hosting Statis (Netlify):** Deteksi dan ekspor GeoJSON, Shapefile, serta DXF berjalan di browser. Pilihan GeoPackage menghasilkan GeoJSON dan menampilkan keterangan karena pembuatan `.gpkg` memerlukan backend Python.

---

## 1. Struktur Direktori & File

```text
KW456Digitasiotomatis/
├── main.py                              # FastAPI (/health, /api/digitize/*, /api/export/batch, /api/exports/*) & penyaji frontend/dist
├── requirements.txt                     # Daftar dependensi Python (fastapi, uvicorn, numpy, scipy, pillow, shapely, pyproj, geopandas, ezdxf)
├── netlify.toml                         # Konfigurasi build & redirect SPA untuk deployment statis di Netlify
├── Penjelasan.md                        # Dokumentasi struktur folder, kegunaan setiap file, alur kerja, & cara menjalankan
├── SKILL.md                             # Panduan ringkas aturan proyek & perintah verifikasi pengembangan
├── .gitignore                           # Daftar file/folder yang diabaikan oleh Git
├── services/                            # Modul logika backend Python (visi komputer & ekspor GIS/CAD)
│   ├── __init__.py                      # Penanda paket Python untuk folder services
│   ├── pdf_vision_service.py            # Deteksi garis batas kuning & hitam tebal berbasis NumPy/SciPy/Pillow/Shapely + line snapping PCA
│   └── cad_export_service.py            # Validasi geometri ukur, titik kontrol, topologi, ekspor GIS dan baca ulang DXF
├── LAPORAN_PRESISI.md                   # Hasil uji skala, rekonstruksi, prediksi raster dan ekspor
├── tests/verify_measurement_exports.py   # Pembacaan independen file dan pengujian API ekspor
├── storage/                             # Folder penyimpanan sementara file upload (uploads/) dan file hasil ekspor server (exports/)
├── output/                              # Salinan otomatis hasil ekspor (GeoJSON, Shapefile .zip, GeoPackage, DXF) agar mudah diambil pengguna
└── frontend/                            # Antarmuka Web berbasis React + TypeScript + Vite
    ├── package.json                     # Daftar dependensi & skrip build/dev frontend (npm run build, npm run dev)
    ├── vite.config.ts                   # Konfigurasi bundler Vite
    ├── dist/                            # Hasil build produksi frontend (disajikan oleh main.py dan dipublikasikan ke Netlify)
    ├── tests/                           # Uji numerik, raster dan alur Chrome
    └── src/
        ├── main.tsx                     # Titik masuk (entry point) React yang me-render komponen utama App ke DOM
        ├── App.tsx                      # Tiga langkah, riwayat, referensi, proyek dan pemilihan bidang ekspor
        ├── index.css                    # Styling tampilan aplikasi (sidebar amber/slate, toolbar editor, kartu metrik, tabel, dan preview transparan)
        ├── vite-env.d.ts                # Deklarasi tipe bawaan Vite untuk TypeScript
        ├── api/
        │   └── client.ts                # Klien API hybrid: memanggil backend FastAPI saat di lokal, atau otomatis beralih ke utilitas browser saat di Netlify
        ├── types/
        │   └── geospatial.ts            # Definisi tipe TypeScript (WorkflowStep, DetectedObjectItem, ParcelAttributes, ExportResponse, dll.)
        ├── components/
        │   ├── InteractivePolygonOverlay.tsx  # Editor pada koordinat foto; metrik dari geometri ukur
        │   ├── MeasurementPanel.tsx           # Sisi, sudut, koordinat, kesamaan, impor panjang DXF dan residual
        │   └── DigitizationPreview.tsx        # Pratinjau geometri ukur dengan skala tampilan bersama
        └── utils/
            ├── photoConversion.worker.ts # Dekode, peningkatan kualitas dan akses piksel resolusi asli
            ├── clientVision.ts           # Deteksi otomatis dan pemulihan bidang dari satu klik
            ├── parcelMasks.ts            # Masker tinta, penelusuran kontur dan perbaikan celah
            ├── autoParcelGeometry.ts     # Pencocokan pusat garis subpiksel, sudut dan batas bersama
            ├── strokeProfile.ts          # Estimasi bersama kedua tepi goresan pada raster berderau
            ├── polygonSnapping.ts        # Penempelan vertex/sisi dan perlindungan kontak
            ├── measurementTopology.ts    # Simpul bersama, simpang T dan validasi jaringan
            ├── measurements.ts           # Skala bersama, status, asal data, geometri dan metrik
            ├── networkAdjustment.ts      # Penyesuaian terkendala dan pelaporan konflik
            ├── digitizationProject.ts    # Pembuatan dan pembacaan arsip .digitasi.zip
            ├── clientGeo.ts              # Validasi koordinat, GeoJSON dan Shapefile di browser
            ├── parcelDxf.ts              # Penulisan dan pemeriksaan ulang DXF di browser
            └── clientCad.ts              # Pembacaan polyline metrik untuk referensi DXF
```

---

## 2. Alur Kerja Aplikasi (3 Langkah)

### 1. Digitasi Otomatis

- **Pilih Gambar Peta** menerima PNG, JPG/JPEG, TIF/TIFF, BMP dan WEBP. Analisis, peningkatan jika diperlukan, dan deteksi langsung berjalan saat gambar dipilih. Untuk varian TIFF yang tidak dapat dibaca browser, gunakan server lokal atau konversikan ke PNG.
- Deteksi mencari batas pada raster kerja, memeriksa celah dan menaksir pusat garis dari piksel sumber. Editor menyimpan `pixel_points` dalam sistem koordinat foto asli. Kalibrasi dan rekonstruksi tidak memindahkan garis pada foto.
- Gunakan roda tetikus untuk zoom ke kursor, **Space + seret** atau tombol tengah untuk menggeser tampilan. Seret titik atau sisi aktif untuk mengedit; simpul yang dipakai bersama bergerak serentak. **Alt** melewati snapping. Gunakan **Pilih Bidang** untuk menambah bidang dengan satu klik dan **Klik Titik Manual** untuk menggambar sendiri.
- **Gambar ulang**, reset atau perubahan jumlah titik dapat mengubah penomoran sisi. Hapus dahulu referensi yang terkait dengan nomor tersebut. **Hapus bidang** atau menghapus satu titik segitiga menghapus bidang dan referensinya. Undo/Redo memulihkan data yang terkait. Setelah semua bidang dihapus, kalibrasi direset dan penomoran dimulai lagi dari K1.
- **Simpan Garis & Proyek** mengunduh `.digitasi.zip` berisi foto, garis, atribut, pilihan ekspor, pengaturan dan referensi tersimpan. **Buka Proyek** memeriksa foto dan geometri, lalu menghitung ulang dari piksel dan referensi. Salinan hasil ukur di arsip hanya untuk audit. Simpan perubahan luas/kunci di formulir sebelum mengunduh proyek.

### 2. Kalibrasi & CRS

- **Simpan Luas** pertama menetapkan acuan. Faktor luas = `luas acuan (m²) / luas piksel acuan (px²)` dan skala panjang = akar faktor luas. Semua bidang dihitung ulang dari piksel dengan satu titik asal. Luas acuan selalu menjadi syarat geometri, meskipun kotak kuncinya tidak dicentang.
- **Untuk menguji prediksi**, biarkan luas bidang lain kosong atau simpan sebagai pembanding tanpa kunci. **Untuk merekonstruksi**, centang **Kunci luas** dan simpan pada bidang yang diketahui. Penyesuaian mengubah koordinat ukur jaringan sehingga luas hasil hitung mengikuti acuan dan kunci. Sisi tanpa panjang terverifikasi tetap estimasi, bahkan bila luasnya sudah cocok.
- **Jadikan K… acuan skala** mengganti acuan, **Lepas acuan skala** melepaskannya. Kunci bidang lain tetap berlaku. Jika bidang acuan dihapus saat masih ada bidang lain, skala terakhir dipertahankan sampai dilepas atau diganti. Tanpa acuan atau skala tersimpan, prioritas skala awal: skala peta manual, kontrol berbeda, panjang terverifikasi, luas terkunci, lalu nilai bawaan 0,25 m/px (belum dikalibrasi).
- Buka **Ukuran sisi, kontrol & referensi**. S1 menghubungkan titik 1 ke 2; sisi terakhir kembali ke titik 1. Masukkan panjang, sudut dalam, koordinat kontrol, kunci titik atau hubungan kesamaan yang benar-benar diketahui beserta sumbernya. Untuk impor panjang, pilih `LWPOLYLINE` tertutup bersisi lurus pada DXF meter, cocokkan titik pertama dan arah sebelum menerapkan. Bila jumlah titik berbeda, cocokkan sisi satu per satu.
- Periksa **Residual jaringan**. Jika syarat bertentangan atau topologi tidak valid, perbaiki atau hapus referensi terkait sebelum ekspor. Residual menunjukkan kecocokan terhadap data masukan; ketelitian lapangan perlu pembanding independen.
- X/Y satu titik hanya mengatur posisi lokal. Untuk menggunakan EPSG, masukkan minimal dua titik kontrol berbeda dalam sistem koordinat yang sama, pilih zona yang benar, lalu konfirmasi kontrol dan orientasi. Penempatan satu titik dan kontrol adalah dua mode terpisah. Tanpa verifikasi, `EPSG:23836` pada pemilih zona tidak diterapkan pada hasil.

### 3. Export Data

- Isi **Keterangan bidang**, pilih bidang dan format di bawah pratinjau, lalu **Unduh pilihan**, **Unduh bidang aktif** atau **Unduh semua bidang**. Mengubah pilihan tidak mengulang kalibrasi per bidang. FastAPI juga menyimpan salinan di `output/`.
- Pratinjau dan ekspor menggunakan geometri ukur yang sama dengan tabel. Atribut `luas_m2` dihitung dari koordinat, `luas_resmi_m2` berisi nilai tersimpan bila ada. `metode`, `referensi`, `geo_status` dan `crs` menjelaskan asal hasil. Shapefile membatasi nama kolom hingga 10 karakter dan teks hingga 254 byte.
- DXF menggunakan meter (`$INSUNITS = 6`), batas biru tertutup pada layer `PARCEL_K…` dan keterangan pada `PARCEL_INFO`. Periksa di tab **Model** AutoCAD dengan `_ZOOM` → `_Extents`, lalu pilih polyline untuk melihat luas geometrinya. GeoJSON lokal memakai koordinat planar meter dan `crs: null`; gunakan pembaca yang mendukung data lokal, bukan penampil yang mengasumsikan lintang/bujur.

Lihat [laporan presisi dan perintah pengujian](LAPORAN_PRESISI.md) untuk hasil per kasus, batas metode dan cara mereproduksi uji.

---

## 3. Cara Menjalankan Aplikasi

### Persiapan sejak clone baru

```powershell
python -m pip install -r requirements.txt
npm --prefix frontend ci
npm --prefix frontend run build
```

### Opsi A: Cukup 1 Terminal (Direkomendasikan)
FastAPI menyajikan `frontend/dist`. Jalankan kembali build setelah mengubah sumber frontend.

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
