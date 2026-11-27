# R9 GPS Logger — Backend API

Node.js & Express REST API for persistent storage, telemetry standardization, and management of GPS track logs and session metadata.

---

## Features

* **Multi-Tier Telemetry Storage:**
  * `data/sessions/raw/`: Original uploaded logs (`.txt`, `.csv`, `.vbo`, `.log`).
  * `data/sessions/vbo/`: Standardized Racelogic VBOX 2.0 format (`.vbo`) compatible with Circuit Tools and external motorsport analytics.
  * `data/sessions/parsed/`: Lean, pre-parsed JSON point arrays delivered over HTTP Gzip for sub-second web-app loading over cellular track networks.
* **Direct Binary Uploads:** High-efficiency raw binary endpoint (`/api/sessions/upload-raw`) tailored for ESP32 and Android Relay streaming.
* **Automatic VBO & Cache Generation:** Uploaded logs are processed once on the backend, generating both industry-standard VBO files and lean JSON representations.
* **Duplicate Detection:** Automatic 10-second timestamp comparison to avoid importing duplicate track sessions.
* **ID-Linked Equipment & Track Profiles:** Persists rider and bike profiles with unique IDs (`rider_id`, `bike_id`, `bikeId`), automatically linking historical sessions and track reference lines and propagating rider/bike name edits across all logs and VBO exports.
* **Export Endpoint:** Direct downloads of standardized `.vbo` files or original raw logs.

---

## Local Development

### Prerequisites
* **Node.js v20+ and npm:**
  * Verify: `node -v` (must report `v20.x.x` or higher) and `npm -v`.
  * Install (Windows): Run `winget install OpenJS.NodeJS.LTS` in PowerShell or download the installer from [nodejs.org](https://nodejs.org/). Restart your terminal after installation so `node` and `npm` are added to your PATH.

### Setup & Run
```bash
cd backend

# Install dependencies
npm install

# Start development server with hot-reload
npm run dev
```
The server will start on `http://localhost:3000`.

---

## Docker Deployment (Production)

In production or on a homelab server, the backend runs alongside the frontend via Docker Compose:

```bash
# In the web-app directory
docker compose up -d --build
```

The container maps persistent telemetry files to the host volume at `data/`.

---

## API Endpoints Reference

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `POST` | `/api/sessions/upload` | Multipart form-data upload for web-app drag-and-drop |
| `POST` | `/api/sessions/upload-raw` | Raw streaming upload for ESP32 / Android Relay |
| `GET` | `/api/sessions` | List all historical sessions |
| `GET` | `/api/sessions/:id` | Get metadata for a specific session |
| `GET` | `/api/sessions/:id/data`| Get lean pre-parsed JSON points (compressed with Gzip) |
| `GET` | `/api/sessions/:id/export?format=vbo\|raw` | Export standardized `.vbo` or original raw file |
| `PUT` | `/api/sessions/:id` | Update session metadata (notes, rider, bike) |
| `DELETE` | `/api/sessions/:id` | Delete session and associated telemetry files (raw, vbo, parsed) |
| `GET/PUT`| `/api/config` | Manage rider and bike configuration |
| `GET/PUT`| `/api/tracks` | Manage pre-defined track start/finish lines |
