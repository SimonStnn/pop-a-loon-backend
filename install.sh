#!/bin/sh
# Installs the backend and its updater with plain Docker, without Docker Compose.
# Keep the settings in sync with docker-compose.yaml.
#
# Usage: sh install.sh [path to .env]   (default: ./.env)
# Run it again to apply changes to the containers or the .env file.
set -eu

APP_IMAGE='ghcr.io/simonstnn/pop-a-loon-backend:latest'
UPDATER_IMAGE='nickfedor/watchtower:1.25.0'
APP_NAME='pop-a-loon-backend'
UPDATER_NAME='pop-a-loon-updater'

env_file="${1:-.env}"

if ! command -v docker >/dev/null 2>&1; then
  echo 'Error: docker is not installed.' >&2
  exit 1
fi

if [ ! -f "$env_file" ]; then
  echo "Error: '$env_file' not found. Create it from .env.template first." >&2
  exit 1
fi

# Docker needs an absolute path for bind mounts
env_file="$(cd "$(dirname "$env_file")" && pwd)/$(basename "$env_file")"

# Pull first, so running containers are only removed when the images are available
docker pull "$APP_IMAGE"
docker pull "$UPDATER_IMAGE"

for name in "$UPDATER_NAME" "$APP_NAME"; do
  if docker container inspect "$name" >/dev/null 2>&1; then
    docker rm -f "$name" >/dev/null
  fi
done

docker run -d \
  --name "$APP_NAME" \
  --restart unless-stopped \
  -p 127.0.0.1:3000:3000 \
  --mount "type=bind,source=$env_file,target=/app/.env,readonly" \
  --label com.centurylinklabs.watchtower.enable=true \
  "$APP_IMAGE"

# Only updates containers with the label above, and checks every 300 seconds
docker run -d \
  --name "$UPDATER_NAME" \
  --restart unless-stopped \
  -e WATCHTOWER_LABEL_ENABLE=true \
  -e WATCHTOWER_CLEANUP=true \
  -e WATCHTOWER_POLL_INTERVAL=300 \
  -v /var/run/docker.sock:/var/run/docker.sock \
  "$UPDATER_IMAGE"

echo "Containers started. View the logs with: docker logs -f $APP_NAME"
