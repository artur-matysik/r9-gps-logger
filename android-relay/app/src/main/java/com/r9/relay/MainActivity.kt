package com.r9.relay123

import android.content.Context
import android.net.wifi.WifiManager
import android.os.Bundle
import android.text.Editable
import android.text.TextWatcher
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import java.net.NetworkInterface

class MainActivity : AppCompatActivity() {
    
    private var relayServer: RelayServer? = null
    private lateinit var logTextView: TextView
    private lateinit var ipEditText: EditText
    private val logMessages = mutableListOf<String>()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        
        val prefs = getSharedPreferences("relay_prefs", Context.MODE_PRIVATE)
        
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(32, 32, 32, 32)
        }
        
        val title = TextView(this).apply {
            text = "Homelab Target IPs (Comma-separated priority list):"
            textSize = 14f
        }
        
        ipEditText = EditText(this).apply {
            setText(prefs.getString("target_ips", "192.168.0.5, 100.75.201.72, 180.129.49.30"))
            textSize = 16f
            addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
                override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
                override fun afterTextChanged(s: Editable?) {
                    prefs.edit().putString("target_ips", s.toString()).apply()
                }
            })
        }
        
        logTextView = TextView(this).apply {
            textSize = 14f
            setPadding(0, 32, 0, 0)
        }
        
        layout.addView(title)
        layout.addView(ipEditText)
        layout.addView(logTextView)
        
        setContentView(layout)
        
        updateUI("Starting Server...")

        try {
            relayServer = RelayServer(this)
            relayServer?.onLogMessage = { msg ->
                runOnUiThread {
                    logMessages.add(0, msg)
                    if (logMessages.size > 20) logMessages.removeLast()
                    updateUI("Status: RUNNING")
                }
            }
            relayServer?.start()
            updateUI("Status: RUNNING")
        } catch (e: Exception) {
            updateUI("Status: FAILED TO START (${e.message})")
        }
    }
    
    private fun getLocalIpAddress(): String {
        try {
            val interfaces = java.util.Collections.list(NetworkInterface.getNetworkInterfaces())
            for (intf in interfaces) {
                if (intf.name.contains("wlan") || intf.name.contains("ap") || intf.name.contains("rndis") || intf.name.contains("swlan")) {
                    val addrs = java.util.Collections.list(intf.inetAddresses)
                    for (addr in addrs) {
                        if (!addr.isLoopbackAddress && addr.hostAddress.indexOf(':') < 0) {
                            return addr.hostAddress ?: ""
                        }
                    }
                }
            }
        } catch (ex: Exception) { }
        return "Unknown IP"
    }

    private fun updateUI(status: String) {
        val ip = getLocalIpAddress()
        val builder = StringBuilder()
        builder.append("BluCam Relay\n")
        builder.append("$status\n\n")
        builder.append("Listen IP: $ip\n")
        builder.append("Port: 8000\n\n")
        builder.append("--- Recent Activity ---\n")
        logMessages.forEach { builder.append("$it\n") }
        
        logTextView.text = builder.toString()
    }

    override fun onDestroy() {
        super.onDestroy()
        relayServer?.stop()
    }
}
