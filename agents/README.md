# R9 GPS Logger — Agent Specifications & Operating Instructions

This directory contains the technical specifications, architectural contracts, hardware quirks, and operating rules for AI agents working across the R9 GPS Logger repository.

---

## Core Agent Operating Rules

### 1. Documentation & Deprecation Hygiene Rule
* **Additions:** When any new functionality, endpoint, or hardware feature is added, you **MUST** update both the relevant user `README.md` (in the subproject folder) and the corresponding specification in this `agents/` directory.
* **Removals & Deprecations (CRITICAL):** Whenever any functionality, protocol, feature, or endpoint is dropped, deprecated, or replaced (e.g., as happened when FTP was dropped in favor of HTTP store-and-forward):
  - **Immediately delete** all corresponding dead files, unused libraries, wrapper headers, archives, and scratch scripts.
  - **Immediately remove** unused functions, dead variables, and obsolete comments from source code.
  - **Immediately prune** descriptions of that dropped functionality from both user `README.md` and agent specifications in `agents/`. Do not leave obsolete references or dead code behind.
* **Iterative Debugging Hygiene:** If a troubleshooting workaround or "lesson learned" is proven irrelevant, incorrect, or superseded by subsequent architectural refactoring, prune or update the document immediately so misleading debugging notes do not persist.

### 2. Credential Security & Dual-Configuration Rule
* **NEVER LEAK SECRETS:** Never commit, hardcode, or leak actual tokens, passwords, private IPs, or API keys into git-tracked files or files outside `.gitignore`.
* **MANDATORY DUAL UPDATES:**
  - Actual credentials belong strictly in `config.h`, `config.json`, and local `.env` (all `.gitignored`).
  - Example templates (`config_example.h`, `config_example.json`, `.env.example`) must contain placeholder tokens only (e.g., `<YOUR_TELEGRAM_BOT_TOKEN>`, `<YOUR_HOTSPOT_PASSWORD>`, `<YOUR_HOMELAB_IP>`).
  - Whenever configuration structure changes (new fields, macros, constants), you **MUST update BOTH** the active config file AND its example template.

---

## Agent Specifications Index

1. [Firmware Functional & Behavioral Specification](firmware-spec.md)
   - Absolute source of truth for ESP32 hardware, state machine, display rendering, buttons, and GPS streaming.
2. [Firmware Lessons Learned & Hardware Quirks](firmware-lessons-learned.md)
   - LwIP TCP buffers, Wi-Fi/BT single-antenna coexistence, Software I2C, UART RX buffer sizing, and brownout mitigation.
3. [Android Relay Architecture Specification](android-relay-spec.md)
   - Store-and-Forward gateway solving ESP32 TCP Bandwidth-Delay Product (BDP) bottlenecks over cellular networks.
4. [Backend API & Storage Specification](backend-spec.md)
   - Node.js/Express telemetry ingestion, raw stream endpoints, JSON session storage, and CORS/proxy contracts.
5. [Web Application Architecture Specification](web-app-spec.md)
   - React PWA telemetry visualization, NMEA parser edge cases, Turf.js lap detection math, and ECharts performance.
6. [Local Host Environment & Tool Execution Guide](local-env.md) *(Gitignored)*
   - Host-specific binary paths (`pio.exe`, Python venv) and PowerShell command syntax.
