package com.r9.relay123

import android.content.Context
import android.util.Log
import fi.iki.elonen.NanoHTTPD
import java.io.File
import java.io.FileOutputStream
import java.io.InputStream
import kotlin.math.min

class RelayServer(private val context: Context, port: Int = 8000) : NanoHTTPD(port) {

    var onLogMessage: ((String) -> Unit)? = null

    private fun log(msg: String) {
        Log.d("RelayServer", msg)
        onLogMessage?.invoke(msg)
    }

    override fun serve(session: IHTTPSession): Response {
        if (session.method == Method.POST && session.uri.contains("/api/sessions/upload-raw")) {
            // Support both the exact uri and one containing the path (like connectivity test vs main firmware)
            
            val filename = session.parameters["filename"]?.firstOrNull() ?: "unknown_${System.currentTimeMillis()}.txt"
            
            try {
                val contentLengthHeader = session.headers["content-length"] ?: session.headers["Content-Length"]
                val contentLength = contentLengthHeader?.toLong() ?: 0L
                
                if (contentLength <= 0) {
                    log("Error: Received POST without Content-Length for $filename")
                    return newFixedLengthResponse(Response.Status.BAD_REQUEST, MIME_PLAINTEXT, "Missing Content-Length")
                }

                log("Receiving $filename ($contentLength bytes)...")

                val outFile = File(context.cacheDir, filename)
                val inputStream = session.inputStream
                val outputStream = FileOutputStream(outFile)
                
                val buffer = ByteArray(8192)
                var totalRead = 0L
                val startTime = System.currentTimeMillis()
                
                while (totalRead < contentLength) {
                    val bytesToRead = min(buffer.size.toLong(), contentLength - totalRead).toInt()
                    val read = inputStream.read(buffer, 0, bytesToRead)
                    if (read == -1) break
                    outputStream.write(buffer, 0, read)
                    totalRead += read
                }
                outputStream.close()
                
                val duration = System.currentTimeMillis() - startTime
                val speedKbps = if (duration > 0) (totalRead / 1024.0) / (duration / 1000.0) else 0.0
                log("Received locally! Size: $totalRead bytes. Speed: ${String.format("%.2f", speedKbps)} KB/s")
                
                // PHASE 1 BENCHMARK: Homelab Sync OFF (ESP32 <-> Mobile Wi-Fi ONLY)
                val ENABLE_HOMELAB_SYNC = false
                if (!ENABLE_HOMELAB_SYNC) {
                    log("Homelab Sync OFF (Phase 1). Returning 200 OK immediately.")
                    return newFixedLengthResponse(Response.Status.OK, MIME_PLAINTEXT, "OK")
                }
                
                val forwarder = Forwarder(context)
                
                // 1. Check if already delivered
                if (forwarder.isAlreadyDelivered(filename)) {
                    log("$filename was already delivered to Homelab previously! Returning 200 OK.")
                    outFile.delete()
                    return newFixedLengthResponse(Response.Status.OK, MIME_PLAINTEXT, "OK")
                }
                
                // 2. Try to forward immediately (blocking the ESP32 connection!)
                log("Forwarding $filename to Homelab over Cellular...")
                val success = forwarder.uploadToHomelab(filename, outFile) { msg -> log(msg) }
                
                if (success) {
                    log("SUCCESS! Homelab accepted $filename. Telling ESP32 to rename it.")
                    outFile.delete() // Clean up cache
                    return newFixedLengthResponse(Response.Status.OK, MIME_PLAINTEXT, "OK")
                } else {
                    log("FAILED to reach Homelab. Telling ESP32 to keep the file. Will retry later.")
                    // Do not delete outFile, we will sync it in background later
                    return newFixedLengthResponse(Response.Status.SERVICE_UNAVAILABLE, MIME_PLAINTEXT, "Homelab Offline")
                }
                
            } catch (e: Exception) {
                log("Error: ${e.message}")
                e.printStackTrace()
                return newFixedLengthResponse(Response.Status.INTERNAL_ERROR, MIME_PLAINTEXT, e.message)
            }
        }
        return super.serve(session)
    }
}
