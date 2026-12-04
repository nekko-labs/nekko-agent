package com.nekko.protocol

import kotlinx.serialization.json.JsonElement

/**
 * Privacy Shield in the composer (decision 0137, #2600): the values in the draft
 * the shield will replace, each with the placeholder the model reads instead.
 * The computer's preview (`privacy:preview`, the draft's findings only) decides
 * what is private; the phone only finds those exact values in its draft, as the
 * desktop's `privacyMarks.ts` does.
 */
object PrivacyChannels {
    const val PREVIEW = "privacy:preview"

    /** The longest draft the computer takes, in UTF-16 units (`PHONE_PRIVACY_PREVIEW.draftChars`). */
    const val DRAFT_CHARS = 20_000
}

/** One value the shield will replace in the draft. */
data class PrivacyMark(val value: String, val token: String, val kind: String)

/** Where one mark sits in the draft, as UTF-16 offsets (Kotlin's own string indices). */
data class PrivacyMarkRange(val start: Int, val end: Int, val mark: PrivacyMark)

/** What `privacy:preview` answers a phone. */
data class PrivacyPreview(val enabled: Boolean, val reach: String, val findings: List<PrivacyMark>) {
    /** The shield will replace values before this chat's model reads them. */
    val shields: Boolean get() = enabled && reach == "cloud"

    /** The marks to show in the draft: none unless the shield is on for a cloud model. */
    val marks: List<PrivacyMark> get() = if (shields) findings else emptyList()

    companion object {
        fun from(e: JsonElement?): PrivacyPreview? {
            val o = e.obj() ?: return null
            val findings = o["findings"].arr().orEmpty().mapNotNull { f ->
                val fo = f.obj() ?: return@mapNotNull null
                val value = fo.str("value")?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
                PrivacyMark(value, fo.str("token") ?: return@mapNotNull null, fo.str("kind").orEmpty())
            }
            return PrivacyPreview(o.bool("enabled"), o.str("reach") ?: "cloud", findings)
        }

        /**
         * Every place a mark's value appears in [text], without overlaps: a longer value
         * wins over one inside it (an email over the username in it), then the earlier one.
         */
        fun ranges(text: String, marks: List<PrivacyMark>): List<PrivacyMarkRange> {
            if (text.isEmpty() || marks.isEmpty()) return emptyList()
            val found = mutableListOf<PrivacyMarkRange>()
            for (m in marks) {
                var at = text.indexOf(m.value)
                while (at >= 0) {
                    found += PrivacyMarkRange(at, at + m.value.length, m)
                    at = text.indexOf(m.value, at + m.value.length)
                }
            }
            found.sortWith(compareByDescending<PrivacyMarkRange> { it.end - it.start }.thenBy { it.start })
            val kept = mutableListOf<PrivacyMarkRange>()
            for (r in found) if (kept.none { r.start < it.end && it.start < r.end }) kept += r
            return kept.sortedBy { it.start }
        }
    }
}
