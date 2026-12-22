import java.security.MessageDigest

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.ghostprime.connector"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.ghostprime.connector"
        minSdk = 30 // Android 11 — clean foreground-service types, broad device coverage
        targetSdk = 34
        versionCode = 10
        versionName = "1.9"
        ndk { abiFilters += listOf("arm64-v8a", "armeabi-v7a") } // real phones only; the wake word library is big
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
    }

    compileOptions {
        // Run on JDK 21 but emit Java 17 bytecode (no toolchain auto-download needed).
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    packaging { jniLibs { useLegacyPackaging = true } } // compressed in the APK: half the download
    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("k2-fsa:sherpa-onnx:1.12.26@aar") // "Hey Ghost", from its GitHub releases (settings.gradle.kts)
}

// A GitHub release file can be replaced after the fact, so check it is the one that was tested.
tasks.named("preBuild") {
    val libs = configurations.named("debugRuntimeClasspath")
    doLast {
        val f = libs.get().files.first { it.name.startsWith("sherpa-onnx") }
        val sum = MessageDigest.getInstance("SHA-256").digest(f.readBytes()).joinToString("") { "%02x".format(it) }
        check(sum == "166b107c707771ceb9a97b9d02e07d47ddd116d1ae22e72aa7ffcbb1f735408f") { "sherpa-onnx is not the file that was tested: $sum" }
    }
}
