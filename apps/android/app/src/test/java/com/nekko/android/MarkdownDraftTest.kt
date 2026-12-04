package com.nekko.android

import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import com.nekko.android.ui.chat.MarkdownDraft
import com.nekko.android.ui.chat.PasteKind
import com.nekko.protocol.MarkdownAction
import com.nekko.protocol.MarkdownEditing
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** MD-6: the message box's typing rules as the keyboard delivers them (a whole new value per keystroke). */
class MarkdownDraftTest {
    private var text = ""
    private val draft = MarkdownDraft()
    private val set: (String) -> Unit = { text = it }

    /** Type [s] at the caret, as the keyboard does: one new value. */
    private fun type(s: String) {
        val old = draft.valueFor(text)
        val sel = old.selection
        val next = old.text.replaceRange(sel.min, sel.max, s)
        draft.changed(old, TextFieldValue(next, TextRange(sel.min + s.length)), set)
    }

    private fun caret() = draft.valueFor(text).selection

    @Test fun `return continues a list and ends it on an empty item`() {
        type("- one")
        type("\n")
        assertEquals("- one\n- ", text)
        assertEquals(TextRange(8), caret())
        type("two")
        type("\n")
        type("\n")
        assertEquals("an empty item ends the list", "- one\n- two\n", text)
        // Plain text: an ordinary newline.
        type("plain")
        type("\n")
        assertEquals("- one\n- two\nplain\n", text)
    }

    @Test fun `a numbered list counts again when a line goes`() {
        text = "1. a\n2. b\n3. c"
        draft.value = TextFieldValue(text, TextRange(9)) // after "2. b"
        // Backspace over "\n2. b" as one edit (the keyboard deleting a selected line).
        val old = draft.valueFor(text)
        draft.changed(old, TextFieldValue("1. a\n3. c", TextRange(4)), set)
        assertEquals("1. a\n2. c", text)
    }

    @Test fun `text set from outside puts the caret at its end`() {
        text = "dictated"
        assertEquals(TextRange(8), caret())
    }

    @Test fun `tab moves through a table and nests a list item`() {
        text = "| A | B |\n| --- | --- |"
        draft.value = TextFieldValue(text, TextRange(3))
        assertTrue(draft.tab(text, shift = false, set))
        assertEquals(TextRange(6), caret())
        text = "- a\n- b"
        draft.value = TextFieldValue(text, TextRange(7))
        assertTrue(draft.tab(text, shift = false, set))
        assertEquals("- a\n  - b", text)
        assertTrue(draft.tab(text, shift = true, set))
        assertEquals("- a\n- b", text)
        // Plain text: Tab is the keyboard's (focus moves on).
        text = "plain"
        assertFalse(draft.tab(text, shift = false, set))
    }

    @Test fun `a paste goes over the selection`() {
        text = "say hi now"
        draft.value = TextFieldValue(text, TextRange(4, 6))
        assertEquals(4, draft.insert(text, "**hello**", set))
        assertEquals("say **hello** now", text)
        assertEquals(TextRange(13), caret())
    }

    /** Type [s] one keystroke at a time, as the keyboard sends it. */
    private fun keys(s: String) = s.forEach { type(it.toString()) }

    private fun backspace() {
        val old = draft.valueFor(text)
        val at = old.selection.start
        draft.changed(old, TextFieldValue(old.text.removeRange(at - 1, at), TextRange(at - 1)), set)
    }

    private fun undo() = draft.undo(text, set)

    private fun redo() = draft.redo(text, set)

    @Test fun `undo steps back a word at a time and redo steps forward`() {
        assertFalse(draft.canUndo(text))
        keys("hello world")
        assertTrue(draft.canUndo(text))
        assertTrue(undo())
        assertEquals("a word goes with the space before it", "hello", text)
        assertTrue(undo())
        assertEquals("", text)
        assertFalse(undo())
        assertTrue(draft.canRedo(text))
        assertTrue(redo())
        assertEquals("hello", text)
        assertTrue(redo())
        assertEquals("hello world", text)
        assertEquals(TextRange(11), caret())
        assertFalse(redo())
    }

    @Test fun `a run of deletions is one step, and a new edit drops what redo had`() {
        keys("abc def")
        backspace()
        backspace()
        assertEquals("abc d", text)
        undo()
        assertEquals("abc def", text)
        undo()
        assertEquals("abc", text)
        keys("!")
        assertFalse("typing after undo leaves nothing to redo", draft.canRedo(text))
        undo()
        assertEquals("abc", text)
    }

    @Test fun `a toolbar edit, a paste and a list continued by Return are steps of their own`() {
        keys("- one")
        type("\n")
        assertEquals("- one\n- ", text)
        undo()
        assertEquals("Return and the list marker it added go together", "- one", text)

        draft.apply(text, MarkdownEditing.apply(MarkdownAction.BOLD, text, draft.selection(text)), set)
        val bold = text
        draft.insert(text, " pasted text", set)
        undo()
        assertEquals(bold, text)
        undo()
        assertEquals("- one", text)
    }

    @Test fun `text set from outside the box starts the history again`() {
        keys("sent message")
        text = "" // Send cleared the box.
        assertFalse(draft.canUndo(text))
        assertFalse("undo never brings a sent message back", undo())
        assertEquals("", text)
        keys("next")
        undo()
        assertEquals("", text)
        assertFalse(undo())
    }

    @Test fun `only pictures with no text are pasted as photos`() {
        assertEquals(PasteKind.IMAGES, PasteKind.of(listOf("image/png")))
        assertEquals("a copied picture often carries a link list", PasteKind.IMAGES, PasteKind.of(listOf("image/jpeg", "text/uri-list")))
        assertEquals(PasteKind.TEXT, PasteKind.of(listOf("text/plain")))
        assertEquals("a web page copy with a picture is text", PasteKind.TEXT, PasteKind.of(listOf("text/html", "image/png")))
        assertEquals(PasteKind.TEXT, PasteKind.of(emptyList()))
    }
}
