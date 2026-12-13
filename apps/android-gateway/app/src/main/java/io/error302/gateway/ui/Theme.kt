package io.error302.gateway.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

private val BrandGreen = Color(0xFF69DFB4)
private val DeepNavy = Color(0xFF102635)
private val Panel = Color(0xFF1E394B)
private val Ink = Color(0xFF102635)

private val LightColors = lightColorScheme(
    primary = Color(0xFF0B6B4F),
    onPrimary = Color.White,
    secondary = BrandGreen,
    background = Color(0xFFF4F7F6),
    surface = Color.White,
    onBackground = Ink,
    onSurface = Ink,
)

private val DarkColors = darkColorScheme(
    primary = BrandGreen,
    onPrimary = DeepNavy,
    secondary = BrandGreen,
    background = DeepNavy,
    surface = Panel,
    onBackground = Color.White,
    onSurface = Color.White,
)

@Composable
fun Error302GatewayTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = if (isSystemInDarkTheme()) DarkColors else LightColors,
        content = content,
    )
}
