package com.loungetv.app.ui

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import com.loungetv.app.data.CollectionSummary
import com.loungetv.app.data.ContinueItem
import com.loungetv.app.data.MediaCard

@Composable
fun FocusSurface(
    modifier: Modifier = Modifier,
    shape: Shape = RoundedCornerShape(14.dp),
    enabled: Boolean = true,
    scaleFocused: Float = 1.04f,
    borderWidth: Dp = 2.dp,
    borderIdle: Color = LoungeColors.Line,
    borderFocused: Color = LoungeColors.Ember,
    background: Color = LoungeColors.Surface,
    onClick: () -> Unit,
    content: @Composable BoxScope.(focused: Boolean) -> Unit,
) {
    var focused by remember { mutableStateOf(false) }
    val scale by animateFloatAsState(if (focused) scaleFocused else 1f, label = "focusScale")
    val border by animateColorAsState(if (focused) borderFocused else borderIdle, label = "focusBorder")
    Box(
        modifier = modifier
            .scale(scale)
            .onFocusChanged { focused = it.isFocused }
            .border(if (focused) borderWidth + 1.dp else borderWidth, border, shape)
            .clip(shape)
            .background(if (enabled) background else background.copy(alpha = 0.55f))
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick),
        content = { content(focused) },
    )
}

@Composable
fun LoungeButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    primary: Boolean = false,
    enabled: Boolean = true,
    leading: ImageVector? = null,
    compact: Boolean = false,
) {
    val shape = RoundedCornerShape(12.dp)
    FocusSurface(
        modifier = modifier,
        shape = shape,
        enabled = enabled,
        scaleFocused = 1.03f,
        borderIdle = if (primary) LoungeColors.Ember else LoungeColors.Line,
        borderFocused = if (primary) LoungeColors.Paper else LoungeColors.Ember,
        background = if (primary) LoungeColors.Ember else LoungeColors.SurfaceHi,
        onClick = onClick,
    ) { focused ->
        val bg = when {
            !enabled -> LoungeColors.SurfaceHi.copy(alpha = 0.55f)
            primary -> if (focused) LoungeColors.EmberBright else LoungeColors.Ember
            focused -> LoungeColors.SurfacePressed
            else -> LoungeColors.SurfaceHi
        }
        val fg = when {
            !enabled -> LoungeColors.Muted.copy(alpha = 0.55f)
            primary -> LoungeColors.EmberOn
            else -> LoungeColors.Paper
        }
        Row(
            modifier = Modifier
                .background(bg)
                .padding(horizontal = if (compact) 16.dp else 22.dp, vertical = if (compact) 11.dp else 14.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(9.dp, Alignment.CenterHorizontally),
        ) {
            if (leading != null) Icon(leading, contentDescription = null, tint = fg, modifier = Modifier.size(if (compact) 18.dp else 21.dp))
            Text(text, color = fg, style = MaterialTheme.typography.labelLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

@Composable
fun LoungeIconButton(
    icon: ImageVector,
    contentDescription: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    FocusSurface(modifier = modifier, shape = RoundedCornerShape(12.dp), enabled = enabled, scaleFocused = 1.06f, onClick = onClick) { focused ->
        Box(
            modifier = Modifier
                .size(50.dp)
                .background(if (focused) LoungeColors.SurfacePressed else LoungeColors.SurfaceHi),
            contentAlignment = Alignment.Center,
        ) {
            Icon(icon, contentDescription = contentDescription, tint = if (enabled) LoungeColors.Paper else LoungeColors.Faint, modifier = Modifier.size(23.dp))
        }
    }
}

@Composable
fun BrandWordmark(modifier: Modifier = Modifier, size: Int = 20) {
    Row(modifier = modifier, verticalAlignment = Alignment.CenterVertically) {
        Text("LOUNGE", color = LoungeColors.EmberBright, fontWeight = FontWeight.Black, fontSize = size.sp, letterSpacing = (size * 0.11f).sp)
        Text(" TV", color = LoungeColors.Paper, fontWeight = FontWeight.Light, fontSize = size.sp, letterSpacing = (size * 0.04f).sp)
    }
}

@Composable
fun Tag(text: String, background: Color = LoungeColors.SurfaceHi, foreground: Color = LoungeColors.Muted, modifier: Modifier = Modifier) {
    Box(
        modifier = modifier.clip(RoundedCornerShape(999.dp)).background(background).padding(horizontal = 10.dp, vertical = 4.dp),
    ) {
        Text(text, color = foreground, style = MaterialTheme.typography.labelMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

fun kindLabel(kind: String): String = when (kind) {
    "live" -> "Live TV"
    "movie" -> "Movies"
    "series" -> "Series"
    else -> "Collection"
}

@Composable
fun PosterCard(media: MediaCard, onClick: () -> Unit, modifier: Modifier = Modifier, isTv: Boolean = true) {
    val titleStyle = if (isTv) MaterialTheme.typography.titleMedium.copy(fontSize = 16.sp, lineHeight = 20.sp)
    else MaterialTheme.typography.titleSmall.copy(fontSize = 13.sp, lineHeight = 17.sp)
    FocusSurface(modifier = modifier, onClick = onClick) {
        Column {
            Box(
                modifier = Modifier.fillMaxWidth().aspectRatio(2f / 3f).background(LoungeColors.SurfaceHi),
                contentAlignment = Alignment.Center,
            ) {
                Text(media.title.take(1).uppercase(), style = MaterialTheme.typography.headlineMedium, color = LoungeColors.Faint)
                val art = media.artwork.ifBlank { media.backdrop }
                if (art.isNotBlank()) {
                    if (media.kind == "live") {
                        // Channel logos are wide/irregular; fit the whole logo
                        // instead of cropping it inside the portrait tile.
                        AsyncImage(
                            model = art,
                            contentDescription = media.title,
                            contentScale = ContentScale.Fit,
                            modifier = Modifier.fillMaxSize().padding(10.dp),
                        )
                    } else {
                        AsyncImage(model = art, contentDescription = media.title, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
                    }
                }
            }
            Box(
                modifier = Modifier.fillMaxWidth().height(if (isTv) 62.dp else 54.dp).padding(horizontal = 10.dp, vertical = 7.dp),
                contentAlignment = Alignment.TopStart,
            ) {
                Text(media.title, style = titleStyle, color = LoungeColors.Paper, maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}

@Composable
fun SeeAllCard(collection: CollectionSummary, onClick: () -> Unit, modifier: Modifier = Modifier, isTv: Boolean = true) {
    FocusSurface(modifier = modifier, onClick = onClick, borderIdle = LoungeColors.Ember.copy(alpha = 0.45f)) { focused ->
        Column {
            Box(
                modifier = Modifier.fillMaxWidth().aspectRatio(2f / 3f).background(if (focused) LoungeColors.EmberSoft else LoungeColors.SurfaceHi),
                contentAlignment = Alignment.Center,
            ) {
                Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.padding(12.dp)) {
                    Text("See all", color = LoungeColors.EmberBright, style = if (isTv) MaterialTheme.typography.titleLarge else MaterialTheme.typography.titleMedium)
                    Text(collection.name, color = LoungeColors.Paper, style = MaterialTheme.typography.titleSmall, maxLines = 2, overflow = TextOverflow.Ellipsis, textAlign = TextAlign.Center)
                    Text("${collection.count} title${if (collection.count == 1) "" else "s"}", color = LoungeColors.Muted, style = MaterialTheme.typography.bodySmall)
                }
            }
            Box(
                modifier = Modifier.fillMaxWidth().height(if (isTv) 62.dp else 54.dp).padding(horizontal = 10.dp, vertical = 9.dp),
                contentAlignment = Alignment.TopCenter,
            ) {
                Text("Open collection", color = LoungeColors.EmberBright, style = if (isTv) MaterialTheme.typography.titleSmall else MaterialTheme.typography.bodySmall)
            }
        }
    }
}

@Composable
fun ContinueCard(item: ContinueItem, onClick: () -> Unit, modifier: Modifier = Modifier, isTv: Boolean = true) {
    val media = item.media
    val progress = if (item.durationMs > 0) (item.positionMs.toFloat() / item.durationMs.toFloat()).coerceIn(0f, 1f) else 0f
    FocusSurface(modifier = modifier, onClick = onClick) {
        Column {
            Box(modifier = Modifier.fillMaxWidth().aspectRatio(16f / 9f).background(LoungeColors.SurfaceHi), contentAlignment = Alignment.Center) {
                Text(media.title.take(1).uppercase(), style = MaterialTheme.typography.headlineMedium, color = LoungeColors.Faint)
                val art = media.backdrop.ifBlank { media.artwork }
                if (art.isNotBlank()) {
                    AsyncImage(model = art, contentDescription = media.title, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
                }
                if (progress > 0f) {
                    LinearProgressIndicator(
                        progress = { progress },
                        modifier = Modifier.align(Alignment.BottomCenter).fillMaxWidth().height(5.dp),
                        color = LoungeColors.Ember,
                        trackColor = LoungeColors.Ink.copy(alpha = 0.65f),
                    )
                }
            }
            Column(modifier = Modifier.fillMaxWidth().height(if (isTv) 70.dp else 60.dp).padding(horizontal = 11.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(media.title, color = LoungeColors.Paper, style = if (isTv) MaterialTheme.typography.titleMedium else MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(
                    if (item.episodeLabel.isNotBlank()) item.episodeLabel else "Movie · resume",
                    color = LoungeColors.Muted,
                    style = if (isTv) MaterialTheme.typography.bodySmall else MaterialTheme.typography.labelSmall,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

@Composable
fun ChannelTile(media: MediaCard, onClick: () -> Unit, modifier: Modifier = Modifier, isTv: Boolean = true) {
    FocusSurface(modifier = modifier, onClick = onClick) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = if (isTv) 14.dp else 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            Box(
                modifier = Modifier.size(if (isTv) 68.dp else 54.dp).clip(RoundedCornerShape(12.dp)).background(Color.White.copy(alpha = 0.94f)),
                contentAlignment = Alignment.Center,
            ) {
                Text(media.title.take(1).uppercase(), color = Color(0xFF30343A), style = MaterialTheme.typography.titleLarge)
                if (media.artwork.isNotBlank()) {
                    AsyncImage(model = media.artwork, contentDescription = null, contentScale = ContentScale.Fit, modifier = Modifier.fillMaxSize().padding(5.dp))
                }
            }
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Text(media.title, color = LoungeColors.Paper, style = if (isTv) MaterialTheme.typography.titleLarge else MaterialTheme.typography.titleMedium, maxLines = 2, overflow = TextOverflow.Ellipsis)
                Text("Live channel", color = LoungeColors.Muted, style = MaterialTheme.typography.bodySmall)
            }
            Text("Watch", color = LoungeColors.EmberBright, style = MaterialTheme.typography.labelLarge)
        }
    }
}

@Composable
fun NoticeBanner(text: String, modifier: Modifier = Modifier, error: Boolean = false) {
    val bg = if (error) LoungeColors.DangerSoft else LoungeColors.EmberSoft
    val fg = if (error) LoungeColors.Danger else LoungeColors.Paper
    Row(
        modifier = modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(bg).padding(horizontal = 14.dp, vertical = 12.dp),
        verticalAlignment = Alignment.Top,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Icon(if (error) Icons.Filled.Warning else Icons.Filled.Info, contentDescription = null, tint = if (error) LoungeColors.Danger else LoungeColors.EmberBright, modifier = Modifier.size(20.dp))
        Text(text, color = fg, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
    }
}

@Composable
fun StateMessage(
    title: String,
    body: String,
    modifier: Modifier = Modifier,
    isTv: Boolean = true,
    actions: @Composable ColumnScope.() -> Unit = {},
) {
    Column(
        modifier = modifier.fillMaxSize().padding(horizontal = if (isTv) 64.dp else 24.dp, vertical = 32.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        BrandWordmark(size = if (isTv) 22 else 18)
        Spacer(Modifier.height(22.dp))
        Text(title, color = LoungeColors.Paper, style = if (isTv) MaterialTheme.typography.headlineMedium else MaterialTheme.typography.headlineSmall, textAlign = TextAlign.Center)
        Spacer(Modifier.height(10.dp))
        Text(body, color = LoungeColors.Muted, style = MaterialTheme.typography.bodyLarge, textAlign = TextAlign.Center, modifier = Modifier.width(if (isTv) 560.dp else 320.dp))
        Spacer(Modifier.height(24.dp))
        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp), content = actions)
    }
}

@Composable
fun LoadingPane(label: String, modifier: Modifier = Modifier) {
    Box(modifier = modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(18.dp)) {
            BrandWordmark(size = 22)
            CircularProgressIndicator(color = LoungeColors.Ember, strokeWidth = 3.dp, modifier = Modifier.size(34.dp))
            Text(label, color = LoungeColors.Muted, style = MaterialTheme.typography.bodyLarge)
        }
    }
}

@Composable
fun RemoteHint(text: String, modifier: Modifier = Modifier) {
    Text(text, modifier = modifier, color = LoungeColors.Faint, style = MaterialTheme.typography.bodySmall, fontFamily = FontFamily.SansSerif)
}

fun relativeStartPadding(isTv: Boolean): PaddingValues = PaddingValues(horizontal = if (isTv) 48.dp else 16.dp)
