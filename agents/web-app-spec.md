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
* **Start/Finish Gate (`GateLine`):** Center coordinate (`[lng, lat]`), bearing ($0^\circ - 359^\circ$), and gate width in meters (default 20m, range 5m–40m), plus manual Map Offset Calibration in 0.5m increments with live meter readout and Reset.
* **Timing Sectors (`TrackSector[]`):** Split gates marked by referencing defined turn boundaries (`turnId` with `boundary: 'entry' | 'exit'`). This eliminates redundant manual bearing/width adjustments and ensures sector splits stay synchronized with corner locations.
* **Turns / Corners (`TrackTurn[]`):**
  - `turnNumber`: Sequential corner number (1, 2, ...).
  - `name`: Corner name or label (e.g. "Turn 1 - Hairpin").
  - `direction`: `'left' | 'right'`.
  - `enabled`: Optional boolean (default `true`). When toggled off, the turn is excluded from analysis calculations and navigation traversal across `TurnDashboard`, `SessionSidebar`, and `TrackMap`, but remains editable and labeled `(off)` in the Track Editor.
  - `entryGate`: Gate line defining corner entry / braking zone (default width 20m, range 5m–40m).
  - `exitGate`: Gate line defining corner exit / acceleration zone (default width 20m, range 5m–40m).
  - `apex`: Geodetic coordinate (`[lng, lat]`) placed on the inner curb apex, with curb position (`inside_left` | `inside_right`).
* **Reference Line Architecture (`ReferenceLine` & `referenceLines`):**
  - Optional ordered sequences of reference points (`lat`, `lng`, `speedKmH`, `timeMs`) for delta comparisons and corner guidance.
  - **Bike Separation:** Tracks maintain multiple reference lines separated by motorcycle (`bikeId?: string | null`, `bikeName?: string | null`), ensuring riders on different bikes (e.g. Yamaha R9 vs KTM RC390) compare against bike-specific lines and speeds.
  - **Effective Reference Line Selection (`getEffectiveReferenceLine`) & Default Fastest Lap:** Transparently selects the active session's bike reference line (matching by `bikeId` first, then `bikeName`), falling back to general/unassigned or the primary line. When no explicit reference line is configured for a track, the app automatically extracts and uses the all-time fastest lap recorded on that track (preferring bike-matched sessions, falling back to overall fastest on track or current session fastest) as the default reference line.
  - **All-Time Fastest Lap Extraction:** The track editor suggests and can automatically extract the fastest lap across all logged historical sessions matching the track/bike, downloading the session points and detecting laps on the fly.
  - **Historical Session Recalculation:** Updating or saving a track definition automatically recalculates `best_lap_time` and `lap_count` across all historical sessions on that track in the background and persists updated metadata to the backend. Turn and sector metrics are always computed dynamically from the active track definition.
* **UI Layout Visibility Toggle:** A top header checkbox ("Show Layout", toggleable on `Laps`, `Turns`, and `Sectors` tabs) controls turn gates, apex pins, and sector split overlays, enabling clean satellite view of raw lines when unchecked.
* **Persistence & Synchronization:** Stored in browser `localStorage` and synchronized automatically with the backend via `/api/tracks` endpoints (`GET` and `PUT`).
* **Track Export (`exportTrackToFile`):** Per-track download button in Config → Manage Tracks. Produces `<slug>.track.json` with a versioned envelope `{ format: 'r9-track', version: 1, exportedAt, track: SavedTrack }`, where `track` is passed through `normalizeTrack`.
* **Track Import (`parseTrackFile`):** "Import Track" button in Config → Manage Tracks. Accepts the versioned envelope (rejects foreign `format` or `version > TRACK_EXPORT_VERSION`) or a bare `SavedTrack` object; requires a finite `[lng, lat]` start/finish center, then normalizes. On ID or case-insensitive name collision the user chooses overwrite (keeps existing ID via `editTrack`) or copy (new ID via `saveTrack`, name suffixed `(imported)`). Persists through the standard `localStorage` + `PUT /api/tracks` sync.
* **Deterministic Auto-Calibration Engine (`src/utils/trackCalibrator.ts` & Track Editor `Auto` tab):**
  - Aligns pre-defined tracks against recorded GPS logs filtered strictly to the active track (current loaded session, any selected session for this track, or multi-day sampling across all riding days—round-robin up to 10 sessions with up to 3 randomly sampled closed competition `regular` laps per session, rigidly drift-aligned onto the newest session and ordered chronologically, excluding `pre-lap` and `post-lap` trajectories, with raw-point fallback only if 0 regular laps are detected).
  - **Three-Stage Pipeline:** (1) Coarse-to-fine global 2D translation search ($\Delta\text{lat}, \Delta\text{lng}$ up to 20m) minimizing truncated squared distance from track anchors to the moving GPS trajectory cloud (fixes uniform satellite-tile offset); (2) Gate re-centering and perpendicular bearing alignment onto the median travel heading of verified passes (anchoring direction on the closest pass to reject adjacent opposite-direction straights); (3) Per-turn apex snapping onto the innermost ~25% cornering envelope using weighted smoothed curvature peak + minimum speed ($v_{\min}$), with a 25m sanity guard.
  - **Mobile Preview & Revert:** Immediately previews calibrated gates and apexes live on `TrackMap` with an Original/Calibrated toggle, one-tap Revert, summary KPIs (global shift, S/F shift/bearing, turns refined, laps detected before $\rightarrow$ after), and clickable per-turn shift details before saving via `PUT /api/tracks`.
* **Cross-Session GPS Drift Elimination (`src/utils/sessionDriftAligner.ts` & Display Option `autoAlignSessionDrift`):**
  - Enabled by default in Config → Display Options (`Auto-Align Session GPS Drift`).
  - When viewing a session alongside a reference line recorded on a different session/day, computes a single rigid global 2D translation (coarse-to-fine search up to 8 m, 0.15 m resolution, `< 15 ms` client-side) across the full circuit so day-to-day GPS ephemeris drift is eliminated while 100% preserving real corner-by-corner racing-line differences.
  - Automatically keeps whichever trajectory sits closer to the calibrated track gates fixed and rigidly shifts the other visually on `TrackMap`, displaying a `Drift aligned X.Xm` badge when active.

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
* **Turn Time (`durationMs`):** Interpolated elapsed duration from `turn.entryGate` crossing to `turn.exitGate` crossing.
* **Max Speed Before Turn (`maxApproachSpeedKmH`):** Peak speed recorded on the approach segment leading into the turn (from the previous enabled turn's `exitGate`—or lap Start/Finish for Turn 1—up to `turn.entryGate`), capturing straightaway top speeds before braking zones (e.g., Sepang T1, T4, T9, T15).
* **Entry Speed:** Interpolated speed at `turn.entryGate` crossing.
* **Lowest Speed ($v_{\text{min}}$):** Minimum speed recorded between entry and exit gate crossings.
* **Exit Speed:** Interpolated speed at `turn.exitGate` crossing.
* **Actual Apex Location & Curb Distance:** Identifies GPS coordinate of $v_{\text{min}}$ and calculates distance in meters to the defined curb apex using `turf.distance`.
* **Reference Deltas:** When a reference line is present, computes Turn Time delta ($\Delta t = t_{\text{turn}} - t_{\text{ref}}$, negative = faster/shorter) and speed deltas ($\Delta v_{\text{maxBefore}}, \Delta v_{\text{entry}}, \Delta v_{\text{min}}, \Delta v_{\text{exit}}$) using exact gate crossings (with speed/distance integration fallback for legacy reference lines without `timeMs`). Deltas are always displayed directly in the Turn Dashboard KPI summary cards and inside each cell of the Lap-by-Lap Turn Comparison table (`-0.123s`, `+9.9km/h`). Session averages and yellow alert banners are omitted.

### 5. Multi-Sector Timing & Speed Engine (`src/utils/sectorAnalyzer.ts`)
* Analyzes per-sector segment metrics for each lap:
  - Sector duration ($t_{\text{split}}$) and delta vs session/day best.
  - Sector entry speed, exit speed, minimum speed, and maximum/top speed.
  - Sector start gate and end gate geodetic bounding geometries.

### 6. Dashboards & Compact Header Layout (`TurnDashboard.tsx`, `SectorDashboard.tsx`, `App.tsx`)
* **Top Navigation Bar:** Unified navigation spanning `Laps` (full session telemetry map & speed chart), `Turns` (corner analysis dashboard), `Sectors` (timing split matrix), `Statistics`, and `Config`.
* **Compact Header Controls:** The "Upload Session" action is implemented as a compact icon button positioned directly between the app name and the track name badge, maximizing vertical view space on mobile. The "Edit Track" button is completely removed from the main telemetry views; track creation and map geometry editing are initiated strictly through Config (`ConfigPanel.tsx` -> "Manage Tracks").
* **ID-Based Rider & Bike Management (`ConfigPanel.tsx`):** Riders and bikes are stored with persistent unique IDs (`id`, `name`, `isDefault`) and linked to sessions (`rider_id`, `bike_id`) and track reference lines (`bikeId`). Users can rename any rider or bike in Config (`Manage Riders` / `Manage Bikes`), which automatically propagates the updated display name across all historical imported track logs, reference lines, filters, and statistics.
* **Unified Session Layout:** Preserves the split layout (Map + Analytics panel on the left, SessionSidebar on the right) across all telemetry views.
* **Three-Tier Focus Scoping:**
  - **Entire Day:** Aggregates all sessions and laps recorded on that date, calculating day-wide bests, multi-session corner/sector progressions, and cross-session comparison tables.
  - **Session:** Evaluates all laps within the currently selected session, identifying session bests, averages, and lap-by-lap comparison matrices.
  - **Particular Lap:** Isolates a specific lap with highlighted trajectory on map, detailed cornering/sector KPI gauges, deltas vs reference line, and coaching feedback.
* **Turn Dashboard:** Dropdown turn selector with prev/next controls, map auto-zoom tightly framing the corner boundaries with maximal available zoom, and Turn Time (entry to exit, shortest = best), Max Before (peak approach speed), Entry Speed, Lowest Speed ($v_{\text{min}}$), and Exit Speed telemetry. Session averages and coaching alert banners are removed; KPI cards and all rows in the six-column (`Lap`, `Time`, `Max`, `Entry`, `Slowest`, `Exit`) Lap-by-Lap Turn Comparison table always show color-coded deltas relative to the active reference line, with per-lap color badges and border accents matching the map, chart, and sidebar.
* **Sector Dashboard:** Dropdown sector selector with prev/next controls, map auto-zoom tightly framing the timing sector, and split times/speeds comparison matrix.
* **Pre-Lap & Post-Lap Detection Engine (`src/utils/lapTimer.ts`):**
  - Sessions are evaluated as a unified sequence without aggressive stint splitting, preventing spurious micro-stints caused by stationary pit stops, slow warm-ups, or initial GPS lock acquisition.
  - **Pre-Lap (Out-Lap):** Exactly one pre-lap per session, containing points recorded from start of session logging up to the first Start/Finish line crossing (`lapType: 'pre-lap'`, `lapNumber: 0`, `label: 'Pre-Lap'`).
  - **Regular Laps:** Closed competition laps between consecutive verified S/F line crossings (`lapType: 'regular'`, `lapNumber: 1, 2, ...`).
  - **Post-Lap (In-Lap):** Exactly one post-lap per session, containing points recorded from the final S/F line crossing to session termination (`lapType: 'post-lap'`, `lapNumber: -1`, `label: 'Post-Lap'`).
  - Pre-laps and post-laps are selectable, rendered with distinctive slate tones (`#94a3b8` / `#64748b`), and excluded from "Best Lap" statistics and theoretical best matrices.
  - **Entire Day Multi-Session Aggregation:** In Day focus mode, laps across all sessions of the day are combined sequentially with unique lap numbering (`Lap 1..M`) and session-tagged pre/post labels (e.g. `Pre-Lap (S1)`, `Post-Lap (S1)`), preventing key/number collisions.
* **Session History & Collapsible Hierarchy (`SessionSidebar.tsx`):**
  - **Track & Rider Dropdown Filters:** Integrated `<select>` dropdowns for Track and Rider with "All Tracks" and "All Riders" options. Filter queries are processed on the backend (`GET /api/sessions?rider_name=...&track_name=...`) and enforced via reactive client-side filtering in `SessionSidebar` for instantaneous responsiveness.
  - **Chronological Sorting:** Arranged by time with the most recent first across both days and sessions.
  - **Two-Level Collapsible Hierarchy:** Groups sessions under collapsible Day headers (e.g. `> 2026-09-27`), each expanding to reveal collapsible sessions (e.g. `> 12:15`, `> 11:15`). Automatically expands the day and session matching the active session.
  - **Streamlined Laps View:** Lists Pre-Lap, numbered regular laps, and Post-Lap with duration, top speed, average speed, and color badges matching the map and velocity chart. Best lap badge is strictly reserved for closed competition laps. Redundant Sectors, Turns, and Day/Session/Lap scope selector tabs are removed from the sidebar.
  - Automatically loads the latest session across all logged sessions on application startup.

### 7. Telemetry Visualizer & Map Sync (`TrackMap.tsx` & `TelemetryChart.tsx`)
* **Layered Map Overlays:** Renders Start/Finish gate (green), Sector split gates (amber), Turn Entry (cyan) and Exit (orange) gates, Apex target pins (purple), and dashed Reference Lines.
* **Mobile-Optimized Bounds Auto-Fitting & Maximal Corner Zoom:** Automatically pans and zooms map into the active lap, turn, or sector with mobile-aware viewport padding, while preserving current map zoom and pan position when switching between sessions on the same track. In Turn focus mode, bounding coordinates are restricted strictly to the turn entry gate, exit gate, and apex, centering on the corner and maximizing available satellite zoom level (clamped up to zoom 20). Tapping a lap on mobile smoothly scrolls the map into view.
* **Interactive Track Editor:** Direct on-map manipulation of gate positions and apex pins with real-time recalculation of laps and corner metrics, launched via Config. Desktop renders as a floating right-side panel (`md+`); mobile (`< md`) renders below the map with a Collapse/Expand toggle so the map remains unobstructed while editing. Switching sessions on the same track in the sidebar keeps the Track Editor open (preserving unsaved edits and map zoom/pan) and evaluates the newly selected session live against the draft track for multi-day alignment verification.
* **ECharts Synchronization:** Synchronizes speed curves with map position marker and zoom selection. Updates the vertical sync `markLine` imperatively in merge mode without triggering full chart re-renders during scrubbing, keeping the speed tooltip (`confine: true`) visible when scrolling/scrubbing stops.
* **Display Options & "Laps by Color" (`src/utils/lapColors.ts`):**
  - Configurable via Config -> Display Options tab (persisted in `localStorage` under `r9_display_options`).
  - Colors are generated dynamically using golden angle hue distribution ($137.508^\circ$), ensuring consecutive laps receive maximally spaced, high-contrast, vibrant hues without needing predefined palette definitions in Config.
  - When enabled, renders each lap's GPS path on `TrackMap` in its unique lap color, with out/in lap segments subtly indicated in gray.
  - `TelemetryChart` speed curves match the exact same per-lap color code 1:1, rendering distinct colored series and area gradients per lap for rapid visual lap-by-lap speed comparison.
  - `SessionSidebar` lap entries display matching color dot badges and colored border highlights corresponding to each lap number.
* **Pit Time & Idle Gap Compression (`src/utils/pitTimeFilter.ts`):**
  - Configurable in Config -> Display Options ("Remove Pit Time" toggle, default `true`; "Minimum Moving Speed" input, default `10` km/h).
  - Detects prolonged non-riding intervals (idle speeds $< \text{minMovingSpeed}$ or logger pauses lasting $\ge 15\text{s}$) and compresses them to a compact 2-second stint break.
  - Excises flat empty gaps stretching across multi-stint sessions, presenting active riding stints seamlessly adjacent across the full width of the velocity chart.
  - Uses continuous monotonic piecewise-linear mapping ($t \leftrightarrow \text{chartTime}$) preserving 1:1 synchronization with map marker position, scrub time, and real-time tooltip timestamps.
* **Map & Reference Line Styling Customization (`TrackMap.tsx`, `ConfigPanel.tsx`, `displayOptions.ts`):**
  - **Trajectory Line Width:** Configurable rider GPS line thickness (1–10 px, default 4 px).
  - **Reference Line Styling:** Full customization of the ideal reference racing line:
    - **Color:** Color picker + hex input + quick swatches (Default white `#ffffff` for contrast against colorful lap lines, Cyan `#38bdf8`, Amber `#fbbf24`).
    - **Style:** Toggle between dashed (`- - - Dashed`) and solid (`─── Solid`) stroke rendering.
    - **Width:** Thickness (1–10 px, default 3 px).
    - **Transparency / Opacity:** Transparency control (10% to 100%, default 90%).
* **Single Lap Auto-Width Rescaling (`TelemetryChart.tsx`):**
  - When selecting an individual lap, the velocity graph immediately rescales to the lap's data bounds (`dataMin` to `dataMax`), expanding the lap's speed curve across 100% of the chart width for granular corner-by-corner analysis.
* **Production Deployment Pipeline (`web-app/deploy.ps1`):**
  - Target host/dir/URL read from gitignored `web-app/.env` (`DEPLOY_HOST`, `DEPLOY_REMOTE_DIR`, `DEPLOY_PUBLIC_URL`); placeholders in `.env.example`. Never hardcode the host in the script.
  - **Subpath / Subfolder Hosting Support:** If `DEPLOY_PUBLIC_URL` specifies a subfolder (e.g. `https://<node>.ts.net/gps-logger`), `deploy.ps1` automatically parses and sets `VITE_BASE_PATH=/gps-logger/` during `npm run build`. The web app dynamically prefixes all API calls using `API_BASE` (`${import.meta.env.BASE_URL}api`), while `nginx.conf` supports both stripped proxying and direct `/gps-logger/` path mappings.
  - Steps: `npm run build` → remote `chmod -R u+rwX` + `rm -rf` of `backend/src` and `web-app/dist` → `scp` frontend + backend sources → `docker compose up -d --force-recreate` → health-check `GET /api/sessions` via `docker exec r9-gps-backend wget` (120 s timeout, dumps logs and exits 1 on failure).
  - **Lesson learned:** Remote `backend/src` once had mode `dr-x------`; `scp` silently overwrote existing files but failed to create new ones (`vboWriter.ts`), causing a `tsc` crash-loop while NGINX still served the frontend (uploads returned 502). The pre-copy permission reset + wipe prevents this.

