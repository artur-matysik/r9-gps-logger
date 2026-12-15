package com.r9.relay123

import android.content.Context
import android.util.Log
import java.io.File
import java.io.FileInputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReferenceArray

sealed class UploadResult {
    data class Success(val host: String) : UploadResult()
    data class PermanentFailure(val httpCode: Int, val reason: String) : UploadResult()
    data class TransientFailure(val reason: String) : UploadResult()
}

class Forwarder(private val context: Context) {

    private val prefs = context.getSharedPreferences("relay_prefs", Context.MODE_PRIVATE)

    companion object {
        private const val PROBE_TIMEOUT_MS = 5000
        private const val CONNECT_TIMEOUT_MS = 20000
        private const val READ_TIMEOUT_MS = 120000
    }

    fun isAlreadyDelivered(filename: String): Boolean {
        return prefs.getBoolean("delivered_$filename", false)
    }

    fun markAsDelivered(filename: String) {
        prefs.edit().putBoolean("delivered_$filename", true).apply()
    }

    fun saveRejectionReason(filename: String, reason: String) {
        prefs.edit().putString("rejected_reason_$filename", reason).apply()
    }

    fun getRejectionReason(filename: String): String {
        return prefs.getString("rejected_reason_$filename", "Rejected by server") ?: "Rejected by server"
    }

    fun clearRejectionReason(filename: String) {
        prefs.edit().remove("rejected_reason_$filename").apply()
    }

    /**
     * Probes all configured Homelab IPs in parallel with a roaming-friendly 5s timeout,
     * returning the highest-priority reachable IP as soon as it can be determined.
     */
    private fun findWorkingHost(onLog: ((String) -> Unit)? = null): String? {
        val ipListString = prefs.getString("target_ips", BuildConfig.DEFAULT_TARGET_IPS) ?: ""
        val ips = ipListString.split(",").map { it.trim() }.filter { it.isNotEmpty() }
        if (ips.isEmpty()) return null

        val pool = Executors.newFixedThreadPool(ips.size.coerceAtMost(6))
        // State per IP: null = pending, true = reachable, false = unreachable
        val results = AtomicReferenceArray<Boolean?>(ips.size)
        val latch = CountDownLatch(ips.size)
        val lock = Object()

        for (i in ips.indices) {
            val ip = ips[i]
            pool.execute {
                var ok = false
                try {
                    Log.d("Forwarder", "Probing $ip...")
                    val url = URL("http://$ip:3000/")
                    val connection = (url.openConnection() as HttpURLConnection).apply {
                        requestMethod = "GET"
                        connectTimeout = PROBE_TIMEOUT_MS
                        readTimeout = PROBE_TIMEOUT_MS
                    }
                    try {
                        val responseCode = connection.responseCode
                        ok = responseCode in 200..499
                    } finally {
                        connection.disconnect()
                    }
                } catch (e: Exception) {
                    Log.d("Forwarder", "$ip unreachable: ${e.message}")
                }
                results.set(i, ok)
                synchronized(lock) { lock.notifyAll() }
                latch.countDown()
            }
        }

        val deadline = System.currentTimeMillis() + PROBE_TIMEOUT_MS + 1000L
        var chosenIp: String? = null

        synchronized(lock) {
            while (System.currentTimeMillis() < deadline) {
                // Check if the highest-priority unresolved or reachable IP is decided
                var allHigherFailed = true
                for (i in ips.indices) {
                    val state = results.get(i)
                    if (state == true && allHigherFailed) {
                        chosenIp = ips[i]
                        break
                    }
                    if (state == null) {
                        allHigherFailed = false
                        break
                    }
                }
                if (chosenIp != null || latch.count == 0L) break

                val remaining = deadline - System.currentTimeMillis()
                if (remaining > 0) {
                    try {
                        lock.wait(remaining.coerceAtMost(200L))
                    } catch (_: InterruptedException) {
                        break
                    }
                }
            }
        }

        // If higher-priority IPs timed out, fall back to any lower-priority IP that succeeded
        if (chosenIp == null) {
            for (i in ips.indices) {
                if (results.get(i) == true) {
                    chosenIp = ips[i]
                    break
                }
            }
        }

        pool.shutdownNow()
        try {
            pool.awaitTermination(200, TimeUnit.MILLISECONDS)
        } catch (_: InterruptedException) { }

        if (chosenIp != null) {
            Log.d("Forwarder", "Selected Homelab host: $chosenIp")
        } else {
            onLog?.invoke("Homelab unreachable across ${ips.size} configured IP(s).")
        }
        return chosenIp
    }

    fun uploadToHomelab(filename: String, file: File, onLog: ((String) -> Unit)? = null): UploadResult {
        if (!file.exists() || file.length() == 0L) {
            return UploadResult.PermanentFailure(400, "Empty or missing file")
        }

        val workingIp = findWorkingHost(onLog)
            ?: return UploadResult.TransientFailure("No Homelab IPs reachable")

        val urlString = "http://$workingIp:3000/api/sessions/upload-raw?filename=$filename"
        onLog?.invoke("Uploading $filename (${file.length() / 1024} KB) to $workingIp...")

        var connection: HttpURLConnection? = null
        try {
            val url = URL(urlString)
            connection = (url.openConnection() as HttpURLConnection).apply {
                doOutput = true
                requestMethod = "POST"
                setRequestProperty("Content-Type", "application/octet-stream")
                setRequestProperty("Content-Length", file.length().toString())
                setFixedLengthStreamingMode(file.length())
                connectTimeout = CONNECT_TIMEOUT_MS
                readTimeout = READ_TIMEOUT_MS
            }

            connection.outputStream.use { outputStream ->
                FileInputStream(file).use { inputStream ->
                    val buffer = ByteArray(8192)
                    var bytesRead: Int
                    while (inputStream.read(buffer).also { bytesRead = it } != -1) {
                        outputStream.write(buffer, 0, bytesRead)
                    }
                    outputStream.flush()
                }
            }

            val responseCode = connection.responseCode
            val responseText = try {
                val stream = if (responseCode in 200..299) connection.inputStream else connection.errorStream
                stream?.bufferedReader()?.use { it.readText() }?.trim() ?: ""
            } catch (_: Exception) {
                ""
            }

            onLog?.invoke("Homelab ($workingIp) responded HTTP $responseCode" +
                if (responseText.isNotEmpty() && responseCode !in 200..299) ": $responseText" else "")

            return when {
                responseCode in 200..299 -> {
                    markAsDelivered(filename)
                    UploadResult.Success(workingIp)
                }
                // 408 Request Timeout & 429 Too Many Requests are transient; other 4xx (e.g. 400 No valid GPS points, 409 Duplicate) are permanent
                responseCode in 400..499 && responseCode != 408 && responseCode != 429 -> {
                    val reason = if (responseText.isNotEmpty()) "HTTP $responseCode: $responseText" else "HTTP $responseCode"
                    UploadResult.PermanentFailure(responseCode, reason)
                }
                else -> {
                    UploadResult.TransientFailure("HTTP $responseCode" + if (responseText.isNotEmpty()) ": $responseText" else "")
                }
            }
        } catch (e: Exception) {
            val msg = e.message ?: e.javaClass.simpleName
            onLog?.invoke("Upload interrupted: $msg")
            return UploadResult.TransientFailure(msg)
        } finally {
            connection?.disconnect()
        }
    }
}
