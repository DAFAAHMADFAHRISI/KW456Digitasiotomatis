-- ============================================================================
-- AI GEOSPATIAL DIGITIZER - Initial Seed Data (MySQL 8.0+)
-- ============================================================================
USE `ai_geospatial_digitizer`;

-- Passwords are pre-hashed with bcrypt:
--   admin@geodigitizer.id     -> Admin123!
--   operator1@geodigitizer.id -> Operator123!
--   operator2@geodigitizer.id -> Operator123!
--   viewer1@geodigitizer.id   -> Viewer123!
--   viewer2@geodigitizer.id   -> Viewer123!

INSERT INTO `users` (`id`, `name`, `email`, `password`, `role`, `avatar`, `is_active`) VALUES
(1, 'Admin Geospatial', 'admin@geodigitizer.id', '$2b$12$LQv3c1yqBWVHxkd0LHAkCOYz6TtxMQJqhN8/X4.d2z5nL8QKzR9eK', 'admin', '/avatars/admin.png', TRUE),
(2, 'Rina Operator', 'operator1@geodigitizer.id', '$2b$12$92IXUNpkjO0rOQ5byMi.Ye4oKoEa3Ro9llC/.og/at2.uheWG/igi', 'operator', '/avatars/operator1.png', TRUE),
(3, 'Budi Operator', 'operator2@geodigitizer.id', '$2b$12$92IXUNpkjO0rOQ5byMi.Ye4oKoEa3Ro9llC/.og/at2.uheWG/igi', 'operator', '/avatars/operator2.png', TRUE),
(4, 'Sari Viewer', 'viewer1@geodigitizer.id', '$2b$12$eImiTXuWVxfM37uY4JANjQ.W8v6F3N8qZ8wK9Y5tH1zK7mQ6xR2aS', 'viewer', NULL, TRUE),
(5, 'Andi Viewer', 'viewer2@geodigitizer.id', '$2b$12$eImiTXuWVxfM37uY4JANjQ.W8v6F3N8qZ8wK9Y5tH1zK7mQ6xR2aS', 'viewer', NULL, TRUE);

-- 3 Digitization Projects
INSERT INTO `projects` (`id`, `user_id`, `project_code`, `project_name`, `description`, `map_type`, `coordinate_system`, `status`) VALUES
(1, 1, 'PRJ-2026-001', 'Digitasi Peta Persil Jakarta Pusat', 'Digitasi otomatis bidang tanah wilayah Gambir dan sekitarnya.', 'Peta Persil Tanah', 'EPSG:4326', 'completed'),
(2, 2, 'PRJ-2026-002', 'Pemetaan Kawasan Industri Cikarang', 'Ekstraksi poligon bangunan pabrik dan zona industri.', 'Peta Tata Ruang', 'EPSG:4326', 'processing'),
(3, 3, 'PRJ-2026-003', 'Inventarisasi Lahan Pertanian Karawang', 'Digitasi petak sawah dari citra drone ortofoto.', 'Citra Ortofoto', 'EPSG:4326', 'draft');

-- Project Collaborators
INSERT INTO `project_collaborators` (`project_id`, `user_id`, `permission`) VALUES
(1, 1, 'owner'),
(1, 2, 'editor'),
(1, 4, 'viewer'),
(2, 2, 'owner'),
(2, 3, 'editor'),
(2, 5, 'viewer'),
(3, 3, 'owner'),
(3, 1, 'editor');

-- Uploaded Map Files (Metadata only; physical files on storage server)
INSERT INTO `uploaded_files` (`id`, `project_id`, `uploaded_by`, `original_filename`, `stored_filename`, `file_path`, `file_type`, `file_size`, `total_pages`, `selected_page`, `image_width`, `image_height`, `coordinate_system`, `upload_status`) VALUES
(1, 1, 1, 'peta_persil_gambir_01.tif', '20261203_gambir_01.tif', '/storage/projects/1/20261203_gambir_01.tif', 'geotiff', 45829120, 1, 1, 8192, 8192, 'EPSG:4326', 'completed'),
(2, 1, 2, 'lampiran_peta_blok_a.pdf', '20261203_blok_a.pdf', '/storage/projects/1/20261203_blok_a.pdf', 'pdf', 12450816, 4, 2, 4960, 3508, 'EPSG:4326', 'completed'),
(3, 2, 2, 'cikarang_zone_b.tif', '20261203_cikarang_b.tif', '/storage/projects/2/20261203_cikarang_b.tif', 'geotiff', 68157440, 1, 1, 10240, 10240, 'EPSG:4326', 'processing'),
(4, 3, 3, 'karawang_sawah_tile1.png', '20261203_karawang_t1.png', '/storage/projects/3/20261203_karawang_t1.png', 'png', 18432000, 1, 1, 4096, 4096, 'EPSG:4326', 'uploaded');

-- AI Digitization Jobs
INSERT INTO `digitization_jobs` (`id`, `project_id`, `file_id`, `user_id`, `job_code`, `processing_type`, `ai_model`, `processing_status`, `progress`, `total_detected`, `total_polygons`, `error_message`, `started_at`, `completed_at`) VALUES
(1, 1, 1, 1, 'JOB-2026-0001', 'parcel_segmentation', 'SAM-Geospatial-v2', 'completed', 100, 2, 2, NULL, '2026-12-01 09:00:00', '2026-12-01 09:04:32'),
(2, 2, 3, 2, 'JOB-2026-0002', 'building_footprint', 'MaskRCNN-Geo-v3', 'processing', 65, 1, 1, NULL, '2026-12-02 14:15:00', NULL);

-- Detected Objects (AI Raw Output before validation)
-- Area & perimeter are precomputed in projected CRS (EPSG:32748 - UTM Zone 48S), NOT in lon/lat degrees.
INSERT INTO `detected_objects` (`id`, `job_id`, `object_type`, `confidence_score`, `geometry`, `geometry_geojson`, `area`, `perimeter`, `validation_status`) VALUES
(1, 1, 'land_parcel', 0.96450,
  ST_GeomFromText('MULTIPOLYGON(((106.8260 -6.1750, 106.8270 -6.1750, 106.8270 -6.1760, 106.8260 -6.1760, 106.8260 -6.1750)))', 4326, 'axis-order=long-lat'),
  '{"type": "MultiPolygon", "coordinates": [[[[106.8260, -6.1750], [106.8270, -6.1750], [106.8270, -6.1760], [106.8260, -6.1760], [106.8260, -6.1750]]]]}',
  12232.45, 442.36, 'approved'),
(2, 1, 'land_parcel', 0.91280,
  ST_GeomFromText('MULTIPOLYGON(((106.8272 -6.1750, 106.8280 -6.1750, 106.8280 -6.1758, 106.8272 -6.1758, 106.8272 -6.1750)))', 4326, 'axis-order=long-lat'),
  '{"type": "MultiPolygon", "coordinates": [[[[106.8272, -6.1750], [106.8280, -6.1750], [106.8280, -6.1758], [106.8272, -6.1758], [106.8272, -6.1750]]]]}',
  7828.76, 353.89, 'approved'),
(3, 2, 'industrial_building', 0.88750,
  ST_GeomFromText('MULTIPOLYGON(((107.1420 -6.2890, 107.1432 -6.2890, 107.1432 -6.2900, 107.1420 -6.2900, 107.1420 -6.2890)))', 4326, 'axis-order=long-lat'),
  '{"type": "MultiPolygon", "coordinates": [[[[107.1420, -6.2890], [107.1432, -6.2890], [107.1432, -6.2900], [107.1420, -6.2900], [107.1420, -6.2890]]]]}',
  14678.92, 486.52, 'pending');

-- Digitized Features (Confirmed User Digitization Results)
INSERT INTO `digitized_features` (`id`, `project_id`, `job_id`, `detected_object_id`, `feature_code`, `feature_name`, `feature_type`, `geometry`, `geometry_geojson`, `area`, `perimeter`, `coordinate_system`, `validation_status`, `created_by`) VALUES
(1, 1, 1, 1, 'PARCEL-GMB-001', 'Bidang Tanah Gambir Blok A1', 'land_parcel',
  ST_GeomFromText('MULTIPOLYGON(((106.8260 -6.1750, 106.8270 -6.1750, 106.8270 -6.1760, 106.8260 -6.1760, 106.8260 -6.1750)))', 4326, 'axis-order=long-lat'),
  '{"type": "MultiPolygon", "coordinates": [[[[106.8260, -6.1750], [106.8270, -6.1750], [106.8270, -6.1760], [106.8260, -6.1760], [106.8260, -6.1750]]]]}',
  12232.45, 442.36, 'EPSG:4326', 'approved', 1),
(2, 1, 1, 2, 'PARCEL-GMB-002', 'Bidang Tanah Gambir Blok A2', 'land_parcel',
  ST_GeomFromText('MULTIPOLYGON(((106.8272 -6.1750, 106.8280 -6.1750, 106.8280 -6.1758, 106.8272 -6.1758, 106.8272 -6.1750)))', 4326, 'axis-order=long-lat'),
  '{"type": "MultiPolygon", "coordinates": [[[[106.8272, -6.1750], [106.8280, -6.1750], [106.8280, -6.1758], [106.8272, -6.1758], [106.8272, -6.1750]]]]}',
  7828.76, 353.89, 'EPSG:4326', 'approved', 2);

-- Processing Logs
INSERT INTO `processing_logs` (`job_id`, `stage`, `message`, `progress`, `log_level`) VALUES
(1, 'preprocessing', 'Memuat citra GeoTIFF dan melakukan koreksi radiometrik.', 20, 'info'),
(1, 'ai_inference', 'Menjalankan segmentasi SAM-Geospatial-v2 pada 16 tile.', 65, 'info'),
(1, 'vectorization', 'Konversi mask menjadi poligon Shapely dan simplifikasi Douglas-Peucker.', 90, 'info'),
(1, 'completed', 'Selesai: 2 objek terdeteksi dan disimpan ke database.', 100, 'info'),
(2, 'preprocessing', 'Memuat citra kawasan industri Cikarang.', 25, 'info'),
(2, 'ai_inference', 'Deteksi footprint bangunan sedang berjalan (tile 10/16).', 65, 'info');

-- Export History
INSERT INTO `export_history` (`project_id`, `user_id`, `export_format`, `file_path`, `export_status`) VALUES
(1, 1, 'geojson', '/storage/exports/PRJ-2026-001_features.geojson', 'completed'),
(1, 2, 'shp', '/storage/exports/PRJ-2026-001_features.zip', 'completed');
