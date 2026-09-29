# R9 GPS Logger — Agent Rules & Instructions

This repository is structured as a monorepo consisting of the ESP32 hardware firmware, Android Relay app, Node.js backend, and React web application.

---

## Technical Specifications & Agent Knowledge Base
All architectural contracts, hardware behavioral specifications, networking quirks, and debugging notes are centralized in the [**`agents/`**](agents/README.md) directory:

1. [**`agents/firmware-spec.md`**](agents/firmware-spec.md): Source of truth for ESP32 hardware, state machine, OLED display, and button mappings.
2. [**`agents/firmware-lessons-learned.md`**](agents/firmware-lessons-learned.md): ESP32 quirks (LwIP buffers, RF coexistence, Software I2C, UART buffer sizing).
3. [**`agents/android-relay-spec.md`**](agents/android-relay-spec.md): Store-and-forward architecture and HTTP upload contracts.
4. [**`agents/backend-spec.md`**](agents/backend-spec.md): Telemetry endpoints, raw streaming upload handling, and JSON session storage.
5. [**`agents/web-app-spec.md`**](agents/web-app-spec.md): NMEA parsing, Turf.js lap detection mathematics, and chart synchronization.
6. [**`agents/local-env.md`**](agents/local-env.md) *(Gitignored)*: Host-specific binary paths (e.g. PlatformIO `pio.exe` location) and PowerShell execution instructions.

---

## CRITICAL AGENT OPERATING RULES

### 1. Documentation & Deprecation Hygiene Rule
* **Additions:** When any new functionality, endpoint, or hardware feature is added, you **MUST** update both the relevant user `README.md` (in the subproject folder) and the corresponding specification in `agents/`.
* **Removals & Deprecations (STRICT):** Whenever any functionality, protocol, feature, or endpoint is dropped, deprecated, or replaced:
  - **Immediately delete** all corresponding dead files, unused libraries, wrapper headers, archives, and scratch scripts.
  - **Immediately remove** unused functions, dead variables, and obsolete comments from source code.
  - **Immediately prune** descriptions of that dropped functionality from both user `README.md` and agent specifications in `agents/`. Never leave obsolete references or dead code behind.
* **Iterative Debugging Hygiene:** If a troubleshooting workaround or "lesson learned" is proven irrelevant, incorrect, or superseded by subsequent architectural refactoring, prune or update the document immediately so misleading debugging notes do not persist.

### 2. Credential Security & Dual-Configuration Rule
* **NEVER LEAK ACTUAL CREDENTIALS:** You must NEVER commit, hardcode, or leak actual secrets, credentials, tokens, or private endpoints (such as Telegram Bot Tokens, Chat IDs, Wi-Fi SSIDs/Passwords, Google Maps API Keys, or private Homelab IP addresses) to files tracked by git or files outside `.gitignore`.
* **MANDATORY DUAL CONFIGURATION UPDATES:**
  - Actual credentials belong strictly in `config.h` (and local `.env` / `config.json`), which MUST always remain in `.gitignore`.
  - Public repository templates (`config_example.h`, `config_example.json`, `.env.example`) must contain placeholder tokens only (e.g. `<YOUR_TELEGRAM_BOT_TOKEN>`, `<YOUR_HOTSPOT_PASSWORD>`, `<YOUR_HOMELAB_IP>`).
  - Whenever the configuration structure changes (e.g., adding, removing, or modifying keys, `#define` constants, macros, or config struct fields), you **MUST update BOTH** the active config file (`config.h` / `config.json`) AND its corresponding example template (`config_example.h` / `config_example.json`). Never leave them out of sync!

### 3. Firmware Specification Alignment
* You MUST remain strictly aligned with the functional specifications outlined in [**`agents/firmware-spec.md`**](agents/firmware-spec.md).
* Whenever any new firmware functionality is introduced, removed, or updated, you MUST immediately update `agents/firmware-spec.md` to reflect those changes.

### 4. Local Machine Tool Execution (PlatformIO)
* Consult [**`agents/local-env.md`**](agents/local-env.md) for host-specific binary paths.
* In Windows PowerShell, `pio` is NOT in the global `PATH`. NEVER invoke bare `pio run`. Always invoke PlatformIO via the call operator:
  `& "$env:USERPROFILE\.platformio\penv\Scripts\pio.exe" <args>` with working directory in `firmware/`.
