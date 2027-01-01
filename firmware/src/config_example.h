#pragma once

// ==========================================
// User Configuration Template (Seeed XIAO ESP32S3 Plus)
//
// INSTRUCTIONS:
// 1. Copy this file to "src/config.h".
// 2. Replace the placeholder values with your real credentials.
// 3. IMPORTANT: "config.h" is gitignored. NEVER commit real credentials to Git!
// ==========================================

// Your mobile hotspot credentials
#define HOTSPOT_SSID "<YOUR_HOTSPOT_SSID>"
#define HOTSPOT_PASSWORD "<YOUR_HOTSPOT_PASSWORD>"

// Telegram Bot credentials
// Talk to @BotFather on Telegram to create a bot and get a token
#define TELEGRAM_BOT_TOKEN "<YOUR_TELEGRAM_BOT_TOKEN>"

// Talk to @userinfobot on Telegram to get your Chat ID
#define TELEGRAM_CHAT_ID "<YOUR_TELEGRAM_CHAT_ID>"

// Telegram Notification Settings
#define TELEGRAM_SEND_MESSAGE   true  // Turn on/off Telegram notifications
#define TELEGRAM_SEND_IF_EMPTY  false // Send message if there were no new files to sync

// ESP-NOW Pilot & Cockpit Receiver Settings
#define ESPNOW_WIFI_CHANNEL     1      // 2.4GHz Wi-Fi channel for ESP-NOW (must match Pilot & Receiver)
#define MOCK_SPEED_DELTA_MIN  -10.0f   // km/h: Lower delta bound (slower than reference)
#define MOCK_SPEED_DELTA_MAX    5.0f   // km/h: Upper delta bound (faster than reference)
#define MOCK_SPEED_PERIOD_MS   6000    // Full oscillation period in milliseconds
#define MOCK_SEND_INTERVAL_MS   100    // Send interval in milliseconds (100ms = 10Hz)
