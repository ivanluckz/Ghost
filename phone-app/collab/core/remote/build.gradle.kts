import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    alias(libs.plugins.kotlin.jvm)
    alias(libs.plugins.kotlin.serialization)
}

// Pure Kotlin JVM: the relay protocol, crypto and the session reducer, with no Android imports,
// so the JUnit tests run on the CI JVM. Same bytecode target as :core:model.
java {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
}
kotlin {
    compilerOptions { jvmTarget.set(JvmTarget.JVM_17) }
}

dependencies {
    api(libs.kotlinx.serialization.json)
    testImplementation(libs.junit)
    testImplementation(libs.kotlin.test)
}

// The host writes the shared test vectors; the tests read them from the repo, not from a copy.
val relayVectors: File = rootProject.file("contracts/fixtures/relay-vectors.json")
tasks.named<Test>("test") {
    inputs.file(relayVectors)
    systemProperty("leonis.vectors", relayVectors.absolutePath)
    testLogging {
        events("passed", "skipped", "failed")
        exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL
    }
}
