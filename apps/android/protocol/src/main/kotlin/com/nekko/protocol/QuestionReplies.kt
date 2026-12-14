package com.nekko.protocol

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject

/** Display-only projection after saved/live reconciliation: never a new prompt
 * in model history, and never an anchor that splits the running turn. */
object QuestionReplies {
    private const val PREFIX = "The user answered:\n\n"
    private const val SUFFIX = "\n\nWork to these answers. Do not ask again about anything settled here."
    fun body(name: String, output: String?): String? {
        if (name != "ask_user" || output == null || !output.startsWith(PREFIX) || !output.endsWith(SUFFIX)) return null
        val body = output.removePrefix(PREFIX).removeSuffix(SUFFIX)
        return body.takeIf { it.startsWith("Q: ") && it.contains("\nA: ") }
    }

    /** Results that mean nobody answered (`ASK_CANCELLED`, `ASK_UNATTENDED`, Claude Code's own), and what the bubble says. */
    private val unanswered = mapOf(
        "The user did not answer. Do not ask again: pick the most reasonable option, say which one you picked and why, and carry on." to "(skipped / not answered)",
        "Nobody answered within the unattended time limit. Do not ask again: choose the most reasonable, least destructive option yourself, state the assumption plainly in your reply, and carry on." to "(not answered: unattended time limit)",
        "The user did not answer the questions." to "(skipped / not answered)",
    )

    /**
     * The bubble for a question call's result: each question with its answer. Covers Nekko's
     * `ask_user` and Claude Code's `AskUserQuestion`, whose result reads `"question"="answer", ...`
     * (two wordings so far), so the questions come from the call's input to find each answer.
     */
    fun reply(name: String, output: String?, input: JsonObject): String? {
        body(name, output)?.let { return it }
        if ((name != "ask_user" && name != "AskUserQuestion") || output == null) return null
        val questions = (input["questions"] as? JsonArray).orEmpty().mapNotNull { (it as? JsonObject)?.str("question") }
        if (questions.isEmpty()) return null
        val state = unanswered[output]
        val answers = when {
            state != null -> questions.map { state }
            name == "AskUserQuestion" -> questions.mapIndexed { i, q ->
                val open = output.indexOf("\"$q\"=\"").takeIf { it >= 0 } ?: return null
                val start = open + q.length + 4
                // The answer runs to the next question, or to the last quote (the closing sentence has none).
                val end = if (i + 1 < questions.size) output.indexOf("\", \"${questions[i + 1]}\"=\"", start) else output.lastIndexOf('"')
                if (end < start) return null
                output.substring(start, end).trim().ifEmpty { "(not answered)" }
            }
            else -> return null
        }
        return questions.zip(answers).joinToString("\n\n") { (q, a) -> "Q: $q\nA: $a" }
    }

    fun project(blocks: List<Block>): List<Block> = buildList {
        val seen = mutableSetOf<String>()
        for (block in blocks) {
            add(block)
            if (block is Block.Tool && block.status == ToolStatus.OK && seen.add(block.id)) {
                reply(block.name, block.output, block.input)?.let { add(Block.User("ask-answer:${block.id}", it)) }
            }
        }
    }
}
