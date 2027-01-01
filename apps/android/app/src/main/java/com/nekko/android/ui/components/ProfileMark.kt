package com.nekko.android.ui.components

import android.content.Context
import android.graphics.BitmapFactory
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.nekko.android.R
import com.nekko.android.ui.theme.Nekko
import com.nekko.protocol.ProfileLook
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/**
 * The cats a profile can wear, the same drawings as the desktop (`scripts/build-profile-cats.mjs` writes both
 * files). A layer's colour is `line` (follows the theme), `tint` (the profile's colour) or the coat's own.
 */
internal class ProfileCat(val id: String, val name: String, val was: List<String>, val layers: List<Layer>) {
    class Layer(val color: String, val rects: List<List<Int>>)
}

internal object ProfileCats {
    @Volatile private var all: List<ProfileCat>? = null

    fun parse(text: String): List<ProfileCat> = Json.parseToJsonElement(text).jsonArray.map { cat ->
        val o = cat.jsonObject
        ProfileCat(
            id = o.getValue("id").jsonPrimitive.content,
            name = o.getValue("name").jsonPrimitive.content,
            was = o.getValue("was").jsonArray.map { it.jsonPrimitive.content },
            layers = o.getValue("layers").jsonArray.map { it.jsonObject }.map { l ->
                ProfileCat.Layer(l.getValue("color").jsonPrimitive.content, l.getValue("rects").jsonArray.map { r -> r.jsonArray.map { it.jsonPrimitive.int } })
            },
        )
    }

    private fun all(context: Context) = all ?: parse(context.resources.openRawResource(R.raw.profile_cats).use { it.readBytes().decodeToString() }).also { all = it }

    /** The cat for a saved id, an older icon's id included; the first cat for one this version doesn't know. */
    fun named(cats: List<ProfileCat>, id: String?): ProfileCat = cats.firstOrNull { it.id == id || id in it.was } ?: cats.first()

    fun named(context: Context, id: String?) = named(all(context), id)
}

/**
 * The profile's mark, the same as on the person's computers: its cat on nothing, wearing something in the profile's
 * colour, or the picture they uploaded.
 */
@Composable
fun ProfileMark(look: ProfileLook, modifier: Modifier = Modifier, size: Dp = 40.dp) {
    val icon = look.icon
    val picture = remember(icon) {
        (icon as? ProfileLook.Icon.Picture)?.let { runCatching { BitmapFactory.decodeByteArray(it.bytes, 0, it.bytes.size) }.getOrNull()?.asImageBitmap() }
    }
    if (picture != null) {
        Image(picture, contentDescription = null, contentScale = ContentScale.Crop, modifier = modifier.size(size).clip(RoundedCornerShape(30)).testTag("profile.mark"))
        return
    }
    val context = LocalContext.current
    val cat = remember(icon) { ProfileCats.named(context, (icon as? ProfileLook.Icon.Cat)?.id) }
    val line = if (Nekko.palette.paper.luminance() < .5f) Color(0xFFF3E8EE) else Color(0xFF2A201B)
    val tint = Color(0xFF000000 or look.color.toLong())
    Canvas(modifier.size(size).testTag("profile.mark")) {
        // The drawing's 32 cells, less an empty one at each edge.
        val cell = this.size.width / 30
        cat.layers.forEach { layer ->
            val path = Path()
            layer.rects.forEach { (x, y, w, h) -> path.addRect(Rect(Offset((x - 1) * cell, (y - 1) * cell), Size(w * cell, h * cell))) }
            drawPath(path, when (layer.color) { "line" -> line; "tint" -> tint; else -> Color(0xFF000000 or layer.color.drop(1).toLong(16)) })
        }
    }
}
