#!/usr/bin/env bash
# Rebuild the read-only Mneme release from an Immich Docker volume root.
#
# Safety properties:
#   - The source backup directory is never mounted into a container and never
#     written to.
#   - PostgreSQL data is copied to a private project-local temporary directory.
#   - The temporary PostgreSQL container has no network (--network none) and is
#     removed before the release is built.
#   - Queries run as a SELECT-only role inside a READ ONLY transaction.
#   - A failed build leaves the current published release untouched.
set -Eeuo pipefail

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if [ "$#" -ne 1 ]; then
  printf 'Usage: %s IMMICH_DOCKER_VOLUME_PATH\n' "$0" >&2
  exit 64
fi

IMMICH_VOLUME="$1"
if [ ! -d "$IMMICH_VOLUME" ]; then
  printf '[rebuild] Immich volume directory not found: %s\n' "$IMMICH_VOLUME" >&2
  exit 1
fi
IMMICH_VOLUME="$(cd "$IMMICH_VOLUME" && pwd -P)"
LIBRARY_SRC="$IMMICH_VOLUME/library"
POSTGRES_SRC="$IMMICH_VOLUME/postgres"
RELEASE_ROOT="$PROJECT_DIR/artifacts"
PG_IMAGE="ghcr.io/immich-app/postgres:19-vectorchord1.5.0"
CONTAINER_NAME="mneme-db-extract"
KEEP_RELEASES=2
PG_UID=999
PG_GID=999

WORK_DIR=""
CONTAINER_STARTED=0
CSV_PATH=""
STAGING_RELEASE=""
TMP_CURRENT=""

log() {
  printf '[rebuild] %s\n' "$*" >&2
}

cleanup() {
  local code=$?
  if [ "$CONTAINER_STARTED" = "1" ]; then
    if [ "$code" -ne 0 ]; then
      log "temporary database logs (tail):"
      docker logs "$CONTAINER_NAME" 2>&1 | tail -20 >&2 || true
    fi
    docker rm -f "$CONTAINER_NAME" >/dev/null 2>&1 || true
    CONTAINER_STARTED=0
  fi
  if [ -n "$WORK_DIR" ] && [ -d "$WORK_DIR" ]; then
    rm -rf "$WORK_DIR"
  fi
  if [ -n "$STAGING_RELEASE" ] && [ -d "$STAGING_RELEASE" ]; then
    rm -rf "$STAGING_RELEASE"
  fi
  if [ -n "$STAGING_RELEASE" ] && [ -d "$STAGING_RELEASE.building" ]; then
    rm -rf "$STAGING_RELEASE.building"
  fi
  if [ -n "$TMP_CURRENT" ] && [ -L "$TMP_CURRENT" ]; then
    rm -f "$TMP_CURRENT"
  fi
}
trap cleanup EXIT INT TERM

require_command() {
  command -v "$1" >/dev/null 2>&1 || {
    log "missing required command: $1"
    exit 1
  }
}

require_command docker
require_command python3
require_command cp

if [ ! -d "$LIBRARY_SRC" ]; then
  log "library directory not found: $LIBRARY_SRC"
  exit 1
fi
if [ -e "$RELEASE_ROOT/current" ] && [ ! -L "$RELEASE_ROOT/current" ]; then
  log "refusing to replace non-symlink $RELEASE_ROOT/current"
  exit 1
fi
if [ ! -f "$PROJECT_DIR/exporter/query_assets.sql" ] || [ ! -f "$PROJECT_DIR/exporter/export_index.py" ]; then
  log "exporter files not found under $PROJECT_DIR/exporter"
  exit 1
fi

# Locate the PostgreSQL 19 data directory in either the PostgreSQL 18+ layout
# (postgres/19/PG_VERSION) or the legacy layout (postgres/PG_VERSION).
PGDATA_SRC=""
if [ -f "$POSTGRES_SRC/19/PG_VERSION" ]; then
  PGDATA_SRC="$POSTGRES_SRC/19"
elif [ -f "$POSTGRES_SRC/PG_VERSION" ]; then
  PGDATA_SRC="$POSTGRES_SRC"
fi
if [ -z "$PGDATA_SRC" ]; then
  log "PG_VERSION not found under $POSTGRES_SRC"
  exit 1
fi
PG_MAJOR="$(tr -d '[:space:]' < "$PGDATA_SRC/PG_VERSION")"
if [ "$PG_MAJOR" != "19" ]; then
  log "unsupported PostgreSQL major version '$PG_MAJOR' in $PGDATA_SRC (this script currently supports PostgreSQL 19 backups)"
  exit 1
fi
if [ -f "$PGDATA_SRC/postmaster.pid" ]; then
  log "source data directory has postmaster.pid (not a cleanly stopped backup): $PGDATA_SRC"
  exit 1
fi

if ! docker image inspect "$PG_IMAGE" >/dev/null 2>&1; then
  log "pulling PostgreSQL image $PG_IMAGE"
  docker pull "$PG_IMAGE" >/dev/null
fi

if docker container inspect "$CONTAINER_NAME" >/dev/null 2>&1; then
  existing_label="$(docker inspect -f '{{index .Config.Labels "mneme.temp"}}' "$CONTAINER_NAME" 2>/dev/null || true)"
  if [ "$existing_label" = "1" ]; then
    docker rm -f "$CONTAINER_NAME" >/dev/null
  else
    log "container name '$CONTAINER_NAME' is already used by a non-temporary container"
    exit 1
  fi
fi

WORK_DIR="$(mktemp -d "$PROJECT_DIR/.mneme-work.XXXXXX")"
chmod 700 "$WORK_DIR"
mkdir -p "$WORK_DIR/pgdata"
log "copying PostgreSQL data directory to $WORK_DIR/pgdata/19"
cp -a "$PGDATA_SRC" "$WORK_DIR/pgdata/19"
log "setting ownership on the temporary database copy in Docker"
docker run --rm --network none --user 0:0 \
  --entrypoint chown \
  -v "$WORK_DIR/pgdata:/mneme-pgdata" \
  "$PG_IMAGE" -R "$PG_UID:$PG_GID" /mneme-pgdata

log "checking cluster shutdown state in the copied data directory"
cluster_state="$(docker run --rm --network none \
  --entrypoint pg_controldata \
  -v "$WORK_DIR/pgdata:/var/lib/postgresql/data" \
  "$PG_IMAGE" /var/lib/postgresql/data/19 2>/dev/null \
  | awk -F': *' '/Database cluster state/ {print $2; exit}')" || true
if [ "$cluster_state" != "shut down" ]; then
  log "copied cluster is not in clean 'shut down' state (got '${cluster_state:-unknown}'); refusing to use"
  exit 1
fi

log "starting isolated PostgreSQL 19 (no network, no published ports)"
docker run -d \
  --name "$CONTAINER_NAME" \
  --label mneme.temp=1 \
  --network none \
  --memory 768m --memory-swap 1g --cpus 1 \
  -e DB_STORAGE_TYPE=HDD \
  -e IGNORE_DATABASE_FSTYPE=true \
  -e POSTGRES_PASSWORD=temporary_unused \
  -v "$WORK_DIR/pgdata:/var/lib/postgresql/data" \
  "$PG_IMAGE" >/dev/null
CONTAINER_STARTED=1

ready=0
for _ in $(seq 1 60); do
  if docker exec "$CONTAINER_NAME" pg_isready -h /var/run/postgresql -U postgres -d immich >/dev/null 2>&1; then
    ready=1
    break
  fi
  if ! docker inspect -f '{{.State.Running}}' "$CONTAINER_NAME" 2>/dev/null | grep -q true; then
    break
  fi
  sleep 1
done
if [ "$ready" != "1" ]; then
  log "temporary PostgreSQL did not become ready"
  exit 1
fi

IMMICH_VERSION="$(docker exec "$CONTAINER_NAME" psql -U postgres -d immich -X -At -v ON_ERROR_STOP=1 \
  -c "SELECT value->>'releaseVersion' FROM system_metadata WHERE key = 'version-check-state'" 2>/dev/null | head -n 1 || true)"
DB_VERSION="$(docker exec "$CONTAINER_NAME" psql -U postgres -d immich -X -At -v ON_ERROR_STOP=1 \
  -c "SHOW server_version" 2>/dev/null | head -n 1 | awk '{print $1}' || true)"

log "creating SELECT-only archive_reader role in the temporary copy"
docker exec -i "$CONTAINER_NAME" psql -U postgres -d immich -X -q -v ON_ERROR_STOP=1 >/dev/null <<'SQL'
CREATE ROLE archive_reader LOGIN;
GRANT CONNECT ON DATABASE immich TO archive_reader;
GRANT USAGE ON SCHEMA public TO archive_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO archive_reader;
SQL

CSV_PATH="$WORK_DIR/assets.csv"
log "extracting timeline metadata with a read-only transaction"
docker exec -i -e PGOPTIONS='-c default_transaction_read_only=on' "$CONTAINER_NAME" \
  psql -U archive_reader -d immich -X -q -v ON_ERROR_STOP=1 -f - \
  < "$PROJECT_DIR/exporter/query_assets.sql" > "$CSV_PATH"

if [ ! -s "$CSV_PATH" ]; then
  log "export query produced an empty CSV"
  exit 1
fi
log "extracted $(wc -c < "$CSV_PATH") bytes of metadata; stopping temporary database"
docker rm -f "$CONTAINER_NAME" >/dev/null
CONTAINER_STARTED=0
rm -rf "$WORK_DIR/pgdata"

mkdir -p "$RELEASE_ROOT/releases"
STAGING_RELEASE="$RELEASE_ROOT/.building-$$"
log "building and verifying staging release in $RELEASE_ROOT"
python3 "$PROJECT_DIR/exporter/export_index.py" \
  --csv "$CSV_PATH" \
  --library "$LIBRARY_SRC" \
  --app-dir "$PROJECT_DIR/app" \
  --output "$STAGING_RELEASE" \
  --immich-version "${IMMICH_VERSION:-unknown}" \
  --database-version "${DB_VERSION:-unknown}"

release_name="$(date -u +%Y%m%dT%H%M%SZ)"
release_dir="$RELEASE_ROOT/releases/$release_name"
suffix=2
while [ -e "$release_dir" ] || [ -L "$release_dir" ]; do
  release_dir="$RELEASE_ROOT/releases/$release_name-$suffix"
  suffix=$((suffix + 1))
done
mv "$STAGING_RELEASE" "$release_dir"
STAGING_RELEASE=""

TMP_CURRENT="$RELEASE_ROOT/.current-$$"
ln -s "releases/$(basename "$release_dir")" "$TMP_CURRENT"
python3 - "$TMP_CURRENT" "$RELEASE_ROOT/current" <<'PY'
import os
import sys

os.replace(sys.argv[1], sys.argv[2])
PY
TMP_CURRENT=""

python3 - "$RELEASE_ROOT/releases" "$(basename "$release_dir")" "$KEEP_RELEASES" <<'PY'
import shutil
import sys
from pathlib import Path

releases = Path(sys.argv[1])
current = sys.argv[2]
keep = max(1, int(sys.argv[3]))
previous = sorted(
    (
        path
        for path in releases.iterdir()
        if path.is_dir() and not path.is_symlink() and not path.name.startswith(".")
    ),
    key=lambda path: path.name,
    reverse=True,
)
removable = [path for path in previous if path.name != current]
for path in removable[max(0, keep - 1) :]:
    shutil.rmtree(path)
PY

log "published $release_dir; current -> $(readlink "$RELEASE_ROOT/current")"
