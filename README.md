# R9 GPS Logger

A high-performance motorcycle GPS telemetry logger and lap timer ecosystem built with ESP32 hardware, u-blox GNSS, Android store-and-forward relay, and a React PWA visualizer.

---

## System Architecture

```mermaid
flowchart LR
    A["ESP32 Logger\n(Tail Unit: 10Hz GNSS)"] -->|"Bluetooth SPP\n(Realtime)"| B["RaceChrono\n(Android)"]
    A -->|"Micro SD Card\n(NMEA Logs)"| A
    A -->|"ESP-NOW Broadcast\n(~2ms Latency)"| R["Cockpit Receiver\n(XIAO S3 + WS2812 Pace LED)"]
    A -->|"Local Wi-Fi\n(HTTP Dump ~310 KB/s)"| C["Android Relay App\n(Background Service)"]
    C -->|"Cellular Data\n(Store-and-Forward)"| D["Homelab Backend\n(Node.js / Express)"]
    D -->|"Session Data"| E["React PWA Visualizer\n(ECharts + Google Maps)"]
    A -->|"SoftAP Web UI\n(192.168.4.1)"| F["Phone Browser"]
```

---

## Subproject Documentation

* **[Main Firmware (ESP32 C++)](firmware/README.md):** Tail unit firmware, SD card SPI, WS2812 status LED, Web UI, and ESP-NOW telemetry broadcasting.
* **[Cockpit Receiver Firmware (XIAO ESP32-S3)](firmware_receiver/README.md):** Wireless cockpit pace receiver, 3.7V LiPo wiring, and dynamic WS2812 delta-speed color gradient indicator.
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
