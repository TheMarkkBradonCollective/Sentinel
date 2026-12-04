package com.markkbradon.sentinel

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Bundle
import android.provider.Settings
import android.widget.Button
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.browser.customtabs.CustomTabColorSchemeParams
import androidx.browser.customtabs.CustomTabsIntent
import androidx.browser.customtabs.TrustedWebUtils
import androidx.browser.trusted.TrustedWebActivityIntentBuilder

/**
 * Sentinel Android entry point.
 *
 * Opens the deployed Sentinel PWA as a Trusted Web Activity. When Android has
 * verified the Digital Asset Links file for the origin, the site renders without
 * browser chrome. Otherwise the same URL opens in a Custom Tab, so the app never
 * shows fake or cached repository data.
 *
 * All authentication and project data come from the Sentinel web app. This
 * activity does not inject JavaScript, store credentials, or proxy API calls.
 */
class MainActivity : AppCompatActivity() {

    private val appUrl: String
        get() = BuildConfig.SENTINEL_APP_URL

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        findViewById<Button>(R.id.open_sentinel).setOnClickListener {
            launchSentinel()
        }

        // Launch once per cold start. Returning from the tab shows the reopen card
        // instead of trapping the user in a launch loop.
        if (savedInstanceState == null) {
            launchSentinel()
        }
    }

    @Suppress("DEPRECATION")
    private fun launchSentinel() {
        if (!hasInternetConnection()) {
            showOfflineDialog()
            return
        }

        val uri = Uri.parse(appUrl)
        try {
            val tvaIntent = TrustedWebActivityIntentBuilder(uri)
                .setDefaultColorSchemeParams(colorScheme())
                .buildCustomTabsIntent()

            // The helper sets the Trusted Web Activity extras, so a browser that
            // supports TWA opens the site full-screen once asset links verify.
            // Browsers without TWA support, and unverified origins, show a Custom Tab.
            // Deprecated but still supported: it sets the TWA launch extras that
            // buildCustomTabsIntent() and a plain Custom Tab launch do not.
            TrustedWebUtils.launchAsTrustedWebActivity(this, tvaIntent, uri)
        } catch (error: ActivityNotFoundException) {
            showNoBrowserDialog()
        } catch (error: RuntimeException) {
            // Some browsers reject the TWA extras. Fall back to a normal Custom Tab
            // instead of crashing or showing stale content.
            launchFallbackTab(uri)
        }
    }

    private fun launchFallbackTab(uri: Uri) {
        try {
            CustomTabsIntent.Builder()
                .setShowTitle(false)
                .setDefaultColorSchemeParams(colorScheme())
                .build()
                .launchUrl(this, uri)
        } catch (error: ActivityNotFoundException) {
            showNoBrowserDialog()
        }
    }

    private fun colorScheme(): CustomTabColorSchemeParams =
        CustomTabColorSchemeParams.Builder()
            .setToolbarColor(Color.parseColor(BACKGROUND))
            .setNavigationBarColor(Color.parseColor(BACKGROUND))
            .build()

    private fun hasInternetConnection(): Boolean {
        val manager = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
            ?: return true
        val network = manager.activeNetwork ?: return false
        val capabilities = manager.getNetworkCapabilities(network) ?: return false
        return capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
    }

    private fun showOfflineDialog() {
        AlertDialog.Builder(this)
            .setTitle(R.string.offline_title)
            .setMessage(R.string.offline_message)
            .setPositiveButton(R.string.retry) { _, _ -> launchSentinel() }
            .setNeutralButton(R.string.network_settings) { _, _ ->
                startActivity(Intent(Settings.ACTION_WIRELESS_SETTINGS))
            }
            .setNegativeButton(R.string.close, null)
            .show()
    }

    private fun showNoBrowserDialog() {
        AlertDialog.Builder(this)
            .setTitle(R.string.no_browser_title)
            .setMessage(R.string.no_browser_message)
            .setPositiveButton(R.string.retry) { _, _ -> launchSentinel() }
            .setNegativeButton(R.string.close, null)
            .show()
    }

    private companion object {
        const val BACKGROUND = "#090D16"
    }
}
