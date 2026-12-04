// Sentinel Android application module.
//
// The APK is a Trusted Web Activity (TWA) that loads the deployed Sentinel PWA.
// It deliberately contains no mock project data and no JavaScript bridge that
// pretends to authenticate: sign-in, repository access, and MyPlatforms data all
// come from the same Sentinel origin the website uses.
import java.net.URI

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val sentinelAppUrl = (System.getenv("SENTINEL_APP_URL") ?: "https://sentinel.themarkkbrandoncollective.workers.dev")
    .trim()
    .trimEnd('/')

// `java` alone resolves to Gradle's JavaPluginExtension in a Kotlin build script,
// so the URI class is imported explicitly above.
val sentinelHost = runCatching { URI(sentinelAppUrl).host }.getOrNull()
    ?.takeIf { it.isNotBlank() }
    ?: "sentinel.themarkkbrandoncollective.workers.dev"
val sentinelVersionCode = System.getenv("SENTINEL_VERSION_CODE")?.toIntOrNull() ?: 1
val sentinelVersionName = System.getenv("SENTINEL_VERSION_NAME")?.takeIf { it.isNotBlank() } ?: "1.0.0"
val releaseKeystorePath = System.getenv("ANDROID_KEYSTORE_PATH")?.takeIf { it.isNotBlank() }

android {
    namespace = "com.markkbradon.sentinel"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.markkbradon.sentinel"
        minSdk = 23
        targetSdk = 35
        versionCode = sentinelVersionCode
        versionName = sentinelVersionName
        buildConfigField("String", "SENTINEL_APP_URL", "\"$sentinelAppUrl\"")
        manifestPlaceholders["sentinelHost"] = sentinelHost
        vectorDrawables.useSupportLibrary = true
    }

    signingConfigs {
        // Release signing only exists when a keystore was provided outside git.
        // Never check a keystore or its passwords into this repository.
        if (releaseKeystorePath != null) {
            create("release") {
                storeFile = file(releaseKeystorePath)
                storePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("ANDROID_KEY_ALIAS")
                keyPassword = System.getenv("ANDROID_KEY_PASSWORD")
                enableV1Signing = true
                enableV2Signing = true
            }
        }
    }

    buildTypes {
        getByName("debug") {
            applicationIdSuffix = ".debug"
            versionNameSuffix = "-debug"
        }
        getByName("release") {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
            signingConfig = signingConfigs.findByName("release") ?: signingConfigs.getByName("debug")
        }
    }

    buildFeatures {
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    packaging {
        resources.excludes += setOf("/META-INF/{AL2.0,LGPL2.1}")
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.browser:browser:1.8.0")
    implementation("com.google.android.material:material:1.12.0")
}
