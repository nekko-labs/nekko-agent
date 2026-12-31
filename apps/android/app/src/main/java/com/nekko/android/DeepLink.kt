package com.nekko.android

/** What an incoming URI asks the app to do. */
sealed interface DeepLink {
    data object Talk : DeepLink
    data object Dashboard : DeepLink
    /** A pairing link: open the pair screen pre-filled and ask before pairing. */
    data class Pair(val raw: String) : DeepLink

    /**
     * `nekko-agent://chat/<id>`: open one of the active computer's chats.
     * `?alwaysAllow=<call id>` (the approval notification's **Always allow this
     * tool**) asks that chat's approval card to run its own Always allow for that call.
     */
    data class Chat(val id: String, val alwaysAllow: String? = null) : DeepLink

    /** Text shared from another app (the text itself waits in ShareInbox): open New chat. */
    data object Share : DeepLink

    /** `nekko-agent://computer/<id>`: that paired computer's page (a CI runner alert's tap). */
    data class Computer(val id: String) : DeepLink

    /** `nekko-agent://automation/<computer>/<run>`: what a waiting automation asks (its notification's tap). It only opens the question. */
    data class Automation(val computerId: String, val runId: String) : DeepLink

    /** `nekko-agent://new`: open New chat (the launcher's "New chat" shortcut). */
    data object NewChat : DeepLink

    /** `nekko-agent://openrouter-key?code=…`: OpenRouter's sign-in coming back with a code (#2852). */
    data class OpenRouterKey(val raw: String) : DeepLink

    /** `nekko-agent://chatgpt-signed-in`: ChatGPT's sign-in page sending the browser back (#3244). The code already came to the app's listener. */
    data object ChatGptSignedIn : DeepLink

    /** `nekko-agent://cloud-callback?code=…`: the browser coming back from a Nekko Cloud sign-in (Apple, GitHub, Google). */
    data class CloudCallback(val raw: String) : DeepLink

    /**
     * `nekko-agent://library/shared?id=<id>&k=<key>`: a Nekko Cloud share link from its page's Open in Nekko Agent
     * (#4729). Library downloads, unlocks and opens it; the key goes nowhere else.
     */
    data class Shared(val link: com.nekko.protocol.SharedLink) : DeepLink

    companion object {
        /** Pure so it can be unit-tested; MainActivity feeds it the parts of an android.net.Uri. */
        fun from(raw: String, scheme: String?, host: String?, path: List<String>, alwaysAllow: String? = null): DeepLink? {
            val s = scheme?.lowercase() ?: return null
            return when {
                s == "nekko-agent-pair" -> Pair(raw)
                // Before the pairing check: a share link is checked whole and is never a pairing link.
                s == "nekko-agent" && host == "library" -> com.nekko.protocol.SharedLink.parse(raw)?.let(::Shared)
                s == "nekko-agent" && raw.contains("relay=") -> Pair(raw)
                s == "nekko-agent" && host == "chat" && path.isNotEmpty() -> Chat(path.first(), alwaysAllow?.takeIf { it.isNotEmpty() })
                s == "nekko-agent" && host == "computer" && path.isNotEmpty() -> Computer(path.first())
                s == "nekko-agent" && host == "automation" && path.size == 2 -> Automation(path[0], path[1])
                s == "nekko-agent" && host == "new" -> NewChat
                s == "nekko-agent" && host == "openrouter-key" -> OpenRouterKey(raw)
                s == "nekko-agent" && host == "chatgpt-signed-in" -> ChatGptSignedIn
                s == "nekko-agent" && host == "cloud-callback" -> CloudCallback(raw)
                else -> null
            }
        }
    }
}
