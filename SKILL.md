---
name: land-digitizer
description: >-
  Panduan pengembangan dan pemeliharaan aplikasi Land Digitizer (FastAPI stateless + OpenCV + ezdxf + React TypeScript).
  Gunakan skill ini saat memodifikasi deteksi garis kuning bidang tanah, editor poligon biru interaktif, export CAD (.dxf/.dwg), atau UI frontend.
---

# Land Digitizer — Project Skill

Aplikasi **Land Digitizer** adalah sistem digitasi bidang tanah otomatis berbasis web **tanpa database** (`stateless`), menggabungkan backend FastAPI + OpenCV + ezdxf dengan frontend React + TypeScript + Vite.

## Arsitektur & File Utama

- `main.py` — Server FastAPI utama (`/health`, `/api/digitize/upload`, `/api/export`, `/api/exports/download/{filename}`, `/api/exports/preview-upload`) sekaligus menyajikan `frontend/dist` di `/`.
- `services/pdf_vision_service.py` — Dekode gambar peta (`decode_direct_image`) dan deteksi poligon batas kuning (`detect_land_parcels`, `_detect_yellow_black_parcel`, `_simplify_parcel_polygon`).
- `services/cad_export_service.py` — Export poligon ke CAD `.dxf` / `.dwg` (`export_polygon_to_cad`) dengan `LWPOLYLINE` warna biru (`color=5`) pada layer `PARCEL_BOUNDARY`, serta kalkulasi luas/keliling proyeksi (`compute_metric_stats`).
- `frontend/src/App.tsx` — Alur 6 langkah (*Digitasi Otomatis*, *Pilih Polygon*, *Polygon Editor*, *Kalibrasi & CRS*, *Export Data*, *Hasil Export*).
- `frontend/src/components/InteractivePolygonOverlay.tsx` — Editor garis biru interaktif di atas gambar asli (geser sudut, tambah sudut, hapus sudut).
- `frontend/src/components/ExportPreviewLayout.tsx` — Layout preview CAD dari file `.dwg`/`.dxf` yang dipilih pengguna.

## Aturan Wajib Proyek

1. **Tanpa Database & Tanpa `.env`**: Jangan menambahkan konfigurasi MySQL/PostgreSQL/SQLite, ORM, migrasi, atau file `.env`.
2. **Input Gambar Saja**: `POST /api/digitize/upload` hanya menerima file gambar (`.png`, `.jpg`, `.jpeg`, `.tif`, `.tiff`, `.bmp`, `.webp`).
3. **Prioritas Garis Kuning Tebal & Berongga**: Deteksi pada `_detect_yellow_black_parcel` memprioritaskan kotak dengan garis tepi kuning paling tebal dan bagian dalam tidak terisi blok kuning solid, lalu menggambar garis overlay berwarna biru (`#2563eb`).
4. **Export CAD Garis Poligon Biru**: Export menggunakan koordinat metrik proyeksi (`EPSG:32748` / UTM) dan hanya menulis `LWPOLYLINE` tertutup berwarna biru.
5. **Selalu Rebuild Frontend**: Setelah mengubah kode di `frontend/src/`, jalankan `npm run build` di folder `frontend/` agar `frontend/dist` yang disajikan `main.py` ikut terbarui.

## Verifikasi & Cara Menjalankan

1. **Cek sintaks Python**:
   ```powershell
   python -m compileall -q main.py services
   ```
2. **Build & typecheck TypeScript**:
   ```powershell
   cd frontend
   npm run build
   ```
3. **Jalankan aplikasi (1 terminal)**:
   ```powershell
   uvicorn main:app --reload --host 127.0.0.1 --port 8000
   ```
   Akses di `http://127.0.0.1:8000`.
