#include <Arduino.h>
#include <HardwareSerial.h>
#include <TinyGPSPlus.h>
#include <BluetoothSerial.h>
#include <esp_gap_bt_api.h>
#include <SparkFun_u-blox_GNSS_Arduino_Library.h>
#include <WiFi.h>
#include <WebServer.h>
#include <SD.h>
#include <SPI.h>
#include <U8g2lib.h>
#include <Adafruit_NeoPixel.h>
#include <ArduinoJson.h>
#include <WiFiClientSecure.h>
#include <esp_now.h>
#include <esp_wifi.h>
#include <esp_idf_version.h>
#include <vector>
#include <algorithm>

#include "config.h"
#include "telemetry_packet.h"
#include "pilot_packet.h"
#include "web_ui.h"
#include "splash_image.h"

#ifndef SPLASH_DURATION_MS
#define SPLASH_DURATION_MS 2000
#endif

#if !defined(CONFIG_BT_ENABLED) || !defined(CONFIG_BLUEDROID_ENABLED)
#error Bluetooth is not enabled! Please run `make menuconfig` to and enable it
#endif

// Pins
#define RXD2 25
#define TXD2 26
#define BOOT_BUTTON 0
#define NEOPIXEL_PIN 16 // Change if your board uses a different pin for the WS2812
#define NUMPIXELS 1
#define NEOPIXEL_BRIGHTNESS 50

HardwareSerial gpsSerial(2); // Use UART2
TinyGPSPlus gps;
BluetoothSerial SerialBT;
SFE_UBLOX_GNSS myGNSS;

enum RadioMode {
  RADIO_OFF = 0,
  RADIO_AP = 1,
  RADIO_MOCK_ESP_NOW = 2,
  RADIO_BT = 3
};

// Forward Declarations
void updateOLED(String customMessage = "");
void pumpGps();
void setRadioMode(RadioMode mode, bool silent = false);
void cycleRadioMode();
void syncAllLogs(bool isWarmReboot = false);
void sendMockTelemetry();
void ensureEspNowActive(bool keepAp);
void stopEspNow();
void sendPilotLedState(uint8_t r, uint8_t g, uint8_t b);

WebServer server(80);
Adafruit_NeoPixel pixels(NUMPIXELS, NEOPIXEL_PIN, NEO_GRB + NEO_KHZ800);
// Using Software I2C because it's more robust on breadboards without pullups
U8G2_SH1106_128X64_NONAME_F_SW_I2C u8g2(U8G2_R0, /* clock=*/ 22, /* data=*/ 21, /* reset=*/ U8X8_PIN_NONE);

// Physical Button Pin Mappings (Configurable via config.h)
#ifndef BUTTON_1_PIN
#define BUTTON_1_PIN 14
#endif
#ifndef BUTTON_2_PIN
#define BUTTON_2_PIN 27
#endif
#ifndef BUTTON_3_PIN
#define BUTTON_3_PIN 33
#endif
#ifndef BUTTON_4_PIN
#define BUTTON_4_PIN 32
#endif

// Default Button Function Assignments (Configurable via config.h)
#ifndef DEFAULT_BTN_START_STOP
#define DEFAULT_BTN_START_STOP 4
#endif
#ifndef DEFAULT_BTN_RATE
#define DEFAULT_BTN_RATE 3
#endif
#ifndef DEFAULT_BTN_SYNC
#define DEFAULT_BTN_SYNC 1
#endif
#ifndef DEFAULT_BTN_WIFI
#define DEFAULT_BTN_WIFI 2
#endif

int getPinForButton(int btnIndex) {
  switch(btnIndex) {
    case 1: return BUTTON_1_PIN;
    case 2: return BUTTON_2_PIN;
    case 3: return BUTTON_3_PIN;
    case 4: return BUTTON_4_PIN;
    default: return -1; // disabled
  }
}

// Configuration
// ---------------------------------------------------------
struct AppConfig {
  bool bt_stream = true;
  int log_frequency_hz = 10;
  float timezone_offset = 8.0;
  bool telegram_send_log = true;
  bool telegram_send_message = TELEGRAM_SEND_MESSAGE;
  bool telegram_send_if_empty = TELEGRAM_SEND_IF_EMPTY;
  
  int btn_start_stop = DEFAULT_BTN_START_STOP;
  int btn_rate = DEFAULT_BTN_RATE;
  int btn_sync = DEFAULT_BTN_SYNC;
  int btn_wifi = DEFAULT_BTN_WIFI;
};
AppConfig appConfig;

void saveConfig() {
  File f = SD.open("/config.json", "w");
  if (f) {
    StaticJsonDocument<512> doc;
    doc["bluetooth"]["stream"] = appConfig.bt_stream;
    doc["logging"]["frequency_hz"] = appConfig.log_frequency_hz;
    doc["logging"]["timezone_offset"] = appConfig.timezone_offset;
    doc["telegram"]["send_log"] = appConfig.telegram_send_log;
    doc["telegram"]["send_message"] = appConfig.telegram_send_message;
    doc["telegram"]["send_if_empty"] = appConfig.telegram_send_if_empty;
    doc["buttons"]["start_stop"] = appConfig.btn_start_stop;
    doc["buttons"]["rate"] = appConfig.btn_rate;
    doc["buttons"]["sync"] = appConfig.btn_sync;
    doc["buttons"]["wifi"] = appConfig.btn_wifi;
    serializeJson(doc, f);
    f.close();
  }
}

void loadConfig() {
  if (SD.exists("/config.json")) {
    File f = SD.open("/config.json", "r");
    if (f) {
      StaticJsonDocument<512> doc;
      DeserializationError error = deserializeJson(doc, f);
      if (!error) {
        appConfig.bt_stream = doc["bluetooth"]["stream"] | true;
        appConfig.log_frequency_hz = doc["logging"]["frequency_hz"] | 10;
        appConfig.timezone_offset = doc["logging"]["timezone_offset"] | 8.0;
        if (doc.containsKey("telegram")) {
          appConfig.telegram_send_log = doc["telegram"]["send_log"] | true;
          appConfig.telegram_send_message = doc["telegram"]["send_message"] | TELEGRAM_SEND_MESSAGE;
          appConfig.telegram_send_if_empty = doc["telegram"]["send_if_empty"] | TELEGRAM_SEND_IF_EMPTY;
        }

        if (doc.containsKey("buttons")) {
          appConfig.btn_start_stop = doc["buttons"]["start_stop"] | DEFAULT_BTN_START_STOP;
          appConfig.btn_rate = doc["buttons"]["rate"] | DEFAULT_BTN_RATE;
          appConfig.btn_sync = doc["buttons"]["sync"] | DEFAULT_BTN_SYNC;
          appConfig.btn_wifi = doc["buttons"]["wifi"] | DEFAULT_BTN_WIFI;
        }
      }
      f.close();
    }
  } else {
    saveConfig(); // create default if not exists
  }
}

// Global State
RTC_NOINIT_ATTR uint32_t syncMagic;
RTC_NOINIT_ATTR bool bootIntoSync;

String persistentStatus = "";
RadioMode currentRadioMode = RADIO_OFF;
bool isApActive = false;
bool isBtActive = false;
bool btEverStarted = false;
bool isEspNowActive = false;
float currentMockDelta = 0.0f;
String radioStatusStr = "Radio: OFF";

unsigned long lastDebugTime = 0;
bool sdMounted = false;
bool isLogging = false;
bool isSyncing = false;
bool sessionHadValidFix = false;
int currentGpsRate = 10; // Overridden by config
File logFile;
String currentFileName = "";
unsigned long logStartTime = 0;
unsigned long lastLogFlushTime = 0;
size_t bytesSinceLastFlush = 0;
unsigned long splashStartTime = 0;
bool splashActive = false;

void setPersistentStatus(String msg) {
  persistentStatus = msg;
}

// Button Debouncing
bool lastButtonState = HIGH;
bool lastSyncButtonState = HIGH;
bool lastExtButtonState = HIGH;
bool lastRateButtonState = HIGH;
bool lastWifiButtonState = HIGH;
unsigned long lastDebounceTime = 0;
unsigned long lastSyncDebounceTime = 0;
unsigned long lastExtDebounceTime = 0;
unsigned long lastRateDebounceTime = 0;
unsigned long lastWifiDebounceTime = 0;
unsigned long debounceDelay = 50;

// LED Blinking state
unsigned long lastBlinkTime = 0;
bool blinkState = false;
bool ledNeedsRefresh = false;

// Pilot LED sync & remote command state
uint8_t lastLedR = 0;
uint8_t lastLedG = 0;
uint8_t lastLedB = 0;
uint16_t pilotLedSeq = 0;
unsigned long lastPilotLedSendTime = 0;

static portMUX_TYPE pilotRxMux = portMUX_INITIALIZER_UNLOCKED;
static volatile uint8_t pendingPilotBtn = PILOT_BTN_NONE;
static uint16_t lastPilotCmdSeq = 0;
static uint8_t lastPilotCmdMac[6] = {0};
static unsigned long lastPilotCmdTime = 0;
static bool hasLastPilotCmd = false;

static void handlePilotCommandRx(const uint8_t *srcMac, const uint8_t *data, int len) {
  if (len != (int)sizeof(PilotCommandPacket)) {
    return;
  }
  const PilotCommandPacket *pkt = (const PilotCommandPacket *)data;
  if (pkt->magic != PILOT_PACKET_MAGIC ||
      pkt->version != PILOT_PROTO_VERSION ||
      pkt->type != PILOT_PKT_BUTTON_CMD) {
    return;
  }

  unsigned long now = millis();
  portENTER_CRITICAL_ISR(&pilotRxMux);
  bool isDup = hasLastPilotCmd &&
               (pkt->seq == lastPilotCmdSeq) &&
               (memcmp(lastPilotCmdMac, srcMac, 6) == 0) &&
               ((now - lastPilotCmdTime) < PILOT_CMD_DEDUP_MS);
  if (!isDup) {
    hasLastPilotCmd = true;
    lastPilotCmdSeq = pkt->seq;
    memcpy(lastPilotCmdMac, srcMac, 6);
    lastPilotCmdTime = now;
    pendingPilotBtn = pkt->button;
  }
  portEXIT_CRITICAL_ISR(&pilotRxMux);
}

#if ESP_IDF_VERSION >= ESP_IDF_VERSION_VAL(5, 0, 0)
static void onPilotDataRecv(const esp_now_recv_info_t *info, const uint8_t *data, int len) {
  if (!info || !info->src_addr) return;
  handlePilotCommandRx(info->src_addr, data, len);
}
#else
static void onPilotDataRecv(const uint8_t *mac_addr, const uint8_t *data, int len) {
  if (!mac_addr) return;
  handlePilotCommandRx(mac_addr, data, len);
}
#endif

// ---------------------------------------------------------
// Helper: Set NeoPixel Color (and mirror to Pilot over ESP-NOW)
// ---------------------------------------------------------
void sendPilotLedState(uint8_t r, uint8_t g, uint8_t b) {
  if (!isEspNowActive) return;

  PilotLedPacket pkt;
  pkt.magic = PILOT_PACKET_MAGIC;
  pkt.version = PILOT_PROTO_VERSION;
  pkt.type = PILOT_PKT_LED_SYNC;
  pkt.seq = pilotLedSeq++;
  pkt.r = r;
  pkt.g = g;
  pkt.b = b;
  pkt.brightness = NEOPIXEL_BRIGHTNESS;
  pkt.flags = 0;
  if (isLogging) pkt.flags |= PILOT_FLAG_LOGGING;
  if (gps.location.isValid()) pkt.flags |= PILOT_FLAG_GPS_VALID;
  if (sdMounted) pkt.flags |= PILOT_FLAG_SD_MOUNTED;
  if (isSyncing) pkt.flags |= PILOT_FLAG_SYNCING;
  pkt.reserved = 0;

  if (gps.location.isValid() && gps.speed.isValid()) {
    double spd = gps.speed.kmph();
    if (spd < 0.0) spd = 0.0;
    if (spd > 999.9) spd = 999.9;
    pkt.speed_kmh_x10 = (uint16_t)(spd * 10.0 + 0.5);
  } else {
    pkt.speed_kmh_x10 = 0;
  }

  static const uint8_t broadcastAddr[6] = {0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF};
  esp_now_send(broadcastAddr, (uint8_t*)&pkt, sizeof(pkt));
  lastPilotLedSendTime = millis();
}

void setNeoPixel(uint8_t r, uint8_t g, uint8_t b) {
  lastLedR = r;
  lastLedG = g;
  lastLedB = b;

  // Mirror immediately to paired Pilot unit over ESP-NOW
  sendPilotLedState(r, g, b);

  // If free heap is critically low (< 35KB, e.g. during simultaneous AP+BT coexistence),
  // the ESP32 RMT driver fails to allocate interrupt queues and will panic/abort.
  if (ESP.getFreeHeap() < 35000) {
    return;
  }
  pixels.setPixelColor(0, pixels.Color(r, g, b));
  pixels.show();
}

void delayWithGps(unsigned long ms) {
  unsigned long start = millis();
  while (millis() - start < ms) {
    pumpGps();
    delay(5);
  }
}

void blinkLed(uint8_t r, uint8_t g, uint8_t b, int count, unsigned long onMs, unsigned long offMs) {
  for (int i = 0; i < count; i++) {
    setNeoPixel(r, g, b);
    delayWithGps(onMs);
    setNeoPixel(0, 0, 0);
    delayWithGps(offMs);
  }
  ledNeedsRefresh = true;
}

void blinkLedAlt(uint8_t r1, uint8_t g1, uint8_t b1, uint8_t r2, uint8_t g2, uint8_t b2, int count, unsigned long stepMs) {
  for (int i = 0; i < count; i++) {
    setNeoPixel(r1, g1, b1);
    delayWithGps(stepMs);
    setNeoPixel(r2, g2, b2);
    delayWithGps(stepMs);
  }
  setNeoPixel(0, 0, 0);
  ledNeedsRefresh = true;
}

// ---------------------------------------------------------
// Telegram Upload
// ---------------------------------------------------------
// --- NEW PROGRESS BAR FUNCTION ---
void updateOLEDSyncProgress(String filename, int percent) {
    u8g2.clearBuffer();
    u8g2.setFont(u8g2_font_ncenB08_tr);
    u8g2.drawStr(0, 10, "Uploading Data...");
    
    // Truncate filename if too long
    String shortName = filename.substring(0, 15);
    u8g2.drawStr(0, 25, shortName.c_str());
    
    // Draw Progress Bar outline
    u8g2.drawFrame(10, 40, 108, 15);
    // Fill Progress Bar
    u8g2.drawBox(12, 42, (104 * percent) / 100, 11);
    
    // Percentage Text
    char buf[16];
    snprintf(buf, sizeof(buf), "%d%%", percent);
    u8g2.drawStr(55, 36, buf); // Draw percentage above the bar
    
    u8g2.sendBuffer();
}

void pumpGps() {
  while (gpsSerial.available() > 0) {
    gps.encode(gpsSerial.read());
  }
}

bool uploadSingleFile(String filename) {
  File f = SD.open(filename, "r");
  if (!f) {
    Serial.printf("Failed to open %s for reading\n", filename.c_str());
    return false;
  }
  f.setBufferSize(32768); // 32KB buffer for optimized FATFS reads

  size_t fileSize = f.size();
  if (fileSize == 0) {
    Serial.printf("Skipping empty file %s (0 bytes)\n", filename.c_str());
    f.close();
    return false;
  }
  String cleanName = filename.startsWith("/") ? filename.substring(1) : filename;
  IPAddress gateway = WiFi.gatewayIP();

  Serial.printf("Uploading session file: %s (%u bytes)\n", filename.c_str(), (unsigned)fileSize);
  Serial.printf("Connecting to Android Relay at %s:8000...\n", gateway.toString().c_str());

  updateOLEDSyncProgress(filename, 0);

  WiFiClient client;
  client.setTimeout(15);
  if (!client.connect(gateway, 8000)) {
    Serial.println(F("Failed to connect TCP socket to Android Relay (port 8000)"));
    f.close();
    return false;
  }
  client.setNoDelay(true);

  // Send HTTP POST headers
  String postHeader = "POST /api/sessions/upload-raw?filename=" + cleanName + " HTTP/1.1\r\n"
                      "Host: " + gateway.toString() + ":8000\r\n"
                      "Content-Type: text/plain\r\n"
                      "Content-Length: " + String(fileSize) + "\r\n"
                      "Connection: close\r\n\r\n";
  client.print(postHeader);

  // 8KB chunk buffer aligned with Android Relay NanoHTTPD buffer
  static uint8_t buf[8192];
  size_t bytesSent = 0;
  unsigned long t0 = millis();
  int lastProgress = 0;

  while (f.available() > 0 && client.connected()) {
    pumpGps();
    size_t toRead = f.read(buf, sizeof(buf));
    if (toRead == 0) break;

    size_t written = client.write(buf, toRead);
    bytesSent += written;
    if (written != toRead) {
      Serial.printf("Write mismatch: expected %u, wrote %u\n", (unsigned)toRead, (unsigned)written);
      break;
    }

    if (fileSize > 0) {
      int progress = (bytesSent * 100) / fileSize;
      if (progress - lastProgress >= 10 || progress == 100) {
        lastProgress = progress;
        updateOLEDSyncProgress(filename, progress);
        // Alternate Purple <-> Cyan every 10% so active data transfer is visible without OLED
        if ((progress / 10) % 2 == 0) {
          setNeoPixel(255, 0, 255); // Purple
        } else {
          setNeoPixel(0, 255, 255); // Cyan
        }
      }
    }
  }
  unsigned long durationSendMs = millis() - t0;
  f.close();

  if (bytesSent < fileSize) {
    Serial.printf("Upload incomplete: sent %u of %u bytes\n", (unsigned)bytesSent, (unsigned)fileSize);
    client.stop();
    return false;
  }

  // Wait for phone response
  unsigned long waitStart = millis();
  while (client.connected() && !client.available() && (millis() - waitStart < 15000)) {
    pumpGps();
    delay(5);
  }
  unsigned long waitDurationMs = millis() - waitStart;
  unsigned long totalDurationMs = durationSendMs + waitDurationMs;

  String statusLine = client.readStringUntil('\n');
  statusLine.trim();

  double sendSec = durationSendMs / 1000.0;
  double pureSpeedKBps = sendSec > 0 ? (bytesSent / 1024.0) / sendSec : 0.0;
  double totalSpeedKBps = (totalDurationMs > 0) ? (bytesSent / 1024.0) / (totalDurationMs / 1000.0) : 0.0;

  int pureInt = (int)pureSpeedKBps;
  int pureDec = (int)(fabs(pureSpeedKBps - (double)pureInt) * 10.0);
  int totInt = (int)totalSpeedKBps;
  int totDec = (int)(fabs(totalSpeedKBps - (double)totInt) * 10.0);

  Serial.printf("HTTP Status: %s | Wi-Fi Send: %lu ms (%d.%d KB/s) | Phone ACK: %lu ms | End-to-End: %d.%d KB/s\n",
                statusLine.c_str(), durationSendMs, pureInt, pureDec, waitDurationMs, totInt, totDec);

  bool success = (statusLine.indexOf("200") != -1 || statusLine.indexOf("201") != -1);
  if (success) {
    updateOLEDSyncProgress(filename, 100);
  } else {
    Serial.println(F("Server response not OK"));
  }

  client.stop();
  return success;
}

const char* getResetReasonStr(esp_reset_reason_t r) {
  switch(r) {
    case ESP_RST_POWERON: return "POWERON (Power-on event)";
    case ESP_RST_EXT: return "EXT (External pin reset)";
    case ESP_RST_SW: return "SW (Software restart via esp_restart)";
    case ESP_RST_PANIC: return "PANIC (Software exception / crash)";
    case ESP_RST_INT_WDT: return "INT_WDT (Interrupt watchdog)";
    case ESP_RST_TASK_WDT: return "TASK_WDT (Task watchdog)";
    case ESP_RST_WDT: return "WDT (Other watchdog)";
    case ESP_RST_DEEPSLEEP: return "DEEPSLEEP";
    case ESP_RST_BROWNOUT: return "BROWNOUT (Voltage drop / Brownout reset)";
    case ESP_RST_SDIO: return "SDIO";
    default: return "UNKNOWN";
  }
}

void stopEspNow() {
  if (isEspNowActive) {
    esp_now_deinit();
    isEspNowActive = false;
  }
}

void ensureEspNowActive(bool keepAp) {
  if (keepAp) {
    WiFi.mode(WIFI_AP_STA);
  } else {
    WiFi.mode(WIFI_STA);
    WiFi.disconnect();
    delay(20);
  }

  // Modem sleep MUST stay enabled if Bluetooth controller has been loaded
  WiFi.setSleep(btEverStarted);
  WiFi.setTxPower(WIFI_POWER_8_5dBm);

  if (!keepAp) {
    esp_wifi_set_promiscuous(true);
    esp_wifi_set_channel(ESPNOW_WIFI_CHANNEL, WIFI_SECOND_CHAN_NONE);
    esp_wifi_set_promiscuous(false);
  }

  if (!isEspNowActive) {
    if (esp_now_init() == ESP_OK) {
      esp_now_register_recv_cb(onPilotDataRecv);
      esp_now_peer_info_t peerInfo = {};
      memset(&peerInfo, 0, sizeof(peerInfo));
      memset(peerInfo.peer_addr, 0xFF, 6);
      peerInfo.channel = 0; // Follow active Wi-Fi channel (ESPNOW_WIFI_CHANNEL)
      peerInfo.ifidx = WIFI_IF_STA;
      peerInfo.encrypt = false;
      if (esp_now_add_peer(&peerInfo) == ESP_OK) {
        isEspNowActive = true;
        Serial.printf("ESP-NOW active on ch %d (Pilot LED sync + remote control ready)\n", ESPNOW_WIFI_CHANNEL);
      } else {
        Serial.println(F("ESP-NOW failed to register broadcast peer!"));
      }
    } else {
      Serial.println(F("ESP-NOW initialization failed!"));
    }
  }
}

void setRadioMode(RadioMode mode, bool silent) {
  Serial.printf("[RADIO] setRadioMode transition: %d -> %d\n", (int)currentRadioMode, (int)mode);
  currentRadioMode = mode;
  bool wantAp = (mode == RADIO_AP);
  bool wantBt = (mode == RADIO_BT);

  // Manage AP state (lock AP to ESPNOW_WIFI_CHANNEL so Pilot ESP-NOW stays synced)
  if (wantAp && !isApActive) {
    Serial.println(F("Turning Wi-Fi AP ON (AP+STA for Pilot ESP-NOW)..."));
    WiFi.mode(WIFI_AP_STA);
    WiFi.softAP("R9-GPS-Logger", nullptr, ESPNOW_WIFI_CHANNEL);
    server.begin();
    isApActive = true;
  } else if (!wantAp && isApActive) {
    Serial.println(F("Turning Wi-Fi AP OFF..."));
    server.stop();
    WiFi.softAPdisconnect(true);
    isApActive = false;
  }

  // Manage BT state
  if (wantBt) {
    if (!btEverStarted) {
      Serial.println(F("Starting Bluetooth Classic (R9-GPS-Logger)..."));
      if (SerialBT.begin("R9-GPS-Logger")) {
        btEverStarted = true;
        isBtActive = true;
      } else {
        Serial.println(F("Bluetooth init failed"));
      }
    } else if (!isBtActive) {
      Serial.println(F("Resuming Bluetooth Classic advertising..."));
      esp_bt_gap_set_scan_mode(ESP_BT_CONNECTABLE, ESP_BT_GENERAL_DISCOVERABLE);
      isBtActive = true;
    }
  } else {
    if (isBtActive) {
      Serial.println(F("Pausing Bluetooth Classic radio..."));
      if (SerialBT.hasClient()) {
        SerialBT.disconnect();
      }
      esp_bt_gap_set_scan_mode(ESP_BT_NON_CONNECTABLE, ESP_BT_NON_DISCOVERABLE);
      isBtActive = false;
    }
  }

  // Keep ESP-NOW active across all normal modes so Pilot LED stays synchronized
  ensureEspNowActive(wantAp);

  Serial.printf("[RADIO] Mode %d active | Free heap: %u, Max block: %u\n",
                (int)currentRadioMode, ESP.getFreeHeap(), ESP.getMaxAllocHeap());

  // Update Status String and Visual Feedback
  switch (currentRadioMode) {
    case RADIO_OFF:
      radioStatusStr = "Radio: OFF";
      Serial.println(F("Radio Mode: OFF (WiFi & BT Disabled)"));
      if (!silent) { for (int i = 0; i < 2; i++) { setNeoPixel(255, 100, 0); delay(80); setNeoPixel(0, 0, 0); delay(80); } }
      break;
    case RADIO_AP:
      radioStatusStr = "Radio: AP (Web)";
      Serial.println(F("Radio Mode: AP (Web UI active at 192.168.4.1)"));
      if (!silent) { for (int i = 0; i < 2; i++) { setNeoPixel(0, 255, 255); delay(80); setNeoPixel(0, 0, 0); delay(80); } }
      break;
    case RADIO_MOCK_ESP_NOW:
      radioStatusStr = "Radio: MOCK SEND";
      Serial.println(F("Radio Mode: MOCK ESP-NOW (Transmitting speed delta to cockpit display)"));
      if (!silent) { for (int i = 0; i < 2; i++) { setNeoPixel(255, 255, 255); delay(80); setNeoPixel(0, 0, 0); delay(80); } }
      break;
    case RADIO_BT:
      radioStatusStr = "Radio: BT (Chrono)";
      Serial.println(F("Radio Mode: BT (RaceChrono SPP active)"));
      if (!silent) { for (int i = 0; i < 2; i++) { setNeoPixel(0, 0, 255); delay(80); setNeoPixel(0, 0, 0); delay(80); } }
      break;
  }
  ledNeedsRefresh = true;
}

void cycleRadioMode() {
  RadioMode nextMode = (RadioMode)((currentRadioMode + 1) % 4);
  setRadioMode(nextMode);
}

void sendMockTelemetry() {
  static uint16_t seqNum = 0;
  unsigned long now = millis();
  unsigned long cycleTime = now % MOCK_SPEED_PERIOD_MS;
  float phase = (float)cycleTime / (float)MOCK_SPEED_PERIOD_MS;

  // Triangle wave modulation from MOCK_SPEED_DELTA_MIN to MOCK_SPEED_DELTA_MAX and back
  if (phase < 0.5f) {
    float norm = phase / 0.5f;
    currentMockDelta = MOCK_SPEED_DELTA_MIN + norm * (MOCK_SPEED_DELTA_MAX - MOCK_SPEED_DELTA_MIN);
  } else {
    float norm = (phase - 0.5f) / 0.5f;
    currentMockDelta = MOCK_SPEED_DELTA_MAX - norm * (MOCK_SPEED_DELTA_MAX - MOCK_SPEED_DELTA_MIN);
  }

  CockpitTelemetryPacket pkt;
  pkt.magic = TELEMETRY_PACKET_MAGIC;
  pkt.seq = seqNum++;
  pkt.delta_speed_kmh = currentMockDelta;
  pkt.current_speed_kmh = 100.0f + currentMockDelta;
  pkt.ref_speed_kmh = 100.0f;
  pkt.flags = 0x01; // Bit 0: Mock telemetry frame
  pkt.reserved = 0;

  uint8_t broadcastAddr[6] = {0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF};
  esp_now_send(broadcastAddr, (uint8_t*)&pkt, sizeof(pkt));
}

void mockTelemetryTask(void *pvParameters) {
  TickType_t xLastWakeTime = xTaskGetTickCount();
  const TickType_t xFrequency = pdMS_TO_TICKS(MOCK_SEND_INTERVAL_MS);
  while (true) {
    if (currentRadioMode == RADIO_MOCK_ESP_NOW && isEspNowActive) {
      sendMockTelemetry();
    }
    vTaskDelayUntil(&xLastWakeTime, xFrequency);
  }
}

void sendTelegramMessage(String text) {
  if (!appConfig.telegram_send_message) {
    Serial.println(F("Telegram: Notifications disabled (telegram_send_message = false)."));
    return;
  }

  if (strlen(TELEGRAM_BOT_TOKEN) == 0 || strcmp(TELEGRAM_BOT_TOKEN, "<YOUR_TELEGRAM_BOT_TOKEN>") == 0) {
    Serial.println(F("Telegram: No valid bot token configured."));
    return;
  }

  Serial.printf("Sending Telegram notification: %s\n", text.c_str());
  updateOLED("SYNC: Telegram...");

  WiFiClientSecure client;
  client.setInsecure();
  client.setTimeout(10); // 10s timeout to prevent long hangs if hotspot has no WAN

  if (client.connect("api.telegram.org", 443)) {
    String payload = "{\"chat_id\":\"" + String(TELEGRAM_CHAT_ID) + "\",\"text\":\"" + text + "\"}";
    client.println("POST /bot" + String(TELEGRAM_BOT_TOKEN) + "/sendMessage HTTP/1.1");
    client.println("Host: api.telegram.org");
    client.println("Content-Type: application/json");
    client.print("Content-Length: ");
    client.println(payload.length());
    client.println("Connection: close");
    client.println();
    client.print(payload);

    unsigned long start = millis();
    while (client.connected() && millis() - start < 4000) {
      pumpGps();
      if (client.available()) {
        client.read();
      } else {
        delay(10);
      }
    }
    client.stop();
    Serial.println(F("Telegram notification sent successfully."));
  } else {
    Serial.println(F("Telegram: Failed to connect to api.telegram.org (check hotspot internet connectivity)"));
  }
}

void notifyPilotSyncStarting() {
  isSyncing = true;
  if (isEspNowActive) {
    // Send 3 redundant packets before leaving Channel 1 so Pilot enters purple "Syncing..." mode
    for (int i = 0; i < 3; i++) {
      sendPilotLedState(255, 0, 255);
      delay(15);
    }
  }
}

void syncAllLogs(bool isWarmReboot) {
  enum SyncOutcome {
    SYNC_WIFI_FAIL,
    SYNC_NO_FILES,
    SYNC_OK,
    SYNC_ERROR
  };
  SyncOutcome outcome = SYNC_OK;

  updateOLED("SYNC: Starting...");
  Serial.println(F("Starting SYNC upload sequence..."));

  RadioMode prevRadioMode = currentRadioMode;
  notifyPilotSyncStarting();

  if (!isWarmReboot) {
    // If running in-place, pause current AP or ESP-NOW if running
    if (isApActive) {
      server.stop();
      WiFi.softAPdisconnect(true);
      isApActive = false;
    }
    if (isEspNowActive) {
      stopEspNow();
    }
  }

  Serial.println(F("Attempting to connect to Hotspot for SYNC..."));
  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false); // Disable 802.11 modem sleep to maximize bulk transfer throughput
  WiFi.begin(HOTSPOT_SSID, HOTSPOT_PASSWORD);
  
  unsigned long startAttempt = millis();
  bool wifiBlink = false;
  while (WiFi.status() != WL_CONNECTED && millis() - startAttempt < 15000) {
    wifiBlink = !wifiBlink;
    setNeoPixel(wifiBlink ? 255 : 0, 0, wifiBlink ? 255 : 0); // Fast Purple blink = Connecting to Hotspot
    delayWithGps(150);
    Serial.print(".");
  }
  Serial.println();

  if (WiFi.status() != WL_CONNECTED) {
    setPersistentStatus("Sync Failed (WiFi)");
    updateOLED("SYNC: WiFi Failed");
    Serial.println(F("Not connected to Hotspot. Skipping SYNC."));
    outcome = SYNC_WIFI_FAIL;
  } else {
    Serial.print(F("Hotspot connected. ESP32 IP: "));
    Serial.print(WiFi.localIP());
    Serial.print(F(", Gateway IP: "));
    Serial.println(WiFi.gatewayIP());

    updateOLED("SYNC: Connected!");
    setNeoPixel(255, 0, 255);

    // Single Pass: Collect all unsynced log files (ignoring _SYNCED, _NOFIX, and _EMPTY)
    updateOLED("SYNC: Scanning...");
    std::vector<String> filesToSync;
    std::vector<String> emptyFiles;
    File scanRoot = SD.open("/");
    File scanFile = scanRoot.openNextFile();
    while (scanFile) {
      pumpGps();
      if (!scanFile.isDirectory()) {
        String fname = String(scanFile.name());
        if (!fname.startsWith("/")) fname = "/" + fname;
        if (fname.startsWith("/log_") &&
            fname.indexOf("_SYNCED") == -1 &&
            fname.indexOf("_NOFIX") == -1 &&
            fname.indexOf("_EMPTY") == -1) {
          if (scanFile.size() == 0) {
            emptyFiles.push_back(fname);
          } else {
            filesToSync.push_back(fname);
          }
        }
      }
      scanFile.close();
      scanFile = scanRoot.openNextFile();
    }
    scanRoot.close();

    // Tag any 0-byte leftover logs (e.g. from unexpected power loss) as _EMPTY so they never break sync
    for (const String& emptyName : emptyFiles) {
      String tagged = emptyName;
      if (tagged.endsWith(".txt")) {
        tagged.replace(".txt", "_EMPTY.txt");
      } else {
        tagged += "_EMPTY";
      }
      if (SD.rename(emptyName, tagged)) {
        Serial.println("Skipped empty 0-byte log and renamed to: " + tagged);
      } else {
        Serial.println("Skipped empty 0-byte log (rename failed): " + emptyName);
      }
    }

    // Sort newest-first: timestamped /log_YYYYMMDD_... files first (descending), then fallback /log_N... files (descending)
    auto isTimestampedLog = [](const String& name) -> bool {
      if (name.length() < 14) return false;
      for (int i = 5; i < 13; i++) {
        if (!isDigit(name[i])) return false;
      }
      return name[13] == '_';
    };
    std::sort(filesToSync.begin(), filesToSync.end(), [&](const String& a, const String& b) {
      bool aTs = isTimestampedLog(a);
      bool bTs = isTimestampedLog(b);
      if (aTs != bTs) return aTs; // Timestamped logs always sync before fallback counter logs
      return a > b; // Descending (most recent first)
    });

    int totalToSync = (int)filesToSync.size();

    if (totalToSync == 0) {
      setPersistentStatus("Sync: No new files");
      updateOLED("SYNC: No files.");
      Serial.println(F("No new sessions to sync."));
      if (appConfig.telegram_send_message && appConfig.telegram_send_if_empty) {
        sendTelegramMessage("No new sessions to sync.");
      }
      outcome = SYNC_NO_FILES;
    } else {
      int attemptedCount = 0;
      int syncedCount = 0;
      bool anyFailed = false;

      for (const String& fname : filesToSync) {
        pumpGps();
        attemptedCount++;
        String msg = "Syncing: " + String(attemptedCount) + "/" + String(totalToSync);
        updateOLED(msg);

        bool success = true;
        if (appConfig.telegram_send_log) {
          success = uploadSingleFile(fname);
        } else {
          Serial.println("Skipping upload due to config, just renaming: " + fname);
        }

        if (success) {
          syncedCount++;
          String newName = fname;
          newName.replace(".txt", "_SYNCED.txt");
          if (SD.rename(fname, newName)) {
            Serial.println("Success! Renamed to: " + newName);
            // 2x fast Green = Single file uploaded OK
            blinkLed(0, 255, 0, 2, 100, 100);
          } else {
            Serial.println("Error: Failed to rename file: " + fname);
          }
        } else {
          Serial.println("Upload failed for: " + fname);
          anyFailed = true;
          // 3x fast Red = Single file failed
          blinkLed(255, 0, 0, 3, 100, 100);
          setPersistentStatus("Sync Failed (" + String(syncedCount) + "/" + String(totalToSync) + ")");
        }
      }

      if (!anyFailed) {
        setPersistentStatus("Sync OK (" + String(syncedCount) + "/" + String(totalToSync) + ")");
        updateOLED("SYNC: Finished!");
        if (appConfig.telegram_send_message) {
          sendTelegramMessage("Successfully synced " + String(syncedCount) + " session(s).");
        }
        outcome = SYNC_OK;
      } else {
        if (appConfig.telegram_send_message) {
          sendTelegramMessage("Sync finished with errors: synced " + String(syncedCount) + "/" + String(totalToSync) + " session(s).");
        }
        outcome = SYNC_ERROR;
      }
    }
  }

  // Safely tear down Hotspot STA Wi-Fi and restore ESP-NOW on Channel 1 BEFORE playing final result blinks
  // so the Pilot mirrors the exact Sync OK / No Files / Error confirmation pattern!
  WiFi.setAutoReconnect(false);
  WiFi.disconnect(true, false);
  WiFi.mode(WIFI_OFF);
  delay(50);

  isSyncing = false;
  ensureEspNowActive(false);
  delayWithGps(50);

  switch (outcome) {
    case SYNC_WIFI_FAIL:
      // 4x fast Yellow = Wi-Fi Hotspot connection failed
      blinkLed(255, 200, 0, 4, 150, 150);
      delayWithGps(400);
      break;
    case SYNC_NO_FILES:
      // 2x slow Cyan/Teal = Connected OK, no new files to sync
      blinkLed(0, 255, 180, 2, 250, 200);
      delayWithGps(300);
      break;
    case SYNC_OK:
      // 3x long bright Green = Entire sync completed successfully
      blinkLed(0, 255, 0, 3, 250, 150);
      break;
    case SYNC_ERROR:
      // 3x alternating Red <-> Purple = Sync finished with errors
      blinkLedAlt(255, 0, 0, 255, 0, 255, 3, 200);
      break;
  }

  if (isWarmReboot) {
    Serial.println(F("Sync complete. Warm rebooting back to normal mode..."));
    ESP.restart();
  } else {
    Serial.println(F("In-place sync complete. Restoring previous radio state..."));
    setRadioMode(prevRadioMode, true);
    pumpGps();
    updateOLED();
    Serial.println(F("In-place sync finished. Peripherals and GPS intact!"));
  }
}

// ---------------------------------------------------------
// Logging Control
// ---------------------------------------------------------
bool mountSD() {
  const uint32_t freqs[] = {40000000, 20000000, 4000000};
  for (uint32_t freq : freqs) {
    SD.end();
    if (SD.begin(5, SPI, freq)) {
      sdMounted = true;
      Serial.printf("SD mounted successfully at %lu MHz\n", (unsigned long)(freq / 1000000));
      return true;
    }
    Serial.printf("SD mount failed at %lu MHz, retrying lower speed...\n", (unsigned long)(freq / 1000000));
  }
  sdMounted = false;
  Serial.println(F("ERROR: Failed to mount SD card at all SPI frequencies!"));
  return false;
}

void startLogging() {
  if (isLogging) return;

  if (!sdMounted) {
    Serial.println(F("SD not mounted, attempting remount before logging..."));
    if (!mountSD()) {
      setPersistentStatus("ERR: No SD Card!");
      // 4x fast Red = SD error
      blinkLed(255, 0, 0, 4, 80, 80);
      return;
    }
  }
  
  // Generate filename based on GPS time or a simple counter if invalid
  bool hasValidDate = gps.date.isValid() && gps.time.isValid() &&
                      gps.date.year() >= 2024 &&
                      gps.date.month() >= 1 && gps.date.month() <= 12 &&
                      gps.date.day() >= 1 && gps.date.day() <= 31;
  bool usedDateName = false;
  if (hasValidDate) {
    struct tm t = {0};
    t.tm_year = gps.date.year() - 1900;
    t.tm_mon = gps.date.month() - 1;
    t.tm_mday = gps.date.day();
    t.tm_hour = gps.time.hour();
    t.tm_min = gps.time.minute();
    t.tm_sec = gps.time.second();
    time_t epoch = mktime(&t);
    if (epoch != (time_t)-1) {
      epoch += (time_t)(appConfig.timezone_offset * 3600.0);
      struct tm *loc = gmtime(&epoch);
      if (loc != nullptr) {
        char filename[32];
        snprintf(filename, sizeof(filename), "/log_%04d%02d%02d_%02d%02d%02d.txt",
                 loc->tm_year + 1900, loc->tm_mon + 1, loc->tm_mday,
                 loc->tm_hour, loc->tm_min, loc->tm_sec);
        currentFileName = String(filename);
        usedDateName = true;
      }
    }
  }
  if (!usedDateName) {
    // Fallback: find next available counter
    int counter = 1;
    do {
      currentFileName = "/log_" + String(counter) + ".txt";
      counter++;
    } while (SD.exists(currentFileName) && counter < 1000);
  }

  logFile = SD.open(currentFileName, FILE_APPEND);
  if (!logFile) {
    Serial.printf("Failed to open %s for appending\n", currentFileName.c_str());
    setPersistentStatus("ERR: SD Open Fail");
    // 4x fast Red = SD open error
    blinkLed(255, 0, 0, 4, 80, 80);
    return;
  }
  
  setPersistentStatus("");
  logStartTime = millis();
  lastLogFlushTime = logStartTime;
  bytesSinceLastFlush = 0;
  sessionHadValidFix = gps.location.isValid();
  isLogging = true;
  Serial.print(F("Started logging to "));
  Serial.println(currentFileName);
  // 3x fast Red = Recording STARTED confirmation
  blinkLed(255, 0, 0, 3, 90, 70);
}

void stopLogging() {
  if (!isLogging) return;
  size_t finalSize = 0;
  if (logFile) {
    logFile.flush();
    finalSize = logFile.size();
    logFile.close();
  }
  bytesSinceLastFlush = 0;
  isLogging = false;
  
  unsigned long duration = (millis() - logStartTime) / 1000;
  String newFileName = currentFileName;
  String suffix;
  if (finalSize == 0) {
    suffix = "_D" + String(duration) + "_EMPTY.txt";
  } else if (!sessionHadValidFix) {
    suffix = "_D" + String(duration) + "_NOFIX.txt";
  } else {
    suffix = "_D" + String(duration) + ".txt";
  }
  newFileName.replace(".txt", suffix);
  
  if (SD.rename(currentFileName, newFileName)) {
      Serial.print(F("Renamed log to include duration: "));
      Serial.println(newFileName);
      currentFileName = newFileName; // Update global so the sync button finds it
  } else {
      Serial.println(F("Failed to rename file for duration."));
  }

  if (finalSize == 0) {
    setPersistentStatus("Log empty (0 bytes)");
    Serial.println(F("Stopped logging (0 bytes written; tagged _EMPTY and excluded from auto-sync)."));
    blinkLed(255, 160, 0, 3, 200, 120);
  } else if (!sessionHadValidFix) {
    setPersistentStatus("Log saved (No GPS fix)");
    Serial.println(F("Stopped logging (no GPS fix acquired; tagged _NOFIX and excluded from auto-sync)."));
    // 3x Orange/Yellow = Stopped, saved with NO GPS fix
    blinkLed(255, 160, 0, 3, 200, 120);
  } else {
    Serial.println(F("Stopped logging. (Press SYNC button to upload)"));
    // 2x long Green = Stopped & saved cleanly with valid GPS fix
    blinkLed(0, 255, 0, 2, 280, 150);
  }
}

// ---------------------------------------------------------
// Web Server Handlers
// ---------------------------------------------------------
void handleRoot() {
  server.sendHeader("Connection", "close");
  server.sendHeader("Content-Encoding", "gzip");
  server.sendHeader("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0");
  server.send_P(200, "text/html", (const char*)INDEX_HTML_GZ, sizeof(INDEX_HTML_GZ));
}

void handleGetState() {
  server.sendHeader("Connection", "close");
  String json = "{\"isLogging\":";
  json += (isLogging ? "true" : "false");
  json += ",\"rate\":";
  json += String(currentGpsRate);
  json += "}";
  unsigned long start = millis();
  while (server.client().availableForWrite() < json.length() + 200) {
    if (millis() - start > 2000) break;
    delay(5);
  }
  server.send(200, "application/json", json);
}

void handleStart() {
  startLogging();
  server.sendHeader("Connection", "close");
  server.send(200, "text/plain", "OK");
}

void handleStop() {
  stopLogging();
  server.sendHeader("Connection", "close");
  server.send(200, "text/plain", "OK");
}

void handleSetRate() {
  server.sendHeader("Connection", "close");
  if (server.hasArg("v")) {
    int rate = server.arg("v").toInt();
    if (rate == 1 || rate == 5 || rate == 10) {
      currentGpsRate = rate;
      appConfig.log_frequency_hz = currentGpsRate;
      saveConfig();
      myGNSS.setNavigationFrequency(currentGpsRate);
      Serial.print(F("GPS Rate set to: "));
      Serial.print(currentGpsRate);
      Serial.println(F(" Hz"));
      server.send(200, "text/plain", "OK");
      return;
    }
  }
  server.send(400, "text/plain", "Bad Request");
}

void handleGetSettings() {
  server.sendHeader("Connection", "close");
  StaticJsonDocument<512> doc;
  doc["bluetooth"]["stream"] = appConfig.bt_stream;
  doc["logging"]["frequency_hz"] = appConfig.log_frequency_hz;
  doc["logging"]["timezone_offset"] = appConfig.timezone_offset;
  doc["telegram"]["send_log"] = appConfig.telegram_send_log;
  doc["telegram"]["send_message"] = appConfig.telegram_send_message;
  doc["telegram"]["send_if_empty"] = appConfig.telegram_send_if_empty;
  String json;
  serializeJson(doc, json);
  unsigned long start = millis();
  while (server.client().availableForWrite() < json.length() + 200) {
    if (millis() - start > 2000) break;
    delay(5);
  }
  server.send(200, "application/json", json);
}

void handlePostSettings() {
  if (server.hasArg("plain")) {
    String body = server.arg("plain");
    StaticJsonDocument<512> doc;
    DeserializationError error = deserializeJson(doc, body);
    if (!error) {
      if (doc["bluetooth"].containsKey("stream")) {
        appConfig.bt_stream = doc["bluetooth"]["stream"];
      }
      if (doc["logging"].containsKey("frequency_hz")) {
        int newRate = doc["logging"]["frequency_hz"];
        if (newRate == 1 || newRate == 5 || newRate == 10) {
          appConfig.log_frequency_hz = newRate;
          currentGpsRate = newRate;
          myGNSS.setNavigationFrequency(currentGpsRate);
        }
      }
      if (doc["logging"].containsKey("timezone_offset")) {
        appConfig.timezone_offset = doc["logging"]["timezone_offset"];
      }
      if (doc.containsKey("telegram")) {
        if (doc["telegram"].containsKey("send_log")) {
          appConfig.telegram_send_log = doc["telegram"]["send_log"];
        }
        if (doc["telegram"].containsKey("send_message")) {
          appConfig.telegram_send_message = doc["telegram"]["send_message"];
        }
        if (doc["telegram"].containsKey("send_if_empty")) {
          appConfig.telegram_send_if_empty = doc["telegram"]["send_if_empty"];
        }
      }
      saveConfig();
      server.sendHeader("Connection", "close");
      server.send(200, "text/plain", "OK");
      return;
    }
  }
  server.send(400, "text/plain", "Bad Request");
}


void handleGetFiles() {
  String json = "[";
  json.reserve(2048);
  File root = SD.open("/");
  File file = root.openNextFile();
  bool first = true;
  
  while (file) {
    if (!file.isDirectory()) {
      const char* name = file.name();
      size_t len = strlen(name);
      if (len >= 4 && strcasecmp(name + len - 4, ".txt") == 0) {
        if (!first) json += ",";
        json += "{\"name\":\"";
        json += name;
        json += "\",\"size\":";
        json += String(file.size());
        json += "}";
        first = false;
      }
    }
    file.close();
    file = root.openNextFile();
  }
  root.close();
  json += "]";
  
  server.sendHeader("Connection", "close");
  server.send(200, "application/json", json);
}

void handleDeleteFile() {
  server.sendHeader("Connection", "close");
  if (server.hasArg("file")) {
    String filename = server.arg("file");
    // Ensure filename starts with /
    if (!filename.startsWith("/")) filename = "/" + filename;
    
    // Don't delete the file we're currently writing to
    if (isLogging && filename == currentFileName) {
      server.send(400, "text/plain", "Cannot delete active log");
      return;
    }
    
    if (SD.remove(filename)) {
      server.send(200, "text/plain", "OK");
    } else {
      server.send(500, "text/plain", "Delete failed");
    }
  } else {
    server.send(400, "text/plain", "Missing file param");
  }
}

void handleDownload() {
  if (server.hasArg("file")) {
    String filename = server.arg("file");
    if (!filename.startsWith("/")) filename = "/" + filename;
    
    File downloadFile = SD.open(filename, "r");
    if (downloadFile) {
      server.sendHeader("Content-Disposition", "attachment; filename=\"" + filename.substring(1) + "\"");
      
      // Setting Content-Length disables chunked transfer encoding (huge speedup)
      server.setContentLength(downloadFile.size());
      
      // Use highly optimized internal LwIP stream method
      size_t sent = server.streamFile(downloadFile, "application/octet-stream");
      Serial.print(F("Sent bytes: "));
      Serial.println(sent);
      
      downloadFile.close();
      return;
    }
  }
  server.send(404, "text/plain", "File Not Found");
}

// ---------------------------------------------------------
// OLED Update Helper
// ---------------------------------------------------------
void updateOLED(String customMessage) {
  u8g2.clearBuffer();
  u8g2.setFont(u8g2_font_ncenB08_tr);
  
  char buf[64];
  // Line 1: Sats & Rate
  snprintf(buf, sizeof(buf), "Sats: %d   %dHz", gps.satellites.value(), currentGpsRate);
  u8g2.drawStr(0, 10, buf);
  
  // Line 2: Accuracy (HDOP)
  if (gps.location.isValid()) {
    double hdopVal = gps.hdop.hdop();
    int h_int = (int)hdopVal;
    int h_dec = (int)(fabs(hdopVal - (double)h_int) * 10.0);
    snprintf(buf, sizeof(buf), "HDOP: %d.%d", h_int, h_dec);
    u8g2.drawStr(0, 25, buf);
  } else {
    u8g2.drawStr(0, 25, "Waiting for fix...");
  }
  
  // Line 3: Radio / Sync Status
  if (currentRadioMode == RADIO_MOCK_ESP_NOW) {
    char mockBuf[32];
    int d_int = (int)currentMockDelta;
    int d_dec = (int)(fabsf(currentMockDelta - (float)d_int) * 10.0f);
    if (currentMockDelta < 0.0f && d_int == 0) {
      snprintf(mockBuf, sizeof(mockBuf), "MOCK: -0.%d km/h", d_dec);
    } else {
      snprintf(mockBuf, sizeof(mockBuf), "MOCK: %+d.%d km/h", d_int, d_dec);
    }
    u8g2.drawStr(0, 40, mockBuf);
  } else {
    u8g2.drawStr(0, 40, radioStatusStr.c_str());
  }
  
  // Line 4: Logging Status or Custom Sync Status
  if (customMessage != "") {
    u8g2.drawStr(0, 55, customMessage.c_str());
  } else {
    if (isLogging) {
      unsigned long duration = (millis() - logStartTime) / 1000;
      int m = duration / 60;
      int s = duration % 60;
      char durBuf[32];
      snprintf(durBuf, sizeof(durBuf), "Logging... %02d:%02d", m, s);
      u8g2.drawStr(0, 55, durBuf);
    } else if (persistentStatus != "") {
      u8g2.drawStr(0, 55, persistentStatus.c_str());
    } else {
      u8g2.drawStr(0, 55, "Ready");
    }
  }
  
  
  // Button Feedback Dot
  bool anyPressed = false;
  if (digitalRead(BOOT_BUTTON) == LOW) anyPressed = true;
  int p1 = getPinForButton(appConfig.btn_start_stop);
  int p2 = getPinForButton(appConfig.btn_rate);
  int p3 = getPinForButton(appConfig.btn_sync);
  int p4 = getPinForButton(appConfig.btn_wifi);
  if (p1 >= 0 && digitalRead(p1) == LOW) anyPressed = true;
  if (p2 >= 0 && digitalRead(p2) == LOW) anyPressed = true;
  if (p3 >= 0 && digitalRead(p3) == LOW) anyPressed = true;
  if (p4 >= 0 && digitalRead(p4) == LOW) anyPressed = true;
  
  if (anyPressed) {
    u8g2.drawDisc(120, 6, 4); // Top right corner dot
  }
  
  u8g2.sendBuffer();

}

// ---------------------------------------------------------
// Setup
// ---------------------------------------------------------
void setup() {
  if (syncMagic != 0xDEADBEEF) {
    syncMagic = 0xDEADBEEF;
    bootIntoSync = false;
  }

  // Setup NeoPixel
  pixels.begin();
  pixels.setBrightness(NEOPIXEL_BRIGHTNESS);
  setNeoPixel(0, 0, 255); // BLUE = Booting

  // Initialize OLED and show welcome screen immediately (if enabled)
  u8g2.begin();
#if SPLASH_DURATION_MS > 0
  if (!bootIntoSync) {
    u8g2.clearBuffer();
    u8g2.drawXBMP(0, 0, SPLASH_WIDTH, SPLASH_HEIGHT, splash_bitmap);
    u8g2.sendBuffer();
    splashStartTime = millis();
    splashActive = true;
  }
#endif

  // Setup Buttons
  pinMode(BOOT_BUTTON, INPUT_PULLUP);
  // Custom button pins are initialized after loading config from SD

  Serial.begin(115200);
  Serial.println(F("Starting GPS Logger (Milestone 5)..."));
  esp_reset_reason_t rstReason = esp_reset_reason();
  Serial.printf("Reset reason: %d [%s]\n", (int)rstReason, getResetReasonStr(rstReason));

  // Initialize SD with automatic SPI speed fallback (40MHz -> 20MHz -> 4MHz)
  if (!mountSD()) {
    setPersistentStatus("ERR: No SD Card!");
  } else {
    loadConfig();
    currentGpsRate = appConfig.log_frequency_hz;
  }
  
  // ALWAYS initialize pins so they don't float and trigger false button presses
  auto initPin = [](int p) { if(p >= 0) pinMode(p, INPUT_PULLUP); };
  initPin(getPinForButton(appConfig.btn_start_stop));
  initPin(getPinForButton(appConfig.btn_rate));
  initPin(getPinForButton(appConfig.btn_sync));
  initPin(getPinForButton(appConfig.btn_wifi));

  Serial.printf("[BUTTON CONFIG] Start/Stop: GPIO %d, Rate: GPIO %d, Sync: GPIO %d, Wifi/Radio: GPIO %d\n",
                getPinForButton(appConfig.btn_start_stop),
                getPinForButton(appConfig.btn_rate),
                getPinForButton(appConfig.btn_sync),
                getPinForButton(appConfig.btn_wifi));

  if (bootIntoSync) {
    bootIntoSync = false;
    Serial.println(F("Booted into clean SYNC mode!"));
    syncAllLogs(true); // Upload and reboot cleanly
  }

  // GPS Setup
  gpsSerial.setRxBufferSize(8192); // Increased to 8KB to buffer ~13s of 10Hz NMEA during WiFi file uploads
  gpsSerial.begin(9600, SERIAL_8N1, RXD2, TXD2);
  
  if (myGNSS.begin(gpsSerial)) {
    myGNSS.setSerialRate(115200); 
    delay(100);
  }
  gpsSerial.updateBaudRate(115200);
  
  if (myGNSS.begin(gpsSerial)) {
    Serial.println(F("Connected to GPS at 115200 baud successfully!"));
    // Default to 10Hz for high precision
    myGNSS.setNavigationFrequency(currentGpsRate); 
    myGNSS.saveConfiguration();
    Serial.print(F("GPS configured for "));
    Serial.print(currentGpsRate);
    Serial.println(F(" Hz"));
  } else {
    Serial.println(F("Error: Could not communicate with GPS at 115200 baud."));
  }

  // Web AP and BT default to OFF, while Pilot ESP-NOW link is active from boot
  isApActive = false;
  isBtActive = false;
  btEverStarted = false;
  currentRadioMode = RADIO_OFF;
  radioStatusStr = "Radio: OFF";
  ensureEspNowActive(false);
  sendPilotLedState(lastLedR, lastLedG, lastLedB);
  Serial.println(F("AP/BT default to OFF (Pilot ESP-NOW link active). Press Button 2 (GPIO 27) to cycle: AP -> MOCK -> BT -> OFF."));

  // Web Server Routing
  server.on("/", handleRoot);
  server.on("/api/state", handleGetState);
  server.on("/api/start", HTTP_POST, handleStart);
  server.on("/api/stop", HTTP_POST, handleStop);
  server.on("/api/rate", HTTP_POST, handleSetRate);
  server.on("/api/settings", HTTP_GET, handleGetSettings);
  server.on("/api/settings", HTTP_POST, handlePostSettings);
  server.on("/api/files", handleGetFiles);
  server.on("/api/delete", HTTP_POST, handleDeleteFile);
  server.on("/api/download", HTTP_GET, handleDownload);
  // server.begin() will be called when user toggles AP ON!
  
  if (!splashActive) {
    updateOLED();
  }
  
  // Dedicated background task for high-precision 10Hz ESP-NOW telemetry
  xTaskCreatePinnedToCore(mockTelemetryTask, "mock_telemetry", 2048, NULL, 2, NULL, 0);

  Serial.println(F("======================================="));
  Serial.println(F("R9 GPS Logger - Milestone 5"));
  Serial.println(F("WiFi: R9-GPS-Logger (Open)"));
  Serial.println(F("Web UI: http://192.168.4.1/"));
  Serial.println(F("======================================="));
}

// ---------------------------------------------------------
// Main Loop
// ---------------------------------------------------------
void loop() {
  bool forceOledUpdate = false;
  if (isApActive) {
    server.handleClient();
  }

  // Serial debug commands
  while (Serial.available()) {
    char c = Serial.read();
    if (c == '2' || c == 'r') {
      Serial.println(F("[SERIAL CMD] Simulating Button 2 (Radio cycle)..."));
      cycleRadioMode();
      forceOledUpdate = true;
    } else if (c == '1' || c == 's') {
      Serial.println(F("[SERIAL CMD] Simulating Button 1 (Sync)..."));
      syncAllLogs(false);
      forceOledUpdate = true;
    } else if (c == '4' || c == 'l') {
      Serial.println(F("[SERIAL CMD] Simulating Button 4 (Start/Stop logging)..."));
      if (isLogging) stopLogging(); else startLogging();
      forceOledUpdate = true;
    } else if (c == '3') {
      Serial.println(F("[SERIAL CMD] Simulating Button 3 (Rate toggle)..."));
      if (currentGpsRate == 1) currentGpsRate = 5;
      else if (currentGpsRate == 5) currentGpsRate = 10;
      else currentGpsRate = 1;
      appConfig.log_frequency_hz = currentGpsRate;
      saveConfig();
      myGNSS.setNavigationFrequency(currentGpsRate);
      forceOledUpdate = true;
    } else if (c == 'c' || c == '?') {
      Serial.printf("[STATUS] RadioMode: %d, AP: %d, BT: %d, btEverStarted: %d, ESP-NOW: %d\n",
                    currentRadioMode, isApActive, isBtActive, btEverStarted, isEspNowActive);
      Serial.printf("[PINS] StartStop: %d, Rate: %d, Sync: %d, Wifi: %d\n",
                    getPinForButton(appConfig.btn_start_stop),
                    getPinForButton(appConfig.btn_rate),
                    getPinForButton(appConfig.btn_sync),
                    getPinForButton(appConfig.btn_wifi));
    }
  }

  // 1. Handle BOOT Button (Toggle Start/Stop)
  int reading = digitalRead(BOOT_BUTTON);
  if (reading != lastButtonState) {
    lastDebounceTime = millis();
  }
  if ((millis() - lastDebounceTime) > debounceDelay) {
    static int buttonState = HIGH;
    if (reading != buttonState) {
      buttonState = reading;
      forceOledUpdate = true;
      if (buttonState == LOW) { // Button was just pressed
        Serial.println(F("[BTN TRIGGER] BOOT button (GPIO 0) pressed!"));
        if (isLogging) stopLogging();
        else startLogging();
      }
    }
  }
  lastButtonState = reading;

  // 1b. Handle External Start/Stop Button
  int extPin = getPinForButton(appConfig.btn_start_stop);
  int extReading = extPin >= 0 ? digitalRead(extPin) : HIGH;
  if (extReading != lastExtButtonState) {
    lastExtDebounceTime = millis();
  }
  if ((millis() - lastExtDebounceTime) > debounceDelay) {
    static int extButtonState = HIGH;
    if (extReading != extButtonState) {
      extButtonState = extReading;
      forceOledUpdate = true;
      if (extButtonState == LOW) { // Button was just pressed
        Serial.printf("[BTN TRIGGER] Start/Stop button (GPIO %d) pressed!\n", extPin);
        if (isLogging) stopLogging();
        else startLogging();
      }
    }
  }
  lastExtButtonState = extReading;

  // 1c. Handle Rate Toggle Button
  int ratePin = getPinForButton(appConfig.btn_rate);
  int rateReading = ratePin >= 0 ? digitalRead(ratePin) : HIGH;
  if (rateReading != lastRateButtonState) {
    lastRateDebounceTime = millis();
  }
  if ((millis() - lastRateDebounceTime) > debounceDelay) {
    static int rateButtonState = HIGH;
    if (rateReading != rateButtonState) {
      rateButtonState = rateReading;
      forceOledUpdate = true;
      if (rateButtonState == LOW) { // Button was just pressed
        Serial.printf("[BTN TRIGGER] Rate toggle button (GPIO %d) pressed!\n", ratePin);
        setPersistentStatus("");
        
        if (currentGpsRate == 1) currentGpsRate = 5;
        else if (currentGpsRate == 5) currentGpsRate = 10;
        else currentGpsRate = 1;
        
        appConfig.log_frequency_hz = currentGpsRate;
        saveConfig();
        
        myGNSS.setNavigationFrequency(currentGpsRate);
        Serial.print(F("GPS Rate toggled to: "));
        Serial.print(currentGpsRate);
        Serial.println(F(" Hz"));

        // White blinks = GPS rate tier (1x = 1Hz, 2x = 5Hz, 3x = 10Hz)
        int rateBlinks = (currentGpsRate == 1) ? 1 : (currentGpsRate == 5 ? 2 : 3);
        blinkLed(255, 255, 255, rateBlinks, 140, 140);
        
        // Force OLED update on rate change
        lastDebugTime = 0; 
      }
    }
  }
  lastRateButtonState = rateReading;

  // 1d. Handle SYNC Button
  int syncPin = getPinForButton(appConfig.btn_sync);
  int syncReading = syncPin >= 0 ? digitalRead(syncPin) : HIGH;
  if (syncReading != lastSyncButtonState) {
    lastSyncDebounceTime = millis();
  }
  if ((millis() - lastSyncDebounceTime) > debounceDelay) {
    static int syncButtonState = HIGH;
    if (syncReading != syncButtonState) {
      syncButtonState = syncReading;
      forceOledUpdate = true;
      if (syncButtonState == LOW) { // Button was just pressed
        Serial.printf("[BTN TRIGGER] Sync button (GPIO %d) pressed! (btEverStarted=%d)\n", syncPin, (int)btEverStarted);
        if (!isLogging) {
          if (btEverStarted) {
            Serial.println(F("Bluetooth was active; performing warm reboot into clean SYNC mode..."));
            notifyPilotSyncStarting();
            bootIntoSync = true;
            updateOLED("SYNC: Rebooting...");
            delay(800);
            ESP.restart();
          } else {
            Serial.println(F("Bluetooth was never initialized; performing 100% IN-PLACE SYNC..."));
            syncAllLogs(false);
            forceOledUpdate = true;
          }
        } else {
          Serial.println(F("Cannot sync while logging. Stop logging first."));
          // 3x fast Red <-> Yellow = Sync refused while logging
          blinkLedAlt(255, 0, 0, 255, 200, 0, 3, 120);
        }
      }
    }
  }
  lastSyncButtonState = syncReading;

  // 1e. Handle Radio Mode Cycle Button (Button 2)
  int wifiPin = getPinForButton(appConfig.btn_wifi);
  int wifiReading = wifiPin >= 0 ? digitalRead(wifiPin) : HIGH;
  if (wifiReading != lastWifiButtonState) {
    lastWifiDebounceTime = millis();
  }
  if ((millis() - lastWifiDebounceTime) > debounceDelay) {
    static int wifiButtonState = HIGH;
    if (wifiReading != wifiButtonState) {
      wifiButtonState = wifiReading;
      forceOledUpdate = true;
      if (wifiButtonState == LOW) { // Button was just pressed
        Serial.printf("[BTN TRIGGER] Radio Cycle button (GPIO %d) pressed! (Current mode: %d)\n", wifiPin, (int)currentRadioMode);
        cycleRadioMode();
      }
    }
  }
  lastWifiButtonState = wifiReading;

  // 1f. Handle Remote Pilot Button Commands (ESP-NOW)
  uint8_t pilotBtn = PILOT_BTN_NONE;
  portENTER_CRITICAL(&pilotRxMux);
  pilotBtn = pendingPilotBtn;
  pendingPilotBtn = PILOT_BTN_NONE;
  portEXIT_CRITICAL(&pilotRxMux);

  if (pilotBtn == PILOT_BTN_START_STOP) {
    Serial.println(F("[PILOT CMD] START/STOP button received!"));
    forceOledUpdate = true;
    if (isLogging) stopLogging();
    else startLogging();
  } else if (pilotBtn == PILOT_BTN_SYNC) {
    Serial.printf("[PILOT CMD] SYNC button received! (btEverStarted=%d)\n", (int)btEverStarted);
    forceOledUpdate = true;
    if (!isLogging) {
      if (btEverStarted) {
        Serial.println(F("Bluetooth was active; performing warm reboot into clean SYNC mode..."));
        notifyPilotSyncStarting();
        bootIntoSync = true;
        updateOLED("SYNC: Rebooting...");
        delay(800);
        ESP.restart();
      } else {
        Serial.println(F("Bluetooth was never initialized; performing 100% IN-PLACE SYNC..."));
        syncAllLogs(false);
      }
    } else {
      Serial.println(F("Cannot sync while logging. Stop logging first."));
      // 3x fast Red <-> Yellow = Sync refused while logging
      blinkLedAlt(255, 0, 0, 255, 200, 0, 3, 120);
    }
  }

  if (forceOledUpdate) {
    splashActive = false;
    updateOLED();
    lastDebugTime = millis();
  }

  // 2. Read GPS and handle data routing
  int availableBytes = gpsSerial.available();
  if (availableBytes > 0) {
    uint8_t buf[128];
    size_t bytesRead = gpsSerial.readBytes(buf, min(availableBytes, 128));
    
    // Route to Bluetooth (RaceChrono) only when BT is active
    if (isBtActive && appConfig.bt_stream && SerialBT.hasClient()) {
      SerialBT.write(buf, bytesRead);
    }
    
    // Route to Flash (SD) with periodic 1-second flush to prevent data loss on sudden power-off
    if (isLogging && logFile) {
      size_t written = logFile.write(buf, bytesRead);
      bytesSinceLastFlush += written;
      if (bytesSinceLastFlush > 0 && (millis() - lastLogFlushTime >= 1000)) {
        logFile.flush();
        bytesSinceLastFlush = 0;
        lastLogFlushTime = millis();
      }
    }

    // Route to Parser for internal state
    for (size_t i = 0; i < bytesRead; i++) {
      gps.encode(buf[i]);
    }
    if (isLogging && !sessionHadValidFix && gps.location.isValid()) {
      sessionHadValidFix = true;
    }
  }

  // Flush incoming BT to prevent accidental reconfiguration
  if (isBtActive) {
    while (SerialBT.available() > 0) {
      SerialBT.read();
    }
  }

  // 3. Update LED Status Indicator (designed for full blind operation without OLED)
  if (isLogging) {
    if (gps.location.isValid()) {
      // Recording with valid GPS lock: Red heartbeat (700ms ON / 300ms OFF)
      unsigned long interval = blinkState ? 700 : 300;
      if (millis() - lastBlinkTime > interval) {
        blinkState = !blinkState;
        if (blinkState) setNeoPixel(255, 0, 0);
        else setNeoPixel(0, 0, 0);
        lastBlinkTime = millis();
      }
    } else {
      // Recording WITHOUT GPS lock: Alternating Red <-> Yellow (300ms each)
      if (millis() - lastBlinkTime > 300) {
        blinkState = !blinkState;
        if (blinkState) setNeoPixel(255, 0, 0);
        else setNeoPixel(255, 180, 0);
        lastBlinkTime = millis();
      }
    }
  } else {
    // Standby
    static bool solidGreenSet = false;
    if (ledNeedsRefresh) {
      solidGreenSet = false;
      ledNeedsRefresh = false;
    }
    if (!sdMounted) {
      solidGreenSet = false;
      // No SD card warning: Double-Red pulse every ~1s
      unsigned long phase = millis() % 1100;
      bool on = (phase < 120) || (phase >= 240 && phase < 360);
      if (on != blinkState) {
        blinkState = on;
        setNeoPixel(on ? 255 : 0, 0, 0);
      }
    } else if (gps.location.isValid()) {
      if (!solidGreenSet) {
        setNeoPixel(0, 255, 0);
        solidGreenSet = true;
      }
    } else {
      solidGreenSet = false;
      // Yellow (Blinking 500ms) = Waiting for GPS lock
      if (millis() - lastBlinkTime > 500) {
        blinkState = !blinkState;
        if (blinkState) setNeoPixel(255, 180, 0);
        else setNeoPixel(0, 0, 0);
        lastBlinkTime = millis();
      }
    }
  }

  // 3b. Periodic Pilot LED state heartbeat (ensures newly powered pilot syncs solid states)
  if (isEspNowActive && (millis() - lastPilotLedSendTime >= PILOT_HEARTBEAT_MS)) {
    sendPilotLedState(lastLedR, lastLedG, lastLedB);
  }

  // 4. Update OLED and Debug Output
#if SPLASH_DURATION_MS > 0
  if (splashActive) {
    if (millis() - splashStartTime >= SPLASH_DURATION_MS) {
      splashActive = false;
      updateOLED();
      lastDebugTime = millis();
    }
  } else
#endif
  {
    unsigned long oledDelay = (currentRadioMode == RADIO_MOCK_ESP_NOW) ? 200 : (isLogging ? 1000 : 2000);
    if (millis() - lastDebugTime > oledDelay) {
      lastDebugTime = millis();
      updateOLED();

    if (gps.location.isValid()) {
      Serial.print(F("Valid Fix | Sats: "));
      Serial.print(gps.satellites.value());
      Serial.print(F(" | Lat: "));
      Serial.print(gps.location.lat(), 6);
      Serial.print(F(" | Lng: "));
      Serial.print(gps.location.lng(), 6);
      Serial.print(F(" | Log: "));
      Serial.print(isLogging ? "YES" : "NO");
    } else {
      Serial.print(F("Waiting for lock... Sats: "));
      Serial.print(gps.satellites.value());
      Serial.print(F(" | Log: "));
      Serial.print(isLogging ? "YES" : "NO");
    }
    
    Serial.print(F(" | "));
    Serial.println(radioStatusStr);
    
    lastDebugTime = millis();
    }
  }
}
