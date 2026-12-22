# pop-a-loon-backend

## Deployment

Every release publishes a Docker image to `ghcr.io/simonstnn/pop-a-loon-backend`, tagged with the version and `latest`.

1. Place `docker-compose.yaml` and a `.env` file (see `.env.template`) in the same directory.
2. Run `docker compose up -d`.

Without Docker Compose, run the [install script](install.sh) instead: `sh install.sh [path to .env]`. It starts the same two containers, named `pop-a-loon-backend` and `pop-a-loon-updater`.

The `updater` container checks for a new `latest` image every 5 minutes and recreates the `app` container when there is one. To stay on a specific version, replace `latest` with a version tag such as `1.4.1`.

Migrations in `tasks/migrations` are not run automatically. If a release needs one, stop the updater (`docker compose stop updater`, or `docker stop pop-a-loon-updater` when installed with the script) before releasing.

The scripts in `tasks/` are not part of the image. Run them from a checkout of this repository with `npx ts-node tasks/<script>.ts`, with a `.env` file next to `package.json`.
