package com.nekko.protocol

import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** What the composer says about a photo the picked model can't see (#6060); the same cases as the iPhone's PhotoNoteTests. */
class PhotoNoteTest {
    private fun model(id: String, inputs: String?, loaded: Boolean = false, size: Long? = 1, vision: String? = null) =
        ModelInfo(id, "p", id, loaded, sizeBytes = size, details = listOfNotNull(inputs?.let { "inputModalities" to it }, vision?.let { "visionFile" to it }).toMap())

    private fun note(models: List<ModelInfo>?, id: String? = "a", installs: Boolean = false) = PhotoNote.of(models, id, installs)

    @Test
    fun saysNothingWhenItCanSeeOrNobodyKnows() {
        assertNull(note(listOf(model("a", "text, Image"))))
        assertNull("a provider that doesn't say", note(listOf(model("a", null))))
        assertNull(note(null))
        assertNull("Fusion, or a model not in the list", note(listOf(model("a", "text")), "b"))
    }

    @Test
    fun offersALocalModelThatSeesTheLoadedOneFirst() {
        val sees = model("b", "text,image")
        val loaded = model("c", "text,image", loaded = true)
        assertEquals(PhotoNote(PhotoNote.Reason.BLIND, loaded), note(listOf(model("a", "text"), sees, loaded)))
        assertEquals(PhotoNote(PhotoNote.Reason.BLIND, sees), note(listOf(model("a", "text"), sees)))
        assertEquals("never one that may cost money", PhotoNote(PhotoNote.Reason.BLIND), note(listOf(model("a", "text"), model("cloud", "text,image", size = null))))
    }

    @Test
    fun aLocalModelThatLacksItsVisionFile() {
        val short = model("a", "text", vision = "missing")
        assertEquals(PhotoNote(PhotoNote.Reason.NEEDS_FILE), note(listOf(short)))
        assertEquals("it answers by itself, so no other model", PhotoNote(PhotoNote.Reason.DOWNLOADS), note(listOf(short, model("b", "text,image")), installs = true))
    }

    @Test
    fun readsTheComputersSetting() {
        assertTrue(PcSettings.from(Json.parseToJsonElement("""{"installForFiles":true}""")).installsForFiles)
        assertFalse(PcSettings.from(Json.parseToJsonElement("{}")).installsForFiles)
    }
}
