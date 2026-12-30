-- Read-only extraction of the active Immich timeline.
-- Output is CSV on stdout (COPY ... TO STDOUT).
-- Paths are Immich /data/... logical paths and are mapped to the library
-- directory by exporter/export_index.py. No user or credential tables are read.

BEGIN TRANSACTION READ ONLY;

COPY (
  SELECT
    a.id::text AS id,
    a.type::text AS type,
    a."originalFileName" AS original_file_name,
    a."originalPath" AS original_path,
    to_char(a."fileCreatedAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS file_created_at_utc,
    to_char(a."localDateTime" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS') AS taken_at_local,
    a."isFavorite" AS is_favorite,
    a.duration AS duration_ms,
    a.width,
    a.height,
    a."isEdited" AS is_edited,
    a."stackId"::text AS stack_id,
    e.make,
    e.model,
    e."lensModel" AS lens_model,
    e."fNumber" AS f_number,
    e."focalLength" AS focal_length,
    e.iso,
    e."exposureTime" AS exposure_time,
    e.fps,
    e."exifImageWidth" AS exif_width,
    e."exifImageHeight" AS exif_height,
    e."fileSizeInByte" AS file_size,
    e.latitude,
    e.longitude,
    e.city,
    e.state,
    e.country,
    e.description,
    e.orientation,
    e."timeZone" AS time_zone,
    thumb.path AS thumb_path,
    preview.path AS preview_path,
    encoded.path AS encoded_path,
    v.id::text AS live_id,
    v."originalFileName" AS live_file_name,
    v."originalPath" AS live_original_path,
    v.duration AS live_duration_ms,
    live_thumb.path AS live_thumb_path,
    live_preview.path AS live_preview_path,
    live_encoded.path AS live_encoded_path
  FROM asset a
  LEFT JOIN asset_exif e
    ON e."assetId" = a.id
  LEFT JOIN asset_file thumb
    ON thumb."assetId" = a.id AND thumb.type = 'thumbnail'
  LEFT JOIN asset_file preview
    ON preview."assetId" = a.id AND preview.type = 'preview'
  LEFT JOIN asset_file encoded
    ON encoded."assetId" = a.id AND encoded.type = 'encoded_video'
  LEFT JOIN asset v
    ON v.id = a."livePhotoVideoId"
   AND v."deletedAt" IS NULL
   AND v.status = 'active'
  LEFT JOIN asset_file live_thumb
    ON live_thumb."assetId" = v.id AND live_thumb.type = 'thumbnail'
  LEFT JOIN asset_file live_preview
    ON live_preview."assetId" = v.id AND live_preview.type = 'preview'
  LEFT JOIN asset_file live_encoded
    ON live_encoded."assetId" = v.id AND live_encoded.type = 'encoded_video'
  WHERE a."deletedAt" IS NULL
    AND a.status = 'active'
    AND a.visibility = 'timeline'
    AND a."isOffline" = false
  ORDER BY a."localDateTime" DESC, a.id DESC
) TO STDOUT WITH (FORMAT csv, HEADER true, ENCODING 'UTF8');

COMMIT;
