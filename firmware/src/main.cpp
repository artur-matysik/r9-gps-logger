#include <Arduino.h>
#include <HardwareSerial.h>
#include <TinyGPSPlus.h>
#include <BluetoothSerial.h>
#include <SparkFun_u-blox_GNSS_Arduino_Library.h>
#include <WiFi.h>
#include <WebServer.h>
#include <SD.h>
#include <SPI.h>
#include <U8g2lib.h>
#include <Adafruit_NeoPixel.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>

#include "config.h"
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

HardwareSerial gpsSerial(2); // Use UART2
TinyGPSPlus gps;
BluetoothSerial SerialBT;
SFE_UBLOX_GNSS myGNSS;

// Forward Declarations
void updateOLED(String customMessage = "");
void pumpGps();
void restoreNormalOperation(bool restoreAp = false);
void toggleWiFiAP();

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
        appConfig.telegram_send_log = doc["telegram"]["send_log"] | true;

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
RTC_NOINIT_ATTR char rtcStatusMsg[32];
String persistentStatus = "";
bool isApActive = false;
String wifiStatusStr = "WiFi: OFF";
unsigned long lastDebugTime = 0;
bool isLogging = false;
int currentGpsRate = 10; // Overridden by config
File logFile;
String currentFileName = "";
unsigned long logStartTime = 0;
unsigned long splashStartTime = 0;
bool splashActive = false;

void setPersistentStatus(String msg) {
  persistentStatus = msg;
  strncpy(rtcStatusMsg, msg.c_str(), sizeof(rtcStatusMsg) - 1);
  rtcStatusMsg[sizeof(rtcStatusMsg) - 1] = '\0';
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

// ---------------------------------------------------------
// Helper: Set NeoPixel Color
// ---------------------------------------------------------
void setNeoPixel(uint8_t r, uint8_t g, uint8_t b) {
  pixels.setPixelColor(0, pixels.Color(r, g, b));
  pixels.show();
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

bool uploadSingleFile(String filename) {
  File f = SD.open(filename, "r");
  if (!f) return false;

  Serial.print(F("Uploading to Homelab via ESP-IDF HTTPClient: "));
  Serial.println(filename);
  
  updateOLEDSyncProgress(filename, 50);

  HTTPClient http;
  String url = "http://" + WiFi.gatewayIP().toString() + ":8000/api/sessions/upload-raw?filename=" + filename.substring(1);
  Serial.println("Uploading to Android: " + url);
  
  http.begin(url);
  http.setTimeout(60000); // 60 second TCP timeout
  
  // NATIVE ESP-IDF STREAMING: This pushes the file directly from the SD card into the LWIP network stack
  int httpCode = http.sendRequest("POST", &f, f.size());
  
  updateOLEDSyncProgress(filename, 100);
  
  bool success = false;
  if (httpCode > 0) {
    Serial.printf("HTTP Response code: %d\n", httpCode);
    String payload = http.getString();
    Serial.println(payload);
    if (httpCode == 200) success = true;
  } else {
    Serial.printf("HTTP Request failed: %s\n", http.errorToString(httpCode).c_str());
  }

  http.end();
  f.close();
  
  return success;
}

void toggleWiFiAP() {
  if (isApActive) {
    Serial.println(F("Turning Wi-Fi AP OFF..."));
    server.stop();
    WiFi.softAPdisconnect(true);
    WiFi.mode(WIFI_OFF);
    isApActive = false;
    wifiStatusStr = "WiFi: OFF";
    // Quick flash Yellow twice
    for(int i=0; i<2; i++){ setNeoPixel(255, 100, 0); delay(80); setNeoPixel(0, 0, 0); delay(80); }
  } else {
    Serial.println(F("Turning Wi-Fi AP ON..."));
    WiFi.mode(WIFI_AP);
    WiFi.softAP("R9-GPS-Logger");
    server.begin();
    isApActive = true;
    wifiStatusStr = "WiFi: AP Mode";
    IPAddress IP = WiFi.softAPIP();
    Serial.print(F("AP IP address: "));
    Serial.println(IP);
    // Quick flash Cyan twice
    for(int i=0; i<2; i++){ setNeoPixel(0, 255, 255); delay(80); setNeoPixel(0, 0, 0); delay(80); }
  }
}

void sendTelegramMessage(String text) {
  if (!appConfig.telegram_send_log || String(TELEGRAM_BOT_TOKEN).indexOf("<") != -1) {
    return;
  }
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
    
    // Clear buffer with timeout guard
    unsigned long waitStart = millis();
    while(client.connected() && millis() - waitStart < 3000) {
       if(client.available()) { client.read(); }
       else { delay(10); }
    }
    client.stop();
  }
}

void syncAllLogs() {
  updateOLED("SYNC: Connect WiFi...");

  // Temporarily turn off Bluetooth to free memory
  if (SerialBT.hasClient()) {
    Serial.println(F("Temporarily turning off Bluetooth to free memory..."));
  }
  SerialBT.end();
  btStop();

  Serial.println(F("Attempting to connect to Hotspot for SYNC..."));
  WiFi.mode(WIFI_STA);
  
  // Wait for STA driver to start, then set TX power limit (prevents brownout on weak power rails)
  for (int attempt = 0; attempt < 25; attempt++) {
    if (WiFi.setTxPower(WIFI_POWER_8_5dBm) == ESP_OK) {
      Serial.println(F("Wi-Fi TX power limited to 8.5dBm."));
      break;
    }
    delay(20);
  }
  
  WiFi.begin(HOTSPOT_SSID, HOTSPOT_PASSWORD);
  
  unsigned long startAttempt = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - startAttempt < 10000) {
    delay(250);
    Serial.print(".");
  }
  Serial.println();

  if (WiFi.status() != WL_CONNECTED) {
    setPersistentStatus("Sync Failed (WiFi)");
    updateOLED("SYNC: WiFi Failed");
    Serial.println(F("Not connected to Hotspot. Skipping SYNC."));
    
    for(int i=0; i<3; i++){ setNeoPixel(255, 255, 0); delay(200); setNeoPixel(0, 0, 0); delay(200); }
    delay(2000);
    
    // Safely restore BT/AP by restarting cleanly
    WiFi.disconnect(true, true);
    WiFi.mode(WIFI_OFF);
    delay(500);
    ESP.restart();
    return;
  }

  updateOLED("SYNC: Connected!");
  setNeoPixel(255, 0, 255);

  // First Pass: Count the total number of files to sync
  updateOLED("SYNC: Scanning...");
  int totalToSync = 0;
  File countRoot = SD.open("/");
  File countFile = countRoot.openNextFile();
  while (countFile) {
    if (!countFile.isDirectory()) {
      String fname = String(countFile.name());
      if (!fname.startsWith("/")) fname = "/" + fname;
      if (fname.startsWith("/log_") && fname.indexOf("_SYNCED") == -1) {
        totalToSync++;
      }
    }
    countFile.close();
    countFile = countRoot.openNextFile();
  }
  countRoot.close();

  if (totalToSync == 0) {
    setPersistentStatus("Sync: No new files");
    updateOLED("SYNC: No files.");
    sendTelegramMessage("No new sessions to sync.");
    Serial.println(F("No new sessions to sync."));
    for(int i=0; i<3; i++){ setNeoPixel(0, 255, 0); delay(200); setNeoPixel(0, 0, 0); delay(200); }
    delay(2000);
  } else {
    // Second Pass: Actually upload them
    int syncedCount = 0;
    bool anyFailed = false;
    File root = SD.open("/");
    File file = root.openNextFile();
    
    while (file) {
      if (file.isDirectory()) {
        file.close();
        file = root.openNextFile();
        continue;
      }
      String fname = String(file.name());
      if (!fname.startsWith("/")) fname = "/" + fname;
      file.close(); // Close the handle immediately so we can rename the file later!
      
      // Check if it's a log file and NOT already synced
      if (fname.startsWith("/log_") && fname.indexOf("_SYNCED") == -1) {
        syncedCount++;
        String msg = "Syncing: " + String(syncedCount) + "/" + String(totalToSync);
        updateOLED(msg);
        
        bool success = true;
        if (appConfig.telegram_send_log) {
          success = uploadSingleFile(fname);
        } else {
          Serial.println("Skipping upload due to config, just renaming: " + fname);
        }
        
        if (success) {
          String newName = fname;
          newName.replace(".txt", "_SYNCED.txt");
          if (SD.rename(fname, newName)) {
            Serial.println("Success! Renamed to: " + newName);
            // 3 Quick flashes Green
            for(int i=0; i<3; i++){ setNeoPixel(0, 255, 0); delay(100); setNeoPixel(0, 0, 0); delay(100); }
          } else {
            Serial.println("Error: Failed to rename file: " + fname);
          }
        } else {
          Serial.println("Upload failed for: " + fname);
          anyFailed = true;
          // 3 Quick flashes Red
          for(int i=0; i<3; i++){ setNeoPixel(255, 0, 0); delay(100); setNeoPixel(0, 0, 0); delay(100); }
          setPersistentStatus("Sync Failed (API)");
        }
      }
      file = root.openNextFile();
    }
    root.close();
    
    if (!anyFailed) {
      setPersistentStatus("Sync OK (" + String(syncedCount) + "/" + String(totalToSync) + ")");
      updateOLED("SYNC: Finished!");
      sendTelegramMessage("Successfully synced " + String(syncedCount) + " session(s).");
      delay(2000);
    }
  }
  
  // Safely restore BT
  WiFi.disconnect(true, true);
  WiFi.mode(WIFI_OFF);
  delay(500);
  
  // We reboot back to normal to restore BT/AP gracefully!
  Serial.println(F("Sync complete. Rebooting back to normal mode..."));
  ESP.restart();
}

// ---------------------------------------------------------
// Logging Control
// ---------------------------------------------------------
void startLogging() {
  if (isLogging) return;
  
  // Generate filename based on GPS time or a simple counter if invalid
  if (gps.date.isValid() && gps.time.isValid()) {
    struct tm t = {0};
    t.tm_year = gps.date.year() - 1900;
    t.tm_mon = gps.date.month() - 1;
    t.tm_mday = gps.date.day();
    t.tm_hour = gps.time.hour();
    t.tm_min = gps.time.minute();
    t.tm_sec = gps.time.second();
    time_t epoch = mktime(&t);
    epoch += (time_t)(appConfig.timezone_offset * 3600.0);
    struct tm *loc = gmtime(&epoch);
    char filename[32];
    snprintf(filename, sizeof(filename), "/log_%04d%02d%02d_%02d%02d%02d.txt",
             loc->tm_year + 1900, loc->tm_mon + 1, loc->tm_mday,
             loc->tm_hour, loc->tm_min, loc->tm_sec);
    currentFileName = String(filename);
  } else {
    // Fallback: find next available counter
    int counter = 1;
    do {
      currentFileName = "/log_" + String(counter) + ".txt";
      counter++;
    } while (SD.exists(currentFileName) && counter < 1000);
  }

  logFile = SD.open(currentFileName, "a");
  if (!logFile) {
    Serial.println(F("Failed to open file for appending"));
    return;
  }
  
  logStartTime = millis();
  isLogging = true;
  Serial.print(F("Started logging to "));
  Serial.println(currentFileName);
}

void stopLogging() {
  if (!isLogging) return;
  if (logFile) {
    logFile.close();
  }
  isLogging = false;
  
  unsigned long duration = (millis() - logStartTime) / 1000;
  String newFileName = currentFileName;
  newFileName.replace(".txt", "_D" + String(duration) + ".txt");
  
  if (SD.rename(currentFileName, newFileName)) {
      Serial.print(F("Renamed log to include duration: "));
      Serial.println(newFileName);
      currentFileName = newFileName; // Update global so the sync button finds it
  } else {
      Serial.println(F("Failed to rename file for duration."));
  }

  Serial.println(F("Stopped logging. (Press SYNC button to upload)"));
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
      if (doc["telegram"].containsKey("send_log")) {
        appConfig.telegram_send_log = doc["telegram"]["send_log"];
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
    snprintf(buf, sizeof(buf), "HDOP: %.1f", gps.hdop.hdop());
    u8g2.drawStr(0, 25, buf);
  } else {
    u8g2.drawStr(0, 25, "Waiting for fix...");
  }
  
  // Line 3: WiFi / Sync Status
  u8g2.drawStr(0, 40, wifiStatusStr.c_str());
  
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
    rtcStatusMsg[0] = '\0';
    persistentStatus = "";
  } else {
    persistentStatus = String(rtcStatusMsg);
  }

  // Setup NeoPixel
  pixels.begin();
  pixels.setBrightness(50);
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
  Serial.printf("Reset reason: %d\n", (int)esp_reset_reason());

  // Initialize SD with 20MHz SPI (default is 4MHz) for maximum read speed
  if (!SD.begin(5, SPI, 20000000)) {
    Serial.println(F("An Error has occurred while mounting SD"));
  } else {
    Serial.println(F("SD mounted successfully"));
    loadConfig();
    currentGpsRate = appConfig.log_frequency_hz;
  }
  
  // ALWAYS initialize pins so they don't float and trigger false button presses
  auto initPin = [](int p) { if(p >= 0) pinMode(p, INPUT_PULLUP); };
  initPin(getPinForButton(appConfig.btn_start_stop));
  initPin(getPinForButton(appConfig.btn_rate));
  initPin(getPinForButton(appConfig.btn_sync));
  initPin(getPinForButton(appConfig.btn_wifi));

  if (bootIntoSync) {
    bootIntoSync = false;
    Serial.println("Booted into SYNC mode. Heap is totally clean!");
    syncAllLogs();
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

  // Bluetooth Setup
  if (!SerialBT.begin("R9-GPS-Logger")) {
    Serial.println(F("Bluetooth init error"));
  }

  // WiFi Setup: AP is OFF by default to eliminate RF coexistence and save battery
  WiFi.mode(WIFI_OFF);
  isApActive = false;
  wifiStatusStr = "WiFi: OFF";
  Serial.println(F("Wi-Fi AP is OFF by default. Press Button 2 (GPIO 27) to toggle AP on/off."));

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
        if (!isLogging) {
           Serial.println(F("SYNC button pressed! Rebooting to sync..."));
           bootIntoSync = true;
           updateOLED("SYNC: Rebooting...");
           delay(1000);
           ESP.restart();
        } else {
           Serial.println(F("Cannot sync while logging. Stop logging first."));
           // Flash Yellow once
           setNeoPixel(255, 255, 0); delay(200); setNeoPixel(0, 0, 0);
        }
      }
    }
  }
  lastSyncButtonState = syncReading;

  // 1e. Handle Wi-Fi AP Toggle Button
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
        toggleWiFiAP();
      }
    }
  }
  lastWifiButtonState = wifiReading;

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
    
    // Route to Bluetooth (RaceChrono)
    if (appConfig.bt_stream && SerialBT.hasClient()) {
      SerialBT.write(buf, bytesRead);
    }
    
    // Route to Flash (SD)
    if (isLogging && logFile) {
      logFile.write(buf, bytesRead);
    }

    // Route to Parser for internal state
    for (size_t i = 0; i < bytesRead; i++) {
      gps.encode(buf[i]);
    }
  }

  // Flush incoming BT to prevent accidental reconfiguration
  while (SerialBT.available() > 0) {
    SerialBT.read();
  }

  // 3. Update LED Status Indicator
  if (isLogging) {
    // Red (Blinking)
    if (millis() - lastBlinkTime > 500) {
      blinkState = !blinkState;
      if (blinkState) setNeoPixel(255, 0, 0);
      else setNeoPixel(0, 0, 0);
      lastBlinkTime = millis();
    }
  } else {
    // Standby
    if (gps.location.isValid()) {
      // Green (Solid)
      setNeoPixel(0, 255, 0);
    } else {
      // Yellow (Blinking)
      if (millis() - lastBlinkTime > 500) {
        blinkState = !blinkState;
        if (blinkState) setNeoPixel(255, 255, 0);
        else setNeoPixel(0, 0, 0);
        lastBlinkTime = millis();
      }
    }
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
    unsigned long oledDelay = isLogging ? 1000 : 2000;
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
    
    Serial.print(F(" | WiFi: "));
    if (WiFi.status() == WL_CONNECTED) {
      Serial.println(WiFi.localIP());
    } else if (isApActive) {
      Serial.println(WiFi.softAPIP());
    } else {
      Serial.println("OFF");
    }
    
    lastDebugTime = millis();
    }
  }
}
