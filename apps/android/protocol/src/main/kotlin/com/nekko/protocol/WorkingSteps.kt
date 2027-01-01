package com.nekko.protocol

import java.text.Normalizer

/**
 * How much of a reply's working steps a chat shows (spec/chat/smart-working-steps.md). Smart uses the
 * opening request rather than Git, folder attachments or agent activity. The same local display hint
 * as packages/shared/src/working-steps.ts and the iPhone's WorkingSteps.swift: keep the three in step.
 */
enum class WorkingSteps(val wire: String) {
    SMART("smart"), SHOW("show"), FOLD("fold");

    fun folded(coding: Boolean): Boolean = this == FOLD || (this == SMART && !coding)

    companion object {
        /** An unset or unknown value is Smart. */
        fun parse(raw: String?): WorkingSteps = entries.firstOrNull { it.wire == raw } ?: SMART

        private val CONTEXT = listOf(
            Regex("""https?://\S+|(?:^|\s)@[\w:.-]+"""),
            Regex("""\b(?:access|area|country|discount|error|exit|postal|promo|qr|status|verification|zip) codes?\b|\bcode[’']? (?:folder|icon|is attached|of conduct)\b|\b(?:folder|directory) (?:called|named) [`'"“]?code\b|\battached (?:git |code )?(?:folder|repository|repo)\b"""),
        )
        private val CODE = listOf(
            Regex("""```[\w+-]*[ \t]*\n[\s\S]*?\S"""),
            Regex("""\b[\w-]+\.(?:tsx?|jsx?|py|rs|swift|kt|java|go|rb|php|cpp|cs|sh|sql)\b"""),
            Regex("""\b(?:refactor(?:ing)?|debug(?:ging)?|programming|source code|code|codebase|repos?|repositor(?:y|ies)|pull requests?|git|github actions|commit hash|merge conflict|type errors?|stack trace|compiler|api endpoints?|unit tests?|ci/cd|build cache|login bug|regression tests?|typescript|javascript|python|swiftui|kotlin|sql)\b"""),
            Regex("""\b(?:fix|implement|add|remove|change|update|build|patch)\b[^.!?\n]{0,100}\b(?:app|chat icon|composer buttons?|ui|endpoint|parser|software|test suite)\b"""),
        )

        fun isCodingRequest(request: String?): Boolean {
            val prompt = Normalizer.normalize(request.orEmpty().take(2_000), Normalizer.Form.NFKC).lowercase()
            val text = CONTEXT.fold(prompt) { t, r -> r.replace(t, " ") }
            return CODE.any { it.containsMatchIn(text) }
        }
    }
}
