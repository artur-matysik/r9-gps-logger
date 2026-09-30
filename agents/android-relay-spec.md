# Android Relay: Architecture & Protocol Specification

## The BDP Limitation Problem
The ESP32's tiny TCP send window (~5.8KB) cannot scale throughput across high-latency cellular connections (250ms+ round-trip latency). Direct uploads from the ESP32 to remote homelabs took over 75 seconds for a 2MB log file (~25 KB/s).

## Store-and-Forward Architecture
1. **Local Wi-Fi Dump (ESP32 $\rightarrow$ Android Phone):**
   * The phone hosts a Wi-Fi Hotspot.
   * ESP32 connects in pure STA mode, resolves phone IP via `WiFi.gatewayIP()`, and POSTs the file over local HTTP (`:8000/api/sessions/upload-raw?filename=...`).
   * Transfer speed: ~310 KB/s (~6 seconds for 2MB).
2. **Cellular Forwarding (Android Phone $\rightarrow$ Homelab):**
   * The Android service running `NanoHTTPD` on port 8000 intercepts the raw binary stream and buffers it to app cache.
   * Android resolves the best available route to Homelab (pings local Wi-Fi, Tailscale VPN, and public IP).
   * Streams file to Homelab using phone's cellular connection (2+ MB/s over Cellular).
3. **Synchronous Acknowledgment Protocol:**
   * Android *blocks* the ESP32's HTTP response until the Homelab accepts the upload (`HTTP 200`).
   * If Homelab succeeds: Android returns `200 OK` to ESP32 $\rightarrow$ ESP32 renames file to `_SYNCED.txt`.
   * If Homelab fails/offline: Android returns `503 Service Unavailable` $\rightarrow$ ESP32 preserves file unrenamed for retry on the next sync.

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
