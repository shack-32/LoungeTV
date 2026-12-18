package com.loungetv.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.itemsIndexed as gridItemsIndexed
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowBack
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import com.loungetv.app.AuthState
import com.loungetv.app.LoungeViewModel
import com.loungetv.app.data.AppScreen
import com.loungetv.app.data.CollectionSummary
import com.loungetv.app.data.ContinueItem
import com.loungetv.app.data.Episode
import com.loungetv.app.data.MediaCard
import com.loungetv.app.data.MediaDetail
import com.loungetv.app.data.Season
import com.loungetv.app.data.allEpisodes

/* ------------------------------ Auth screens ------------------------------ */

@Composable
private fun AuthFrame(isTv: Boolean, content: @Composable ColumnScope.() -> Unit) {
    Box(
        modifier = Modifier.fillMaxSize().background(LoungeColors.Ink).padding(horizontal = if (isTv) 48.dp else 18.dp, vertical = if (isTv) 28.dp else 20.dp),
        contentAlignment = Alignment.Center,
    ) {
        Column(
            modifier = Modifier.fillMaxWidth().widthIn(max = 560.dp).verticalScroll(rememberScrollState()),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(if (isTv) 18.dp else 14.dp),
            content = content,
        )
    }
}

@Composable
fun SetupScreen(vm: LoungeViewModel, isTv: Boolean) {
    val state = vm.auth as? AuthState.Setup ?: return
    var input by remember { mutableStateOf(state.serverUrl) }
    val focusManager = LocalFocusManager.current
    val submit = { focusManager.clearFocus(); vm.startPairing(input) }
    AuthFrame(isTv) {
        Spacer(Modifier.height(8.dp))
        BrandWordmark(size = if (isTv) 26 else 22)
        Text("Connect to your TV backend", color = LoungeColors.Paper, style = if (isTv) MaterialTheme.typography.headlineMedium else MaterialTheme.typography.headlineSmall, textAlign = TextAlign.Center)
        Text(
            "Lounge TV loads your shelves from your own server. Enter its address once; after that this device only shows a pairing code.",
            color = LoungeColors.Muted, style = MaterialTheme.typography.bodyLarge, textAlign = TextAlign.Center, modifier = Modifier.widthIn(max = 500.dp),
        )
        state.notice?.let { NoticeBanner(it) }
        OutlinedTextField(
            value = input,
            onValueChange = { input = it },
            modifier = Modifier.fillMaxWidth(),
            label = { Text("Server address") },
            placeholder = { Text("http://192.168.1.20:8080", color = LoungeColors.Faint) },
            singleLine = true,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Go),
            keyboardActions = KeyboardActions(onGo = { submit() }),
            colors = OutlinedTextFieldDefaults.colors(
                focusedTextColor = LoungeColors.Paper,
                unfocusedTextColor = LoungeColors.Paper,
                focusedBorderColor = LoungeColors.Ember,
                unfocusedBorderColor = LoungeColors.Line,
                focusedLabelColor = LoungeColors.EmberBright,
                unfocusedLabelColor = LoungeColors.Muted,
                cursorColor = LoungeColors.Ember,
            ),
        )
        state.error?.let { NoticeBanner(it, error = true) }
        LoungeButton("Connect", { submit() }, primary = true, leading = Icons.Filled.PlayArrow, modifier = Modifier.fillMaxWidth().widthIn(max = 360.dp))
        RemoteHint("The address must be reachable from this device, for example your computer's LAN address or your HTTPS domain.")
    }
}

@Composable
fun PairingScreen(vm: LoungeViewModel, isTv: Boolean) {
    val state = vm.auth as? AuthState.Pairing ?: return
    AuthFrame(isTv) {
        Spacer(Modifier.height(8.dp))
        BrandWordmark(size = if (isTv) 26 else 22)
        Text("Pair this device", color = LoungeColors.Paper, style = if (isTv) MaterialTheme.typography.headlineMedium else MaterialTheme.typography.headlineSmall, textAlign = TextAlign.Center)
        if (state.code.isBlank()) {
            CircularProgressIndicator(color = LoungeColors.Ember, strokeWidth = 3.dp, modifier = Modifier.size(38.dp).padding(top = 2.dp))
            Text("Requesting a pairing code…", color = LoungeColors.Muted, style = MaterialTheme.typography.bodyLarge)
        } else {
            Text(
                "Open the admin panel → Devices on your phone or computer and approve the code below for this device. It only takes a moment.",
                color = LoungeColors.Muted, style = MaterialTheme.typography.bodyLarge, textAlign = TextAlign.Center, modifier = Modifier.widthIn(max = 500.dp),
            )
            Box(
                modifier = Modifier.clip(RoundedCornerShape(18.dp)).background(LoungeColors.SurfaceHi).border(2.dp, LoungeColors.Ember.copy(alpha = 0.65f), RoundedCornerShape(18.dp)).padding(horizontal = if (isTv) 40.dp else 26.dp, vertical = if (isTv) 20.dp else 16.dp),
            ) {
                Text(state.code, color = LoungeColors.Paper, style = MaterialTheme.typography.displaySmall.copy(fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Bold, fontSize = if (isTv) 48.sp else 40.sp, letterSpacing = 10.sp), textAlign = TextAlign.Center)
            }
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                if (!state.busy) CircularProgressIndicator(color = LoungeColors.Ember, strokeWidth = 2.dp, modifier = Modifier.size(18.dp))
                Text(if (state.busy) "Working…" else "Waiting for approval…", color = LoungeColors.Muted, style = MaterialTheme.typography.bodyMedium)
            }
            Text("Showing as ${vm.pairedDeviceName()}", color = LoungeColors.Faint, style = MaterialTheme.typography.bodySmall)
        }
        state.error?.let { NoticeBanner(it, error = true) }
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
            if (state.code.isNotBlank()) LoungeButton("New code", { vm.newPairingCode() }, compact = !isTv)
            LoungeButton("Change server", { vm.cancelPairing() }, compact = !isTv)
        }
        RemoteHint(state.serverUrl)
    }
}

@Composable
fun LoadErrorScreen(vm: LoungeViewModel, isTv: Boolean) {
    val state = vm.auth as? AuthState.LoadError ?: return
    StateMessage(
        title = "Can't load your shelves",
        body = state.message,
        isTv = isTv,
        modifier = Modifier.background(LoungeColors.Ink),
    ) {
        LoungeButton("Try again", { vm.retryInitialLoad() }, primary = true, leading = Icons.Filled.Refresh)
        LoungeButton("Pair this device again", { vm.unpair() })
    }
}

/* --------------------------------- Home ----------------------------------- */

@Composable
fun HomeScreen(vm: LoungeViewModel, isTv: Boolean) {
    val manifest = vm.manifest ?: return
    val me = vm.me
    val focusRequester = remember { FocusRequester() }
    LaunchedEffect(Unit) { if (isTv) runCatching { focusRequester.requestFocus() } }
    val pad = if (isTv) 46.dp else 16.dp
    val posterWidth = if (isTv) 148.dp else 112.dp
    val continueWidth = if (isTv) 300.dp else 226.dp
    val rowSpacing = if (isTv) 18.dp else 12.dp
    // Home order: Live TV shelves first, then Series, then Movies at the
    // bottom. Within each kind, admin shelf order is kept.
    val kindRank = mapOf("live" to 0, "series" to 1, "movie" to 2)
    val visibleCollections = manifest.collections.filter { it.count > 0 }
        .sortedWith(compareBy({ kindRank[it.kind] ?: 3 }, { it.position }, { it.id }))
    val hasAnything = me.continueWatching.isNotEmpty() || me.favorites.isNotEmpty() || visibleCollections.isNotEmpty()

    LazyColumn(
        modifier = Modifier.fillMaxSize().background(LoungeColors.Ink),
        contentPadding = PaddingValues(horizontal = pad, vertical = if (isTv) 24.dp else 16.dp),
        verticalArrangement = Arrangement.spacedBy(if (isTv) 26.dp else 20.dp),
    ) {
        item(key = "header") {
            Column(verticalArrangement = Arrangement.spacedBy(if (isTv) 18.dp else 12.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    BrandWordmark(size = if (isTv) 21 else 18, modifier = Modifier.weight(1f))
                    if (isTv) {
                        LoungeButton(if (vm.refreshing) "Refreshing…" else "Refresh", { vm.refresh(manual = true) }, enabled = !vm.refreshing, leading = Icons.Filled.Refresh, compact = true, modifier = Modifier.focusRequester(focusRequester))
                        LoungeIconButton(Icons.Filled.Settings, "Settings", { vm.openSettings() }, enabled = true)
                    } else {
                        LoungeIconButton(Icons.Filled.Refresh, "Refresh", { vm.refresh(manual = true) }, enabled = !vm.refreshing)
                        LoungeIconButton(Icons.Filled.Settings, "Settings", { vm.openSettings() })
                    }
                }
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text("For ${manifest.profile.name}", color = LoungeColors.Paper, style = if (isTv) MaterialTheme.typography.headlineMedium else MaterialTheme.typography.headlineSmall)
                    Tag("Profile", LoungeColors.EmberSoft, LoungeColors.EmberBright)
                }
            }
        }
        if (vm.refreshError != null) {
            item(key = "refresh-banner") { NoticeBanner("Showing saved shelves. ${vm.refreshError}") }
        }
        if (!hasAnything) {
            item(key = "empty") {
                Column(
                    modifier = Modifier.fillMaxWidth().padding(top = if (isTv) 48.dp else 28.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Text("Nothing here yet", color = LoungeColors.Paper, style = MaterialTheme.typography.headlineSmall)
                    Text("Add providers and shelves in the admin panel, then refresh. Only what you choose appears here.", color = LoungeColors.Muted, style = MaterialTheme.typography.bodyLarge, textAlign = TextAlign.Center, modifier = Modifier.widthIn(max = 520.dp))
                    LoungeButton("Refresh", { vm.refresh(manual = true) }, primary = true, leading = Icons.Filled.Refresh)
                }
            }
        }
        if (me.continueWatching.isNotEmpty()) {
            item(key = "continue") {
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    RowTitle("Continue watching", "${me.continueWatching.size} title${if (me.continueWatching.size == 1) "" else "s"}", isTv)
                    LazyRow(horizontalArrangement = Arrangement.spacedBy(rowSpacing)) {
                        items(me.continueWatching, key = { "cw-${it.media.id}" }) { item ->
                            ContinueCard(item, onClick = { vm.continueWatching(item) }, modifier = Modifier.width(continueWidth), isTv = isTv)
                        }
                    }
                }
            }
        }
        if (me.favorites.isNotEmpty()) {
            item(key = "favorites") {
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    RowTitle("Favorites", null, isTv)
                    LazyRow(horizontalArrangement = Arrangement.spacedBy(rowSpacing)) {
                        items(me.favorites, key = { "fav-${it.id}" }) { fav ->
                            PosterCard(fav, onClick = { vm.playCardDirect(fav) }, modifier = Modifier.width(posterWidth), isTv = isTv)
                        }
                    }
                }
            }
        }
        visibleCollections.forEach { col ->
            item(key = "collection-${col.id}") {
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    RowTitle(col.name, "${col.count} title${if (col.count == 1) "" else "s"}", isTv, onClick = { vm.openCollection(col) })
                    LazyRow(horizontalArrangement = Arrangement.spacedBy(rowSpacing)) {
                        items(col.preview, key = { "${col.id}-${it.id}" }) { card ->
                            PosterCard(card, onClick = { vm.playCollectionCard(col, card) }, modifier = Modifier.width(posterWidth), isTv = isTv)
                        }
                        item(key = "seeall-${col.id}") {
                            SeeAllCard(col, onClick = { vm.openCollection(col) }, modifier = Modifier.width(posterWidth), isTv = isTv)
                        }
                    }
                }
            }
        }
        item(key = "hint") {
            RemoteHint(if (isTv) "Move with the D-pad · OK on a title starts it · See all opens the shelf · Back returns" else "Tap a title to start watching. Tap See all to open the shelf.")
        }
    }
}

@Composable
private fun RowTitle(title: String, subtitle: String?, isTv: Boolean, onClick: (() -> Unit)? = null) {
    @Composable
    fun TitleRow() {
        Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Text(title, color = LoungeColors.Paper, style = if (isTv) MaterialTheme.typography.headlineSmall else MaterialTheme.typography.titleLarge)
            if (subtitle != null) Text(subtitle, color = LoungeColors.Muted, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(bottom = 3.dp))
        }
    }
    if (onClick == null) {
        TitleRow()
    } else {
        // Tappable/focusable shelf title: opens the full shelf list.
        FocusSurface(
            borderIdle = Color.Transparent,
            background = Color.Transparent,
            scaleFocused = 1f,
            onClick = onClick,
        ) {
            Box(modifier = Modifier.padding(horizontal = 8.dp, vertical = 5.dp)) { TitleRow() }
        }
    }
}

/* ------------------------------ Collections ------------------------------- */

@Composable
fun CollectionScreen(vm: LoungeViewModel, isTv: Boolean) {
    val sc = vm.screen as? AppScreen.Collection ?: return
    val detail = vm.collectionDetail
    val colError = vm.collectionError
    val backRequester = remember { FocusRequester() }
    LaunchedEffect(sc.summary.id) { if (isTv) runCatching { backRequester.requestFocus() } }
    val pad = if (isTv) 46.dp else 16.dp
    Column(modifier = Modifier.fillMaxSize().background(LoungeColors.Ink)) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(start = pad, end = pad, top = if (isTv) 22.dp else 12.dp, bottom = if (isTv) 10.dp else 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            LoungeButton("Back", { vm.goHome() }, leading = Icons.Filled.ArrowBack, compact = true, modifier = Modifier.focusRequester(backRequester))
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(sc.summary.name, color = LoungeColors.Paper, style = if (isTv) MaterialTheme.typography.headlineSmall else MaterialTheme.typography.titleLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(kindLabel(sc.summary.kind), color = LoungeColors.Muted, style = MaterialTheme.typography.bodySmall)
            }
            if (detail != null) Tag("${detail.items.size} title${if (detail.items.size == 1) "" else "s"}")
        }
        if (colError != null) {
            NoticeBanner(colError, modifier = Modifier.padding(horizontal = pad, vertical = 4.dp))
        }
        Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
            when {
                vm.loadingCollection && detail == null -> LoadingPane("Loading ${sc.summary.name}…")
                detail == null -> StateMessage(
                    title = "Couldn't load this shelf",
                    body = vm.collectionError ?: "The server didn't answer. Check the connection and try again.",
                    isTv = isTv,
                    actions = {
                        LoungeButton("Try again", { vm.retryCollection() }, primary = true, leading = Icons.Filled.Refresh)
                        LoungeButton("Back", { vm.goHome() })
                    },
                )
                detail.items.isEmpty() -> StateMessage(
                    title = "This shelf is empty",
                    body = "Add titles in the admin panel, then refresh.",
                    isTv = isTv,
                    actions = { LoungeButton("Back", { vm.goHome() }) },
                )
                sc.summary.kind == "live" -> LazyVerticalGrid(
                    columns = GridCells.Fixed(if (isTv) 2 else 1),
                    contentPadding = PaddingValues(start = pad, end = pad, top = 8.dp, bottom = 40.dp),
                    horizontalArrangement = Arrangement.spacedBy(if (isTv) 18.dp else 12.dp),
                    verticalArrangement = Arrangement.spacedBy(if (isTv) 14.dp else 10.dp),
                ) {
                    gridItemsIndexed(detail.items, key = { _, it -> it.id }) { idx, ch ->
                        ChannelTile(ch, onClick = { vm.playLive(detail.items, idx, collectionId = sc.summary.id) }, modifier = Modifier.fillMaxWidth(), isTv = isTv)
                    }
                }
                else -> LazyVerticalGrid(
                    columns = GridCells.Fixed(if (isTv) 5 else 3),
                    contentPadding = PaddingValues(start = pad, end = pad, top = 12.dp, bottom = 40.dp),
                    horizontalArrangement = Arrangement.spacedBy(if (isTv) 18.dp else 12.dp),
                    verticalArrangement = Arrangement.spacedBy(if (isTv) 22.dp else 14.dp),
                ) {
                    gridItemsIndexed(detail.items, key = { _, it -> it.id }) { _, it ->
                        PosterCard(
                            it,
                            onClick = { if (it.kind == "series") vm.openDetail(it) else vm.playMovie(it) },
                            modifier = Modifier.fillMaxWidth(),
                            isTv = isTv,
                        )
                    }
                }
            }
        }
    }
}

/* -------------------------------- Detail ---------------------------------- */

@Composable
private fun PosterArtwork(media: MediaCard, width: Dp) {
    Box(
        modifier = Modifier.width(width).aspectRatio(2f / 3f).clip(RoundedCornerShape(14.dp)).background(LoungeColors.SurfaceHi),
        contentAlignment = Alignment.Center,
    ) {
        Text(media.title.take(1).uppercase(), style = MaterialTheme.typography.headlineMedium, color = LoungeColors.Faint)
        val art = media.artwork.ifBlank { media.backdrop }
        if (art.isNotBlank()) AsyncImage(model = art, contentDescription = media.title, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
    }
}

@Composable
private fun MetaTags(media: MediaCard) {
    Row(horizontalArrangement = Arrangement.spacedBy(7.dp), verticalAlignment = Alignment.CenterVertically) {
        Tag(kindLabel(media.kind), LoungeColors.EmberSoft, LoungeColors.EmberBright)
        if (media.year.isNotBlank()) Tag(media.year)
        if (media.rating.isNotBlank()) Tag("Rated ${media.rating}")
    }
}

@Composable
private fun DetailHero(
    media: MediaCard,
    isTv: Boolean,
    playLabel: String,
    onPlay: () -> Unit,
    favorite: Boolean,
    onFavorite: () -> Unit,
    playModifier: Modifier = Modifier,
) {
    if (isTv) {
        Row(horizontalArrangement = Arrangement.spacedBy(30.dp), verticalAlignment = Alignment.Top, modifier = Modifier.fillMaxWidth()) {
            PosterArtwork(media, 178.dp)
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(14.dp)) {
                Text(media.title, color = LoungeColors.Paper, style = MaterialTheme.typography.headlineMedium)
                MetaTags(media)
                Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                    LoungeButton(playLabel, onPlay, primary = true, leading = Icons.Filled.PlayArrow, modifier = playModifier)
                    LoungeButton(if (favorite) "Favorited" else "Favorite", onFavorite, leading = Icons.Filled.Favorite)
                }
                if (media.description.isNotBlank()) Text(media.description, color = LoungeColors.Muted, style = MaterialTheme.typography.bodyLarge, maxLines = 9, overflow = TextOverflow.Ellipsis)
            }
        }
    } else {
        Column(verticalArrangement = Arrangement.spacedBy(14.dp), modifier = Modifier.fillMaxWidth()) {
            Row(horizontalArrangement = Arrangement.spacedBy(16.dp), verticalAlignment = Alignment.Top) {
                PosterArtwork(media, 108.dp)
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(9.dp)) {
                    Text(media.title, color = LoungeColors.Paper, style = MaterialTheme.typography.headlineSmall)
                    MetaTags(media)
                }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
                LoungeButton(playLabel, onPlay, primary = true, leading = Icons.Filled.PlayArrow, compact = true, modifier = playModifier)
                LoungeButton(if (favorite) "Favorited" else "Favorite", onFavorite, leading = Icons.Filled.Favorite, compact = true)
            }
            if (media.description.isNotBlank()) Text(media.description, color = LoungeColors.Muted, style = MaterialTheme.typography.bodyMedium, maxLines = 8, overflow = TextOverflow.Ellipsis)
        }
    }
}

@Composable
fun DetailScreen(vm: LoungeViewModel, isTv: Boolean) {
    val sc = vm.screen as? AppScreen.Detail ?: return
    val media = sc.media
    val pad = if (isTv) 46.dp else 16.dp
    val playRequester = remember(media.id) { FocusRequester() }
    LaunchedEffect(media.id) { if (isTv) runCatching { playRequester.requestFocus() } }
    Column(modifier = Modifier.fillMaxSize().background(LoungeColors.Ink)) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(start = pad, end = pad, top = if (isTv) 22.dp else 12.dp, bottom = if (isTv) 10.dp else 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            LoungeButton("Back", { vm.goHome() }, leading = Icons.Filled.ArrowBack, compact = true)
            Text(kindLabel(media.kind), color = LoungeColors.Muted, style = MaterialTheme.typography.labelLarge, modifier = Modifier.weight(1f))
        }
        Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
            if (media.kind == "series") {
                val detail = vm.detailMedia
                when {
                    vm.loadingDetail && detail == null -> LoadingPane("Loading episodes…")
                    detail == null -> StateMessage(
                        title = "Couldn't load this series",
                        body = vm.detailError ?: "The server didn't answer. Check the connection and try again.",
                        isTv = isTv,
                        actions = {
                            LoungeButton("Try again", { vm.retryDetail() }, primary = true, leading = Icons.Filled.Refresh)
                            LoungeButton("Back", { vm.goHome() })
                        },
                    )
                    allEpisodes(detail).isEmpty() -> StateMessage(title = "No episodes listed", body = "This series has no playable episodes in the provider catalog right now.", isTv = isTv, actions = { LoungeButton("Back", { vm.goHome() }) })
                    else -> SeriesDetailBody(vm, detail, isTv, pad, playRequester)
                }
            } else {
                val fav = vm.isFavorite(media.id)
                val recent = vm.me.continueWatching.firstOrNull { it.media.id == media.id && it.media.kind == "movie" && it.positionMs > 0 }
                LazyColumn(
                    modifier = Modifier.fillMaxSize(),
                    contentPadding = PaddingValues(start = pad, end = pad, top = if (isTv) 18.dp else 10.dp, bottom = 40.dp),
                    verticalArrangement = Arrangement.spacedBy(18.dp),
                ) {
                    item(key = "hero") {
                        DetailHero(
                            media = media,
                            isTv = isTv,
                            playLabel = if (recent != null) "Resume" else "Play",
                            onPlay = { vm.playMovie(media) },
                            favorite = fav,
                            onFavorite = { vm.toggleFavorite(media) },
                            playModifier = Modifier.focusRequester(playRequester),
                        )
                    }
                    item(key = "hint") { RemoteHint(if (isTv) "Playback controls appear when you press OK." else "Player controls appear when you tap the video.") }
                }
            }
        }
    }
}

@Composable
private fun SeriesDetailBody(vm: LoungeViewModel, detail: MediaDetail, isTv: Boolean, pad: Dp, playRequester: FocusRequester) {
    val media = detail.media
    val all = remember(detail) { allEpisodes(detail) }
    val fav = vm.isFavorite(media.id)
    val next = all.firstOrNull { !it.isFinished() } ?: all.firstOrNull()
    val nextIdx = if (next != null) all.indexOfFirst { it.key == next.key } else -1
    val playLabel = when {
        next == null -> "Play"
        next.progressMs > 0 && !next.isFinished() -> "Continue ${next.label}"
        else -> "Play ${next.label}"
    }
    val firstSeason = detail.seasons.firstOrNull()?.season ?: 0
    var selectedSeason by remember(media.id, detail.seasons.size, firstSeason) { mutableStateOf(firstSeason) }
    val seasonObj = detail.seasons.firstOrNull { it.season == selectedSeason } ?: detail.seasons.firstOrNull()
    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = pad, end = pad, top = if (isTv) 18.dp else 10.dp, bottom = 40.dp),
        verticalArrangement = Arrangement.spacedBy(if (isTv) 18.dp else 14.dp),
    ) {
        item(key = "hero") {
            DetailHero(
                media = media,
                isTv = isTv,
                playLabel = playLabel,
                onPlay = { if (nextIdx >= 0) vm.playEpisode(media, all, nextIdx) },
                favorite = fav,
                onFavorite = { vm.toggleFavorite(media) },
                playModifier = Modifier.focusRequester(playRequester),
            )
        }
        val detError = vm.detailError
        if (detError != null) item(key = "detail-banner") { NoticeBanner(detError) }
        if (detail.seasons.size > 1) {
            item(key = "seasons") {
                LazyRow(horizontalArrangement = Arrangement.spacedBy(9.dp)) {
                    items(detail.seasons, key = { it.season }) { season ->
                        SeasonChip(season, season.season == selectedSeason, isTv) { selectedSeason = season.season }
                    }
                }
            }
        }
        item(key = "episodes-title") {
            Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("Episodes", color = LoungeColors.Paper, style = if (isTv) MaterialTheme.typography.headlineSmall else MaterialTheme.typography.titleLarge)
                if (seasonObj != null) Text(if (seasonObj.season == 0) "Specials" else "Season ${seasonObj.season}", color = LoungeColors.Muted, style = MaterialTheme.typography.bodyMedium)
            }
        }
        val eps = seasonObj?.episodes ?: emptyList()
        itemsIndexed(eps, key = { _, ep -> ep.key }) { _, ep ->
            EpisodeRow(ep, isTv) {
                val globalIndex = all.indexOfFirst { it.key == ep.key }
                if (globalIndex >= 0) vm.playEpisode(media, all, globalIndex)
            }
        }
    }
}

@Composable
private fun SeasonChip(season: Season, selected: Boolean, isTv: Boolean, onClick: () -> Unit) {
    FocusSurface(
        shape = RoundedCornerShape(999.dp),
        scaleFocused = 1.05f,
        borderWidth = 1.dp,
        borderIdle = if (selected) LoungeColors.Ember else LoungeColors.Line,
        borderFocused = if (selected) LoungeColors.Paper else LoungeColors.Ember,
        background = if (selected) LoungeColors.Ember else LoungeColors.SurfaceHi,
        onClick = onClick,
    ) {
        Text(
            if (season.season == 0) "Specials" else "Season ${season.season}",
            color = if (selected) LoungeColors.EmberOn else LoungeColors.Paper,
            style = if (isTv) MaterialTheme.typography.labelLarge else MaterialTheme.typography.labelMedium,
            modifier = Modifier.padding(horizontal = if (isTv) 20.dp else 14.dp, vertical = if (isTv) 11.dp else 9.dp),
        )
    }
}

@Composable
private fun EpisodeRow(ep: Episode, isTv: Boolean, onClick: () -> Unit) {
    val progress = if (ep.durationMs > 0) (ep.progressMs.toFloat() / ep.durationMs.toFloat()).coerceIn(0f, 1f) else 0f
    FocusSurface(modifier = Modifier.fillMaxWidth(), onClick = onClick, scaleFocused = 1.02f) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = if (isTv) 16.dp else 12.dp, vertical = if (isTv) 13.dp else 11.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(if (isTv) 16.dp else 12.dp),
        ) {
            Box(
                modifier = Modifier.size(if (isTv) 48.dp else 40.dp).clip(RoundedCornerShape(11.dp)).background(if (ep.isFinished()) LoungeColors.OkSoft else LoungeColors.SurfaceHi),
                contentAlignment = Alignment.Center,
            ) {
                Text(ep.episode.toString().padStart(2, '0'), color = if (ep.isFinished()) LoungeColors.Ok else LoungeColors.Paper, style = if (isTv) MaterialTheme.typography.titleMedium else MaterialTheme.typography.titleSmall)
            }
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Text(ep.title, color = LoungeColors.Paper, style = if (isTv) MaterialTheme.typography.titleMedium else MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(
                    when {
                        ep.isFinished() -> "${ep.label} · Watched"
                        ep.progressMs > 0 -> "${ep.label} · Resume at ${formatPosition(ep.progressMs)}"
                        else -> ep.label
                    },
                    color = LoungeColors.Muted, style = MaterialTheme.typography.bodySmall,
                )
                if (progress > 0f && !ep.isFinished()) {
                    LinearProgressIndicator(progress = { progress }, modifier = Modifier.fillMaxWidth().padding(top = 3.dp).height(3.dp), color = LoungeColors.Ember, trackColor = LoungeColors.SurfacePressed)
                }
            }
            Text("Play", color = LoungeColors.EmberBright, style = if (isTv) MaterialTheme.typography.labelLarge else MaterialTheme.typography.labelMedium)
        }
    }
}

private fun formatPosition(ms: Long): String {
    val total = (ms / 1000).coerceAtLeast(0)
    val h = total / 3600
    val m = (total % 3600) / 60
    val s = total % 60
    return if (h > 0) "%d:%02d:%02d".format(h, m, s) else "%d:%02d".format(m, s)
}

/* ------------------------------- Settings --------------------------------- */

@Composable
private fun SettingsRow(label: String, value: String) {
    Row(modifier = Modifier.fillMaxWidth().padding(vertical = 9.dp), horizontalArrangement = Arrangement.spacedBy(14.dp), verticalAlignment = Alignment.Top) {
        Text(label, color = LoungeColors.Muted, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.width(96.dp))
        Text(value, color = LoungeColors.Paper, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
    }
}

@Composable
fun SettingsScreen(vm: LoungeViewModel, isTv: Boolean) {
    val manifest = vm.manifest
    val requester = remember { FocusRequester() }
    LaunchedEffect(Unit) { if (isTv) runCatching { requester.requestFocus() } }
    var confirm by remember { mutableStateOf(false) }
    val compact = !isTv
    Box(
        modifier = Modifier.fillMaxSize().background(LoungeColors.Ink).padding(horizontal = if (isTv) 44.dp else 14.dp, vertical = if (isTv) 26.dp else 16.dp),
        contentAlignment = Alignment.Center,
    ) {
        Column(
            modifier = Modifier.fillMaxWidth().widthIn(max = 760.dp).clip(RoundedCornerShape(18.dp)).background(LoungeColors.Surface).border(1.dp, LoungeColors.Line, RoundedCornerShape(18.dp)).padding(if (isTv) 30.dp else 18.dp).verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(if (isTv) 8.dp else 4.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Text("Settings", color = LoungeColors.Paper, style = if (isTv) MaterialTheme.typography.headlineMedium else MaterialTheme.typography.headlineSmall, modifier = Modifier.weight(1f))
                LoungeIconButton(Icons.Filled.Close, "Close settings", { vm.closeSettings() }, modifier = Modifier.focusRequester(requester))
            }
            Spacer(Modifier.height(4.dp))
            SettingsRow("Server", vm.serverAddress().ifBlank { "Not set" })
            HorizontalDivider(color = LoungeColors.Line)
            SettingsRow("Profile", manifest?.profile?.name ?: "—")
            HorizontalDivider(color = LoungeColors.Line)
            SettingsRow("Device", vm.pairedDeviceName())
            HorizontalDivider(color = LoungeColors.Line)
            SettingsRow("Catalog", "Version ${manifest?.version ?: 0}")
            HorizontalDivider(color = LoungeColors.Line)
            SettingsRow("App", "Lounge TV ${com.loungetv.app.BuildConfig.VERSION_NAME}")
            if (vm.refreshError != null) NoticeBanner("The last refresh failed, so saved shelves are showing. ${vm.refreshError}")
            Spacer(Modifier.height(8.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
                LoungeButton(if (vm.refreshing) "Refreshing…" else "Refresh content", { vm.refresh(manual = true) }, primary = true, enabled = !vm.refreshing, leading = Icons.Filled.Refresh, compact = compact)
            }
            Spacer(Modifier.height(4.dp))
            if (!confirm) {
                LoungeButton("Unpair this device", { confirm = true }, compact = compact)
            } else {
                NoticeBanner("Unpairing signs this device out and clears its saved shelves. You'll need a new pairing code to use it again.")
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    LoungeButton("Cancel", { confirm = false }, compact = compact)
                    LoungeButton("Unpair device", { vm.unpair() }, primary = true, compact = compact)
                }
            }
            if (isTv) RemoteHint("Back returns to your shelves.", modifier = Modifier.padding(top = 6.dp))
        }
    }
}
