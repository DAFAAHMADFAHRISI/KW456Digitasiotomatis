# Dokumentasi Struktur Database — AI Geospatial Digitizer

## 1. Ringkasan Teknologi
- **RDBMS**: MySQL 8.0+ (Engine: `InnoDB`, Charset: `utf8mb4`, Collation: `utf8mb4_unicode_ci`)
- **Nama Database**: `ai_geospatial_digitizer`
- **Backend & ORM**: Python FastAPI + SQLAlchemy 2.0 + Alembic + PyMySQL
- **Pemrosesan Spasial**: Shapely, PyProj, GeoPandas, GDAL, format pertukaran GeoJSON
- **Tipe Spasial**: Tipe spasial bawaan MySQL 8.0+ (`MULTIPOLYGON SRID 4326`) dengan `axis-order=long-lat`

---

## 2. Entity-Relationship Diagram (ERD)

```mermaid
erDiagram
    users ||--o{ projects : "owns"
    users ||--o{ uploaded_files : "uploads"
    users ||--o{ digitization_jobs : "runs"
    users ||--o{ digitized_features : "creates"
    users ||--o{ export_history : "exports"
    users ||--o{ project_collaborators : "collaborates"

    projects ||--o{ uploaded_files : "contains"
    projects ||--o{ digitization_jobs : "processes"
    projects ||--o{ digitized_features : "stores"
    projects ||--o{ export_history : "exports"
    projects ||--o{ project_collaborators : "shares_with"

    uploaded_files ||--o{ digitization_jobs : "input_for"
    digitization_jobs ||--o{ detected_objects : "detects"
    digitization_jobs ||--o{ digitized_features : "produces"
    digitization_jobs ||--o{ processing_logs : "logs"
    detected_objects |o--o| digitized_features : "promoted_to"
```

---

## 3. Daftar Tabel & Aturan Relasi

| Tabel | Deskripsi | Primary Key | Foreign Key & Aturan `ON DELETE` / `ON UPDATE` |
|---|---|---|---|
| `users` | Akun pengguna (`admin`, `operator`, `viewer`), password bcrypt | `id` | — |
| `projects` | Proyek digitasi peta & CRS default | `id` | `user_id` -> `users.id` (`RESTRICT` / `CASCADE`) |
| `uploaded_files` | Metadata & path file peta fisik di storage server | `id` | `project_id` -> `projects.id` (`RESTRICT` / `CASCADE`), `uploaded_by` -> `users.id` (`RESTRICT` / `CASCADE`) |
| `digitization_jobs` | Antrean & status pekerjaan AI | `id` | `project_id` -> `projects.id` (`RESTRICT` / `CASCADE`), `file_id` -> `uploaded_files.id` (`RESTRICT` / `CASCADE`), `user_id` -> `users.id` (`RESTRICT` / `CASCADE`) |
| `detected_objects` | Hasil deteksi mentah AI sebelum validasi | `id` | `job_id` -> `digitization_jobs.id` (`CASCADE` / `CASCADE`) |
| `digitized_features` | Hasil digitasi final tervalidasi | `id` | `project_id` -> `projects.id` (`RESTRICT` / `CASCADE`), `job_id` -> `digitization_jobs.id` (`RESTRICT` / `CASCADE`), `detected_object_id` -> `detected_objects.id` (`SET NULL` / `CASCADE`), `created_by` -> `users.id` (`RESTRICT` / `CASCADE`) |
| `processing_logs` | Log tahapan proses AI | `id` | `job_id` -> `digitization_jobs.id` (`CASCADE` / `CASCADE`) |
| `export_history` | Riwayat ekspor (`geojson`, `shp`, `gpkg`, `kml`) | `id` | `project_id` -> `projects.id` (`RESTRICT` / `CASCADE`), `user_id` -> `users.id` (`RESTRICT` / `CASCADE`) |
| `project_collaborators` | Hak akses kolaborator proyek (`UNIQUE(project_id, user_id)`) | `id` | `project_id` -> `projects.id` (`CASCADE` / `CASCADE`), `user_id` -> `users.id` (`CASCADE` / `CASCADE`) |

> [!IMPORTANT]
> **Perlindungan Data Hasil Digitasi**: Tabel `digitized_features` menggunakan `ON DELETE RESTRICT` pada `project_id`, `job_id`, dan `created_by` (serta `ON DELETE SET NULL` pada `detected_object_id`) agar data hasil digitasi yang sudah tervalidasi tidak terhapus secara tidak sengaja oleh `CASCADE`.

---

## 4. Pengelolaan Data Spasial & CRS

1. **SRID & Axis Order MySQL 8.0+**:
   - Kolom `geometry` menggunakan `MULTIPOLYGON SRID 4326`.
   - Seluruh operasi baca/tulis WKT menggunakan `'axis-order=long-lat'` (`ST_GeomFromText(..., 4326, 'axis-order=long-lat')` dan `ST_AsText(..., 'axis-order=long-lat')`) agar konsisten dengan standar GeoJSON `[longitude, latitude]`.
2. **Validasi & Normalisasi Shapely**:
   - Modul `app/utils/spatial.py` memvalidasi geometri (`is_valid` / `make_valid`), mengonversi `Polygon` menjadi `MultiPolygon`, dan menolak geometri kosong sebelum masuk ke MySQL.
3. **Perhitungan Luas & Keliling**:
   - Luas (`area`, m²) dan keliling (`perimeter`, m) **tidak pernah** dihitung dari koordinat derajat lon/lat (`EPSG:4326`), melainkan ditransformasikan terlebih dahulu ke CRS proyeksi metrik (misalnya UTM `EPSG:32748` atau zona UTM otomatis) menggunakan `pyproj.Transformer`.

---

## 5. Strategi Indexing

- **Unique Indexes**: `users.email`, `projects.project_code`, `digitization_jobs.job_code`, `project_collaborators(project_id, user_id)`.
- **B-Tree Indexes**: `projects.user_id`, `uploaded_files.project_id`, `uploaded_files.uploaded_by`, `digitization_jobs.project_id`, `digitization_jobs.file_id`, `digitization_jobs.user_id`, `digitization_jobs.processing_status`, `detected_objects.job_id`, `digitized_features.project_id`, `digitized_features.job_id`, `digitized_features.detected_object_id`, `digitized_features.created_by`, `processing_logs.job_id`, `export_history.project_id`, `export_history.user_id`, `project_collaborators.user_id`.
- **Spatial Index**: `SPATIAL INDEX idx_digitized_features_geometry (geometry)` pada `digitized_features` (kolom `NOT NULL` sesuai syarat MySQL 8.0+). Kolom `detected_objects.geometry` bersifat `NULLABLE` sehingga tidak menggunakan `SPATIAL INDEX`.

---

## 6. Cara Menjalankan

### Opsi A: MySQL Workbench / phpMyAdmin
1. Jalankan `sql/01_schema.sql` untuk membuat database `ai_geospatial_digitizer` beserta seluruh tabel, foreign key, dan index.
2. Jalankan `sql/02_seed.sql` untuk mengisi data awal (5 user, 3 proyek, file dummy, job AI, objek terdeteksi, fitur tervalidasi, log, dan riwayat ekspor).

### Opsi B: Python + Alembic + Seeder
1. Instal dependensi:
   ```bash
   pip install -r requirements.txt
   ```
2. Pastikan `.env` sesuai dengan kredensial MySQL 8.0+ lokal dan database `ai_geospatial_digitizer` sudah dibuat.
3. Jalankan migrasi Alembic:
   ```bash
   alembic upgrade head
   ```
4. Jalankan seeder Python:
   ```bash
   python -m app.seeders.seed_data
   ```
5. Jalankan server FastAPI untuk verifikasi koneksi:
   ```bash
   uvicorn app.main:app --reload
   ```
   Akses `GET http://127.0.0.1:8000/health`.
