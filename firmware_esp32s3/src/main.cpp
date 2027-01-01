#include <Arduino.h>
#include <HardwareSerial.h>
#include <TinyGPSPlus.h>
#include <SparkFun_u-blox_GNSS_Arduino_Library.h>
#include <WiFi.h>
#include <WebServer.h>
#include <SD.h>
#include <SPI.h>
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

// ---------------------------------------------------------
// Hardware Pinout (Seeed Studio XIAO ESP32S3 Plus)
// ---------------------------------------------------------
#define GPS_RX_PIN          5   // D4 (GPIO5)  <- GPS TX
#define GPS_TX_PIN          6   // D5 (GPIO6)  -> GPS RX

#define SD_CS_PIN           44  // D7 (GPIO44)
#define SD_SCK_PIN          7   // D8 (GPIO7)
#define SD_MISO_PIN         8   // D9 (GPIO8)
#define SD_MOSI_PIN         9   // D10 (GPIO9)

#define NEOPIXEL_PIN        1   // D0 (GPIO1)
#define NUMPIXELS           1
#define NEOPIXEL_BRIGHTNESS 50

#define BOOT_BUTTON         0   // Onboard XIAO BOOT button (GPIO0)
#define BOOT_LONG_PRESS_MS  1500
#define BTN_START_STOP_PIN  2   // D1 (GPIO2) -> External START/STOP button (to GND)
#define BTN_SYNC_PIN        3   // D2 (GPIO3) -> External SYNC button (to GND)

HardwareSerial gpsSerial(1); // UART1 (keeps USB-CDC on Serial & avoids UART0 boot chatter)
TinyGPSPlus gps;
SFE_UBLOX_GNSS myGNSS;

enum RadioMode {
  RADIO_OFF = 0,
  RADIO_AP = 1,
  RADIO_MOCK_ESP_NOW = 2
};

// Forward Declarations
void pumpGps();
void setRadioMode(RadioMode mode, bool silent = false);
void cycleRadioMode();
void syncAllLogs();
void sendMockTelemetry();
void ensureEspNowActive(bool keepAp);
void stopEspNow();
void sendPilotLedState(uint8_t r, uint8_t g, uint8_t b);

WebServer server(80);
Adafruit_NeoPixel pixels(NUMPIXELS, NEOPIXEL_PIN, NEO_GRB + NEO_KHZ800);

// ---------------------------------------------------------
// Runtime Configuration (/config.json on SD card)
// ---------------------------------------------------------
struct AppConfig {
  int log_frequency_hz = 10;
  float timezone_offset = 8.0;
  bool telegram_send_log = true;
  bool telegram_send_message = TELEGRAM_SEND_MESSAGE;
  bool telegram_send_if_empty = TELEGRAM_SEND_IF_EMPTY;
};
AppConfig appConfig;

void saveConfig() {
  File f = SD.open("/config.json", "w");
  if (f) {
    StaticJsonDocument<512> doc;
    doc["logging"]["frequency_hz"] = appConfig.log_frequency_hz;
    doc["logging"]["timezone_offset"] = appConfig.timezone_offset;
    doc["telegram"]["send_log"] = appConfig.telegram_send_log;
    doc["telegram"]["send_message"] = appConfig.telegram_send_message;
    doc["telegram"]["send_if_empty"] = appConfig.telegram_send_if_empty;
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
        appConfig.log_frequency_hz = doc["logging"]["frequency_hz"] | 10;
        appConfig.timezone_offset = doc["logging"]["timezone_offset"] | 8.0;
        if (doc.containsKey("telegram")) {
          appConfig.telegram_send_log = doc["telegram"]["send_log"] | true;
          appConfig.telegram_send_message = doc["telegram"]["send_message"] | TELEGRAM_SEND_MESSAGE;
          appConfig.telegram_send_if_empty = doc["telegram"]["send_if_empty"] | TELEGRAM_SEND_IF_EMPTY;
        }
      }
      f.close();
    }
  } else {
    saveConfig();
  }
}

// ---------------------------------------------------------
// Global State
// ---------------------------------------------------------
RadioMode currentRadioMode = RADIO_OFF;
bool isApActive = false;
bool isEspNowActive = false;
float currentMockDelta = 0.0f;
String radioStatusStr = "Radio: OFF";

unsigned long lastDebugTime = 0;
bool sdMounted = false;
bool isLogging = false;
bool isSyncing = false;
bool sessionHadValidFix = false;
int currentGpsRate = 10;
File logFile;
String currentFileName = "";
unsigned long logStartTime = 0;
unsigned long lastLogFlushTime = 0;
size_t bytesSinceLastFlush = 0;

// Onboard BOOT button state (short press = Start/Stop, long press = Cycle Radio)
bool bootLastReading = HIGH;
int bootStableState = HIGH;
unsigned long bootDebounceTime = 0;
unsigned long bootPressStartTime = 0;
bool bootLongPressHandled = false;
const unsigned long debounceDelay = 50;

// External button debounce state (D1 = Start/Stop, D2 = Sync)
bool startStopLastReading = HIGH;
int startStopStableState = HIGH;
unsigned long startStopDebounceTime = 0;

bool syncLastReading = HIGH;
int syncStableState = HIGH;
unsigned long syncDebounceTime = 0;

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
// NeoPixel & Pilot ESP-NOW LED Mirroring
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

  sendPilotLedState(r, g, b);

  if (ESP.getFreeHeap() < 35000) {
    return;
  }
  pixels.setPixelColor(0, pixels.Color(r, g, b));
  pixels.show();
}

void pumpGps() {
  while (gpsSerial.available() > 0) {
    gps.encode(gpsSerial.read());
  }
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
// Android Relay Upload & Telegram Notification
// ---------------------------------------------------------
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

  WiFiClient client;
  client.setTimeout(15);
  if (!client.connect(gateway, 8000)) {
    Serial.println(F("Failed to connect TCP socket to Android Relay (port 8000)"));
    f.close();
    return false;
  }
  client.setNoDelay(true);

  String postHeader = "POST /api/sessions/upload-raw?filename=" + cleanName + " HTTP/1.1\r\n"
                      "Host: " + gateway.toString() + ":8000\r\n"
                      "Content-Type: text/plain\r\n"
                      "Content-Length: " + String(fileSize) + "\r\n"
                      "Connection: close\r\n\r\n";
  client.print(postHeader);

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
        // Alternate Purple <-> Cyan every 10% for blind visual progress feedback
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
  if (!success) {
    Serial.println(F("Server response not OK"));
  }

  client.stop();
  return success;
}

const char* getResetReasonStr(esp_reset_reason_t r) {
  switch (r) {
    case ESP_RST_POWERON:   return "POWERON";
    case ESP_RST_EXT:       return "EXT";
    case ESP_RST_SW:        return "SW";
    case ESP_RST_PANIC:     return "PANIC";
    case ESP_RST_INT_WDT:   return "INT_WDT";
    case ESP_RST_TASK_WDT:  return "TASK_WDT";
    case ESP_RST_WDT:       return "WDT";
    case ESP_RST_DEEPSLEEP: return "DEEPSLEEP";
    case ESP_RST_BROWNOUT:  return "BROWNOUT";
    case ESP_RST_SDIO:      return "SDIO";
    default:                return "UNKNOWN";
  }
}

// ---------------------------------------------------------
// Radio & ESP-NOW Management
// ---------------------------------------------------------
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

  WiFi.setSleep(false);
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

  ensureEspNowActive(wantAp);

  Serial.printf("[RADIO] Mode %d active | Free heap: %u, Max block: %u\n",
                (int)currentRadioMode, ESP.getFreeHeap(), ESP.getMaxAllocHeap());

  switch (currentRadioMode) {
    case RADIO_OFF:
      radioStatusStr = "Radio: OFF";
      Serial.println(F("Radio Mode: OFF (Web AP Disabled; Pilot ESP-NOW Active)"));
      if (!silent) { blinkLed(255, 100, 0, 2, 80, 80); }
      break;
    case RADIO_AP:
      radioStatusStr = "Radio: AP (Web)";
      Serial.println(F("Radio Mode: AP (Web UI active at 192.168.4.1)"));
      if (!silent) { blinkLed(0, 255, 255, 2, 80, 80); }
      break;
    case RADIO_MOCK_ESP_NOW:
      radioStatusStr = "Radio: MOCK SEND";
      Serial.println(F("Radio Mode: MOCK ESP-NOW (Transmitting speed delta to cockpit display)"));
      if (!silent) { blinkLed(255, 255, 255, 2, 80, 80); }
      break;
  }
  ledNeedsRefresh = true;
}

void cycleRadioMode() {
  RadioMode nextMode = (RadioMode)((currentRadioMode + 1) % 3);
  setRadioMode(nextMode);
}

void sendMockTelemetry() {
  static uint16_t seqNum = 0;
  unsigned long now = millis();
  unsigned long cycleTime = now % MOCK_SPEED_PERIOD_MS;
  float phase = (float)cycleTime / (float)MOCK_SPEED_PERIOD_MS;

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

  static const uint8_t broadcastAddr[6] = {0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF};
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

  WiFiClientSecure client;
  client.setInsecure();
  client.setTimeout(10);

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

void syncAllLogs() {
  enum SyncOutcome {
    SYNC_WIFI_FAIL,
    SYNC_NO_FILES,
    SYNC_OK,
    SYNC_ERROR
  };
  SyncOutcome outcome = SYNC_OK;

  Serial.println(F("Starting in-place SYNC upload sequence..."));

  RadioMode prevRadioMode = currentRadioMode;
  notifyPilotSyncStarting();

  if (isApActive) {
    server.stop();
    WiFi.softAPdisconnect(true);
    isApActive = false;
  }
  if (isEspNowActive) {
    stopEspNow();
  }

  Serial.println(F("Attempting to connect to Hotspot for SYNC..."));
  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);
  WiFi.setTxPower(WIFI_POWER_8_5dBm);
  WiFi.begin(HOTSPOT_SSID, HOTSPOT_PASSWORD);

  unsigned long startAttempt = millis();
  bool wifiBlink = false;
  while (WiFi.status() != WL_CONNECTED && millis() - startAttempt < 15000) {
    wifiBlink = !wifiBlink;
    setNeoPixel(wifiBlink ? 255 : 0, 0, wifiBlink ? 255 : 0); // Fast Purple blink = Connecting
    delayWithGps(150);
    Serial.print(".");
  }
  Serial.println();

  if (WiFi.status() != WL_CONNECTED) {
    Serial.println(F("Not connected to Hotspot. Skipping SYNC."));
    outcome = SYNC_WIFI_FAIL;
  } else {
    Serial.print(F("Hotspot connected. ESP32-S3 IP: "));
    Serial.print(WiFi.localIP());
    Serial.print(F(", Gateway IP: "));
    Serial.println(WiFi.gatewayIP());

    setNeoPixel(255, 0, 255);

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

    // Sort newest-first: timestamped /log_YYYYMMDD_... files descending first, then fallback /log_N... descending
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
      if (aTs != bTs) return aTs;
      return a > b;
    });

    int totalToSync = (int)filesToSync.size();

    if (totalToSync == 0) {
      Serial.println(F("No new sessions to sync."));
      if (appConfig.telegram_send_message && appConfig.telegram_send_if_empty) {
        sendTelegramMessage("No new sessions to sync.");
      }
      outcome = SYNC_NO_FILES;
    } else {
      int syncedCount = 0;
      bool anyFailed = false;

      for (const String& fname : filesToSync) {
        pumpGps();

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
            blinkLed(0, 255, 0, 2, 100, 100); // 2x fast Green
          } else {
            Serial.println("Error: Failed to rename file: " + fname);
          }
        } else {
          Serial.println("Upload failed for: " + fname);
          anyFailed = true;
          blinkLed(255, 0, 0, 3, 100, 100); // 3x fast Red
        }
      }

      if (!anyFailed) {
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

  // Tear down Hotspot STA Wi-Fi and restore ESP-NOW on Channel 1 BEFORE playing final outcome blinks
  // so the Pilot mirrors the exact Sync OK / No Files / Error confirmation pattern
  WiFi.setAutoReconnect(false);
  WiFi.disconnect(true, false);
  WiFi.mode(WIFI_OFF);
  delay(50);

  isSyncing = false;
  ensureEspNowActive(false);
  delayWithGps(50);

  switch (outcome) {
    case SYNC_WIFI_FAIL:
      blinkLed(255, 200, 0, 4, 150, 150);        // 4x fast Yellow
      delayWithGps(400);
      break;
    case SYNC_NO_FILES:
      blinkLed(0, 255, 180, 2, 250, 200);        // 2x slow Cyan/Teal
      delayWithGps(300);
      break;
    case SYNC_OK:
      blinkLed(0, 255, 0, 3, 250, 150);          // 3x long bright Green
      break;
    case SYNC_ERROR:
      blinkLedAlt(255, 0, 0, 255, 0, 255, 3, 200); // 3x alternating Red <-> Purple
      break;
  }

  Serial.println(F("In-place sync complete. Restoring previous radio state..."));
  setRadioMode(prevRadioMode, true);
  pumpGps();
  Serial.println(F("In-place sync finished. Peripherals and GPS intact!"));
}

// ---------------------------------------------------------
// SD Card & Logging Control
// ---------------------------------------------------------
bool mountSD() {
  SPI.begin(SD_SCK_PIN, SD_MISO_PIN, SD_MOSI_PIN, SD_CS_PIN);
  const uint32_t freqs[] = {40000000, 20000000, 4000000};
  for (uint32_t freq : freqs) {
    SD.end();
    if (SD.begin(SD_CS_PIN, SPI, freq)) {
      sdMounted = true;
      Serial.printf("SD mounted successfully at %lu MHz (CS=GPIO%d)\n", (unsigned long)(freq / 1000000), SD_CS_PIN);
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
      blinkLed(255, 0, 0, 4, 80, 80); // 4x fast Red = SD error
      return;
    }
  }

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
    int counter = 1;
    do {
      currentFileName = "/log_" + String(counter) + ".txt";
      counter++;
    } while (SD.exists(currentFileName) && counter < 1000);
  }

  logFile = SD.open(currentFileName, FILE_APPEND);
  if (!logFile) {
    Serial.printf("Failed to open %s for appending\n", currentFileName.c_str());
    blinkLed(255, 0, 0, 4, 80, 80); // 4x fast Red = SD open error
    return;
  }

  logStartTime = millis();
  lastLogFlushTime = logStartTime;
  bytesSinceLastFlush = 0;
  sessionHadValidFix = gps.location.isValid();
  isLogging = true;
  Serial.print(F("Started logging to "));
  Serial.println(currentFileName);
  blinkLed(255, 0, 0, 3, 90, 70); // 3x fast Red = Recording STARTED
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
    currentFileName = newFileName;
  } else {
    Serial.println(F("Failed to rename file for duration."));
  }

  if (finalSize == 0) {
    Serial.println(F("Stopped logging (0 bytes written; tagged _EMPTY and excluded from auto-sync)."));
    blinkLed(255, 160, 0, 3, 200, 120);
  } else if (!sessionHadValidFix) {
    Serial.println(F("Stopped logging (no GPS fix acquired; tagged _NOFIX and excluded from auto-sync)."));
    blinkLed(255, 160, 0, 3, 200, 120); // 3x Orange/Yellow
  } else {
    Serial.println(F("Stopped logging cleanly. (Trigger SYNC from Pilot to upload)"));
    blinkLed(0, 255, 0, 2, 280, 150);   // 2x long Green
  }
}

// ---------------------------------------------------------
// Web Server Handlers (AP Mode)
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
      Serial.printf("GPS Rate set to: %d Hz\n", currentGpsRate);
      server.send(200, "text/plain", "OK");
      return;
    }
  }
  server.send(400, "text/plain", "Bad Request");
}

void handleGetSettings() {
  server.sendHeader("Connection", "close");
  StaticJsonDocument<512> doc;
  doc["bluetooth"]["stream"] = false;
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
    if (!filename.startsWith("/")) filename = "/" + filename;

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
      server.setContentLength(downloadFile.size());
      size_t sent = server.streamFile(downloadFile, "application/octet-stream");
      Serial.printf("Sent bytes: %u\n", (unsigned)sent);
      downloadFile.close();
      return;
    }
  }
  server.send(404, "text/plain", "File Not Found");
}

// ---------------------------------------------------------
// Setup
// ---------------------------------------------------------
void setup() {
  // NeoPixel immediate boot indicator
  pixels.begin();
  pixels.setBrightness(NEOPIXEL_BRIGHTNESS);
  setNeoPixel(0, 0, 255); // Solid Blue = Booting

  pinMode(BOOT_BUTTON, INPUT_PULLUP);
  pinMode(BTN_START_STOP_PIN, INPUT_PULLUP);
  pinMode(BTN_SYNC_PIN, INPUT_PULLUP);

  Serial.begin(115200);
  delay(200); // Brief settle for USB-CDC enumeration if plugged into PC
  Serial.println(F("Starting R9 GPS Logger (XIAO ESP32S3 Plus - Headless)..."));
  esp_reset_reason_t rstReason = esp_reset_reason();
  Serial.printf("Reset reason: %d [%s]\n", (int)rstReason, getResetReasonStr(rstReason));

  // Mount SD Card (40MHz -> 20MHz -> 4MHz fallback)
  if (mountSD()) {
    loadConfig();
    currentGpsRate = appConfig.log_frequency_hz;
  }

  // GPS Setup (UART1 on D4/GPIO5 RX, D5/GPIO6 TX)
  gpsSerial.setRxBufferSize(8192); // 8KB RX buffer (~13s of 10Hz NMEA during Wi-Fi sync)
  gpsSerial.begin(9600, SERIAL_8N1, GPS_RX_PIN, GPS_TX_PIN);

  if (myGNSS.begin(gpsSerial)) {
    myGNSS.setSerialRate(115200);
    delay(100);
  }
  gpsSerial.updateBaudRate(115200);

  if (myGNSS.begin(gpsSerial)) {
    Serial.println(F("Connected to GPS at 115200 baud successfully!"));
    myGNSS.setNavigationFrequency(currentGpsRate);
    myGNSS.saveConfiguration();
    Serial.printf("GPS configured for %d Hz\n", currentGpsRate);
  } else {
    Serial.println(F("Error: Could not communicate with GPS at 115200 baud."));
  }

  // Web AP defaults to OFF; Pilot ESP-NOW link is active from boot
  isApActive = false;
  currentRadioMode = RADIO_OFF;
  radioStatusStr = "Radio: OFF";
  ensureEspNowActive(false);
  sendPilotLedState(lastLedR, lastLedG, lastLedB);

  // Web Server Routes (active when RADIO_AP is enabled)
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

  // Dedicated 10Hz mock cockpit telemetry task on Core 0
  xTaskCreatePinnedToCore(mockTelemetryTask, "mock_telemetry", 2048, NULL, 2, NULL, 0);

  Serial.println(F("==============================================="));
  Serial.println(F("R9 GPS Logger - Seeed XIAO ESP32S3 Plus"));
  Serial.println(F("Buttons: D1 (GPIO2)=Start/Stop | D2 (GPIO3)=Sync"));
  Serial.println(F("BOOT short press: Start/Stop | long (1.5s): Radio"));
  Serial.println(F("Serial cmds: [l] Log, [s] Sync, [r] Radio, [3] Rate, [?] Status"));
  Serial.println(F("==============================================="));
}

// ---------------------------------------------------------
// Main Loop
// ---------------------------------------------------------
void loop() {
  if (isApActive) {
    server.handleClient();
  }

  // 1. USB-CDC Serial debug commands
  while (Serial.available()) {
    char c = Serial.read();
    if (c == '2' || c == 'r') {
      Serial.println(F("[SERIAL CMD] Cycling Radio Mode..."));
      cycleRadioMode();
    } else if (c == '1' || c == 's') {
      Serial.println(F("[SERIAL CMD] Triggering Sync..."));
      if (!isLogging) {
        syncAllLogs();
      } else {
        Serial.println(F("Cannot sync while logging. Stop logging first."));
        blinkLedAlt(255, 0, 0, 255, 200, 0, 3, 120);
      }
    } else if (c == '4' || c == 'l') {
      Serial.println(F("[SERIAL CMD] Toggling Logging..."));
      if (isLogging) stopLogging(); else startLogging();
    } else if (c == '3') {
      Serial.println(F("[SERIAL CMD] Toggling GPS Rate..."));
      if (currentGpsRate == 1) currentGpsRate = 5;
      else if (currentGpsRate == 5) currentGpsRate = 10;
      else currentGpsRate = 1;
      appConfig.log_frequency_hz = currentGpsRate;
      saveConfig();
      myGNSS.setNavigationFrequency(currentGpsRate);
      int rateBlinks = (currentGpsRate == 1) ? 1 : (currentGpsRate == 5 ? 2 : 3);
      blinkLed(255, 255, 255, rateBlinks, 140, 140);
      Serial.printf("GPS Rate set to %d Hz\n", currentGpsRate);
    } else if (c == 'c' || c == '?') {
      Serial.printf("[STATUS] RadioMode: %d, AP: %d, ESP-NOW: %d, SD: %d, Logging: %d, Heap: %u\n",
                    (int)currentRadioMode, (int)isApActive, (int)isEspNowActive,
                    (int)sdMounted, (int)isLogging, ESP.getFreeHeap());
    }
  }

  // 2. Onboard BOOT Button (GPIO0): Short press = Start/Stop, Long press (1.5s) = Cycle Radio
  int reading = digitalRead(BOOT_BUTTON);
  if (reading != bootLastReading) {
    bootDebounceTime = millis();
  }
  if ((millis() - bootDebounceTime) > debounceDelay) {
    if (reading != bootStableState) {
      bootStableState = reading;
      if (bootStableState == LOW) {
        bootPressStartTime = millis();
        bootLongPressHandled = false;
      } else {
        // Released before long-press threshold -> Short press
        if (!bootLongPressHandled) {
          Serial.println(F("[BOOT BTN] Short press -> Toggle Start/Stop"));
          if (isLogging) stopLogging();
          else startLogging();
        }
      }
    } else if (bootStableState == LOW && !bootLongPressHandled &&
               (millis() - bootPressStartTime >= BOOT_LONG_PRESS_MS)) {
      bootLongPressHandled = true;
      Serial.println(F("[BOOT BTN] Long press -> Cycle Radio Mode"));
      cycleRadioMode();
    }
  }
  bootLastReading = reading;

  // 2b. External START/STOP Button (D1 / GPIO2)
  int ssReading = digitalRead(BTN_START_STOP_PIN);
  if (ssReading != startStopLastReading) {
    startStopDebounceTime = millis();
  }
  if ((millis() - startStopDebounceTime) > debounceDelay) {
    if (ssReading != startStopStableState) {
      startStopStableState = ssReading;
      if (startStopStableState == LOW) {
        Serial.println(F("[BTN] START/STOP (D1 / GPIO2) pressed!"));
        if (isLogging) stopLogging();
        else startLogging();
      }
    }
  }
  startStopLastReading = ssReading;

  // 2c. External SYNC Button (D2 / GPIO3)
  int syncReading = digitalRead(BTN_SYNC_PIN);
  if (syncReading != syncLastReading) {
    syncDebounceTime = millis();
  }
  if ((millis() - syncDebounceTime) > debounceDelay) {
    if (syncReading != syncStableState) {
      syncStableState = syncReading;
      if (syncStableState == LOW) {
        Serial.println(F("[BTN] SYNC (D2 / GPIO3) pressed!"));
        if (!isLogging) {
          syncAllLogs();
        } else {
          Serial.println(F("Cannot sync while logging. Stop logging first."));
          blinkLedAlt(255, 0, 0, 255, 200, 0, 3, 120);
        }
      }
    }
  }
  syncLastReading = syncReading;

  // 3. Remote Pilot Button Commands (ESP-NOW)
  uint8_t pilotBtn = PILOT_BTN_NONE;
  portENTER_CRITICAL(&pilotRxMux);
  pilotBtn = pendingPilotBtn;
  pendingPilotBtn = PILOT_BTN_NONE;
  portEXIT_CRITICAL(&pilotRxMux);

  if (pilotBtn == PILOT_BTN_START_STOP) {
    Serial.println(F("[PILOT CMD] START/STOP button received!"));
    if (isLogging) stopLogging();
    else startLogging();
  } else if (pilotBtn == PILOT_BTN_SYNC) {
    Serial.println(F("[PILOT CMD] SYNC button received!"));
    if (!isLogging) {
      syncAllLogs();
    } else {
      Serial.println(F("Cannot sync while logging. Stop logging first."));
      blinkLedAlt(255, 0, 0, 255, 200, 0, 3, 120);
    }
  }

  // 4. Read GPS and Route to SD + Parser
  int availableBytes = gpsSerial.available();
  if (availableBytes > 0) {
    uint8_t buf[128];
    size_t bytesRead = gpsSerial.readBytes(buf, min(availableBytes, 128));

    if (isLogging && logFile) {
      size_t written = logFile.write(buf, bytesRead);
      bytesSinceLastFlush += written;
      if (bytesSinceLastFlush > 0 && (millis() - lastLogFlushTime >= 1000)) {
        logFile.flush();
        bytesSinceLastFlush = 0;
        lastLogFlushTime = millis();
      }
    }

    for (size_t i = 0; i < bytesRead; i++) {
      gps.encode(buf[i]);
    }
    if (isLogging && !sessionHadValidFix && gps.location.isValid()) {
      sessionHadValidFix = true;
    }
  }

  // 5. Update LED Status Indicator (Blind Operation Guide + Pilot Mirror)
  if (isLogging) {
    if (gps.location.isValid()) {
      // Recording with valid GPS lock: Red heartbeat (700ms ON / 300ms OFF)
      unsigned long interval = blinkState ? 700 : 300;
      if (millis() - lastBlinkTime > interval) {
        blinkState = !blinkState;
        setNeoPixel(blinkState ? 255 : 0, 0, 0);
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
    static bool solidGreenSet = false;
    if (ledNeedsRefresh) {
      solidGreenSet = false;
      ledNeedsRefresh = false;
    }
    if (!sdMounted) {
      solidGreenSet = false;
      // No SD card warning: Double-Red pulse every ~1.1s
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
      // Blinking Yellow (500ms) = Waiting for GPS lock
      if (millis() - lastBlinkTime > 500) {
        blinkState = !blinkState;
        if (blinkState) setNeoPixel(255, 180, 0);
        else setNeoPixel(0, 0, 0);
        lastBlinkTime = millis();
      }
    }
  }

  // 5b. Periodic 5Hz Pilot LED & Live Speed Heartbeat
  if (isEspNowActive && (millis() - lastPilotLedSendTime >= PILOT_HEARTBEAT_MS)) {
    sendPilotLedState(lastLedR, lastLedG, lastLedB);
  }

  // 6. Periodic Serial Telemetry Log
  unsigned long logInterval = isLogging ? 1000 : 2000;
  if (millis() - lastDebugTime > logInterval) {
    lastDebugTime = millis();
    if (gps.location.isValid()) {
      Serial.printf("Valid Fix | Sats: %lu | Lat: %.6f | Lng: %.6f | Spd: %.1f km/h | Log: %s | %s\n",
                    (unsigned long)gps.satellites.value(),
                    gps.location.lat(),
                    gps.location.lng(),
                    gps.speed.kmph(),
                    isLogging ? "YES" : "NO",
                    radioStatusStr.c_str());
    } else {
      Serial.printf("Waiting for lock... Sats: %lu | Log: %s | %s\n",
                    (unsigned long)gps.satellites.value(),
                    isLogging ? "YES" : "NO",
                    radioStatusStr.c_str());
    }
  }
}
