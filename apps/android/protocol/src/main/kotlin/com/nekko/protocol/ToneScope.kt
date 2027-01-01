package com.nekko.protocol

/**
 * Who a tone picked in Customize is for: the connected computer, chats that run on this phone, both,
 * or nobody yet. The same cases as the iPhone's `ToneScope`; the screen holds the words.
 */
enum class ToneScope {
    /** The computer and this phone's chats. */
    COMPUTER_AND_PHONE,
    COMPUTER,

    /** The computer is from before it could take a tone from a phone. */
    OLD_COMPUTER_PHONE,
    OLD_COMPUTER,

    /** The computer is out of reach, or has not said what its settings are. */
    AWAY_PHONE,
    AWAY,

    /** No computer is paired. */
    PHONE,
    NONE;

    /** A pick is saved on the computer, whose tone is the one shown. */
    val computer: Boolean get() = this == COMPUTER_AND_PHONE || this == COMPUTER

    /** A pick is saved for the chats that run on this phone. */
    val phone: Boolean get() = this == COMPUTER_AND_PHONE || this == OLD_COMPUTER_PHONE || this == AWAY_PHONE || this == PHONE

    /** Whether picking changes anything at all. */
    val canPick: Boolean get() = computer || phone

    companion object {
        /** [computer]: one is paired and active. [settings] null: not read on this connection yet. */
        fun of(computer: Boolean, online: Boolean, settings: PcSettings?, phoneChats: Boolean): ToneScope {
            val known = settings?.takeIf { it.known }
            return when {
                !computer -> if (phoneChats) PHONE else NONE
                !online || known == null -> if (phoneChats) AWAY_PHONE else AWAY
                known.agentTone == null -> if (phoneChats) OLD_COMPUTER_PHONE else OLD_COMPUTER
                else -> if (phoneChats) COMPUTER_AND_PHONE else COMPUTER
            }
        }
    }
}
