// Root build file. Plugin versions are declared here and applied in :app.
buildscript {
    // The Android plugin compiles Kotlin itself, with the oldest compiler it supports unless told otherwise.
    dependencies { classpath("org.jetbrains.kotlin:kotlin-gradle-plugin:2.5.0") }
}
plugins {
    id("com.android.application") version "9.5.3" apply false
}
