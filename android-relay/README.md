# R9 GPS Logger: Android Relay

## The Problem
The ESP32 is equipped with an incredibly limited TCP Window size (around 5.8KB). While this is perfectly fine for local network transfers (where latency is <5ms), it results in a severe **TCP Bandwidth-Delay Product (BDP)** bottleneck when transmitting data over cellular networks to a remote server (where latency is 250ms+). 

Uploading a 2MB log file directly from the ESP32 to a Homelab over a cellular hotspot took roughly **77 seconds** (averaging ~25 KB/s). 

## The Solution: Store-and-Forward Architecture
To bypass this hardware limitation, we introduce the **Android Relay**.
1. **Local Wi-Fi Dump:** When the `SYNC` button is pressed on the ESP32, it connects to the Android phone's Hotspot and dumps the 2MB log file to the phone over the local network (averaging ~310 KB/s, completing in ~6 seconds).
2. **Cellular Forwarding:** The Android App instantly accepts the file and streams it to the remote Homelab using the phone's native Cellular connection. Because modern Android devices have massive TCP Window buffers, they easily negotiate 2+ MB/s over Cellular, completing the remote upload in <1 second.
3. **Synchronous Acknowledgment:** The Android app blocks the ESP32's HTTP response until the Homelab explicitly confirms receipt (`HTTP 200`). If the Homelab accepts it, Android returns `200 OK` to the ESP32, which renames the file to `_SYNCED.txt`. If the Homelab is unreachable, Android returns `503 Unavailable`, forcing the ESP32 to preserve the log for the next sync attempt.

## Features
* **Background Service Execution:** Runs as an Android Foreground Service (`RelayService`) with an ongoing notification. You can lock your phone screen, switch apps, or keep the phone in your pocket during a track session without interrupting the relay.
* **CPU WakeLock & High-Perf WifiLock:** Prevents Android Doze and Wi-Fi power-saving throttling while the screen is turned off.
* **Zero-Touch Auto-Routing:** The app contains a prioritised comma-separated list of Homelab IP addresses (e.g., Local Wi-Fi, Tailscale VPN, Public IP). It rapidly pings the list and seamlessly locks onto the fastest available route.
* **Tailscale Support:** Automatically routes traffic securely through the Android phone's active Tailscale tunnel, eliminating the need to expose Port 3000 on the Homelab router.
* **Samsung-Compatible:** Includes one-tap prompt to disable OEM battery optimization (`REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`), preventing Samsung OneUI from killing the background service.

## Installation & Compilation
This app is designed to be built headlessly without requiring Android Studio on your local machine.

### Building via Docker (Homelab)
1. Transfer the `android-relay` directory to your Homelab.
2. Run the Mingc Android Build Box container to compile the APK:
   ```bash
   docker run --rm -v ~/android-relay:/project mingc/android-build-box bash -c 'cd /project && ./gradlew clean assembleDebug'
   ```
3. Transfer the resulting `app/build/outputs/apk/debug/app-debug.apk` to your phone and install it.

*(Note: If you run into permission errors during compilation, ensure the files are owned by your user and not `root` by running `chown -R 1000:1000 ~/android-relay`).*
