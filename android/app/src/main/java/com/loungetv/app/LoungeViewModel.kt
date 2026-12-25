package com.loungetv.app

import android.app.Application
import android.content.pm.PackageManager
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.loungetv.app.data.ApiClient
import com.loungetv.app.data.ApiException
import com.loungetv.app.data.AppScreen
import com.loungetv.app.data.CollectionSummary
import com.loungetv.app.data.ContinueItem
import com.loungetv.app.data.Episode
import com.loungetv.app.data.MediaCard
import com.loungetv.app.data.MediaDetail
import com.loungetv.app.data.MeData
import com.loungetv.app.data.PairStatus
import com.loungetv.app.data.PlayInfo
import com.loungetv.app.data.allEpisodes
import com.loungetv.app.data.episodeDisplayLabel
import com.loungetv.app.data.parseCollectionDetail
import com.loungetv.app.data.parseManifest
import com.loungetv.app.data.parseMe
import com.loungetv.app.data.parseMediaDetail
import com.loungetv.app.data.parsePlayInfo
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import java.net.URI

sealed interface AuthState {
    data object Boot : AuthState
    data class Setup(val serverUrl: String, val notice: String? = null, val error: String? = null) : AuthState
    data class Pairing(
        val serverUrl: String,
        val code: String = "",
        val pollToken: String = "",
        val expiresAt: String = "",
        val busy: Boolean = false,
        val error: String? = null,
        val requestId: Long = 0,
    ) : AuthState
    data object LoadingCatalog : AuthState
    data class LoadError(val message: String) : AuthState
    data object Ready : AuthState
}

data class PlaySession(val generation: Long, val info: PlayInfo)

data class PlayerUi(
    val playbackId: Long = 0,
    val media: MediaCard,
    val episodeKey: String = "",
    val episodeLabel: String = "",
    val startPositionMs: Long = 0,
    val liveQueue: List<MediaCard> = emptyList(),
    val liveIndex: Int = -1,
    val previousLiveIndex: Int? = null,
    val liveCollectionId: Long = 0,
    val episodeQueue: List<Episode> = emptyList(),
    val episodeIndex: Int = -1,
    val session: PlaySession? = null,
    val loading: Boolean = true,
    val error: String? = null,
    val ended: Boolean = false,
    val generation: Long = 0,
)

private fun friendly(e: Exception): String = when (e) {
    is ApiException -> e.message?.takeIf { it.isNotBlank() } ?: "The server sent an error."
    else -> e.message?.takeIf { it.isNotBlank() } ?: "Something went wrong."
}

class LoungeViewModel(app: Application) : AndroidViewModel(app) {
    private val prefs = app.getSharedPreferences("lounge_prefs", Application.MODE_PRIVATE)
    private val versionName: String = BuildConfig.VERSION_NAME
    private val isTv: Boolean = app.packageManager.hasSystemFeature(PackageManager.FEATURE_LEANBACK) ||
        app.packageManager.hasSystemFeature(PackageManager.FEATURE_TELEVISION)

    var auth by mutableStateOf<AuthState>(AuthState.Boot); private set
    var manifest by mutableStateOf<com.loungetv.app.data.Manifest?>(null); private set
    var me by mutableStateOf(MeData()); private set
    var refreshError by mutableStateOf<String?>(null); private set
    var refreshing by mutableStateOf(false); private set
    var screen by mutableStateOf<AppScreen>(AppScreen.Home); private set
    var collectionDetail by mutableStateOf<com.loungetv.app.data.CollectionDetail?>(null); private set
    var loadingCollection by mutableStateOf(false); private set
    var collectionError by mutableStateOf<String?>(null); private set
    var detailMedia by mutableStateOf<MediaDetail?>(null); private set
    var loadingDetail by mutableStateOf(false); private set
    var detailError by mutableStateOf<String?>(null); private set
    var settingsOpen by mutableStateOf(false); private set
    var player by mutableStateOf<PlayerUi?>(null); private set
    var message by mutableStateOf<String?>(null); private set

    private var pairRequestSeq = 0L
    private var playbackSeq = 0L
    private var playGeneration = 0L
    private var retriedSameAttempt = false
    private var lastPositionMs = 0L
    private var lastDurationMs = 0L
    private var lastRefreshAt = 0L
    private var autoStartAttempted = false
    private var liveEndStreak = 0
    private var periodicJob: Job? = null
    private var detailRequestId = 0L

    init {
        bootstrap()
        periodicJob = viewModelScope.launch {
            while (isActive) {
                delay(60 * 60 * 1000L)
                if (auth is AuthState.Ready) refresh()
            }
        }
    }

    // ------------------------------------------------------------------ prefs/cache

    private fun serverUrl(): String = (prefs.getString("server_url", "") ?: "").ifBlank { BuildConfig.DEFAULT_SERVER_URL }
    private fun deviceToken(): String = prefs.getString("device_token", "") ?: ""
    private fun api(): ApiClient = ApiClient(serverUrl(), deviceToken(), versionName)
    private fun cacheDir(): File = File(getApplication<Application>().filesDir, "cache").apply { mkdirs() }
    private fun cacheWrite(name: String, raw: String) {
        try { File(cacheDir(), name).writeText(raw) } catch (_: Exception) { }
    }
    private fun cacheRead(name: String): String? = try {
        val f = File(cacheDir(), name)
        if (f.isFile) f.readText() else null
    } catch (_: Exception) { null }
    private fun clearContentCache() {
        try { cacheDir().listFiles()?.filter { it.name.startsWith("collection_") || it.name.startsWith("media_") }?.forEach { it.delete() } } catch (_: Exception) { }
    }
    private fun clearAllCache() {
        try { cacheDir().listFiles()?.forEach { it.delete() } } catch (_: Exception) { }
    }
    private fun deviceName(): String = "${android.os.Build.MANUFACTURER} ${android.os.Build.MODEL}".trim().ifBlank { "Android device" }.let {
        if (it.length > 60) it.substring(0, 60) else it
    }

    fun pairedDeviceName(): String = (prefs.getString("device_name", "") ?: "").ifBlank { deviceName() }
    fun serverAddress(): String = serverUrl()

    private fun bootstrap() {
        if (deviceToken().isNotBlank() && serverUrl().isNotBlank()) {
            if (loadCachedCatalog()) {
                auth = AuthState.Ready
                refresh()
            } else {
                auth = AuthState.LoadingCatalog
                refresh()
            }
        } else {
            auth = AuthState.Setup(serverUrl = serverUrl(), notice = null)
        }
    }

    private fun loadCachedCatalog(): Boolean {
        val m = cacheRead("manifest.json") ?: return false
        val cachedMe = cacheRead("me.json")
        return try {
            manifest = parseManifest(m)
            if (cachedMe != null) me = parseMe(cachedMe)
            true
        } catch (_: Exception) { false }
    }

    // ------------------------------------------------------------------ pairing

    fun startPairing(input: String) {
        val raw = input.trim()
        if (raw.isBlank()) {
            auth = AuthState.Setup(serverUrl = raw, error = "Enter the backend address, for example http://192.168.1.20:8080")
            return
        }
        var url = raw
        if (!url.startsWith("http://") && !url.startsWith("https://")) url = "http://$url"
        url = url.trimEnd('/')
        val uri = try { URI(url) } catch (_: Exception) { null }
        if (uri == null || uri.host.isNullOrBlank()) {
            auth = AuthState.Setup(serverUrl = raw, error = "That doesn't look like a valid server address.")
            return
        }
        prefs.edit().putString("server_url", url).apply()
        val rid = ++pairRequestSeq
        auth = AuthState.Pairing(serverUrl = url, busy = true, requestId = rid)
        viewModelScope.launch {
            try {
                val client = ApiClient(url, null, versionName)
                val start = client.pairStart(deviceName(), if (isTv) "tv" else "phone")
                if (rid != pairRequestSeq) return@launch
                auth = AuthState.Pairing(url, start.code, start.pollToken, start.expiresAt, requestId = rid)
                pollPairing(rid, url, start.pollToken)
            } catch (e: Exception) {
                if (rid != pairRequestSeq) return@launch
                auth = AuthState.Setup(serverUrl = url, error = friendly(e))
            }
        }
    }

    private fun pollPairing(rid: Long, url: String, pollToken: String) {
        viewModelScope.launch {
            val client = ApiClient(url, null, versionName)
            while (isActive) {
                if (rid != pairRequestSeq) return@launch
                try {
                    val st = client.pairStatus(pollToken)
                    if (rid != pairRequestSeq) return@launch
                    when (st) {
                        is PairStatus.Approved -> {
                            if (st.token.isBlank()) throw IllegalStateException("The server returned an empty device token.")
                            prefs.edit()
                                .putString("server_url", url)
                                .putString("device_token", st.token)
                                .putString("device_name", st.deviceName)
                                .putString("profile_name", st.profile.name)
                                .putLong("profile_id", st.profile.id)
                                .apply()
                            pairRequestSeq++
                            loadAfterPairing()
                            return@launch
                        }
                        is PairStatus.Pending -> {
                            val cur = auth as? AuthState.Pairing
                            if (cur != null && cur.requestId == rid) auth = cur.copy(expiresAt = st.expiresAt, error = null, busy = false)
                        }
                        is PairStatus.Closed -> {
                            val cur = auth as? AuthState.Pairing
                            if (cur != null && cur.requestId == rid) auth = cur.copy(busy = false, error = st.message)
                            return@launch
                        }
                    }
                } catch (e: Exception) {
                    val cur = auth as? AuthState.Pairing
                    if (cur != null && cur.requestId == rid) auth = cur.copy(busy = false, error = friendly(e))
                }
                delay(2000)
            }
        }
    }

    fun newPairingCode() {
        val cur = auth as? AuthState.Pairing ?: return
        if (cur.serverUrl.isBlank()) { cancelPairing(); return }
        startPairing(cur.serverUrl)
    }

    fun cancelPairing() {
        pairRequestSeq++
        auth = AuthState.Setup(serverUrl = serverUrl(), notice = null)
    }

    private fun loadAfterPairing() {
        pairRequestSeq++
        autoStartAttempted = false
        clearAllCache()
        manifest = null
        me = MeData()
        refreshError = null
        refreshing = false
        screen = AppScreen.Home
        settingsOpen = false
        player = null
        collectionDetail = null
        detailMedia = null
        auth = AuthState.LoadingCatalog
        refresh()
    }

    private fun signOut(notice: String? = null) {
        pairRequestSeq++
        playbackSeq++
        autoStartAttempted = false
        prefs.edit().remove("device_token").remove("device_name").remove("profile_name").remove("profile_id").apply()
        clearAllCache()
        player = null
        manifest = null
        me = MeData()
        refreshError = null
        refreshing = false
        screen = AppScreen.Home
        settingsOpen = false
        collectionDetail = null
        detailMedia = null
        detailError = null
        auth = AuthState.Setup(serverUrl = serverUrl(), notice = notice)
    }

    fun unpair() { signOut(null) }

    // ------------------------------------------------------------------ catalog

    fun refresh(manual: Boolean = false) {
        if (refreshing) return
        if (auth !is AuthState.Ready && auth !is AuthState.LoadingCatalog && auth !is AuthState.LoadError) return
        if (deviceToken().isBlank() || serverUrl().isBlank()) return
        refreshing = true
        viewModelScope.launch {
            try {
                val client = api()
                val mRaw = client.getRaw("/api/app/manifest")
                val meRaw = client.getRaw("/api/app/me")
                val nextManifest = parseManifest(mRaw)
                val nextMe = parseMe(meRaw)
                val oldVersion = manifest?.version
                manifest = nextManifest
                me = nextMe
                cacheWrite("manifest.json", mRaw)
                cacheWrite("me.json", meRaw)
                if (oldVersion != null && oldVersion != nextManifest.version) clearContentCache()
                prefs.edit().putString("profile_name", nextManifest.profile.name).putLong("profile_id", nextManifest.profile.id).apply()
                refreshError = null
                lastRefreshAt = System.currentTimeMillis()
                if (auth is AuthState.LoadingCatalog || auth is AuthState.LoadError) auth = AuthState.Ready
                else if (manual) message = "Up to date."
                maybeAutoStartDefaultChannel()
            } catch (e: Exception) {
                if (e is ApiException && e.status == 401) {
                    signOut("This device was signed out. Pair it again.")
                    return@launch
                }
                val msg = friendly(e)
                if (manifest == null) auth = AuthState.LoadError(msg)
                else {
                    refreshError = msg
                    if (manual) message = "Refresh failed: $msg"
                }
                lastRefreshAt = System.currentTimeMillis()
            } finally {
                refreshing = false
            }
        }
    }

    fun onAppForeground() {
        if (auth is AuthState.Ready && !refreshing && lastRefreshAt > 0 && System.currentTimeMillis() - lastRefreshAt > 10 * 60 * 1000L) refresh()
    }

    /**
     * Granny profile only: once per app launch, open live TV directly.
     * Precedence: the last live channel this profile streamed, then the
     * admin-chosen start channel, then channel 1 of the first live shelf.
     * The chosen channel's shelf becomes the zap queue (Up/Down moves through
     * it). The Me profile is untouched. Runs after the first successful
     * catalog refresh; hourly/manual refreshes never re-trigger it.
     */
    private fun maybeAutoStartDefaultChannel() {
        if (autoStartAttempted) return
        val m = manifest ?: return
        if (!m.profile.name.equals("Granny", ignoreCase = true) && m.deviceKind != "tv") return
        if (player != null) return
        autoStartAttempted = true
        viewModelScope.launch {
            if (tryStartLive(m.lastLiveMediaId, m.lastLiveCollectionId)) return@launch
            if (tryStartLive(m.defaultStartMediaId, m.defaultStartCollectionId)) return@launch
            val firstLive = m.collections.firstOrNull { it.kind == "live" }
            if (firstLive != null && player == null) {
                val (queue, _) = resolveLiveQueue(firstLive.id, 0)
                if (queue.isNotEmpty() && player == null) playLive(queue, 0, collectionId = firstLive.id)
            }
        }
    }

    private suspend fun tryStartLive(targetId: Long, collId: Long): Boolean {
        if (targetId <= 0) return false
        val (queue, idx) = resolveLiveQueue(collId, targetId)
        if (idx < 0 || player != null) return false
        playLive(queue, idx, collectionId = collId)
        return true
    }

    private suspend fun resolveLiveQueue(collId: Long, targetId: Long): Pair<List<MediaCard>, Int> {
        var queue: List<MediaCard> = emptyList()
        if (collId > 0) {
            try {
                val raw = api().getRaw("/api/app/collections/$collId")
                cacheWrite("collection_$collId.json", raw)
                queue = parseCollectionDetail(raw).items
            } catch (e: Exception) {
                if (e is ApiException && e.status == 401) {
                    signOut("This device was signed out. Pair it again.")
                    return emptyList<MediaCard>() to -1
                }
                val cached = cacheRead("collection_$collId.json")
                if (cached != null) {
                    try { queue = parseCollectionDetail(cached).items } catch (_: Exception) { }
                }
            }
        }
        if (queue.isEmpty()) {
            val current = manifest
            val summary = current?.collections?.firstOrNull { it.id == collId }
                ?: current?.collections?.firstOrNull { s -> s.preview.any { it.id == targetId } }
            queue = summary?.preview ?: emptyList()
        }
        return queue to queue.indexOfFirst { it.id == targetId }
    }

    fun retryInitialLoad() {
        auth = AuthState.LoadingCatalog
        refresh()
    }

    fun openCollection(summary: CollectionSummary) {
        settingsOpen = false
        screen = AppScreen.Collection(summary)
        loadCollection(summary.id)
    }

    fun retryCollection() {
        val s = screen as? AppScreen.Collection ?: return
        loadCollection(s.summary.id)
    }

    private fun loadCollection(id: Long) {
        collectionDetail = null
        collectionError = null
        loadingCollection = true
        viewModelScope.launch {
            try {
                val raw = api().getRaw("/api/app/collections/$id")
                cacheWrite("collection_$id.json", raw)
                val cur = screen as? AppScreen.Collection
                if (cur == null || cur.summary.id != id) {
                    loadingCollection = false
                    return@launch
                }
                collectionDetail = parseCollectionDetail(raw)
                collectionError = null
                loadingCollection = false
            } catch (e: Exception) {
                if (e is ApiException && e.status == 401) { signOut("This device was signed out. Pair it again."); return@launch }
                val cur = screen as? AppScreen.Collection
                if (cur == null || cur.summary.id != id) return@launch
                val cached = cacheRead("collection_$id.json")
                if (cached != null) {
                    try {
                        collectionDetail = parseCollectionDetail(cached)
                        collectionError = "Showing the saved copy — ${friendly(e)}"
                    } catch (_: Exception) { collectionError = friendly(e) }
                } else collectionError = friendly(e)
                loadingCollection = false
            }
        }
    }

    fun openDetail(media: MediaCard) {
        settingsOpen = false
        screen = AppScreen.Detail(media)
        detailMedia = null
        detailError = null
        loadingDetail = false
        if (media.kind == "series") loadDetail(media)
    }

    fun retryDetail() {
        val s = screen as? AppScreen.Detail ?: return
        if (s.media.kind == "series") loadDetail(s.media)
    }

    private fun loadDetail(media: MediaCard) {
        val rid = ++detailRequestId
        loadingDetail = true
        detailError = null
        viewModelScope.launch {
            try {
                val raw = api().getRaw("/api/app/media/${media.id}")
                cacheWrite("media_${media.id}.json", raw)
                if (rid != detailRequestId) return@launch
                detailMedia = parseMediaDetail(raw)
                detailError = null
                loadingDetail = false
            } catch (e: Exception) {
                if (e is ApiException && e.status == 401) { signOut("This device was signed out. Pair it again."); return@launch }
                if (rid != detailRequestId) return@launch
                val cached = cacheRead("media_${media.id}.json")
                if (cached != null) {
                    try {
                        detailMedia = parseMediaDetail(cached)
                        detailError = "Showing the saved copy — ${friendly(e)}"
                    } catch (_: Exception) { detailError = friendly(e) }
                } else detailError = friendly(e)
                loadingDetail = false
            }
        }
    }

    private suspend fun getMediaDetail(media: MediaCard): MediaDetail {
        return try {
            val raw = api().getRaw("/api/app/media/${media.id}")
            cacheWrite("media_${media.id}.json", raw)
            parseMediaDetail(raw)
        } catch (e: Exception) {
            if (e is ApiException && e.status == 401) throw e
            val cached = cacheRead("media_${media.id}.json") ?: throw e
            parseMediaDetail(cached)
        }
    }

    fun goHome() {
        screen = AppScreen.Home
        collectionDetail = null
        detailMedia = null
        collectionError = null
        detailError = null
        loadingCollection = false
        loadingDetail = false
        detailRequestId++
    }

    fun openSettings() { settingsOpen = true }
    fun closeSettings() { settingsOpen = false }
    fun dismissMessage() { message = null }

    // ------------------------------------------------------------------ favorites

    fun isFavorite(mediaId: Long): Boolean = me.favorites.any { it.id == mediaId }

    fun toggleFavorite(media: MediaCard) {
        val want = !isFavorite(media.id)
        // Optimistic local update keeps the remote feeling instant.
        me = if (want) {
            me.copy(favorites = listOf(media) + me.favorites.filter { it.id != media.id })
        } else {
            me.copy(favorites = me.favorites.filter { it.id != media.id })
        }
        viewModelScope.launch {
            try {
                api().postRaw("/api/app/media/${media.id}/favorite", JSONObject().put("favorite", want))
            } catch (e: Exception) {
                if (e is ApiException && e.status == 401) { signOut("This device was signed out. Pair it again."); return@launch }
                // Roll the optimistic change back.
                me = if (want) me.copy(favorites = me.favorites.filter { it.id != media.id })
                else me.copy(favorites = listOf(media) + me.favorites.filter { it.id != media.id })
                message = "Couldn't update favorites."
            }
        }
    }

    // ------------------------------------------------------------------ continue watching

    fun continueWatching(item: ContinueItem) {
        if (item.media.kind == "live") return
        if (item.media.kind == "movie") {
            startPlayback(item.media, startPositionMs = item.positionMs)
            return
        }
        viewModelScope.launch {
            try {
                val detail = getMediaDetail(item.media)
                val eps = allEpisodes(detail)
                if (eps.isEmpty()) { message = "No episodes are available for this series."; return@launch }
                var idx = eps.indexOfFirst { it.key == item.episodeKey }
                if (idx < 0) idx = eps.indexOfFirst { !it.isFinished() }.let { if (it >= 0) it else 0 }
                val ep = eps[idx]
                val start = if (ep.key == item.episodeKey) item.positionMs else ep.resumeMs()
                startPlayback(item.media, ep.key, episodeDisplayLabel(ep), start, episodeQueue = eps, episodeIndex = idx)
            } catch (e: Exception) {
                if (e is ApiException && e.status == 401) signOut("This device was signed out. Pair it again.")
                else message = "Couldn't open that episode. ${friendly(e)}"
            }
        }
    }

    // ------------------------------------------------------------------ playback

    fun gamePadFriendly(): Boolean = isTv

    fun playMovie(media: MediaCard) {
        val recent = me.continueWatching.firstOrNull { it.media.id == media.id && it.media.kind == "movie" && it.positionMs > 0 }
        if (recent != null) startPlayback(media, startPositionMs = recent.positionMs) else startPlayback(media)
    }

    /** Direct Home/Favorites click: start playing immediately instead of opening the shelf. */
    fun playCardDirect(media: MediaCard) {
        when (media.kind) {
            "movie" -> playMovie(media)
            "series" -> playSeriesNext(media)
            "live" -> {
                val queue = me.favorites.filter { it.kind == "live" }
                val idx = queue.indexOfFirst { it.id == media.id }
                if (idx >= 0) playLive(queue, idx) else playLive(listOf(media), 0)
            }
        }
    }

    /**
     * Clicking a title inside a Home shelf preview starts it directly. For a
     * live channel the full shelf is fetched (if the preview is truncated) so
     * Up/Down can still change channel through the whole shelf.
     */
    fun playCollectionCard(collection: CollectionSummary, card: MediaCard) {
        when (card.kind) {
            "movie" -> playMovie(card)
            "series" -> playSeriesNext(card)
            "live" -> viewModelScope.launch {
                var queue = collection.preview
                if (collection.count > collection.preview.size) {
                    try {
                        queue = parseCollectionDetail(api().getRaw("/api/app/collections/${collection.id}")).items
                    } catch (e: Exception) {
                        if (e is ApiException && e.status == 401) { signOut("This device was signed out. Pair it again."); return@launch }
                    }
                }
                var idx = queue.indexOfFirst { it.id == card.id }
                if (idx < 0) {
                    queue = collection.preview
                    idx = queue.indexOfFirst { it.id == card.id }
                }
                if (idx >= 0) playLive(queue, idx)
            }
        }
    }

    private fun playSeriesNext(media: MediaCard) {
        viewModelScope.launch {
            try {
                val detail = getMediaDetail(media)
                val eps = allEpisodes(detail)
                if (eps.isEmpty()) { message = "No episodes are available for this series."; return@launch }
                var idx = eps.indexOfFirst { !it.isFinished() }
                if (idx < 0) idx = 0
                playEpisode(media, eps, idx)
            } catch (e: Exception) {
                if (e is ApiException && e.status == 401) signOut("This device was signed out. Pair it again.")
                else message = "Couldn't open that series. ${friendly(e)}"
            }
        }
    }

    fun playLive(queue: List<MediaCard>, index: Int, previousIndex: Int? = null, collectionId: Long = 0) {
        val media = queue.getOrNull(index) ?: return
        startPlayback(media, liveQueue = queue, liveIndex = index, previousLiveIndex = previousIndex, liveCollectionId = collectionId)
    }

    fun playEpisode(media: MediaCard, episodes: List<Episode>, index: Int) {
        val ep = episodes.getOrNull(index) ?: return
        startPlayback(media, ep.key, episodeDisplayLabel(ep), ep.resumeMs(), episodeQueue = episodes, episodeIndex = index)
    }

    private fun startPlayback(
        media: MediaCard,
        episodeKey: String = "",
        episodeLabel: String = "",
        startPositionMs: Long = 0,
        liveQueue: List<MediaCard> = emptyList(),
        liveIndex: Int = -1,
        previousLiveIndex: Int? = null,
        liveCollectionId: Long = 0,
        episodeQueue: List<Episode> = emptyList(),
        episodeIndex: Int = -1,
    ) {
        val seq = ++playbackSeq
        retriedSameAttempt = false
        lastPositionMs = startPositionMs.coerceAtLeast(0)
        lastDurationMs = 0
        player = PlayerUi(
            playbackId = seq,
            media = media,
            episodeKey = episodeKey,
            episodeLabel = episodeLabel,
            startPositionMs = startPositionMs.coerceAtLeast(0),
            liveQueue = liveQueue,
            liveIndex = liveIndex,
            previousLiveIndex = previousLiveIndex,
            liveCollectionId = liveCollectionId,
            episodeQueue = episodeQueue,
            episodeIndex = episodeIndex,
        )
        resolvePlayer(seq, 0)
    }

    private fun resolvePlayer(seq: Long, attempt: Int) {
        val p = player ?: return
        val mediaId = p.media.id
        val episodeKey = p.episodeKey
        viewModelScope.launch {
            try {
                val body = JSONObject().put("media_id", mediaId).put("episode_key", episodeKey).put("attempt", attempt)
                val raw = api().postRaw("/api/app/play", body)
                if (seq != playbackSeq) return@launch
                val cur = player ?: return@launch
                if (cur.media.id != mediaId || cur.episodeKey != episodeKey) return@launch
                val info = parsePlayInfo(raw)
                playGeneration += 1
                // Do NOT clear retriedSameAttempt here. Resolving a retry of the
                // same attempt must still remember that this attempt was already
                // retried, otherwise a bad source loops forever instead of
                // advancing to the next backup or showing the error panel.
                player = cur.copy(session = PlaySession(playGeneration, info), loading = false, error = null, ended = false, generation = playGeneration)
                runCatching {
                    api().postRaw("/api/app/heartbeat", JSONObject().put("playing", true).put("media_id", mediaId).put("episode_key", episodeKey))
                }
            } catch (e: Exception) {
                if (e is ApiException && e.status == 401) { signOut("This device was signed out. Pair it again."); return@launch }
                if (seq != playbackSeq) return@launch
                val cur = player ?: return@launch
                if (cur.media.id != mediaId || cur.episodeKey != episodeKey) return@launch
                player = cur.copy(loading = false, session = null, error = friendly(e))
            }
        }
    }

    fun retryCurrentPlayback() {
        val p = player ?: return
        val seq = ++playbackSeq
        retriedSameAttempt = false
        player = p.copy(loading = true, session = null, error = null, ended = false)
        resolvePlayer(seq, 0)
    }

    fun replayCurrent() {
        val p = player ?: return
        startPlayback(
            p.media, p.episodeKey, p.episodeLabel, startPositionMs = 0,
            liveQueue = p.liveQueue, liveIndex = p.liveIndex, previousLiveIndex = p.previousLiveIndex,
            liveCollectionId = p.liveCollectionId,
            episodeQueue = p.episodeQueue, episodeIndex = p.episodeIndex,
        )
    }

    fun onPlaybackError(message: String) {
        val p = player ?: return
        if (p.loading) return
        val seq = playbackSeq
        val currentAttempt = p.session?.info?.attempt ?: 0
        val mediaId = p.media.id
        viewModelScope.launch { runCatching { api().postRaw("/api/app/events", JSONObject().put("media_id", mediaId).put("kind", "error").put("message", "Playback error: ${message.take(180)}")) } }
        when {
            !retriedSameAttempt -> {
                retriedSameAttempt = true
                player = p.copy(loading = true, error = null)
                resolvePlayer(seq, currentAttempt)
            }
            p.session?.info?.hasMore == true -> {
                retriedSameAttempt = false
                player = p.copy(loading = true, error = null)
                resolvePlayer(seq, currentAttempt + 1)
            }
            else -> {
                player = p.copy(
                    loading = false,
                    session = null,
                    error = "Couldn't play this stream. ${playbackReason(message)} Try again or choose something else.",
                )
            }
        }
    }

    private fun playbackReason(message: String): String {
        val m = message.trim()
        return when {
            m.contains("in time", true) || m.contains("stalled", true) || m.contains("stopped responding", true) || m.contains("TIMEOUT", true) || m.contains("timed out", true) ->
                "The stream fell silent or took too long to start."
            m.contains("404") || m.contains("FILE_NOT_FOUND", true) ->
                "The provider's stream link is missing."
            m.contains("BAD_HTTP_STATUS", true) || m.contains("HTTP", true) ->
                "The provider rejected the stream link."
            m.contains("DECODER", true) ->
                "This device can't decode this stream format."
            m.contains("NETWORK", true) || m.contains("IO", true) || m.contains("connect", true) ->
                "Couldn't connect to the stream."
            else -> "The stream stopped or couldn't be decoded."
        }
    }

    fun onPlaybackEnded() {
        val p = player ?: return
        if (p.media.kind == "live") {
            // Live streams drop/end transiently (CDN playlist churn, server
            // restarts). Auto-retry a couple of times instead of dead-ending
            // on the "Stream ended" card; zap or Back still works anytime.
            if (liveEndStreak < 2) {
                liveEndStreak++
                replayCurrent()
                return
            }
            player = p.copy(ended = true)
            return
        }
        if (p.media.kind == "series" && p.episodeIndex >= 0 && p.episodeIndex + 1 < p.episodeQueue.size) {
            val next = p.episodeQueue[p.episodeIndex + 1]
            startPlayback(
                p.media, next.key, episodeDisplayLabel(next), next.resumeMs(),
                episodeQueue = p.episodeQueue, episodeIndex = p.episodeIndex + 1,
            )
        } else {
            player = p.copy(ended = true)
        }
    }

    fun zapLive(delta: Int) {
        val p = player ?: return
        if (p.media.kind != "live" || p.liveIndex < 0 || p.liveQueue.isEmpty()) return
        // Cycle through the shelf: past the last channel wraps to the first,
        // before the first wraps to the last.
        val next = (p.liveIndex + delta).mod(p.liveQueue.size)
        if (next == p.liveIndex) return
        liveEndStreak = 0
        startPlayback(p.liveQueue[next], liveQueue = p.liveQueue, liveIndex = next, previousLiveIndex = p.liveIndex, liveCollectionId = p.liveCollectionId)
    }

    fun playLastChannel() {
        val p = player ?: return
        val prev = p.previousLiveIndex ?: return
        if (p.media.kind != "live" || prev !in p.liveQueue.indices || prev == p.liveIndex) return
        liveEndStreak = 0
        startPlayback(p.liveQueue[prev], liveQueue = p.liveQueue, liveIndex = prev, previousLiveIndex = p.liveIndex, liveCollectionId = p.liveCollectionId)
    }

    fun updatePlaybackPosition(positionMs: Long, durationMs: Long) {
        if (player == null) return
        if (positionMs >= 0) lastPositionMs = positionMs
        if (durationMs > 0) lastDurationMs = durationMs
        // Playback genuinely progressing again: reset the live-end retry budget.
        if (positionMs > 10_000) liveEndStreak = 0
    }

    fun reportProgress(positionMs: Long, durationMs: Long) {
        val p = player ?: return
        updatePlaybackPosition(positionMs, durationMs)
        if (p.media.kind == "live") return
        updateLocalContinue(p, positionMs, durationMs)
        viewModelScope.launch {
            runCatching {
                api().postRaw("/api/app/progress", JSONObject().put("media_id", p.media.id).put("episode_key", p.episodeKey).put("position_ms", positionMs.coerceAtLeast(0)).put("duration_ms", durationMs.coerceAtLeast(0)))
            }
        }
    }

    private fun updateLocalContinue(p: PlayerUi, positionMs: Long, durationMs: Long) {
        if (p.media.kind == "live" || positionMs <= 0) return
        val completed = durationMs > 0 && positionMs * 100 >= durationMs * 92
        val others = me.continueWatching.filter { it.media.id != p.media.id }
        if (completed) {
            me = me.copy(continueWatching = others)
            return
        }
        val label = if (p.media.kind == "series") p.episodeLabel.substringBefore(" · ").ifBlank { episodeLabelForKey(p.episodeKey) } else ""
        val entry = ContinueItem(p.media, p.episodeKey, label, positionMs, durationMs)
        me = me.copy(continueWatching = listOf(entry) + others)
    }

    private fun episodeLabelForKey(key: String): String {
        val parts = key.split(":")
        if (parts.size != 2) return ""
        val s = parts[0].toIntOrNull() ?: return ""
        val e = parts[1].toIntOrNull() ?: return ""
        return "S%02d E%02d".format(s, e)
    }

    fun sendHeartbeat() {
        val p = player ?: return
        if (p.loading || p.error != null) return
        val mediaId = p.media.id
        val episodeKey = p.episodeKey
        viewModelScope.launch {
            runCatching { api().postRaw("/api/app/heartbeat", JSONObject().put("playing", true).put("media_id", mediaId).put("episode_key", episodeKey)) }
        }
    }

    fun closePlayer(navigateToLiveList: Boolean = true) {
        val p = player ?: return
        val pos = lastPositionMs
        val dur = lastDurationMs
        playbackSeq++
        player = null
        retriedSameAttempt = false
        // Back/Close from live TV returns to that channel's shelf list (the
        // channel list), not Home. Movies/series keep returning to the
        // previous screen (detail/home) as before.
        if (navigateToLiveList && p.media.kind == "live") {
            val summary = manifest?.collections?.firstOrNull { it.id == p.liveCollectionId && p.liveCollectionId > 0L }
                ?: manifest?.collections?.firstOrNull { c -> c.kind == "live" && c.preview.any { it.id == p.media.id } }
            if (summary != null) openCollection(summary)
        }
        val token = deviceToken()
        if (token.isBlank()) return
        viewModelScope.launch {
            runCatching {
                if (p.media.kind != "live" && pos > 0) {
                    api().postRaw("/api/app/progress", JSONObject().put("media_id", p.media.id).put("episode_key", p.episodeKey).put("position_ms", pos).put("duration_ms", dur.coerceAtLeast(0)))
                }
                api().postRaw("/api/app/heartbeat", JSONObject().put("playing", false).put("media_id", p.media.id))
            }
        }
    }

    override fun onCleared() {
        periodicJob?.cancel()
        super.onCleared()
    }

    /**
     * Player HUD section switch: leave the player and open the first shelf of
     * the requested kind (live/movie) as a list to pick from. Movies/series
     * are chosen from that poster list — there is no channel zapping for VOD.
     */
    fun openCollectionOfKind(kind: String) {
        val target = manifest?.collections?.firstOrNull { it.kind == kind && it.count > 0 }
        if (target == null) {
            message = when (kind) {
                "movie" -> "No movies shelf yet. Add one in the admin panel."
                "live" -> "No live TV shelf yet. Add one in the admin panel."
                else -> "That shelf isn't available yet."
            }
            return
        }
        closePlayer(navigateToLiveList = false)
        openCollection(target)
    }
}
