# Trusted Web Activity / Custom Tabs reflection surface.
-keep class androidx.browser.trusted.** { *; }
-keep class androidx.browser.customtabs.** { *; }
-keep class com.markkbradon.sentinel.MainActivity { *; }

# AndroidX and Material ship their own consumer rules; silence optional Chromium types.
-dontwarn org.chromium.**
