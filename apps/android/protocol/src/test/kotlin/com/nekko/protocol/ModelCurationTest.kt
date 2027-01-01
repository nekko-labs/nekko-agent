package com.nekko.protocol

import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Test

/** The cases of packages/shared/src/model-curation.test.ts, so the phone lists what the desktop lists. */
class ModelCurationTest {
    private fun models(vararg ids: String) = ModelInfo.list(buildJsonArray { ids.forEach { add(buildJsonObject { put("id", it); put("providerId", "p"); put("name", it) }) } })
    private fun List<ModelInfo>.ids() = map { it.id }

    @Test fun `the newest Claude of each family leads`() {
        val c = ModelCuration.curate(models("opus", "anthropic/claude-opus-5.9", "us.anthropic.claude-opus-5-10-v1:0", "claude-haiku-4-5",
            "claude-haiku-5-5-20261001", "claude-sonnet-5-5", "claude-fable-5-2"))
        assertEquals(listOf("claude-fable-5-2", "us.anthropic.claude-opus-5-10-v1:0", "claude-sonnet-5-5", "claude-haiku-5-5-20261001"), c.featured.ids())
        assertEquals(listOf("anthropic/claude-opus-5.9", "opus", "claude-haiku-4-5"), c.more.ids())
    }

    @Test fun `Gemini tiers, not previews of the same version`() {
        val c = ModelCuration.curate(models("gemini-3-pro", "models/gemini-4-hydrogen-preview", "google/gemini-4-hydrogen", "google/gemini-4-neon", "gemini-4.2-neon", "gemini-4-carbon"))
        assertEquals(listOf("google/gemini-4-hydrogen", "gemini-4.2-neon", "gemini-4-carbon"), c.featured.ids())
    }

    @Test fun `local Qwen by generation then size`() {
        val all = models("qwen3.9:72b", "qwen3.10:14b", "vision/unsloth_Qwen4-35B-A3B-GGUF/Qwen4-35B-A3B-Q4_K_M", "qwen4:8b", "qwen4-35b-q8", "qwen2.5:110b")
        val c = ModelCuration.curate(all, local = true)
        assertEquals(listOf(all[2], all[3]), c.featured)
        assertEquals(listOf(all[4], all[1], all[0], all[5]), c.more)
    }

    @Test fun `kept ids stay and long catalogs fold`() {
        val c = ModelCuration.curate(models("claude-haiku-4-5", "claude-haiku-5-5", "claude-fable-5-2", "whisper-large", "custom", "claude-sonnet-4-6"), keep = setOf("claude-haiku-4-5", "custom"))
        assertEquals(listOf("claude-fable-5-2", "claude-sonnet-4-6", "claude-haiku-5-5", "claude-haiku-4-5", "custom"), c.featured.ids())
        assertEquals(listOf("whisper-large"), c.more.ids())
        val plain = ModelCuration.curate(models("a", "b", "c", "d", "e", "f"))
        assertEquals(listOf("a", "b", "c", "d"), plain.featured.ids())
        assertEquals(listOf("e", "f"), plain.more.ids())
    }

    @Test fun `recent models newest first, each once`() {
        fun chat(id: String, provider: String?, model: String?, at: Long) = buildJsonObject {
            put("id", id); put("title", "t"); put("updatedAt", at); provider?.let { put("providerId", it) }; model?.let { put("modelId", it) }
        }
        val chats = buildJsonArray { add(chat("1", "p", "old", 1)); add(chat("2", "p", "new", 5)); add(chat("3", "p", "old", 3)); add(chat("4", null, "x", 9)) }.mapNotNull(SessionSummary::from)
        assertEquals(listOf("p::new", "p::old"), ModelCuration.recent(chats))
    }
}
