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
import java.io.File
import java.net.NetworkInterface
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

class RelayService : Service() {

    private var relayServer: RelayServer? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private var wifiLock: WifiManager.WifiLock? = null

    private var uploadExecutor: ScheduledExecutorService? = null
    private var scheduledRetry: ScheduledFuture<*>? = null
    private val isProcessingQueue = AtomicBoolean(false)
    private var consecutiveFailures = 0

    companion object {
        const val CHANNEL_ID = "r9_relay_service_channel"
        const val NOTIFICATION_ID = 1001

        const val ACTION_START = "com.r9.relay123.action.START"
        const val ACTION_STOP = "com.r9.relay123.action.STOP"
        const val ACTION_RETRY_NOW = "com.r9.relay123.action.RETRY_NOW"

        private val BACKOFF_SECONDS = longArrayOf(10L, 30L, 60L, 120L)

        @Volatile
        var isRunning: Boolean = false
            private set

        @Volatile
        var isUploading: Boolean = false
            private set

        var onLogMessage: ((String) -> Unit)? = null
        var onStatusChange: ((Boolean) -> Unit)? = null
        var onQueueChange: (() -> Unit)? = null

        val logMessages = mutableListOf<String>()

        fun log(msg: String) {
            Log.d("RelayService", msg)
            synchronized(logMessages) {
                logMessages.add(0, msg)
                if (logMessages.size > 80) {
                    logMessages.removeAt(logMessages.size - 1)
                }
            }
            onLogMessage?.invoke(msg)
        }

        fun getPendingDir(context: Context): File {
            val dir = File(context.filesDir, "pending_uploads")
            if (!dir.exists()) dir.mkdirs()
            return dir
        }

        fun getRejectedDir(context: Context): File {
            val dir = File(context.filesDir, "rejected_uploads")
            if (!dir.exists()) dir.mkdirs()
            return dir
        }

        private fun isTimestampedLog(name: String): Boolean {
            if (!name.startsWith("log_") || name.length < 13) return false
            for (i in 4 until 12) {
                if (!name[i].isDigit()) return false
            }
            return name[12] == '_'
        }

        /**
         * Returns pending files sorted newest-first: timestamped log_YYYYMMDD_... first (descending),
         * then other files descending by filename.
         */
        fun getPendingFiles(context: Context): List<File> {
            val dir = getPendingDir(context)
            val files = dir.listFiles { f -> f.isFile && !f.name.endsWith(".tmp") } ?: return emptyList()
            return files.sortedWith(Comparator { a, b ->
                val aTs = isTimestampedLog(a.name)
                val bTs = isTimestampedLog(b.name)
                if (aTs != bTs) return@Comparator if (aTs) -1 else 1
                b.name.compareTo(a.name)
            })
        }

        fun getRejectedFiles(context: Context): List<Pair<File, String>> {
            val dir = getRejectedDir(context)
            val forwarder = Forwarder(context)
            val files = dir.listFiles { f -> f.isFile } ?: return emptyList()
            return files
                .sortedByDescending { it.lastModified() }
                .map { f -> Pair(f, forwarder.getRejectionReason(f.name)) }
        }

        fun clearRejectedFiles(context: Context) {
            val forwarder = Forwarder(context)
            val dir = getRejectedDir(context)
            dir.listFiles()?.forEach { f ->
                forwarder.clearRejectionReason(f.name)
                f.delete()
            }
            log("Cleared rejected files.")
            onQueueChange?.invoke()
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

        fun triggerRetryNow(context: Context) {
            val intent = Intent(context, RelayService::class.java).apply {
                action = ACTION_RETRY_NOW
            }
            ContextCompat.startForegroundService(context, intent)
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
            } catch (_: Exception) { }
            return "Unknown IP"
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
        uploadExecutor = Executors.newSingleThreadScheduledExecutor()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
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
            ACTION_RETRY_NOW -> {
                startRelayServer()
                consecutiveFailures = 0
                log("Manual retry triggered.")
                scheduleQueueDrain(0L)
                return START_STICKY
            }
            else -> {
                startRelayServer()
                // Clean up any stale .tmp files left from a crash and drain any pending files
                getPendingDir(this).listFiles { f -> f.name.endsWith(".tmp") }?.forEach { it.delete() }
                if (getPendingFiles(this).isNotEmpty()) {
                    scheduleQueueDrain(1L)
                }
                return START_STICKY
            }
        }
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

    private fun scheduleQueueDrain(delaySeconds: Long) {
        val executor = uploadExecutor ?: return
        if (executor.isShutdown) return

        synchronized(this) {
            scheduledRetry?.cancel(false)
            scheduledRetry = executor.schedule({
                drainPendingQueue()
            }, delaySeconds, TimeUnit.SECONDS)
        }
    }

    private fun drainPendingQueue() {
        if (!isProcessingQueue.compareAndSet(false, true)) return

        try {
            val forwarder = Forwarder(this)
            var hitTransientFailure = false

            while (isRunning) {
                val pending = getPendingFiles(this)
                if (pending.isEmpty()) {
                    consecutiveFailures = 0
                    val ip = getLocalIpAddress()
                    updateNotification("Listening on $ip:8000 | All synced")
                    break
                }

                isUploading = true
                onQueueChange?.invoke()

                val file = pending.first()
                val filename = file.name
                updateNotification("Uploading $filename (${pending.size} pending)...")

                when (val result = forwarder.uploadToHomelab(filename, file) { msg -> log(msg) }) {
                    is UploadResult.Success -> {
                        consecutiveFailures = 0
                        file.delete()
                        log("SUCCESS! Delivered $filename to Homelab (${result.host}).")
                        onQueueChange?.invoke()
                    }
                    is UploadResult.PermanentFailure -> {
                        // Move out of pending_uploads so a corrupted / no-fix file never blocks the queue
                        val rejectedFile = File(getRejectedDir(this), filename)
                        if (rejectedFile.exists()) rejectedFile.delete()
                        if (!file.renameTo(rejectedFile)) {
                            file.copyTo(rejectedFile, overwrite = true)
                            file.delete()
                        }
                        forwarder.saveRejectionReason(filename, result.reason)
                        log("REJECTED $filename (${result.reason}). Removed from retry queue.")
                        onQueueChange?.invoke()
                    }
                    is UploadResult.TransientFailure -> {
                        hitTransientFailure = true
                        consecutiveFailures++
                        val backoffIdx = (consecutiveFailures - 1).coerceIn(0, BACKOFF_SECONDS.lastIndex)
                        val delaySec = BACKOFF_SECONDS[backoffIdx]
                        log("Homelab upload deferred for $filename (${result.reason}). Retrying in ${delaySec}s (${pending.size} pending)...")
                        updateNotification("${pending.size} pending — retrying in ${delaySec}s")
                        scheduleQueueDrain(delaySec)
                        break
                    }
                }
            }

            if (!hitTransientFailure && getPendingFiles(this).isEmpty()) {
                val ip = getLocalIpAddress()
                updateNotification("Listening on $ip:8000")
            }
        } catch (e: Exception) {
            log("Queue worker error: ${e.message}")
            scheduleQueueDrain(30L)
        } finally {
            isUploading = false
            isProcessingQueue.set(false)
            onQueueChange?.invoke()
        }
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
        val pendingCount = getPendingFiles(this).size
        val initialStatus = if (pendingCount > 0) {
            "Listening on $ip:8000 | $pendingCount pending"
        } else {
            "Listening on $ip:8000"
        }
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
                        if (msg.startsWith("Receiving") || msg.startsWith("Saved")) {
                            updateNotification(msg)
                        }
                    }
                    onFileQueued = { _ ->
                        consecutiveFailures = 0
                        onQueueChange?.invoke()
                        scheduleQueueDrain(0L)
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
            scheduledRetry?.cancel(true)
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
        uploadExecutor?.shutdownNow()
        uploadExecutor = null
    }
}
