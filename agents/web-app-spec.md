# Web Application: Architecture & Math Specification

The web application is a mobile-friendly React PWA designed for visualizing, analyzing, and calculating lap times from GPS telemetry logs.

## Core Modules & Engine Logic

### 1. Telemetry Ingestion & Caching (`src/utils/api.ts` & `src/utils/sessionCache.ts`)
* **Pre-Parsed JSON Delivery:** Consumes lean JSON point arrays from `/api/sessions/:id/data` over HTTP Gzip compression, bypassing heavy client-side text parsing for high-speed loading on cellular networks.
* **Client-Side IndexedDB Cache:** Downloaded session points are stored locally in the browser's IndexedDB (`r9_telemetry_cache`). Subsequent views of a session load in 0ms with zero network requests.
* **Standardized VBO & Raw Export:** Allows downloading standardized `.vbo` files for Racelogic Circuit Tools or original raw logs.
* **Fallback Client Parser (`src/utils/telemetryParser.ts`):** Handles client-side drag-and-drop parsing for offline or legacy responses (`.txt`, `.csv`, `.vbo`).

### 2. Lap Detection Engine (`src/utils/lapTimer.ts`)
* Uses `turf.lineString` and `turf.lineIntersect` to detect when a vehicle's trajectory segment intersects the start/finish gate line.
* Calculates exact sub-second interpolation: determines the intersection point along the segment and linearly interpolates timestamp and speed between the bounding GPS points.
* Implements a minimum lap duration threshold (e.g. 15-20 seconds) to prevent false gate re-triggers.

### 3. Telemetry Visualizer & Chart Sync
* Utilizes Apache ECharts for rendering high-density speed vs distance/time curves.
* Two-way synchronization: hovering over the speed chart dynamically projects a tracking pin on the Google Map polyline, and clicking on the map scrubs the chart cursor.
* Individual lap isolation: allows toggling display between full session trajectory and selected lap path.
