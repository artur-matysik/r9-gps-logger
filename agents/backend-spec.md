# Backend API & Storage Specification

The backend service is a Node.js/Express API that acts as the persistent telemetry store and preprocessing engine for the R9 GPS Logger system.

## Storage Architecture
* **Directory:** Root `data/` volume (mounted into Docker at `/data` or referenced via `backend/data/`).
* **Session Metadata:** Stored in `data/sessions.json`.
* **Telemetry Artifacts:** Stored in `data/sessions/` subdivided into 3 tiers:
  * `data/sessions/raw/`: Exact original uploaded telemetry files (`.txt`, `.csv`, `.vbo`, `.log`).
  * `data/sessions/vbo/`: Standardized Racelogic VBOX 2.0 files (`.vbo`) generated from raw logs for motorsport software compatibility (Racelogic Circuit Tools).
  * `data/sessions/parsed/`: Pre-parsed lean JSON point arrays (`.json`) served with HTTP gzip compression for instantaneous web-app rendering.
* **User Config:** Stored in `data/config.json` (riders, bikes).
* **Track Layouts:** Stored in `data/tracks.json` (start/finish coordinate lines).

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
  * Fields: `file`, `rider_name`, `bike_name`, `track_name`, `force`.
  * Parses points, calculates total distance, rejects duplicates within 10s window (unless `force=true`).
  * Automatically generates standardized VBO and pre-parsed JSON.
* `POST /api/sessions/upload-raw?filename=<name>`: Raw binary upload for ESP32 and Android Relay.
  * Streams incoming request directly to `data/sessions/raw/` via `fs.createWriteStream`.
  * Generates standardized VBO and pre-parsed JSON upon write completion.
  * Returns `200 OK` with JSON metadata on success.
* `GET /api/sessions`: Returns list of all session metadata objects, with optional query filters (`?rider_name=...`, `?track_name=...`, `?date=...`).
* `GET /api/sessions/:id`: Get metadata for a specific session.
* `GET /api/sessions/:id/data`: Returns pre-parsed JSON point array (compressed with Express gzip middleware) for instant client rendering.
* `GET /api/sessions/:id/export?format=vbo|raw`: Download standardized `.vbo` file (default) or original raw log file.
* `PUT /api/sessions/:id`: Update session metadata (track name, rider, notes).
* `DELETE /api/sessions/:id`: Removes session from `sessions.json` and deletes raw, vbo, and parsed files on disk.
* `GET /api/config` & `PUT /api/config`: Get and update user equipment profile.
* `GET /api/tracks` & `PUT /api/tracks`: Get and update pre-defined track definitions.

## Agent Guidelines
* Maintain CORS headers for local Vite dev server proxying (`localhost:5173` $\rightarrow$ `localhost:3000`).
* Maintain HTTP `compression` middleware to keep telemetry transfers below 100 KB over weak mobile track internet.
* If adding new backend routes or data contracts, update both this document and `backend/README.md`.
