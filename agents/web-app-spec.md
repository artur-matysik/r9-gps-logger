# Web Application: Architecture & Math Specification

The web application is a mobile-friendly React PWA designed for visualizing, analyzing, and calculating lap times and cornering telemetry from GPS telemetry logs.

## Core Modules & Engine Logic

### 1. Telemetry Ingestion & Caching (`src/utils/api.ts` & `src/utils/sessionCache.ts`)
* **Pre-Parsed JSON Delivery:** Consumes lean JSON point arrays from `/api/sessions/:id/data` over HTTP Gzip compression, bypassing heavy client-side text parsing for high-speed loading on cellular networks.
* **Client-Side IndexedDB Cache:** Downloaded session points are stored locally in the browser's IndexedDB (`r9_telemetry_cache`). Subsequent views of a session load in 0ms with zero network requests.
* **Standardized VBO & Raw Export:** Allows downloading standardized `.vbo` files for Racelogic Circuit Tools or original raw logs.
* **Fallback Client Parser (`src/utils/telemetryParser.ts`):** Handles client-side drag-and-drop parsing for offline or legacy responses (`.txt`, `.csv`, `.vbo`).

### 2. Full Track Definition Architecture (`src/utils/trackManager.ts`)
Tracks are defined with a comprehensive multi-feature model:
* **Start/Finish Gate (`GateLine`):** Center coordinate (`[lng, lat]`), bearing ($0^\circ - 359^\circ$), and gate width in meters (default 20m, range 5m–30m).
* **Timing Sectors (`TrackSector[]`):** Split gates marked by referencing defined turn boundaries (`turnId` with `boundary: 'entry' | 'exit'`). This eliminates redundant manual bearing/width adjustments and ensures sector splits stay synchronized with corner locations.
* **Turns / Corners (`TrackTurn[]`):**
  - `turnNumber`: Sequential corner number (1, 2, ...).
  - `name`: Corner name or label (e.g. "Turn 1 - Hairpin").
  - `direction`: `'left' | 'right'`.
  - `entryGate`: Gate line defining corner entry / braking zone (default width 20m, range 5m–30m).
  - `exitGate`: Gate line defining corner exit / acceleration zone (default width 20m, range 5m–30m).
  - `apex`: Geodetic coordinate (`[lng, lat]`) placed on the inner curb apex, with curb position (`inside_left` | `inside_right`).
* **Reference Line (`ReferenceLine`):** Optional ordered sequence of reference points (`lat`, `lng`, `speedKmH`) for delta comparisons and guidance. Can be uploaded via JSON, set directly from the session's fastest lap, or cleared.
* **UI Layout Visibility Toggle:** A top header checkbox ("Show Layout", default unchecked/off) toggles the turn and sector map overlays, keeping the main telemetry view uncluttered during session review.
* **Persistence & Synchronization:** Stored in browser `localStorage` and synchronized automatically with the backend via `/api/tracks` endpoints (`GET` and `PUT`).

### 3. Lap & Sector Timing Engine (`src/utils/lapTimer.ts`)
* Uses `turf.lineString` and `turf.lineIntersect` to detect when a vehicle's trajectory segment intersects gate lines.
* **Sub-Millisecond Interpolation:** Calculates exact intersection along trajectory segments and linearly interpolates crossing timestamp and speed:
  $$\alpha = \frac{\|P_{\text{intersect}} - P_{k-1}\|}{\|P_k - P_{k-1}\|}$$
  $$t_{\text{cross}} = t_{k-1} + \alpha \cdot (t_k - t_{k-1})$$
* **Multi-Sector Splits:** Computes split durations between consecutive split gates and final split to S/F line.
* **Theoretical Best Lap:** Computes theoretical optimal lap $\sum \min(S_i)$ across all laps in a session.
* Minimum lap duration threshold (10 seconds) prevents false gate re-triggers.

### 4. Cornering Telemetry & Guidance Engine (`src/utils/turnAnalyzer.ts`)
Extracts cornering performance metrics for any lap:
* **Entry Speed:** Interpolated speed at `turn.entryGate` crossing.
* **Lowest Speed ($v_{\text{min}}$):** Minimum speed recorded between entry and exit gate crossings.
* **Exit Speed:** Interpolated speed at `turn.exitGate` crossing.
* **Actual Apex Location & Curb Distance:** Identifies GPS coordinate of $v_{\text{min}}$ and calculates distance to the defined curb apex using `turf.distance`.
* **Apex Timing Classification:**
  - `early`: Rider achieved minimum speed $>3.5\text{m}$ before the defined apex.
  - `mid`: Geometric / ideal apex ($\pm 3.5\text{m}$ of defined apex).
  - `late`: Rider achieved minimum speed $>3.5\text{m}$ after the defined apex.
* **Reference Line Guidance:** When a reference line is present, computes speed deltas ($\Delta v_{\text{entry}}, \Delta v_{\text{min}}, \Delta v_{\text{exit}}$) and generates automated coaching feedback (e.g. "Entry speed 8.5 km/h below reference", "Wide on apex by 2.1m"). When no reference line exists, cleanly displays existing statistics without empty placeholders.

### 5. Telemetry Visualizer & Map Sync (`TrackMap.tsx` & `TelemetryChart.tsx`)
* **Layered Map Overlays:** Renders Start/Finish gate (green), Sector split gates (amber), Turn Entry (cyan) and Exit (orange) gates, Apex target pins (purple), and dashed Reference Lines.
* **Interactive Track Editor:** Direct on-map manipulation of gate positions and apex pins with real-time recalculation of laps and corner metrics.
* **ECharts Synchronization:** Synchronizes speed curves with map position marker and zoom selection.
