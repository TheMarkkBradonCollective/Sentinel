# Sentinel Android

The Android client is a **Trusted Web Activity (TWA)** around the deployed Sentinel PWA.
It is not a separate product and it does not contain mock data: it opens the same
Sentinel origin, uses the same GitHub sign-in session, and shows the same
MyPlatforms repositories, plans, progress, and findings. If the web app cannot
load, the Android app shows an offline/no-browser message instead of pretending
to have data.

> **Build status:** the authoring environment has no JDK or Android SDK, so the
> APK was not compiled locally. The GitHub Actions workflow **has built and
> uploaded an installable debug APK** (run
> [47435225137](https://github.com/TheMarkkBradonCollective/Sentinel/actions/runs/47435225137),
> all steps green). The artifact is on that run's page under
> `sentinel-android-debug`. It is debug-signed, so it installs on a device but is
> not a Play-ready release, and the full-screen TWA still needs the release
> certificate fingerprint in `assetlinks.json`.

## Layout

```
android/
  settings.gradle.kts            project + repositories
  build.gradle.kts               AGP 8.7.2, Kotlin 2.0.21
  gradle/wrapper/…properties     Gradle 8.9 wrapper distribution
  app/build.gradle.kts            app id, version, signing, BuildConfig URL
  app/src/main/AndroidManifest.xml
  app/src/main/java/com/markkbradon/sentinel/MainActivity.kt
  app/src/main/res/…             theme, strings, vector launcher icons
.github/workflows/android.yml    APK build + artifact upload
public/.well-known/assetlinks.json
```

## Application identity

| Property | Value |
|---|---|
| Application ID | `com.markkbradon.sentinel` |
| Debug ID suffix | `.debug` |
| Min SDK | 23 |
| Target / compile SDK | 35 |
| Default origin | `https://sentinel.themarkkbrandoncollective.workers.dev` |

The origin is a `BuildConfig` field, `SENTINEL_APP_URL`, not a hardcoded string in
code. Override it at build time:

```bash
cd android
SENTINEL_APP_URL="https://your-sentinel.example.com" ./gradlew assembleDebug
```

`SENTINEL_VERSION_CODE` and `SENTINEL_VERSION_NAME` also come from the environment
(CI uses the workflow run number).

## Local build

Prerequisites: JDK 17 and the Android SDK (platform 35, build-tools 35.0.0).
Set `ANDROID_HOME` / `sdk.dir` through `local.properties` or the environment.

The repository does **not** commit `gradle-wrapper.jar` (a binary). Generate the
wrapper once, then use it:

```bash
cd android
gradle wrapper --gradle-version 8.9 --distribution-type bin
./gradlew assembleDebug
```

Without a keystore, `assembleDebug` produces an installable debug APK:

```
android/app/build/outputs/apk/debug/app-debug.apk
```

Install it with `adb install -r android/app/build/outputs/apk/debug/app-debug.apk`.

### Release build with signing

Never commit a keystore. Provide it through environment variables:

```bash
cd android
export ANDROID_KEYSTORE_PATH="$PWD/app/sentinel-release.keystore"
export ANDROID_KEYSTORE_PASSWORD="…"   # do not paste into chat or commit
export ANDROID_KEY_ALIAS="sentinel"
export ANDROID_KEY_PASSWORD="…"
./gradlew assembleRelease
```

Output: `android/app/build/outputs/apk/release/app-release.apk`.

The signing block only activates when `ANDROID_KEYSTORE_PATH` is set. Without it,
the release build falls back to debug signing so a build still succeeds; that APK
is for testing only and must not be published.

## CI: GitHub Actions

`.github/workflows/android.yml` runs on pushes to `main` that touch `android/`,
the asset-links file, or the workflow itself, and on manual dispatch.

It installs JDK 17 (Temurin) and the Android SDK, generates the Gradle wrapper,
then:

- builds a **signed release APK** when these repository secrets exist:
  `ANDROID_KEYSTORE_BASE64` (base64 of the `.keystore` file),
  `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`;
- otherwise builds an **installable debug APK**, so the pipeline still produces
  an artifact.

Both paths upload `sentinel-android-<kind>` with a SHA-256 checksum and write a
summary. Secrets are read through `env:` and are never echoed.

The APK is a build artifact, not a store release. Publishing to Google Play,
versioning the app listing, and supply-chain review are separate operator steps.

## Digital Asset Links (full-screen mode)

A TWA verifies ownership of the origin by fetching:

```
https://<origin>/.well-known/assetlinks.json
```

The checked-in file is a template:

```json
"sha256_cert_fingerprints": ["REPLACE_WITH_RELEASE_CERT_SHA256"]
```

Replace the placeholder with the fingerprint of the certificate that signs the
installed APK:

```bash
keytool -list -v -keystore sentinel-release.keystore -alias sentinel \
  | grep "SHA256:"
```

Use the colon-separated uppercase value. For a debug build, use the debug
keystore (`~/.android/debug.keystore`, password `android`) instead. If both
debug and release APKs should verify, list both fingerprints.

Until a real fingerprint is present, the app still opens Sentinel, but Android
shows browser chrome because the TWA verification fails and the Custom Tab path
is used. That is expected behavior, not a crash.

Deploy the updated `assetlinks.json` before installing a signed APK. Confirm the
file is served with `Content-Type: application/json` at the exact path; if the
host does not serve files under `public/.well-known`, add an explicit route that
returns the JSON.

## How the app shares account and data

- The TWA loads the deployed Sentinel origin in the user's browser engine.
- GitHub OAuth, the encrypted `sentinel_session` cookie, and every MyPlatforms
  query run on the Sentinel server exactly as they do on the web.
- The Android app stores no repository data, tokens, or credentials.
- Deep links to the app host (`https://sentinel.themarkkbrandoncollective.workers.dev/...`) open
  in the same activity.

The manifest host is derived from `SENTINEL_APP_URL` into the
`sentinelHost` manifest placeholder at build time, so the deep-link filter
follows the configured origin automatically. `public/.well-known/assetlinks.json`
is static, so update it when the production domain changes.

## What remains operator work

1. A JDK/Android SDK build or the CI run that produces the first APK.
2. A release keystore plus the four `ANDROID_*` repository secrets.
3. The real SHA-256 fingerprint in `public/.well-known/assetlinks.json`.
4. A verified deployed Sentinel origin — the APK is only as complete as the web app.
