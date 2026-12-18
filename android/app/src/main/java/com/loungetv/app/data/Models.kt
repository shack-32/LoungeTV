package com.loungetv.app.data

import org.json.JSONArray
import org.json.JSONObject

data class Profile(val id: Long, val name: String)
data class MediaCard(
    val id: Long,
    val kind: String,
    val title: String,
    val artwork: String,
    val backdrop: String,
    val description: String,
    val year: String,
    val rating: String,
)

data class CollectionSummary(
    val id: Long,
    val name: String,
    val kind: String,
    val position: Int,
    val count: Int,
    val preview: List<MediaCard>,
)

data class Manifest(
    val version: Long,
    val profile: Profile,
    val collections: List<CollectionSummary>,
    val defaultStartMediaId: Long = 0,
    val defaultStartCollectionId: Long = 0,
    val lastLiveMediaId: Long = 0,
    val lastLiveCollectionId: Long = 0,
    val deviceKind: String = "",
)

data class ContinueItem(
    val media: MediaCard,
    val episodeKey: String,
    val episodeLabel: String,
    val positionMs: Long,
    val durationMs: Long,
)

data class MeData(val favorites: List<MediaCard> = emptyList(), val continueWatching: List<ContinueItem> = emptyList())

data class Episode(
    val key: String,
    val season: Int,
    val episode: Int,
    val title: String,
    val poster: String,
    val description: String,
    val progressMs: Long,
    val durationMs: Long,
) {
    fun resumeMs(): Long = if (progressMs > 0 && (durationMs <= 0 || progressMs * 100 < durationMs * 92)) progressMs else 0L
    fun isFinished(): Boolean = durationMs > 0 && progressMs * 100 >= durationMs * 92
    val label: String get() = "S%02d E%02d".format(season, episode)
}

data class Season(val season: Int, val episodes: List<Episode>)
data class MediaDetail(val media: MediaCard, val seasons: List<Season>)
data class CollectionDetail(val collection: CollectionSummary, val items: List<MediaCard>)

sealed interface AppScreen {
    data object Home : AppScreen
    data class Collection(val summary: CollectionSummary) : AppScreen
    data class Detail(val media: MediaCard) : AppScreen
}

data class PlayInfo(
    val url: String,
    val headers: Map<String, String>,
    val attempt: Int,
    val hasMore: Boolean,
    val providerName: String,
    val title: String,
    val kind: String,
    val episodeKey: String,
)

private fun JSONObject.s(key: String): String {
    if (!has(key) || isNull(key)) return ""
    return optString(key, "").let { if (it == "null") "" else it }
}

private fun JSONObject.obj(key: String): JSONObject = optJSONObject(key) ?: JSONObject()

fun JSONObject.toProfile(): Profile = Profile(optLong("id", 0), s("name"))

fun JSONObject.toMediaCard(): MediaCard = MediaCard(
    id = optLong("id", 0),
    kind = s("kind"),
    title = s("title").ifBlank { "Untitled" },
    artwork = s("artwork"),
    backdrop = s("backdrop"),
    description = s("description"),
    year = s("year"),
    rating = s("rating"),
)

private fun JSONArray?.cards(): List<MediaCard> {
    if (this == null) return emptyList()
    val out = ArrayList<MediaCard>(length())
    for (i in 0 until length()) {
        val o = optJSONObject(i) ?: continue
        if (o.optLong("id", 0) > 0) out.add(o.toMediaCard())
    }
    return out
}

private fun JSONObject.toCollectionSummary(): CollectionSummary {
    val preview = optJSONArray("preview").cards()
    return CollectionSummary(
        id = optLong("id", 0),
        name = s("name").ifBlank { "Collection" },
        kind = s("kind"),
        position = optInt("position", 0),
        count = optInt("count", preview.size),
        preview = preview,
    )
}

fun parseManifest(raw: String): Manifest {
    val o = JSONObject(raw)
    val cols = ArrayList<CollectionSummary>()
    val arr = o.optJSONArray("collections") ?: JSONArray()
    for (i in 0 until arr.length()) {
        val c = arr.optJSONObject(i) ?: continue
        cols.add(c.toCollectionSummary())
    }
    return Manifest(
        version = o.optLong("version", 0),
        profile = o.obj("profile").toProfile(),
        collections = cols.sortedBy { it.position },
        defaultStartMediaId = o.optLong("default_start_media_id", 0),
        defaultStartCollectionId = o.optLong("default_start_collection_id", 0),
        lastLiveMediaId = o.optLong("last_live_media_id", 0),
        lastLiveCollectionId = o.optLong("last_live_collection_id", 0),
        deviceKind = o.optJSONObject("device")?.optString("kind", "") ?: "",
    )
}

fun parseMe(raw: String): MeData {
    val o = JSONObject(raw)
    val favs = o.optJSONArray("favorites").cards()
    val cont = ArrayList<ContinueItem>()
    val arr = o.optJSONArray("continue_watching") ?: JSONArray()
    for (i in 0 until arr.length()) {
        val c = arr.optJSONObject(i) ?: continue
        val media = c.optJSONObject("media")?.toMediaCard() ?: continue
        cont.add(
            ContinueItem(
                media = media,
                episodeKey = c.s("episode_key"),
                episodeLabel = c.s("episode_label"),
                positionMs = c.optLong("position_ms", 0),
                durationMs = c.optLong("duration_ms", 0),
            )
        )
    }
    return MeData(favs, cont)
}

fun parseCollectionDetail(raw: String): CollectionDetail {
    val o = JSONObject(raw)
    val collection = o.optJSONObject("collection")?.toCollectionSummary()
        ?: throw IllegalArgumentException("Collection response is missing its collection")
    return CollectionDetail(collection = collection, items = o.optJSONArray("items").cards())
}

fun parseMediaDetail(raw: String): MediaDetail {
    val o = JSONObject(raw)
    val media = o.optJSONObject("media")?.toMediaCard() ?: throw IllegalArgumentException("Media response is missing its media")
    val seasons = ArrayList<Season>()
    val arr = o.optJSONArray("seasons") ?: JSONArray()
    for (i in 0 until arr.length()) {
        val so = arr.optJSONObject(i) ?: continue
        val eps = ArrayList<Episode>()
        val ea = so.optJSONArray("episodes") ?: JSONArray()
        for (j in 0 until ea.length()) {
            val e = ea.optJSONObject(j) ?: continue
            eps.add(
                Episode(
                    key = e.s("key"),
                    season = e.optInt("season", 0),
                    episode = e.optInt("episode", 0),
                    title = e.s("title").ifBlank { "Episode ${e.optInt("episode", j + 1)}" },
                    poster = e.s("poster"),
                    description = e.s("description"),
                    progressMs = e.optLong("progress_ms", 0),
                    durationMs = e.optLong("duration_ms", 0),
                )
            )
        }
        seasons.add(Season(so.optInt("season", 0), eps))
    }
    return MediaDetail(media, seasons)
}

fun parsePlayInfo(raw: String): PlayInfo {
    val o = JSONObject(raw)
    val headers = LinkedHashMap<String, String>()
    val h = o.optJSONObject("headers")
    if (h != null) {
        val keys = h.keys()
        while (keys.hasNext()) {
            val k = keys.next()
            val v = h.optString(k, "")
            if (v.isNotEmpty()) headers[k] = v
        }
    }
    return PlayInfo(
        url = o.s("url"),
        headers = headers,
        attempt = o.optInt("attempt", 0),
        hasMore = o.optBoolean("has_more", false),
        providerName = o.s("provider_name"),
        title = o.s("title"),
        kind = o.s("kind"),
        episodeKey = o.s("episode_key"),
    )
}

fun episodeDisplayLabel(ep: Episode): String {
    val base = ep.label
    return if (ep.title.isNotBlank()) "$base · ${ep.title}" else base
}

fun allEpisodes(detail: MediaDetail): List<Episode> =
    detail.seasons.sortedBy { it.season }.flatMap { season -> season.episodes.sortedWith(compareBy({ it.episode }, { it.key })) }
