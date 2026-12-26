package com.r9.relay123

import android.content.Context
import android.util.Log
import fi.iki.elonen.NanoHTTPD
import java.io.File
import java.io.FileOutputStream
import kotlin.math.min

class RelayServer(private val context: Context, port: Int = 8000) : NanoHTTPD(port) {

    var onLogMessage: ((String) -> Unit)? = null
    var onFileQueued: ((String) -> Unit)? = null

    private fun log(msg: String) {
        Log.d("RelayServer", msg)
        onLogMessage?.invoke(msg)
    }

    override fun serve(session: IHTTPSession): Response {
        if (session.method == Method.POST && session.uri.contains("/api/sessions/upload-raw")) {
            val rawFilename = session.parameters["filename"]?.firstOrNull() ?: "unknown_${System.currentTimeMillis()}.txt"
            val filename = File(rawFilename).name // Sanitize path traversal

            try {
                val contentLengthHeader = session.headers["content-length"] ?: session.headers["Content-Length"]
                val contentLength = contentLengthHeader?.toLongOrNull() ?: -1L

                if (contentLengthHeader == null || contentLength < 0L) {
                    log("Error: Received POST without Content-Length for $filename")
                    return newFixedLengthResponse(Response.Status.BAD_REQUEST, MIME_PLAINTEXT, "Missing Content-Length")
                }

                if (contentLength == 0L) {
                    log("Skipping empty file $filename (0 bytes) — returning 200 OK so ESP32 does not retry.")
                    return newFixedLengthResponse(Response.Status.OK, MIME_PLAINTEXT, "EMPTY_SKIPPED")
                }

                log("Receiving $filename ($contentLength bytes)...")

                val pendingDir = RelayService.getPendingDir(context)
                val tempFile = File(pendingDir, "$filename.tmp")
                val finalFile = File(pendingDir, filename)

                val inputStream = session.inputStream
                var totalRead = 0L
                val startTime = System.currentTimeMillis()

                FileOutputStream(tempFile).use { outputStream ->
                    val buffer = ByteArray(8192)
                    while (totalRead < contentLength) {
                        val bytesToRead = min(buffer.size.toLong(), contentLength - totalRead).toInt()
                        val read = inputStream.read(buffer, 0, bytesToRead)
                        if (read == -1) break
                        outputStream.write(buffer, 0, read)
                        totalRead += read
                    }
                    outputStream.flush()
                }

                if (totalRead < contentLength) {
                    tempFile.delete()
                    log("Incomplete upload for $filename: got $totalRead of $contentLength bytes")
                    return newFixedLengthResponse(Response.Status.INTERNAL_ERROR, MIME_PLAINTEXT, "Incomplete upload")
                }

                val duration = System.currentTimeMillis() - startTime
                val speedKbps = if (duration > 0) (totalRead / 1024.0) / (duration / 1000.0) else 0.0

                val forwarder = Forwarder(context)
                if (forwarder.isAlreadyDelivered(filename)) {
                    tempFile.delete()
                    log("$filename already delivered previously. Returning 200 OK.")
                    return newFixedLengthResponse(Response.Status.OK, MIME_PLAINTEXT, "OK")
                }

                // Atomically commit to persistent pending queue
                if (finalFile.exists()) finalFile.delete()
                if (!tempFile.renameTo(finalFile)) {
                    tempFile.copyTo(finalFile, overwrite = true)
                    tempFile.delete()
                }

                log("Saved $filename (${String.format("%.1f", speedKbps)} KB/s). Queued for Homelab upload — ESP32 ACK 200 OK.")
                onFileQueued?.invoke(filename)

                // Immediately ACK ESP32 so Wi-Fi/Hotspot can be turned off right away;
                // RelayService will forward to Homelab asynchronously with retries.
                return newFixedLengthResponse(Response.Status.OK, MIME_PLAINTEXT, "QUEUED")

            } catch (e: Exception) {
                log("Error receiving $filename: ${e.message}")
                e.printStackTrace()
                return newFixedLengthResponse(Response.Status.INTERNAL_ERROR, MIME_PLAINTEXT, e.message ?: "Error")
            }
        }
        return super.serve(session)
    }
}
