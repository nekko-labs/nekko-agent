package com.nekko.android.ui.chat

/**
 * Where a chat's newest line rests: a little past the middle, so the space under it stays calm and a question or an
 * approval has somewhere to open. A resting place, not a crop: scrolling back still fills the whole height.
 */
internal object ReadingLine {
    /** The newest line's place, as a share of the chat's height from its top. */
    const val SHARE = .6f
    /** Extra room above the first message, under the header. */
    const val TOP_DP = 10

    /**
     * The space to leave under the newest line, at least [least] (a card, a tall draft or the keyboard can take the
     * rest). [floor] is the transcript's bottom edge and [height] the whole chat's without the keyboard, both from
     * the chat's top. As a card opens the floor rises and this shrinks by the same amount, so the text holds still.
     */
    fun tail(floor: Float, height: Float, least: Float): Float =
        if (height <= 0f) least else maxOf(least, floor - height * SHARE)
}
