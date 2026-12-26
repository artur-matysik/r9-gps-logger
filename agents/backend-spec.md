# Backend API & Storage Specification

The backend service is a Node.js/Express API that acts as the persistent telemetry store and preprocessing engine for the R9 GPS Logger system.

## Storage Architecture
* **Directory:** Root `data/` volume (mounted into Docker at `/data` or referenced via `backend/data/`).
* **Session Metadata:** Stored in `data/sessions.json` (each session links to riders and bikes by both persistent ID `rider_id`/`bike_id` and display name `rider_name`/`bike_name`).
* **Telemetry Artifacts:** Stored in `data/sessions/` subdivided into 3 tiers:
  * `data/sessions/raw/`: Exact original uploaded telemetry files (`.txt`, `.csv`, `.vbo`, `.log`).
  * `data/sessions/vbo/`: Standardized Racelogic VBOX 2.0 files (`.vbo`) generated from raw logs for motorsport software compatibility (Racelogic Circuit Tools).
  * `data/sessions/parsed/`: Pre-parsed lean JSON point arrays (`.json`) served with HTTP gzip compression for instantaneous web-app rendering.
* **User Config:** Stored in `data/config.json` (riders and bikes with unique `id`, `name`, and `isDefault`).
* **Track Layouts:** Stored in `data/tracks.json` (start/finish coordinate lines, sectors, turns, and bike-separated reference lines linked via `bikeId` and `bikeName`).

## Telemetry Ingestion Pipeline
When a log file is uploaded (via multipart `/api/sessions/upload` or streamed `/api/sessions/upload-raw`):
1. Raw file is saved to `data/sessions/raw/<id>.<ext>`.
2. Telemetry parser extracts `TrackPoint[]` (latitude, longitude, speed, timestamp, heading, satellites, altitude).
3. Standardized VBO file is generated and saved to `data/sessions/vbo/<id>.vbo`.
4. Pre-parsed JSON is saved to `data/sessions/parsed/<id>.json`.
5. Start time, end time, and total distance are computed.
6. Session metadata is indexed into `data/sessions.json`.

## API Endpoints Contract
* `POST /api/sessions/upload`: Multipart upload for frontend drag-and-drop.
  * Fields: `file`, `rider_id`, `rider_name`, `bike_id`, `bike_name`, `track_name`, `force`.
  * Resolves matching rider/bike IDs and display names from `config.json`, parses points, calculates total distance, and rejects duplicates within 10s window (unless `force=true`).
  * Automatically generates standardized VBO and pre-parsed JSON.
* `POST /api/sessions/upload-raw?filename=<name>`: Raw binary upload for ESP32 and Android Relay.
  * Streams incoming request directly to `data/sessions/raw/` via `fs.createWriteStream`.
  * Automatically assigns the default rider (`rider_id`, `rider_name`) and default bike (`bike_id`, `bike_name`) from `config.json`.
  * Generates standardized VBO and pre-parsed JSON upon write completion.
  * Returns `200 OK` with JSON metadata on success.
* `GET /api/sessions`: Returns list of all session metadata objects (reconciling any missing `rider_id`/`bike_id` and latest display names against `config.json`), with optional query filters (`?rider_id=...`, `?rider_name=...`, `?bike_id=...`, `?bike_name=...`, `?track_name=...`, `?date=...`).
* `GET /api/sessions/:id`: Get metadata for a specific session.
* `GET /api/sessions/:id/data`: Returns pre-parsed JSON point array (compressed with Express gzip middleware) for instant client rendering.
* `GET /api/sessions/:id/export?format=vbo|raw`: Download standardized `.vbo` file (default) or original raw log file.
* `PUT /api/sessions/:id`: Update session metadata (track name, `rider_id`/`rider_name`, `bike_id`/`bike_name`, notes). Invalidates cached `.vbo` when rider, bike, or track metadata changes so subsequent exports reflect updated headers.
* `DELETE /api/sessions/:id`: Removes session from `sessions.json` and deletes raw, vbo, and parsed files on disk.
* `GET /api/config` & `PUT /api/config`: Get and update user equipment profile (`riders`, `bikes`). `PUT /api/config` reconciles `rider_id` and `bike_id` across all historical sessions in `sessions.json` and reference lines in `tracks.json`, propagating any rider or bike name edits and invalidating affected `.vbo` caches.
* `GET /api/tracks` & `PUT /api/tracks`: Get and update pre-defined track definitions (reconciling reference line `bikeId` and `bikeName` with `config.json`). Express JSON body limit is configured to `50mb` so track payloads containing high-rate reference lines never trigger `413 Payload Too Large`.

## Agent Guidelines
* Maintain CORS headers for local Vite dev server proxying (`localhost:5173` $\rightarrow$ `localhost:3000`).
* Maintain HTTP `compression` middleware to keep telemetry transfers below 100 KB over weak mobile track internet.
* If adding new backend routes or data contracts, update both this document and `backend/README.md`.
