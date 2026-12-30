# Mneme

<!-- stance:anthropic:start -->
[![Stance: No Anthropic](https://img.shields.io/badge/stance-no--anthropic-d93025?style=flat)](https://github.com/tyoubin/stance)

This project remains under its standard open-source license — but I explicitly boycott Anthropic. [Read my full stance and primary sources →](https://github.com/tyoubin/stance)
<!-- stance:anthropic:end -->

Mneme is a lightweight, always-accessible photo gallery for people who maintain a self-hosted Immich library locally and keep a backup copy in the cloud. It avoids the high CPU and RAM costs of running Immich on a cloud server: build the static archive on the host that owns the backup, then serve the read-only result as a small web application.

Mneme exports the Immich main timeline as a read-only static photo archive. Media files are not copied: each release uses absolute symbolic links to reuse original images, thumbnails, previews, and transcoded videos from the Immich volume.

Mneme is designed to be built and served only on the deployment host. It has no login or authentication and should be placed behind access control.

## Build

Requirements: Bash, Python 3.10 or newer, Docker, and a cleanly stopped Immich Docker volume. The export SQL currently targets Immich v4.x / PostgreSQL 19.

The volume root must contain `library/` and `postgres/`:

```text
<immich-volume>/
├── library/
└── postgres/
```

Stop Immich, then pass the volume root to the rebuild script:

```bash
./scripts/rebuild_index.sh /path/to/immich-volume
```

The script accepts exactly one argument. Releases are always generated under `artifacts/` in the project root. After successful verification, `artifacts/current` is updated atomically. By default, the current release and one previous release are retained. PostgreSQL starts only in a private temporary copy; the Immich data is not modified.

## Serve

Set the Caddy or Nginx document root to `artifacts/current` under the project path. Enable symbolic-link following, disable directory listings, allow only `GET`/`HEAD`, and support `Range` requests. Start from [deploy/Caddyfile.example](./deploy/Caddyfile.example) or [deploy/nginx.conf.example](./deploy/nginx.conf.example). The examples assume the project is installed at `/opt/mneme`.

## Scope

Mneme shows only the Immich main timeline; it provides no upload or editing features. It does not regenerate media or transcode videos. Assets with missing originals are skipped, and missing thumbnails or previews are recorded as warnings. Resource optimization is left for future evaluation.
