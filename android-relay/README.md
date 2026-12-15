# R9 GPS Logger: Android Relay

## The Problem
The ESP32 is equipped with an incredibly limited TCP Window size (around 5.8KB). While this is perfectly fine for local network transfers (where latency is <5ms), it results in a severe **TCP Bandwidth-Delay Product (BDP)** bottleneck when transmitting data over cellular networks to a remote server (where latency is 250ms+). 

Uploading a 2MB log file directly from the ESP32 to a Homelab over a cellular hotspot took roughly **77 seconds** (averaging ~25 KB/s). 

## The Solution: Decoupled Store-and-Forward Architecture
To bypass the ESP32's TCP BDP limitation and survive weak trackside cellular/roaming coverage, the **Android Relay** decouples local ingestion from remote Homelab delivery:
1. **Local Wi-Fi Dump & Immediate ACK:** When `SYNC` is pressed on the ESP32, it connects to the Android phone's Hotspot and dumps each log over local Wi-Fi (~310 KB/s, ~6 seconds for 2MB). The app saves the file atomically to persistent internal storage (`pending_uploads/`) and immediately returns `200 OK` so the ESP32 marks it `_SYNCED.txt` — you can turn off Wi-Fi / Hotspot right away.
2. **Asynchronous Cellular Forwarding with Retries:** `RelayService` drains `pending_uploads/` in the background (**newest-first**), probing configured Homelab IPs **in parallel** (5s roaming-friendly timeout) and automatically retrying transient network failures with exponential backoff (`10s` → `30s` → `60s` → `120s`).
3. **Corrupted / No-Fix Isolation:** Permanent server rejections (such as `HTTP 400 No valid GPS points` or `409 Duplicate`) are moved out of the retry queue into `rejected_uploads/` with the server's error message so a bad file never blocks valid sessions.

## Features
* **Persistent Upload Queue & Controls:** Survives weak roaming, offline periods, and app restarts. The UI shows pending and rejected files with **Retry Now** and **Clear Rejected** buttons.
* **Background Service Execution:** Runs as an Android Foreground Service (`RelayService`) with an ongoing notification. You can lock your phone screen, switch apps, or keep the phone in your pocket during a track session without interrupting the relay.
* **CPU WakeLock & High-Perf WifiLock:** Prevents Android Doze and Wi-Fi power-saving throttling while the screen is turned off.
* **Parallel Zero-Touch Auto-Routing:** Probes your prioritised comma-separated list of Homelab IPs (Local Wi-Fi, Tailscale VPN, Public IP) in parallel and selects the highest-priority reachable route.
* **Tailscale Support:** Automatically routes traffic securely through the Android phone's active Tailscale tunnel, eliminating the need to expose Port 3000 on the Homelab router.
* **Samsung-Compatible:** Includes one-tap prompt to disable OEM battery optimization (`REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`), preventing Samsung OneUI from killing the background service.

## Configuration (Default Homelab IPs)
Before building, copy `local.properties.example` to `local.properties` (gitignored) and set your comma-separated priority list of Homelab target IPs:
```properties
DEFAULT_TARGET_IPS=<YOUR_HOMELAB_LAN_IP>, <YOUR_HOMELAB_TAILSCALE_IP>
```
Gradle injects `DEFAULT_TARGET_IPS` into `BuildConfig.DEFAULT_TARGET_IPS` as the initial fallback for fresh installs. You can also edit the IP list at any time inside the app UI (saved to `SharedPreferences`).

## Installation & Compilation
This app is designed to be built headlessly without requiring Android Studio on your local machine.

### Building via Docker (Homelab)
1. Ensure `android-relay/local.properties` is configured and transfer the `android-relay` directory to your Homelab.
2. Run the Mingc Android Build Box container to compile the APK:
   ```bash
   docker run --rm -v ~/android-relay:/project mingc/android-build-box bash -c 'cd /project && ./gradlew clean assembleDebug'
   ```
3. Transfer the resulting `app/build/outputs/apk/debug/app-debug.apk` to your phone and install it.

*(Note: If you run into permission errors during compilation, ensure the files are owned by your user and not `root` by running `chown -R 1000:1000 ~/android-relay`).*
