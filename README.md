# R9 GPS Logger

A high-performance motorcycle GPS telemetry logger and lap timer ecosystem built with ESP32 hardware, u-blox GNSS, Android store-and-forward relay, and a React PWA visualizer.

---

## System Architecture

```mermaid
flowchart LR
    A["ESP32-S3 Logger\n(Tail Unit: 10Hz GNSS)"] -->|"Micro SD Card\n(NMEA Logs)"| A
    A <-->|"ESP-NOW Bidirectional\n(~2ms Latency)"| P["Handlebar Pilot\n(XIAO S3 + 2.42\" OLED + 8-LED Strip)"]
    A -->|"Local Wi-Fi\n(HTTP Dump ~310 KB/s)"| C["Android Relay App\n(Background Service)"]
    C -->|"Cellular Data\n(Store-and-Forward)"| D["Homelab Backend\n(Node.js / Express)"]
    D -->|"Session Data"| E["React PWA Visualizer\n(ECharts + Google Maps)"]
    A -->|"SoftAP Web UI\n(192.168.4.1)"| F["Phone Browser"]
```

---

## Subproject Documentation

* **[Main Firmware (XIAO ESP32S3 Plus)](firmware/README.md):** Headless tail unit firmware, 10Hz NEO-8M GNSS, SD card SPI, WS2812 status LED, SoftAP Web UI, and ESP-NOW link.
* **[Pilot Firmware (XIAO ESP32-S3)](firmware_pilot/README.md):** Handlebar remote controller with 2.42" SPI OLED, 8-LED WS2812 strip, and remote Start/Stop & Sync buttons over bidirectional ESP-NOW.
* **[Android Relay App (Kotlin)](android-relay/README.md):** Background store-and-forward service solving ESP32 TCP Bandwidth-Delay Product (BDP) bottlenecks over cellular networks.
* **[Web Application (React PWA)](web-app/README.md):** Interactive Google Maps GPS trajectory visualization, synchronized ECharts speed curves, and Turf.js lap detection.
* **[Backend API (Node.js)](backend/README.md):** Telemetry file parsing, session indexing, and persistent volume storage.

---

## Production Deployment

To deploy the web visualizer and backend API to production (Homelab Docker stack), execute the automated deployment script in PowerShell:

```powershell
cd web-app
.\deploy.ps1
```

For manual Docker Compose instructions and Tailscale Funnel configuration, refer to the [Web App Documentation](web-app/README.md#production-deployment).

---

## Agent Instructions & Technical Specifications
For AI coding assistants (Gemini/Antigravity), all behavioral contracts, lessons learned, and system specifications are located in the [**`agents/`**](agents/README.md) directory.
