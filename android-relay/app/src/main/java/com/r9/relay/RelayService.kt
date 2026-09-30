package com.r9.relay123

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import java.net.NetworkInterface

class RelayService : Service() {

    private var relayServer: RelayServer? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private var wifiLock: WifiManager.WifiLock? = null

    companion object {
        const val CHANNEL_ID = "r9_relay_service_channel"
        const val NOTIFICATION_ID = 1001

        const val ACTION_START = "com.r9.relay123.action.START"
        const val ACTION_STOP = "com.r9.relay123.action.STOP"

        @Volatile
        var isRunning: Boolean = false
            private set

        var onLogMessage: ((String) -> Unit)? = null
        var onStatusChange: ((Boolean) -> Unit)? = null

        val logMessages = mutableListOf<String>()

        fun log(msg: String) {
            Log.d("RelayService", msg)
            synchronized(logMessages) {
                logMessages.add(0, msg)
                if (logMessages.size > 50) {
                    logMessages.removeAt(logMessages.size - 1)
                }
            }
            onLogMessage?.invoke(msg)
        }

        fun startService(context: Context) {
            val intent = Intent(context, RelayService::class.java).apply {
                action = ACTION_START
            }
            ContextCompat.startForegroundService(context, intent)
        }

        fun stopService(context: Context) {
            val intent = Intent(context, RelayService::class.java).apply {
                action = ACTION_STOP
            }
            context.startService(intent)
        }

        fun getLocalIpAddress(): String {
            try {
                val interfaces = java.util.Collections.list(NetworkInterface.getNetworkInterfaces())
                for (intf in interfaces) {
                    if (intf.name.contains("wlan") || intf.name.contains("ap") || intf.name.contains("rndis") || intf.name.contains("swlan")) {
                        val addrs = java.util.Collections.list(intf.inetAddresses)
                        for (addr in addrs) {
                            if (!addr.isLoopbackAddress && (addr.hostAddress?.indexOf(':') ?: -1) < 0) {
                                return addr.hostAddress ?: ""
                            }
                        }
                    }
                }
            } catch (ex: Exception) { }
            return "Unknown IP"
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            log("Stopping background service via user request...")
            stopRelayServer()
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                stopForeground(STOP_FOREGROUND_REMOVE)
            } else {
                @Suppress("DEPRECATION")
                stopForeground(true)
            }
            stopSelf()
            return START_NOT_STICKY
        }

        startRelayServer()
        return START_STICKY
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "R9 GPS Relay Background Service",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "Keeps the HTTP store-and-forward server active in background"
                setShowBadge(false)
            }
            val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            manager.createNotificationChannel(channel)
        }
    }

    private fun buildNotification(statusText: String): Notification {
        val openAppIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP
        }
        val openPendingIntent = PendingIntent.getActivity(
            this,
            0,
            openAppIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) PendingIntent.FLAG_IMMUTABLE else 0)
        )

        val stopIntent = Intent(this, RelayService::class.java).apply {
            action = ACTION_STOP
        }
        val stopPendingIntent = PendingIntent.getService(
            this,
            1,
            stopIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) PendingIntent.FLAG_IMMUTABLE else 0)
        )

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("R9 GPS Logger Relay")
            .setContentText(statusText)
            .setSmallIcon(android.R.drawable.stat_notify_sync)
            .setOngoing(true)
            .setContentIntent(openPendingIntent)
            .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Stop", stopPendingIntent)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build()
    }

    private fun updateNotification(statusText: String) {
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        manager.notify(NOTIFICATION_ID, buildNotification(statusText))
    }

    private fun acquireLocks() {
        try {
            if (wakeLock == null) {
                val powerManager = getSystemService(Context.POWER_SERVICE) as PowerManager
                wakeLock = powerManager.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "R9Relay::ServerWakeLock").apply {
                    setReferenceCounted(false)
                }
            }
            if (wakeLock?.isHeld == false) {
                wakeLock?.acquire()
                Log.d("RelayService", "Partial WakeLock acquired")
            }
        } catch (e: Exception) {
            Log.e("RelayService", "Failed to acquire WakeLock: ${e.message}")
        }

        try {
            if (wifiLock == null) {
                val wifiManager = applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
                wifiLock = wifiManager.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "R9Relay::WifiLock").apply {
                    setReferenceCounted(false)
                }
            }
            if (wifiLock?.isHeld == false) {
                wifiLock?.acquire()
                Log.d("RelayService", "WifiLock acquired")
            }
        } catch (e: Exception) {
            Log.e("RelayService", "Failed to acquire WifiLock: ${e.message}")
        }
    }

    private fun releaseLocks() {
        try {
            if (wakeLock?.isHeld == true) {
                wakeLock?.release()
                Log.d("RelayService", "WakeLock released")
            }
        } catch (e: Exception) {
            Log.e("RelayService", "Error releasing WakeLock: ${e.message}")
        }

        try {
            if (wifiLock?.isHeld == true) {
                wifiLock?.release()
                Log.d("RelayService", "WifiLock released")
            }
        } catch (e: Exception) {
            Log.e("RelayService", "Error releasing WifiLock: ${e.message}")
        }
    }

    private fun startRelayServer() {
        if (isRunning && relayServer != null) {
            return
        }

        val ip = getLocalIpAddress()
        val initialStatus = "Listening on $ip:8000"
        val notification = buildNotification(initialStatus)

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }

        acquireLocks()

        try {
            if (relayServer == null) {
                relayServer = RelayServer(this).apply {
                    onLogMessage = { msg ->
                        log(msg)
                        if (msg.startsWith("Receiving") || msg.startsWith("SUCCESS") || msg.startsWith("FAILED") || msg.startsWith("Forwarding")) {
                            updateNotification(msg)
                        }
                    }
                }
            }
            relayServer?.start()
            isRunning = true
            onStatusChange?.invoke(true)
            log("Relay Server started on port 8000 (IP: $ip)")
        } catch (e: Exception) {
            isRunning = false
            onStatusChange?.invoke(false)
            log("Failed to start Relay Server: ${e.message}")
        }
    }

    private fun stopRelayServer() {
        try {
            relayServer?.stop()
            relayServer = null
        } catch (e: Exception) {
            Log.e("RelayService", "Error stopping RelayServer: ${e.message}")
        }

        releaseLocks()
        isRunning = false
        onStatusChange?.invoke(false)
        log("Relay Server stopped.")
    }

    override fun onDestroy() {
        super.onDestroy()
        stopRelayServer()
    }
}
