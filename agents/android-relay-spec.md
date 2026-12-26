# Android Relay: Architecture & Protocol Specification

## The BDP Limitation Problem
The ESP32's tiny TCP send window (~5.8KB) cannot scale throughput across high-latency cellular connections (250ms+ round-trip latency). Direct uploads from the ESP32 to remote homelabs took over 75 seconds for a 2MB log file (~25 KB/s).

## Decoupled Store-and-Forward Architecture
1. **Local Wi-Fi Dump & Immediate ACK (ESP32 $\rightarrow$ Android Phone):**
   * The phone hosts a Wi-Fi Hotspot.
   * ESP32 connects in pure STA mode, resolves phone IP via `WiFi.gatewayIP()`, and POSTs the file over local HTTP (`:8000/api/sessions/upload-raw?filename=...`).
   * Transfer speed: ~310 KB/s (~6 seconds for 2MB).
   * `RelayServer` streams the payload to a `.tmp` file in persistent internal storage (`filesDir/pending_uploads/`), verifies `Content-Length`, and atomically renames it into the queue. Empty (`Content-Length: 0`) uploads are skipped cleanly with `200 OK` (`EMPTY_SKIPPED`) so 0-byte files never stall ESP32 sync loops.
   * Android **immediately returns `200 OK`** (`QUEUED`) to the ESP32 so it renames the file to `_SYNCED.txt` and finishes in seconds — allowing the user to switch off Wi-Fi / Hotspot right away without waiting on cellular coverage.
2. **Asynchronous Background Forwarding (Android Phone $\rightarrow$ Homelab):**
   * `RelayService` runs a dedicated background queue worker that drains `filesDir/pending_uploads/` **newest-first** (timestamped `log_YYYYMMDD_...` descending).
   * `Forwarder` reads target IPs from `SharedPreferences` (`relay_prefs` $\rightarrow$ `target_ips`), falling back to `BuildConfig.DEFAULT_TARGET_IPS` (injected at build time from gitignored `android-relay/local.properties`, templated in `android-relay/local.properties.example`).
   * `Forwarder` probes all configured Homelab IPs **in parallel** with a roaming-friendly 5-second timeout (selecting the highest-priority reachable route: LAN $\rightarrow$ Tailscale $\rightarrow$ Public IP).
   * Streams each file to Homelab using the phone's cellular/Wi-Fi connection.
3. **Resilient Retry & Permanent-Error Handling:**
   * **HTTP `2xx` (Success):** Marks filename delivered in `SharedPreferences` and deletes it from `pending_uploads/`.
   * **Transient Errors (unreachable host, timeout, `5xx`, `408`, `429`):** Keeps the file in `pending_uploads/` and schedules automatic retries with exponential backoff (`10s` $\rightarrow$ `30s` $\rightarrow$ `60s` $\rightarrow$ `120s`). Users can also tap **Retry Now** in `MainActivity`.
   * **Permanent Errors (`4xx` except `408`/`429`, e.g. `400 No valid GPS points` or `409 Duplicate`):** Moves the file to `filesDir/rejected_uploads/` with the server's error message so corrupted or no-fix logs never block the queue or retry infinitely. Users can view and clear rejected entries from `MainActivity`.

## Background Execution Architecture (`RelayService`)
To eliminate the requirement of keeping the app open and the screen on:
1. **Foreground Service (`RelayService`):**
   * Hosts the `NanoHTTPD` server on port 8000 inside an Android Service decoupled from UI activity lifecycle.
   * Declares `foregroundServiceType="dataSync"` (Android 14 / API 34 compliant) with `android.permission.FOREGROUND_SERVICE_DATA_SYNC`.
   * Displays an ongoing notification (`NotificationCompat`) with live sync progress and direct "Stop" action.
2. **Doze & Sleep Mitigation:**
   * Holds a `PowerManager.PARTIAL_WAKE_LOCK` to prevent CPU suspension when the screen is locked or phone is in pocket.
   * Holds a `WifiManager.WifiLock` (`WIFI_MODE_FULL_HIGH_PERF`) to prevent Wi-Fi power throttling on incoming ESP32 requests.
3. **Process Persistence:**
   * Service configured with `android:stopWithTask="false"` and returns `START_STICKY` so swiping away `MainActivity` or switching apps does not stop HTTP ingestion.
   * UI provides one-tap battery optimization bypass (`Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`) for aggressive OEM managers (e.g. Samsung OneUI).
