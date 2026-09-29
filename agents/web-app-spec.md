# Web Application: Architecture & Math Specification

The web application is a mobile-friendly React PWA designed for visualizing, analyzing, and calculating lap times from GPS telemetry logs.

## Core Modules & Engine Logic

### 1. Telemetry Parser (`src/utils/telemetryParser.ts`)
* Supports: NMEA logs (`$GPRMC`, `$GPGGA`), RaceBox CSVs, and VBOX (`.vbo`).
* **Coordinate Parsing:** Converts NMEA degrees and minutes (`ddmm.mmmm`) to standard decimal degrees with proper quadrant sign (`S`/`W` negative).
* **Timestamp Normalization:** Converts GPS UTC timestamps into JavaScript `Date` objects. Reconstructs full ISO timestamps across midnight rollovers.
* **Corrupted Sentence Handling:** Silently drops malformed sentences (e.g. spliced sentences or sentences failing basic length/comma checks) without aborting the entire file parse.

### 2. Lap Detection Engine (`src/utils/lapTimer.ts`)
* Uses `turf.lineString` and `turf.lineIntersect` to detect when a vehicle's trajectory segment intersects the start/finish gate line.
* Calculates exact sub-second interpolation: determines the intersection point along the segment and linearly interpolates timestamp and speed between the bounding GPS points.
* Implements a minimum lap duration threshold (e.g. 15-20 seconds) to prevent false gate re-triggers.

### 3. Telemetry Visualizer & Chart Sync
* Utilizes Apache ECharts for rendering high-density speed vs distance/time curves.
* Two-way synchronization: hovering over the speed chart dynamically projects a tracking pin on the Google Map polyline, and clicking on the map scrubs the chart cursor.
* Individual lap isolation: allows toggling display between full session trajectory and selected lap path.
