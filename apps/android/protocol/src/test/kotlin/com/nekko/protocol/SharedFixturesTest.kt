package com.nekko.protocol

import org.junit.Assert.assertArrayEquals
import org.junit.Test
import java.io.File

class SharedFixturesTest {
    @Test fun packagedProtocolVectorsMatchTheSwiftBundleSources() {
        val root = System.getenv("NEKKO_REPO_ROOT") ?: return
        val fixtures = File(root, "apps/ios/Protocol/Tests/NekkoProtocolTests/Fixtures")
        for (name in listOf("pairing-links", "e2e-vector", "phone-profiles", "step-up")) {
            val resource = requireNotNull(javaClass.getResource("/$name.json"))
            assertArrayEquals(name, File(fixtures, "$name.json").readBytes(), resource.readBytes())
        }
    }
}
