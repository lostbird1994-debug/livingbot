package dev.livingbot.companion.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

val Ink = Color(0xFF1C1C1C)
val Ink2 = Color(0xFF5E5E5E)
val Ink3 = Color(0xFF767676)
val Line = Color(0x1F1C1C1C)
val SurfaceGrey = Color(0xFFF2F2F2)
val SurfaceSoft = Color(0xFFF7F7F7)
val Blue = Color(0xFF0B6DD3)
val Green = Color(0xFF10AB61)
val AmberBg = Color(0xFFFFF3DF)
val Amber = Color(0xFF855000)
val AmberDot = Color(0xFFD98A00)
val Red = Color(0xFFC82834)

@Composable
fun LivingBotTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = lightColorScheme(
            primary = Ink,
            onPrimary = Color.White,
            background = Color.White,
            onBackground = Ink,
            surface = Color.White,
            onSurface = Ink,
            error = Red,
        ),
        content = content,
    )
}
