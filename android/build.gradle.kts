// Root Gradle build for the Sentinel Android client.
// The app is a Trusted Web Activity around the deployed Sentinel PWA, so it shares
// the same origin, account session, and project data as the website.
plugins {
    id("com.android.application") version "8.7.2" apply false
    id("org.jetbrains.kotlin.android") version "2.0.21" apply false
}
