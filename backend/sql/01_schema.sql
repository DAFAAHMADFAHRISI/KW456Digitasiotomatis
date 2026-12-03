-- ============================================================================
-- AI GEOSPATIAL DIGITIZER - MySQL 8.0+ Complete Database Schema
-- Database: ai_geospatial_digitizer
-- Engine: InnoDB | Charset: utf8mb4 | Collation: utf8mb4_unicode_ci
-- ============================================================================

CREATE DATABASE IF NOT EXISTS `ai_geospatial_digitizer`
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE `ai_geospatial_digitizer`;

-- ============================================================================
-- A. users
-- ============================================================================
CREATE TABLE IF NOT EXISTS `users` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `name` VARCHAR(150) NOT NULL,
  `email` VARCHAR(150) NOT NULL,
  `password` VARCHAR(255) NOT NULL,
  `role` ENUM('admin', 'operator', 'viewer') NOT NULL DEFAULT 'viewer',
  `avatar` VARCHAR(255) NULL,
  `is_active` BOOLEAN NOT NULL DEFAULT TRUE,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_users_email` (`email`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ============================================================================
-- B. projects
-- ============================================================================
CREATE TABLE IF NOT EXISTS `projects` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `user_id` BIGINT NOT NULL,
  `project_code` VARCHAR(50) NOT NULL,
  `project_name` VARCHAR(200) NOT NULL,
  `description` TEXT NULL,
  `map_type` VARCHAR(100) NOT NULL,
  `coordinate_system` VARCHAR(100) NULL DEFAULT 'EPSG:4326',
  `status` ENUM('draft', 'processing', 'completed', 'archived') NOT NULL DEFAULT 'draft',
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_projects_project_code` (`project_code`),
  KEY `idx_projects_user_id` (`user_id`),
  CONSTRAINT `fk_projects_user_id`
    FOREIGN KEY (`user_id`) REFERENCES `users` (`id`)
    ON DELETE RESTRICT ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ============================================================================
-- C. uploaded_files
-- ============================================================================
CREATE TABLE IF NOT EXISTS `uploaded_files` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT NOT NULL,
  `uploaded_by` BIGINT NOT NULL,
  `original_filename` VARCHAR(255) NOT NULL,
  `stored_filename` VARCHAR(255) NOT NULL,
  `file_path` VARCHAR(500) NOT NULL,
  `file_type` VARCHAR(50) NOT NULL,
  `file_size` BIGINT NOT NULL,
  `total_pages` INT NULL,
  `selected_page` INT NULL,
  `image_width` INT NULL,
  `image_height` INT NULL,
  `coordinate_system` VARCHAR(100) NULL,
  `upload_status` ENUM('uploaded', 'processing', 'completed', 'failed') NOT NULL DEFAULT 'uploaded',
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_uploaded_files_project_id` (`project_id`),
  KEY `idx_uploaded_files_uploaded_by` (`uploaded_by`),
  CONSTRAINT `fk_uploaded_files_project_id`
    FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`)
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `fk_uploaded_files_uploaded_by`
    FOREIGN KEY (`uploaded_by`) REFERENCES `users` (`id`)
    ON DELETE RESTRICT ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ============================================================================
-- D. digitization_jobs
-- ============================================================================
CREATE TABLE IF NOT EXISTS `digitization_jobs` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT NOT NULL,
  `file_id` BIGINT NOT NULL,
  `user_id` BIGINT NOT NULL,
  `job_code` VARCHAR(100) NOT NULL,
  `processing_type` VARCHAR(100) NOT NULL,
  `ai_model` VARCHAR(150) NULL,
  `processing_status` ENUM('queued', 'processing', 'completed', 'failed', 'cancelled') NOT NULL DEFAULT 'queued',
  `progress` INT NOT NULL DEFAULT 0,
  `total_detected` INT NOT NULL DEFAULT 0,
  `total_polygons` INT NOT NULL DEFAULT 0,
  `error_message` TEXT NULL,
  `started_at` DATETIME NULL,
  `completed_at` DATETIME NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_digitization_jobs_job_code` (`job_code`),
  KEY `idx_digitization_jobs_project_id` (`project_id`),
  KEY `idx_digitization_jobs_file_id` (`file_id`),
  KEY `idx_digitization_jobs_user_id` (`user_id`),
  KEY `idx_digitization_jobs_processing_status` (`processing_status`),
  CONSTRAINT `fk_digitization_jobs_project_id`
    FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`)
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `fk_digitization_jobs_file_id`
    FOREIGN KEY (`file_id`) REFERENCES `uploaded_files` (`id`)
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `fk_digitization_jobs_user_id`
    FOREIGN KEY (`user_id`) REFERENCES `users` (`id`)
    ON DELETE RESTRICT ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ============================================================================
-- E. detected_objects
-- Note: geometry is NULLABLE per specification; MySQL 8.0 requires NOT NULL
-- for SPATIAL INDEX, so SPATIAL INDEX is placed on digitized_features.geometry.
-- ============================================================================
CREATE TABLE IF NOT EXISTS `detected_objects` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `job_id` BIGINT NOT NULL,
  `object_type` VARCHAR(100) NOT NULL,
  `confidence_score` DECIMAL(6, 5) NOT NULL,
  `geometry` MULTIPOLYGON SRID 4326 NULL,
  `geometry_geojson` LONGTEXT NULL,
  `area` DOUBLE NULL,
  `perimeter` DOUBLE NULL,
  `validation_status` ENUM('pending', 'approved', 'rejected', 'corrected') NOT NULL DEFAULT 'pending',
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_detected_objects_job_id` (`job_id`),
  CONSTRAINT `fk_detected_objects_job_id`
    FOREIGN KEY (`job_id`) REFERENCES `digitization_jobs` (`id`)
    ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ============================================================================
-- F. digitized_features
-- Preserved confirmed digitization results: NO CASCADE DELETE on parent refs.
-- ============================================================================
CREATE TABLE IF NOT EXISTS `digitized_features` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT NOT NULL,
  `job_id` BIGINT NOT NULL,
  `detected_object_id` BIGINT NULL,
  `feature_code` VARCHAR(100) NOT NULL,
  `feature_name` VARCHAR(200) NULL,
  `feature_type` VARCHAR(100) NOT NULL,
  `geometry` MULTIPOLYGON SRID 4326 NOT NULL,
  `geometry_geojson` LONGTEXT NOT NULL,
  `area` DOUBLE NULL,
  `perimeter` DOUBLE NULL,
  `coordinate_system` VARCHAR(100) NOT NULL DEFAULT 'EPSG:4326',
  `validation_status` ENUM('pending', 'approved', 'rejected') NOT NULL DEFAULT 'pending',
  `created_by` BIGINT NOT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_digitized_features_project_id` (`project_id`),
  KEY `idx_digitized_features_job_id` (`job_id`),
  KEY `idx_digitized_features_detected_object_id` (`detected_object_id`),
  KEY `idx_digitized_features_created_by` (`created_by`),
  SPATIAL INDEX `idx_digitized_features_geometry` (`geometry`),
  CONSTRAINT `fk_digitized_features_project_id`
    FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`)
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `fk_digitized_features_job_id`
    FOREIGN KEY (`job_id`) REFERENCES `digitization_jobs` (`id`)
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `fk_digitized_features_detected_object_id`
    FOREIGN KEY (`detected_object_id`) REFERENCES `detected_objects` (`id`)
    ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT `fk_digitized_features_created_by`
    FOREIGN KEY (`created_by`) REFERENCES `users` (`id`)
    ON DELETE RESTRICT ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ============================================================================
-- G. processing_logs
-- ============================================================================
CREATE TABLE IF NOT EXISTS `processing_logs` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `job_id` BIGINT NOT NULL,
  `stage` VARCHAR(100) NOT NULL,
  `message` TEXT NOT NULL,
  `progress` INT NOT NULL DEFAULT 0,
  `log_level` ENUM('info', 'warning', 'error') NOT NULL DEFAULT 'info',
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_processing_logs_job_id` (`job_id`),
  CONSTRAINT `fk_processing_logs_job_id`
    FOREIGN KEY (`job_id`) REFERENCES `digitization_jobs` (`id`)
    ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ============================================================================
-- H. export_history
-- ============================================================================
CREATE TABLE IF NOT EXISTS `export_history` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT NOT NULL,
  `user_id` BIGINT NOT NULL,
  `export_format` ENUM('geojson', 'shp', 'gpkg', 'kml', 'dwg', 'dxf') NOT NULL,
  `file_path` VARCHAR(500) NOT NULL,
  `export_status` ENUM('processing', 'completed', 'failed') NOT NULL DEFAULT 'processing',
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_export_history_project_id` (`project_id`),
  KEY `idx_export_history_user_id` (`user_id`),
  CONSTRAINT `fk_export_history_project_id`
    FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`)
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `fk_export_history_user_id`
    FOREIGN KEY (`user_id`) REFERENCES `users` (`id`)
    ON DELETE RESTRICT ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ============================================================================
-- I. project_collaborators
-- ============================================================================
CREATE TABLE IF NOT EXISTS `project_collaborators` (
  `id` BIGINT NOT NULL AUTO_INCREMENT,
  `project_id` BIGINT NOT NULL,
  `user_id` BIGINT NOT NULL,
  `permission` ENUM('owner', 'editor', 'viewer') NOT NULL DEFAULT 'viewer',
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_project_collaborators_project_user` (`project_id`, `user_id`),
  KEY `idx_project_collaborators_user_id` (`user_id`),
  CONSTRAINT `fk_project_collaborators_project_id`
    FOREIGN KEY (`project_id`) REFERENCES `projects` (`id`)
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk_project_collaborators_user_id`
    FOREIGN KEY (`user_id`) REFERENCES `users` (`id`)
    ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
