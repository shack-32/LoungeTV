package com.loungetv.app.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp

object LoungeColors {
    val Ink = Color(0xFF0C0F13)
    val Surface = Color(0xFF13171D)
    val SurfaceHi = Color(0xFF1C222A)
    val SurfacePressed = Color(0xFF2A333D)
    val Paper = Color(0xFFF5F0E7)
    val Muted = Color(0xFFA9A296)
    val Faint = Color(0xFF79746C)
    val Ember = Color(0xFFE0612B)
    val EmberBright = Color(0xFFF07C47)
    val EmberSoft = Color(0xFF382016)
    val EmberOn = Color(0xFF1F0E06)
    val Line = Color(0xFF2B323B)
    val Ok = Color(0xFF76D6A5)
    val OkSoft = Color(0xFF15301F)
    val Warn = Color(0xFFF0B45A)
    val Danger = Color(0xFFFF9A8B)
    val DangerSoft = Color(0xFF351A17)
}

private val Colors = darkColorScheme(
    primary = LoungeColors.Ember,
    onPrimary = LoungeColors.EmberOn,
    primaryContainer = LoungeColors.EmberSoft,
    onPrimaryContainer = LoungeColors.Paper,
    secondary = LoungeColors.Warn,
    onSecondary = LoungeColors.Ink,
    background = LoungeColors.Ink,
    onBackground = LoungeColors.Paper,
    surface = LoungeColors.Surface,
    onSurface = LoungeColors.Paper,
    surfaceVariant = LoungeColors.SurfaceHi,
    onSurfaceVariant = LoungeColors.Muted,
    outline = LoungeColors.Line,
    outlineVariant = LoungeColors.Line,
    error = LoungeColors.Danger,
    onError = Color(0xFF3A0B05),
    errorContainer = LoungeColors.DangerSoft,
    onErrorContainer = LoungeColors.Paper,
)

private val Type = Typography(
    displaySmall = TextStyle(fontFamily = FontFamily.SansSerif, fontWeight = FontWeight.Bold, fontSize = 38.sp, lineHeight = 42.sp, letterSpacing = (-0.4).sp),
    headlineMedium = TextStyle(fontFamily = FontFamily.SansSerif, fontWeight = FontWeight.Bold, fontSize = 30.sp, lineHeight = 35.sp, letterSpacing = (-0.2).sp),
    headlineSmall = TextStyle(fontFamily = FontFamily.SansSerif, fontWeight = FontWeight.SemiBold, fontSize = 25.sp, lineHeight = 31.sp),
    titleLarge = TextStyle(fontFamily = FontFamily.SansSerif, fontWeight = FontWeight.SemiBold, fontSize = 22.sp, lineHeight = 28.sp),
    titleMedium = TextStyle(fontFamily = FontFamily.SansSerif, fontWeight = FontWeight.SemiBold, fontSize = 18.sp, lineHeight = 24.sp),
    titleSmall = TextStyle(fontFamily = FontFamily.SansSerif, fontWeight = FontWeight.SemiBold, fontSize = 15.sp, lineHeight = 20.sp),
    bodyLarge = TextStyle(fontFamily = FontFamily.SansSerif, fontWeight = FontWeight.Normal, fontSize = 17.sp, lineHeight = 25.sp),
    bodyMedium = TextStyle(fontFamily = FontFamily.SansSerif, fontWeight = FontWeight.Normal, fontSize = 15.sp, lineHeight = 22.sp),
    bodySmall = TextStyle(fontFamily = FontFamily.SansSerif, fontWeight = FontWeight.Normal, fontSize = 13.sp, lineHeight = 18.sp),
    labelLarge = TextStyle(fontFamily = FontFamily.SansSerif, fontWeight = FontWeight.SemiBold, fontSize = 15.sp, lineHeight = 20.sp),
    labelMedium = TextStyle(fontFamily = FontFamily.SansSerif, fontWeight = FontWeight.SemiBold, fontSize = 13.sp, lineHeight = 17.sp),
    labelSmall = TextStyle(fontFamily = FontFamily.SansSerif, fontWeight = FontWeight.SemiBold, fontSize = 11.sp, lineHeight = 15.sp),
)

@Composable
fun LoungeTheme(content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = Colors, typography = Type, content = content)
}
