package com.nekko.android

import androidx.core.content.FileProvider

/**
 * FileProvider for the account data-export share (#4284). A distinct subclass is required so
 * the manifest can declare a separate authority (`${applicationId}.exports`) without conflicting
 * with the camera/photo provider (`${applicationId}.photos`). No logic lives here.
 */
class AccountExportFileProvider : FileProvider()
