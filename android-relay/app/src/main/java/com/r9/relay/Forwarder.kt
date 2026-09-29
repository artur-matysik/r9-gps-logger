package com.r9.relay123

import android.content.Context
import android.util.Log
import java.io.File
import java.io.FileInputStream
import java.net.HttpURLConnection
import java.net.URL

class Forwarder(private val context: Context) {
    
    private val prefs = context.getSharedPreferences("relay_prefs", Context.MODE_PRIVATE)
    
    fun isAlreadyDelivered(filename: String): Boolean {
        return prefs.getBoolean("delivered_$filename", false)
    }
    
    fun markAsDelivered(filename: String) {
        prefs.edit().putBoolean("delivered_$filename", true).apply()
    }
    
    private fun findWorkingHost(): String? {
        val ipListString = prefs.getString("target_ips", "192.168.0.5,100.75.201.72,180.129.49.30") ?: ""
        val ips = ipListString.split(",").map { it.trim() }.filter { it.isNotEmpty() }
        
        for (ip in ips) {
            Log.d("Forwarder", "Pinging $ip...")
            try {
                val url = URL("http://$ip:3000/")
                val connection = url.openConnection() as HttpURLConnection
                connection.requestMethod = "GET"
                connection.connectTimeout = 2000 // Fast 2-second timeout
                connection.readTimeout = 2000
                
                val responseCode = connection.responseCode
                if (responseCode >= 200) {
                    Log.d("Forwarder", "Success! $ip is the active Homelab.")
                    return ip
                }
            } catch (e: Exception) {
                Log.d("Forwarder", "$ip is offline or not the Homelab.")
            }
        }
        return null
    }
    
    fun uploadToHomelab(filename: String, file: File, onLog: ((String) -> Unit)? = null): Boolean {
        val workingIp = findWorkingHost()
        
        if (workingIp == null) {
            onLog?.invoke("FAILED: No Homelab IPs are reachable.")
            return false
        }
        
        val urlString = "http://$workingIp:3000/api/sessions/upload-raw?filename=$filename"
        onLog?.invoke("Forwarding $filename to $workingIp...")
        
        try {
            val url = URL(urlString)
            val connection = url.openConnection() as HttpURLConnection
            connection.doOutput = true
            connection.requestMethod = "POST"
            connection.setRequestProperty("Content-Type", "application/octet-stream")
            connection.setRequestProperty("Content-Length", file.length().toString())
            connection.connectTimeout = 15000
            connection.readTimeout = 120000
            
            val outputStream = connection.outputStream
            val inputStream = FileInputStream(file)
            
            val buffer = ByteArray(8192)
            var bytesRead: Int
            while (inputStream.read(buffer).also { bytesRead = it } != -1) {
                outputStream.write(buffer, 0, bytesRead)
            }
            
            outputStream.flush()
            outputStream.close()
            inputStream.close()
            
            val responseCode = connection.responseCode
            onLog?.invoke("Homelab responded with HTTP $responseCode")
            
            if (responseCode == 200) {
                markAsDelivered(filename)
                return true
            }
            
        } catch (e: Exception) {
            onLog?.invoke("Upload crashed: ${e.message}")
        }
        return false
    }
}
