package com.nekko.protocol

/**
 * What a composer says about its photos when the picked model can't see them (#6060); null when it can, or
 * its provider doesn't say. The same rules as the iPhone's `PhotoNote`. [use]: a model on the same local
 * server that can see, so switching costs nothing.
 */
data class PhotoNote(val reason: Reason, val use: ModelInfo? = null) {
    enum class Reason {
        BLIND,

        /** A local model without its vision file, which only the computer can download. */
        NEEDS_FILE,

        /** The same, on a computer that downloads it by itself: the reply waits for it. */
        DOWNLOADS,
    }

    companion object {
        /** [models]: the chosen provider's list. */
        fun of(models: List<ModelInfo>?, modelId: String?, installsForFiles: Boolean): PhotoNote? {
            val model = models?.firstOrNull { it.id == modelId }?.takeIf { it.takesPhotos == false } ?: return null
            val missing = model.details["visionFile"] == "missing"
            if (missing && installsForFiles) return PhotoNote(Reason.DOWNLOADS)
            val seeing = models.filter { it.takesPhotos == true && (it.loaded || it.sizeBytes != null) }
            return PhotoNote(if (missing) Reason.NEEDS_FILE else Reason.BLIND, seeing.firstOrNull { it.loaded } ?: seeing.firstOrNull())
        }
    }
}

/** Whether its provider lists photos among what it takes; null when it doesn't say. */
val ModelInfo.takesPhotos: Boolean?
    get() = details["inputModalities"]?.takeIf { it.isNotEmpty() }?.split(",")?.any { it.trim().equals("image", ignoreCase = true) }
