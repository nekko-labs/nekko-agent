plugins {
    alias(libs.plugins.kotlin.jvm)
    alias(libs.plugins.kotlin.serialization)
}

kotlin {
    jvmToolchain(17)
}

dependencies {
    api(libs.kotlinx.coroutines.core)
    api(libs.kotlinx.serialization.json)
    implementation(libs.okhttp)

    testImplementation(libs.junit)
    testImplementation(libs.kotlinx.coroutines.test)
}

// Package the same vectors as SwiftPM, without pulling unrelated iOS resources into the JVM tests.
tasks.processTestResources {
    val fixtures = rootDir.resolve("../ios/Protocol/Tests")
    from(fixtures.resolve("NekkoProtocolTests/Fixtures")) {
        include("e2e-vector.json", "pairing-links.json", "phone-profiles.json", "step-up.json")
    }
    from(fixtures.resolve("NekkoKitTests/Fixtures")) { include("posture.json") }
}

tasks.test {
    // The cross-language and live-relay checks are opt-in (see README); pass
    // their switches through so `NEKKO_ITEST=1 ./gradlew :protocol:test` works.
    environment("NEKKO_REPO_ROOT", rootDir.resolve("../..").canonicalPath)
    // LiveCardTest reads the card rules' shared fixture in place: a change there reruns the tests.
    inputs.file(rootDir.resolve("../../packages/shared/fixtures/live-card.json")).withPropertyName("liveCardFixture")
    // ClaudePlanTest holds the catalog to the desktop's (#2465): same.
    inputs.file(rootDir.resolve("../../packages/shared/fixtures/claude-plan-models.json")).withPropertyName("claudePlanFixture")
    // TextMergeTest holds merging to the desktop's (#5727): same.
    inputs.file(rootDir.resolve("../../scripts/fixtures/text-merge-vectors.json")).withPropertyName("textMergeFixture")
    // The live text is held to Yjs's own answers (#5722): same.
    listOf("live-text-vectors.json", "live-text-android.json", "live-share-v1-vector.json").forEach { inputs.file(rootDir.resolve("../../scripts/fixtures/$it")).withPropertyName(it) }
    listOf("NEKKO_ITEST", "NEKKO_E2E_OUT").forEach { key ->
        System.getenv(key)?.let { environment(key, it) }
    }
    // These checks write files or reach live processes as a side effect, which a
    // build-cache hit would skip: CI then found no kotlin-frames.json for the
    // node step. Never take the task from the cache while either switch is on.
    if (System.getenv("NEKKO_E2E_OUT") != null || System.getenv("NEKKO_ITEST") == "1") {
        outputs.cacheIf { false }
        outputs.upToDateWhen { false }
    }
    testLogging {
        events("failed", "skipped")
        exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL
    }
}

// The live room's stand-in, which the app's device tests use too.
kotlin.sourceSets["test"].kotlin.srcDir("src/testShared/kotlin")
