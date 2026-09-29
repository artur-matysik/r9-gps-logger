# Backend API & Storage Specification

The backend service is a Node.js/Express API that acts as the persistent telemetry store for the R9 GPS Logger system.

## Storage Architecture
* **Directory:** Root `data/` volume (mounted into Docker at `/data` or referenced via `backend/data/`).
* **Session Metadata:** Stored in `data/sessions.json`.
* **Track Point Files:** Raw telemetry files (`.txt`, `.csv`, `.vbo`) stored in `data/sessions/<id>`.
* **User Config:** Stored in `data/config.json` (riders, bikes).
* **Track Layouts:** Stored in `data/tracks.json` (start/finish coordinate lines).

## API Endpoints Contract
* `POST /api/sessions/upload`: Multipart upload for frontend drag-and-drop.
  * Fields: `file`, `rider_name`, `bike_name`, `track_name`, `force`.
  * Parses points, calculates total distance, rejects duplicates within 10s window (unless `force=true`).
* `POST /api/sessions/upload-raw?filename=<name>`: Raw binary upload for ESP32 and Android Relay.
  * Streams incoming request directly to disk via `fs.createWriteStream`.
  * Returns `200 OK` with JSON metadata on success.
* `GET /api/sessions`: Returns list of all session metadata objects.
* `GET /api/sessions/:id`: Get metadata for a specific session.
* `GET /api/sessions/:id/data`: Returns raw file text for client-side parsing.
* `PUT /api/sessions/:id`: Update session metadata (track name, rider, notes).
* `DELETE /api/sessions/:id`: Removes session from `sessions.json` and deletes file on disk.
* `GET /api/config` & `PUT /api/config`: Get and update user equipment profile.
* `GET /api/tracks` & `PUT /api/tracks`: Get and update pre-defined track definitions.

## Agent Guidelines
* Maintain CORS headers for local Vite dev server proxying (`localhost:5173` $\rightarrow$ `localhost:3000`).
* If adding new backend routes or data contracts, update both this document and `backend/README.md`.
