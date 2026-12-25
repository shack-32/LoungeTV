package com.loungetv.app.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import android.net.Uri
import coil.compose.AsyncImage
import org.videolan.libvlc.LibVLC
import org.videolan.libvlc.Media
import org.videolan.libvlc.MediaPlayer
import org.videolan.libvlc.util.VLCVideoLayout
import com.loungetv.app.LoungeViewModel
import com.loungetv.app.PlayerUi
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

private data class HudAction(
    val label: String,
    val icon: ImageVector? = null,
    val primary: Boolean = false,
    val onClick: () -> Unit,
)

@Composable
private fun HudActionButton(action: HudAction, selected: Boolean, isTv: Boolean) {
    val shape = RoundedCornerShape(13.dp)
    val bg = when {
        selected -> LoungeColors.Ember
        action.primary && !isTv -> LoungeColors.Ember
        else -> LoungeColors.SurfaceHi.copy(alpha = 0.95f)
    }
    val fg = when {
        selected -> LoungeColors.EmberOn
        action.primary && !isTv -> LoungeColors.EmberOn
        action.primary -> LoungeColors.EmberBright
        else -> LoungeColors.Paper
    }
    val border = when {
        selected -> LoungeColors.Paper
        action.primary -> LoungeColors.Ember
        else -> LoungeColors.Line
    }
    val base = Modifier
        .border(if (selected) 2.dp else 1.dp, border, shape)
        .clip(shape)
        .background(bg)
    val touchable = if (!isTv) Modifier.clickable { action.onClick() } else Modifier
    Row(
        modifier = (if (isTv) base else base.then(touchable)).padding(horizontal = if (isTv) 20.dp else 15.dp, vertical = if (isTv) 13.dp else 11.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (action.icon != null) {
            Icon(action.icon, contentDescription = null, tint = fg, modifier = Modifier.size(if (isTv) 22.dp else 19.dp))
        }
        Text(action.label, color = fg, style = if (isTv) MaterialTheme.typography.titleSmall else MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold, maxLines = 1)
    }
}

/**
 * One LibVLC instance for the whole process. Creating/releasing it on every
 * player-screen entry forces a full native init (library load + plugin scan)
 * each time — very slow on low-end TVs and a crash risk when raced with
 * playback teardown. MediaPlayer instances are still created per screen.
 */
private fun fmtClock(ms: Long): String {
    val totalSec = (ms.coerceAtLeast(0L) / 1000L)
    val h = totalSec / 3600
    val m = (totalSec % 3600) / 60
    val s = totalSec % 60
    return if (h > 0) "%d:%02d:%02d".format(h, m, s) else "%d:%02d".format(m, s)
}

private object VlcLibHolder {
    @Volatile
    private var lib: LibVLC? = null

    fun get(context: android.content.Context): LibVLC {
        lib?.let { return it }
        return synchronized(this) {
            lib ?: LibVLC(context.applicationContext, mutableListOf("--network-caching=2000", "--no-stats")).also { lib = it }
        }
    }
}

@Composable
fun PlayerScreen(vm: LoungeViewModel, isTv: Boolean) {
    val p = vm.player ?: return
    val context = LocalContext.current
    val view = LocalView.current
    val scope = rememberCoroutineScope()
    val focusRequester = remember { FocusRequester() }
    // libVLC (FFmpeg-based) decodes MP2 / AC3 / E-AC3 audio in software on
    // every device. ExoPlayer alone relies on hardware audio decoders that
    // many TVs/phones lack for those codecs, which plays silent audio.
    val libVlc = remember(context) { VlcLibHolder.get(context) }
    val vlcPlayer = remember(libVlc) { MediaPlayer(libVlc) }

    var hudVisible by remember { mutableStateOf(false) }
    var hudFocus by remember { mutableStateOf(0) }
    var hudActivity by remember { mutableStateOf(0L) }
    var isPlaying by remember { mutableStateOf(false) }
    var showZapBanner by remember { mutableStateOf(false) }
    var seekHint by remember { mutableStateOf<String?>(null) }
    var activePlaybackId by remember { mutableStateOf(-1L) }
    var resumeAt by remember { mutableStateOf(0L) }
    var lastReport by remember { mutableStateOf(0L) }
    var hasFirstFrame by remember { mutableStateOf(false) }
    var isBuffering by remember { mutableStateOf(false) }
    var pendingStartAt by remember { mutableStateOf(0L) }
    var lastAdvancePos by remember { mutableStateOf(-1L) }
    var lastAdvanceAt by remember { mutableStateOf(0L) }
    var disposed by remember { mutableStateOf(false) }
    var playProgress by remember { mutableStateOf(0f) }
    var playPosMs by remember { mutableStateOf(0L) }
    var playDurMs by remember { mutableStateOf(0L) }

    val media = p.media
    val isLive = media.kind == "live"
    val session = p.session
    val favorite = vm.isFavorite(media.id)
    // Also treat "source prepared but no picture yet" as loading: ExoPlayer can
    // spend several seconds retrying an HTTP stream internally before it fires
    // onPlayerError, and that gap must show a spinner, not a black screen.
    val waitingForPicture = session != null && !hasFirstFrame && p.error == null && !p.ended
    val loading = p.loading || (session == null && p.error == null && !p.ended) || waitingForPicture
    val currentKey = "${media.id}|${p.episodeKey}"

    // Keep the screen awake while the player is on screen.
    DisposableEffect(Unit) {
        val previous = view.keepScreenOn
        view.keepScreenOn = true
        onDispose { view.keepScreenOn = previous }
    }

    BackHandler(enabled = true) {
        if (hudVisible && p.error == null && !p.ended) hudVisible = false else vm.closePlayer()
    }

    DisposableEffect(vlcPlayer) {
        // Events arrive on VLC's own thread, including possibly after this
        // screen is disposed and the player released. Guard everything: any
        // exception escaping this callback kills the whole process.
        val listener = MediaPlayer.EventListener { event ->
            if (!disposed) {
                try {
                    when (event.type) {
                        MediaPlayer.Event.Playing -> {
                            isPlaying = true
                            isBuffering = false
                        }
                        MediaPlayer.Event.Paused -> {
                            isPlaying = false
                            if (hasFirstFrame) {
                                val pos = runCatching { vlcPlayer.time }.getOrDefault(0L).coerceAtLeast(0)
                                val dur = runCatching { vlcPlayer.length }.getOrDefault(0L).takeIf { it > 0 } ?: 0L
                                resumeAt = pos
                                vm.updatePlaybackPosition(pos, dur)
                                vm.reportProgress(pos, dur)
                            }
                        }
                        MediaPlayer.Event.Stopped -> {
                            isPlaying = false
                        }
                        MediaPlayer.Event.Buffering -> {
                            isBuffering = true
                        }
                        MediaPlayer.Event.Vout -> {
                            hasFirstFrame = true
                            isBuffering = false
                            if (pendingStartAt > 0) {
                                runCatching { vlcPlayer.time = pendingStartAt }
                                pendingStartAt = 0
                            }
                        }
                        MediaPlayer.Event.EndReached -> {
                            val cur = vm.player
                            if (cur != null && !(cur.loading && cur.session == null)) {
                                val dur = runCatching { vlcPlayer.length }.getOrDefault(0L).takeIf { it > 0 } ?: 0L
                                vm.reportProgress(dur, dur)
                                vm.onPlaybackEnded()
                            }
                        }
                        MediaPlayer.Event.EncounteredError -> {
                            val cur = vm.player
                            if (cur != null && !(cur.loading && cur.session == null)) {
                                isBuffering = false
                                vm.onPlaybackError("stream could not be played")
                            }
                        }
                    }
                } catch (_: Exception) {
                    // Never let a callback exception escape and kill the app.
                }
            }
        }
        vlcPlayer.setEventListener(listener)
        onDispose {
            disposed = true
            vlcPlayer.setEventListener(null)
            runCatching { vlcPlayer.stop() }
            vlcPlayer.release()
            // NOTE: libVlc intentionally NOT released — VlcLibHolder reuses
            // it for the next player screen (re-init is slow and racy).
        }
    }

    // NOTE: no stop() here on loading — assigning a new Media in the prepare
    // effect below stops the previous input itself. An explicit stop() here
    // plus another in prepare made every zap wait for two input teardowns.

    // Prepare a fresh media source whenever the backend resolves a new session
    // generation (first attempt, same-attempt refresh, or the next backup source).
    LaunchedEffect(session?.generation) {
        val s = session ?: return@LaunchedEffect
        val info = s.info
        val newPlayback = activePlaybackId != p.playbackId
        val startAt = if (newPlayback) p.startPositionMs.coerceAtLeast(0) else resumeAt.coerceAtLeast(0)
        val headers = info.headers
        hasFirstFrame = false
        isBuffering = false
        isPlaying = false
        pendingStartAt = startAt
        lastAdvancePos = -1L
        lastAdvanceAt = 0L
        playProgress = 0f
        playPosMs = 0L
        playDurMs = 0L
        try {
            // Downgrade https -> http for playback: libVLC 3.x's bundled
            // GnuTLS/Nettle stack intermittently SIGSEGVs (nettle_memxor3)
            // on HTTPS streams (seen on Zee/B4U/movies via voiceinside.site),
            // killing the app. These panels serve the identical stream over
            // plain HTTP (same 302 chain, 200 playlist), avoiding TLS entirely.
            val playUrl = if (info.url.startsWith("https://", ignoreCase = true)) {
                "http://" + info.url.substring(8)
            } else {
                info.url
            }
            val media = Media(libVlc, Uri.parse(playUrl))
            media.addOption(":network-caching=2000")
            media.addOption(":http-reconnect=1")
            headers.forEach { (key, value) ->
                if (value.isBlank()) return@forEach
                when {
                    key.equals("User-Agent", ignoreCase = true) -> media.addOption(":http-user-agent=$value")
                    key.equals("Referer", ignoreCase = true) -> media.addOption(":http-referer=$value")
                    key.equals("Cookie", ignoreCase = true) -> media.addOption(":cookies=$value")
                }
            }
            vlcPlayer.media = media
            vlcPlayer.play()
        } catch (_: Exception) {
            vm.onPlaybackError("player start failed")
            return@LaunchedEffect
        }
        if (startAt > 0) runCatching { vlcPlayer.time = startAt }
        activePlaybackId = p.playbackId
        resumeAt = startAt
        lastReport = 0L
        vm.updatePlaybackPosition(startAt, 0)
    }

    // Watchdog: never leave a black screen behind an endless spinner. A source
    // that shows no first picture within 18s goes through the normal
    // retry/fallback/error path. Mid-stream stalls are detected in the
    // progress loop below by *position not advancing* — VLC Buffering events
    // fire during healthy live playback too and must not be trusted alone.
    LaunchedEffect(session?.generation, p.loading, p.error, p.ended, hasFirstFrame) {
        val s = session ?: return@LaunchedEffect
        if (p.loading || p.error != null || p.ended || hasFirstFrame) return@LaunchedEffect
        delay(18_000)
        if (!hasFirstFrame && session?.generation == s.generation && !p.ended && p.error == null && !p.loading) {
            vm.onPlaybackError("stream did not start in time")
        }
    }

    // Progress ticking: every second updates the ViewModel's close-on-back
    // position; every ten seconds a progress POST is made for VOD.
    LaunchedEffect(session?.generation, currentKey) {
        if (session == null) return@LaunchedEffect
        while (isActive) {
            delay(1000)
            if (runCatching { vlcPlayer.isPlaying }.getOrDefault(false) || hasFirstFrame) {
                val pos = runCatching { vlcPlayer.time }.getOrDefault(0L).coerceAtLeast(0)
                val dur = runCatching { vlcPlayer.length }.getOrDefault(0L).takeIf { it > 0 } ?: 0L
                resumeAt = pos
                vm.updatePlaybackPosition(pos, dur)
                if (!isLive) {
                    playPosMs = pos
                    playDurMs = dur
                    playProgress = if (dur > 0) (pos.toFloat() / dur.toFloat()).coerceIn(0f, 1f) else 0f
                }
                // Position-based stall detection: healthy playback advances
                // the position every tick; a frozen position while the player
                // claims to be playing for 20s means a real stall.
                val nowMs = System.currentTimeMillis()
                if (pos > lastAdvancePos) {
                    lastAdvancePos = pos
                    lastAdvanceAt = nowMs
                    isBuffering = false
                } else if (isPlaying && hasFirstFrame && p.error == null && !p.ended && !p.loading &&
                    lastAdvanceAt > 0 && nowMs - lastAdvanceAt > 20_000
                ) {
                    vm.onPlaybackError("stream stalled while buffering")
                    return@LaunchedEffect
                }
                if (!isLive && pos > 0) {
                    val now = System.currentTimeMillis()
                    if (now - lastReport >= 10_000L) {
                        lastReport = now
                        vm.reportProgress(pos, dur)
                    }
                }
            }
        }
    }

    // Heartbeat so the admin sees what the TV is doing.
    LaunchedEffect(session?.generation) {
        if (session == null) return@LaunchedEffect
        while (isActive) {
            vm.sendHeartbeat()
            delay(20_000L)
        }
    }

    LaunchedEffect(hudVisible) {
        if (isTv) runCatching { focusRequester.requestFocus() }
    }
    // Auto-hide the HUD (title bar + buttons) after 5s without key activity.
    // Error/end screens stay until dismissed by Back.
    LaunchedEffect(hudVisible, hudActivity, p.error, p.ended) {
        if (!hudVisible || p.error != null || p.ended) return@LaunchedEffect
        delay(5000)
        if (hudVisible && p.error == null && !p.ended) { hudVisible = false; hudFocus = 0 }
    }
    LaunchedEffect(Unit) {
        if (isTv) runCatching { focusRequester.requestFocus() }
    }
    LaunchedEffect(p.ended, p.error) {
        if (p.ended || p.error != null) { hudVisible = true; hudFocus = 0 }
    }
    // When the error card is up, actually stop playback — never leave video
    // running underneath it.
    LaunchedEffect(p.error) {
        if (p.error != null) runCatching { vlcPlayer.stop() }
    }
    LaunchedEffect(session?.generation) {
        if (session != null && p.error == null && !p.ended) { hudVisible = false; hudFocus = 0 }
    }
    LaunchedEffect(isLive, media.id, p.liveIndex) {
        // Show the zap banner the moment the channel changes — including while
        // the new stream is still resolving/loading — for 8 seconds.
        if (isLive) {
            showZapBanner = true
            delay(8000)
            showZapBanner = false
        } else {
            showZapBanner = false
        }
    }

    fun seekBy(deltaMs: Long) {
        if (p.error != null || p.ended) return
        val cur = runCatching { vlcPlayer.time }.getOrDefault(0L).coerceAtLeast(0)
        val max = runCatching { vlcPlayer.length }.getOrDefault(0L).takeIf { it > 0 } ?: Long.MAX_VALUE
        val target = (cur + deltaMs).coerceIn(0L, max)
        runCatching { vlcPlayer.time = target }
        val label = if (deltaMs < 0) "-10 seconds" else "+10 seconds"
        resumeAt = target
        seekHint = label
        vm.updatePlaybackPosition(target, runCatching { vlcPlayer.length }.getOrDefault(0L).takeIf { it > 0 } ?: 0L)
        scope.launch {
            delay(850)
            if (seekHint == label) seekHint = null
        }
    }

    val actions: List<HudAction> = buildList {
        when {
            p.error != null -> {
                add(HudAction("Try again", Icons.Filled.Refresh, primary = true) { vm.retryCurrentPlayback() })
                add(HudAction("Back", Icons.Filled.Close) { vm.closePlayer() })
            }
            p.ended -> {
                add(HudAction("Replay", Icons.Filled.PlayArrow, primary = true) { vm.replayCurrent() })
                add(HudAction("Back", Icons.Filled.Close) { vm.closePlayer() })
            }
            isLive -> {
                add(HudAction("Previous") { vm.zapLive(-1) })
                add(HudAction("Next") { vm.zapLive(1) })
                add(HudAction("Switch to movies") { vm.openCollectionOfKind("movie") })
                add(HudAction(if (favorite) "Favorited" else "Favorite", Icons.Filled.Favorite) { vm.toggleFavorite(media) })
                if (p.previousLiveIndex != null) add(HudAction("Last channel") { vm.playLastChannel() })
                add(HudAction("Channel list", Icons.Filled.Close) { vm.closePlayer() })
            }
            else -> {
                add(HudAction(if (isPlaying) "Pause" else "Play", if (isPlaying) null else Icons.Filled.PlayArrow, primary = true) {
                    if (vlcPlayer.isPlaying) vlcPlayer.pause() else vlcPlayer.play()
                })
                add(HudAction("-10s") { seekBy(-10_000L) })
                add(HudAction("+10s") { seekBy(10_000L) })
                add(HudAction("Switch to Live TV") { vm.openCollectionOfKind("live") })
                add(HudAction(if (favorite) "Favorited" else "Favorite", Icons.Filled.Favorite) { vm.toggleFavorite(media) })
                add(HudAction("Close player", Icons.Filled.Close) { vm.closePlayer() })
            }
        }
    }
    val actionCount = actions.size
    LaunchedEffect(actionCount) { if (hudFocus >= actionCount) hudFocus = 0 }

    val subtitle = when {
        isLive && p.liveQueue.isNotEmpty() && p.liveIndex >= 0 -> "Live TV · channel ${p.liveIndex + 1} of ${p.liveQueue.size}"
        p.episodeLabel.isNotBlank() -> if (!isLive && playDurMs > 0) "${p.episodeLabel} · ${fmtClock(playPosMs)} / ${fmtClock(playDurMs)}" else p.episodeLabel
        else -> {
            val base = listOf(kindLabel(media.kind), media.year).filter { it.isNotBlank() }.joinToString(" · ")
            if (!isLive && playDurMs > 0) (if (base.isNotBlank()) "$base · " else "") + "${fmtClock(playPosMs)} / ${fmtClock(playDurMs)}" else base
        }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color.Black)
            .onPreviewKeyEvent { event ->
                if (event.type != KeyEventType.KeyDown) return@onPreviewKeyEvent false
                if (hudVisible) hudActivity = System.currentTimeMillis()
                val native = event.nativeKeyEvent.keyCode
                val normal = p.error == null && !p.ended && session != null && !loading
                // Zapping works in every state for live TV — while loading,
                // while the HUD is up, and away from error/ended cards.
                val canZap = isLive && p.liveQueue.isNotEmpty() && p.liveIndex >= 0

                // Dedicated remote/media keys first.
                if (native == android.view.KeyEvent.KEYCODE_CHANNEL_UP || native == android.view.KeyEvent.KEYCODE_CHANNEL_DOWN) {
                    if (canZap) vm.zapLive(if (native == android.view.KeyEvent.KEYCODE_CHANNEL_UP) 1 else -1)
                    return@onPreviewKeyEvent true
                }
                if (native == android.view.KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE || native == android.view.KeyEvent.KEYCODE_HEADSETHOOK) {
                    if (normal) { if (vlcPlayer.isPlaying) vlcPlayer.pause() else vlcPlayer.play() }
                    return@onPreviewKeyEvent true
                }
                if (native == android.view.KeyEvent.KEYCODE_MEDIA_PLAY) { if (normal) vlcPlayer.play(); return@onPreviewKeyEvent true }
                if (native == android.view.KeyEvent.KEYCODE_MEDIA_PAUSE) { if (normal) vlcPlayer.pause(); return@onPreviewKeyEvent true }

                val center = event.key == Key.DirectionCenter || event.key == Key.Enter || event.key == Key.NumPadEnter
                when {
                    event.key == Key.DirectionLeft || event.key == Key.DirectionRight -> {
                        val delta = if (event.key == Key.DirectionLeft) -1 else 1
                        if (hudVisible) {
                            if (actionCount > 0) hudFocus = (hudFocus + delta + actionCount) % actionCount
                        } else if (!isLive && normal) {
                            seekBy(delta * 10_000L)
                        }
                        true
                    }
                    event.key == Key.DirectionUp || event.key == Key.DirectionDown -> {
                        // Up = next channel (+1, wraps), Down = previous (-1, wraps).
                        val delta = if (event.key == Key.DirectionUp) 1 else -1
                        if (canZap) vm.zapLive(delta)
                        true
                    }
                    center -> {
                        if (hudVisible) {
                            actions.getOrNull(hudFocus)?.onClick?.invoke()
                        } else if (normal) {
                            hudVisible = true
                            hudFocus = 0
                        }
                        true
                    }
                    else -> false
                }
            }
            .focusRequester(focusRequester)
            .focusable(),
    ) {
        AndroidView(
            modifier = Modifier.fillMaxSize(),
            factory = { ctx ->
                VLCVideoLayout(ctx).apply {
                    setBackgroundColor(android.graphics.Color.BLACK)
                    // Attach exactly once, when the surface is created.
                    // (Previously this ran in `update` on every recomposition,
                    // churning the video surface constantly during playback
                    // and zaps — stutter, long first-frame delays, crashes.)
                    runCatching { vlcPlayer.attachViews(this, null, false, false) }
                }
            },
        )

        // Slim always-visible progress bar for movies/series (position based).
        if (!isLive && playDurMs > 0) {
            Box(
                modifier = Modifier.align(Alignment.BottomCenter).fillMaxWidth().height(3.dp).background(Color.White.copy(alpha = 0.25f)),
            ) {
                Box(modifier = Modifier.fillMaxWidth(playProgress).fillMaxHeight().background(LoungeColors.Ember))
            }
        }

        if (!isTv) {
            Box(
                modifier = Modifier.matchParentSize().pointerInput(Unit) {
                    detectTapGestures(onTap = { if (p.error == null && !p.ended && session != null) hudVisible = !hudVisible })
                },
            )
        }

        if (loading) {
            Box(modifier = Modifier.matchParentSize().background(Color.Black.copy(alpha = 0.38f)), contentAlignment = Alignment.Center) {
                Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    CircularProgressIndicator(color = LoungeColors.Ember, strokeWidth = 3.dp, modifier = Modifier.size(38.dp))
                    Text(
                        when {
                            p.loading && session != null -> "Trying another source…"
                            isLive -> "Tuning in…"
                            else -> "Starting…"
                        },
                        color = LoungeColors.Paper,
                        style = MaterialTheme.typography.bodyLarge,
                    )
                    Text(
                        "Checking the source. If it can't play, a clear error will appear.",
                        color = LoungeColors.Muted,
                        style = MaterialTheme.typography.bodySmall,
                        textAlign = TextAlign.Center,
                        modifier = Modifier.widthIn(max = 300.dp),
                    )
                }
            }
        }

        if (p.error != null) {
            Box(modifier = Modifier.matchParentSize().background(Color.Black.copy(alpha = 0.55f)), contentAlignment = Alignment.Center) {
                Column(
                    modifier = Modifier.padding(horizontal = 24.dp).widthIn(max = 560.dp).clip(RoundedCornerShape(18.dp)).background(LoungeColors.Surface).border(1.dp, LoungeColors.Line, RoundedCornerShape(18.dp)).padding(horizontal = 28.dp, vertical = 26.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Text("Can't play this right now", color = LoungeColors.Paper, style = MaterialTheme.typography.headlineSmall, textAlign = TextAlign.Center)
                    Text(p.error, color = LoungeColors.Muted, style = MaterialTheme.typography.bodyLarge, textAlign = TextAlign.Center)
                    RemoteHint(if (isTv) "Move left or right, then press OK. Back closes the player." else "Choose an action below.")
                }
            }
        } else if (p.ended) {
            Box(modifier = Modifier.matchParentSize().background(Color.Black.copy(alpha = 0.55f)), contentAlignment = Alignment.Center) {
                Column(
                    modifier = Modifier.padding(horizontal = 24.dp).widthIn(max = 560.dp).clip(RoundedCornerShape(18.dp)).background(LoungeColors.Surface).border(1.dp, LoungeColors.Line, RoundedCornerShape(18.dp)).padding(horizontal = 28.dp, vertical = 26.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Text(if (isLive) "Stream ended" else "Finished", color = LoungeColors.Paper, style = MaterialTheme.typography.headlineSmall, textAlign = TextAlign.Center)
                    Text(if (isSeriesLast(p, isLive)) "You've reached the end of what's on this shelf." else if (isLive) "The channel stopped broadcasting. Replay tries it again." else "Play it again, or head back to the shelves.", color = LoungeColors.Muted, style = MaterialTheme.typography.bodyLarge, textAlign = TextAlign.Center)
                    RemoteHint(if (isTv) "Move left or right, then press OK." else "Choose an action below.")
                }
            }
        }

        if (hudVisible) {
            Column(
                modifier = Modifier.align(Alignment.TopStart).fillMaxWidth().background(Color.Black.copy(alpha = 0.62f)).statusBarsPadding().padding(horizontal = if (isTv) 36.dp else 18.dp, vertical = if (isTv) 20.dp else 14.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(media.title, color = LoungeColors.Paper, style = if (isTv) MaterialTheme.typography.titleLarge else MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                    if (isLive) {
                        Row(modifier = Modifier.clip(RoundedCornerShape(999.dp)).background(LoungeColors.Ember).padding(horizontal = 9.dp, vertical = 3.dp)) {
                            Text("LIVE", color = LoungeColors.EmberOn, style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Bold)
                        }
                    }
                }
                if (subtitle.isNotBlank()) Text(subtitle, color = LoungeColors.Muted, style = MaterialTheme.typography.bodyMedium, maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
        } else if (isLive && showZapBanner) {
            val bannerArt = media.artwork.ifBlank { media.backdrop }
            Row(
                modifier = Modifier.align(Alignment.TopStart).statusBarsPadding().padding(start = if (isTv) 34.dp else 14.dp, top = if (isTv) 24.dp else 14.dp).clip(RoundedCornerShape(14.dp)).background(Color.Black.copy(alpha = 0.78f)).padding(horizontal = 14.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Box(
                    modifier = Modifier.size(if (isTv) 52.dp else 42.dp).clip(RoundedCornerShape(10.dp)).background(LoungeColors.SurfaceHi),
                    contentAlignment = Alignment.Center,
                ) {
                    if (bannerArt.isNotBlank()) {
                        AsyncImage(
                            model = bannerArt,
                            contentDescription = media.title,
                            contentScale = ContentScale.Fit,
                            modifier = Modifier.fillMaxSize().padding(5.dp),
                        )
                    } else {
                        Text(media.title.take(1).uppercase(), color = LoungeColors.Paper, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                    }
                }
                Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(media.title, color = LoungeColors.Paper, style = if (isTv) MaterialTheme.typography.titleMedium else MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    if (p.liveQueue.isNotEmpty() && p.liveIndex >= 0) {
                        Text(
                            "Channel ${p.liveIndex + 1} of ${p.liveQueue.size}",
                            color = LoungeColors.Muted,
                            style = if (isTv) MaterialTheme.typography.bodyMedium else MaterialTheme.typography.bodySmall,
                            maxLines = 1,
                        )
                    }
                    if (loading) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            CircularProgressIndicator(color = LoungeColors.Ember, strokeWidth = 2.dp, modifier = Modifier.size(14.dp))
                            Text("Loading…", color = LoungeColors.Muted, style = MaterialTheme.typography.bodySmall, maxLines = 1)
                        }
                    }
                }
                Row(modifier = Modifier.clip(RoundedCornerShape(999.dp)).background(LoungeColors.Ember).padding(horizontal = 9.dp, vertical = 3.dp)) {
                    Text("LIVE", color = LoungeColors.EmberOn, style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Bold)
                }
            }
        }

        if (seekHint != null && p.error == null && !p.ended) {
            Box(modifier = Modifier.align(Alignment.Center).clip(RoundedCornerShape(12.dp)).background(Color.Black.copy(alpha = 0.75f)).padding(horizontal = 22.dp, vertical = 12.dp)) {
                Text(seekHint ?: "", color = LoungeColors.Paper, style = MaterialTheme.typography.titleMedium)
            }
        }

        if (hudVisible && actions.isNotEmpty()) {
            Row(
                modifier = Modifier.align(Alignment.BottomCenter).fillMaxWidth().navigationBarsPadding().horizontalScroll(rememberScrollState()).padding(horizontal = if (isTv) 32.dp else 12.dp, vertical = if (isTv) 26.dp else 18.dp),
                horizontalArrangement = Arrangement.spacedBy(if (isTv) 12.dp else 8.dp, Alignment.CenterHorizontally),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                actions.forEachIndexed { index, action ->
                    HudActionButton(action = action, selected = isTv && index == hudFocus, isTv = isTv)
                }
            }
        }
    }
}

private fun isSeriesLast(p: PlayerUi, isLive: Boolean): Boolean {
    if (isLive) return false
    return p.media.kind == "series" && p.episodeIndex >= 0 && p.episodeIndex + 1 >= p.episodeQueue.size
}
