package com.r9.relay123

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.text.Editable
import android.text.TextWatcher
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity

class MainActivity : AppCompatActivity() {

    private lateinit var statusTextView: TextView
    private lateinit var queueTextView: TextView
    private lateinit var logTextView: TextView
    private lateinit var ipEditText: EditText
    private lateinit var btnToggleService: Button
    private lateinit var btnBatteryOpt: Button
    private lateinit var btnRetryNow: Button
    private lateinit var btnClearRejected: Button

    companion object {
        private const val PERMISSION_REQUEST_POST_NOTIFICATIONS = 101
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val prefs = getSharedPreferences("relay_prefs", Context.MODE_PRIVATE)

        val rootLayout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(32, 32, 32, 32)
        }

        val headerTitle = TextView(this).apply {
            text = "R9 GPS Logger Relay"
            textSize = 20f
            setTypeface(null, Typeface.BOLD)
            setPadding(0, 0, 0, 12)
        }

        statusTextView = TextView(this).apply {
            textSize = 14f
            setPadding(0, 0, 0, 12)
        }

        val buttonContainer = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(0, 0, 0, 12)
        }

        btnToggleService = Button(this).apply {
            text = "Stop Background Service"
            setOnClickListener {
                if (RelayService.isRunning) {
                    RelayService.stopService(this@MainActivity)
                } else {
                    RelayService.startService(this@MainActivity)
                }
            }
        }

        btnBatteryOpt = Button(this).apply {
            setOnClickListener {
                requestIgnoreBatteryOptimization()
            }
        }

        val btnParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
            marginEnd = 8
        }
        val btnBatteryParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
            marginStart = 8
        }
        buttonContainer.addView(btnToggleService, btnParams)
        buttonContainer.addView(btnBatteryOpt, btnBatteryParams)

        // Store-and-Forward Queue Status & Controls
        val queueTitle = TextView(this).apply {
            text = "Upload Queue (Saved on Phone -> Homelab)"
            textSize = 14f
            setTypeface(null, Typeface.BOLD)
            setPadding(0, 8, 0, 4)
        }

        queueTextView = TextView(this).apply {
            textSize = 13f
            setPadding(0, 0, 0, 8)
        }

        val queueButtons = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(0, 0, 0, 12)
        }

        btnRetryNow = Button(this).apply {
            text = "Retry Now"
            setOnClickListener {
                RelayService.triggerRetryNow(this@MainActivity)
            }
        }

        btnClearRejected = Button(this).apply {
            text = "Clear Rejected"
            setOnClickListener {
                RelayService.clearRejectedFiles(this@MainActivity)
                updateQueueUI()
            }
        }

        val retryParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
            marginEnd = 8
        }
        val clearParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
            marginStart = 8
        }
        queueButtons.addView(btnRetryNow, retryParams)
        queueButtons.addView(btnClearRejected, clearParams)

        val ipTitle = TextView(this).apply {
            text = "Homelab Target IPs (Comma-separated priority list):"
            textSize = 14f
            setTypeface(null, Typeface.BOLD)
            setPadding(0, 4, 0, 4)
        }

        ipEditText = EditText(this).apply {
            setText(prefs.getString("target_ips", BuildConfig.DEFAULT_TARGET_IPS))
            textSize = 14f
            addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
                override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
                override fun afterTextChanged(s: Editable?) {
                    prefs.edit().putString("target_ips", s.toString()).apply()
                }
            })
        }

        val logTitle = TextView(this).apply {
            text = "--- Activity & Logs (Runs in Background) ---"
            textSize = 13f
            setTypeface(null, Typeface.BOLD)
            setPadding(0, 12, 0, 8)
        }

        logTextView = TextView(this).apply {
            textSize = 12f
        }

        val scrollView = ScrollView(this).apply {
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                0,
                1f
            )
            addView(logTextView)
        }

        rootLayout.addView(headerTitle)
        rootLayout.addView(statusTextView)
        rootLayout.addView(buttonContainer)
        rootLayout.addView(queueTitle)
        rootLayout.addView(queueTextView)
        rootLayout.addView(queueButtons)
        rootLayout.addView(ipTitle)
        rootLayout.addView(ipEditText)
        rootLayout.addView(logTitle)
        rootLayout.addView(scrollView)

        setContentView(rootLayout)

        requestNotificationPermissionIfNeeded()

        if (!RelayService.isRunning) {
            RelayService.startService(this)
        }

        updateUI()
    }

    override fun onResume() {
        super.onResume()
        RelayService.onLogMessage = {
            runOnUiThread { updateLogsUI() }
        }
        RelayService.onStatusChange = {
            runOnUiThread { updateUI() }
        }
        RelayService.onQueueChange = {
            runOnUiThread { updateQueueUI() }
        }
        updateUI()
    }

    override fun onPause() {
        super.onPause()
        RelayService.onLogMessage = null
        RelayService.onStatusChange = null
        RelayService.onQueueChange = null
    }

    private fun requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(
                    arrayOf(Manifest.permission.POST_NOTIFICATIONS),
                    PERMISSION_REQUEST_POST_NOTIFICATIONS
                )
            }
        }
    }

    private fun isBatteryOptimizationIgnored(): Boolean {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            val powerManager = getSystemService(Context.POWER_SERVICE) as? PowerManager
            return powerManager?.isIgnoringBatteryOptimizations(packageName) ?: true
        }
        return true
    }

    private fun requestIgnoreBatteryOptimization() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            if (!isBatteryOptimizationIgnored()) {
                try {
                    val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                        data = Uri.parse("package:$packageName")
                    }
                    startActivity(intent)
                } catch (e: Exception) {
                    try {
                        val intent = Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
                        startActivity(intent)
                    } catch (e2: Exception) {
                        RelayService.log("Cannot open battery settings: ${e2.message}")
                    }
                }
            }
        }
    }

    private fun updateBatteryButton() {
        if (isBatteryOptimizationIgnored()) {
            btnBatteryOpt.text = "Battery: Unrestricted"
            btnBatteryOpt.isEnabled = false
        } else {
            btnBatteryOpt.text = "Disable Battery Opt"
            btnBatteryOpt.isEnabled = true
        }
    }

    private fun updateQueueUI() {
        val pending = RelayService.getPendingFiles(this)
        val rejected = RelayService.getRejectedFiles(this)

        val sb = StringBuilder()
        val uploadingTag = if (RelayService.isUploading) " (uploading...)" else ""
        sb.append("Pending: ${pending.size}$uploadingTag")
        if (pending.isNotEmpty()) {
            pending.take(5).forEach { f ->
                sb.append("\n  • ${f.name} (${f.length() / 1024} KB)")
            }
            if (pending.size > 5) {
                sb.append("\n  ...and ${pending.size - 5} more")
            }
        }

        if (rejected.isNotEmpty()) {
            sb.append("\nRejected (invalid/skipped): ${rejected.size}")
            rejected.take(3).forEach { (f, reason) ->
                sb.append("\n  ✕ ${f.name}: $reason")
            }
            if (rejected.size > 3) {
                sb.append("\n  ...and ${rejected.size - 3} more")
            }
        }

        queueTextView.text = sb.toString()
        btnRetryNow.isEnabled = pending.isNotEmpty()
        btnClearRejected.isEnabled = rejected.isNotEmpty()
    }

    private fun updateUI() {
        val running = RelayService.isRunning
        val ip = RelayService.getLocalIpAddress()

        if (running) {
            statusTextView.text = "Status: RUNNING (Background Service)\nListen IP: $ip : 8000"
            statusTextView.setTextColor(Color.parseColor("#2E7D32"))
            btnToggleService.text = "Stop Service"
        } else {
            statusTextView.text = "Status: STOPPED\nListen IP: $ip : 8000"
            statusTextView.setTextColor(Color.parseColor("#C62828"))
            btnToggleService.text = "Start Service"
        }

        updateBatteryButton()
        updateQueueUI()
        updateLogsUI()
    }

    private fun updateLogsUI() {
        val builder = StringBuilder()
        synchronized(RelayService.logMessages) {
            RelayService.logMessages.forEach { builder.append("$it\n\n") }
        }
        logTextView.text = if (builder.isEmpty()) "No activity yet. Server is ready and waiting for ESP32..." else builder.toString()
    }

    override fun onDestroy() {
        super.onDestroy()
        // Do NOT stop RelayService here so it keeps running in the background!
    }
}
