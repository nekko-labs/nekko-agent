package com.nekko.android.ui.chat

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.KeyboardHide
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.nekko.android.R
import com.nekko.android.ui.theme.Nekko

/**
 * The message box's panel, the desktop composer's (#4025): 18 dp corners, a filled surface and a soft
 * diffuse shadow tinted from the theme, no border line. A clean start (New chat) has the desktop's accent
 * glow; in a chat a quiet ink shadow. The surface stays solid on Android: without the desktop's backdrop
 * blur a translucent box would let the shadow and the backdrop show through the text. Shared by both screens.
 */
@Composable
fun Modifier.composerPanel(clean: Boolean, radius: androidx.compose.ui.unit.Dp = 18.dp): Modifier {
    val p = Nekko.palette
    val dark = p.paper.luminance() < 0.5f
    val shape = RoundedCornerShape(radius)
    // The shadow's ink: the darkest end of the theme (the desktop's --shadow-ink).
    val ink = if (dark) p.paper else p.ink
    val fill = p.surface
    return if (clean) {
        shadow(
            elevation = 14.dp, shape = shape, clip = false,
            ambientColor = ink.copy(alpha = if (dark) 0.30f else 0.10f),
            spotColor = p.accent.copy(alpha = if (dark) 0.45f else 0.38f),
        )
    } else {
        shadow(
            elevation = 6.dp, shape = shape, clip = false,
            ambientColor = ink.copy(alpha = if (dark) 0.30f else 0.05f),
            spotColor = ink.copy(alpha = if (dark) 0.50f else 0.10f),
        )
    }.background(fill, shape).clip(shape)
}

/**
 * A small floating button just above the keyboard, only while it is open (#4028, the iPhone's
 * `floatingKeyboardDismiss`): clears the focus and hides the keyboard. It takes no room of its
 * own: put it right above the message box and it floats over what is above.
 */
@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
fun FloatingKeyboardDismiss(modifier: Modifier = Modifier) {
    val p = Nekko.palette
    val focus = LocalFocusManager.current
    val keyboard = LocalSoftwareKeyboardController.current
    val label = stringResource(R.string.chat_hide_keyboard)
    Box(modifier.fillMaxWidth().height(0.dp)) {
        AnimatedVisibility(
            WindowInsets.isImeVisible,
            enter = fadeIn(tween(150)),
            exit = fadeOut(tween(100)),
            modifier = Modifier.align(Alignment.BottomEnd).wrapContentHeight(align = Alignment.Bottom, unbounded = true),
        ) {
            // A 48 dp target around a 36 dp disc.
            Box(
                Modifier
                    .padding(end = 6.dp, bottom = 2.dp)
                    .size(48.dp)
                    .clip(CircleShape)
                    .clickable(role = Role.Button) {
                        focus.clearFocus()
                        keyboard?.hide()
                    }
                    .semantics { contentDescription = label }
                    .testTag("composer.hideKeyboard"),
                contentAlignment = Alignment.Center,
            ) {
                Box(
                    Modifier.size(36.dp).shadow(3.dp, CircleShape, clip = false).background(p.surface, CircleShape),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(Icons.Filled.KeyboardHide, contentDescription = null, tint = p.ink, modifier = Modifier.size(20.dp))
                }
            }
        }
    }
}
