import java.security.MessageDigest

plugins {
    id("com.android.application")
}

android {
    namespace = "com.ghostprime.connector"
    compileSdk = 37

    defaultConfig {
        applicationId = "com.ghostprime.connector"
        minSdk = 30 // Android 11 — clean foreground-service types, broad device coverage
        targetSdk = 36 // not 37: that puts the local network behind a permission, and a "no" there would cut the laptop link without a word
        versionCode = 12
        versionName = "2.1"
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
    packaging {
        jniLibs {
            useLegacyPackaging = true // compressed in the APK: half the download
            // sherpa-onnx's libraries for C and C++ programs. Its Kotlin part only loads the -jni one, and that needs neither.
            excludes += listOf("**/libsherpa-onnx-c-api.so", "**/libsherpa-onnx-cxx-api.so")
        }
    }

    // The tests run on the computer, on Robolectric's copy of Android (src/test).
    testOptions {
        unitTests {
            isIncludeAndroidResources = true
            all {
                it.maxHeapSize = "2g"
                // Robolectric downloads that copy from Maven Central. Where it can't, fetch the jars by hand and
                // name their folder: -Drobolectric.offline=true -Drobolectric.dependency.dir=<folder>
                for (name in listOf("robolectric.offline", "robolectric.dependency.dir"))
                    providers.systemProperty(name).orNull?.let { value -> it.systemProperty(name, value) }
            }
        }
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.20.0")
    implementation("androidx.appcompat:appcompat:1.8.0")
    implementation("k2-fsa:sherpa-onnx:2.0.4@aar") // "Hey Ghost", from its GitHub releases (settings.gradle.kts)

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.robolectric:robolectric:4.18.1")
    testImplementation("androidx.test:core:1.7.0")
    testImplementation("androidx.test.ext:junit:1.3.0")
}

// A GitHub release file can be replaced after the fact, so check it is the one that was tested.
tasks.named("preBuild") {
    val libs = configurations.named("debugRuntimeClasspath")
    doLast {
        val f = libs.get().files.first { it.name.startsWith("sherpa-onnx") }
        val sum = MessageDigest.getInstance("SHA-256").digest(f.readBytes()).joinToString("") { "%02x".format(it) }
        check(sum == "1a0408dd0b315e20c2f7a340476c56e5581e923f44e0dc38e9f7750640905efc") { "sherpa-onnx is not the file that was tested: $sum" }
    }
}
