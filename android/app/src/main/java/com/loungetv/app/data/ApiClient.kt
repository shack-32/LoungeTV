package com.loungetv.app.data

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.net.URLEncoder
import java.util.concurrent.TimeUnit

class ApiException(val status: Int, message: String) : Exception(message)

data class PairStart(val code: String, val pollToken: String, val expiresAt: String)

sealed interface PairStatus {
    data class Pending(val expiresAt: String) : PairStatus
    data class Approved(val token: String, val deviceName: String, val profile: Profile, val version: Long) : PairStatus
    data class Closed(val message: String) : PairStatus
}

/**
 * Small blocking-free HTTP wrapper around the Lounge TV backend.
 * All requests run on Dispatchers.IO; callers never see OkHttp types.
 */
class ApiClient(baseUrl: String, private val token: String? = null, private val appVersion: String = "") {
    private val root = baseUrl.trimEnd('/')
    private val client = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(27, TimeUnit.SECONDS)
        .writeTimeout(10, TimeUnit.SECONDS)
        .callTimeout(31, TimeUnit.SECONDS)
        .retryOnConnectionFailure(true)
        .build()
    private val json = "application/json; charset=utf-8".toMediaType()

    private fun build(path: String, method: String, body: JSONObject?): Request {
        val b = Request.Builder().url(root + path).header("Accept", "application/json").header("User-Agent", "LoungeTV-Android/$appVersion")
        if (!token.isNullOrBlank()) b.header("Authorization", "Bearer $token")
        if (appVersion.isNotBlank()) b.header("X-App-Version", appVersion)
        if (method == "POST") {
            val payload = (body ?: JSONObject()).toString()
            b.post(payload.toRequestBody(json))
        } else {
            b.get()
        }
        return b.build()
    }

    private fun errorMessage(code: Int, text: String): String {
        if (text.isNotBlank()) {
            try {
                val msg = JSONObject(text).optString("error", "")
                if (msg.isNotBlank()) return msg
            } catch (_: Exception) {
            }
        }
        return when (code) {
            401 -> "This device is not signed in any more."
            403 -> "This device does not have access."
            404 -> "The server could not find that."
            else -> "Server error ($code)."
        }
    }

    private suspend fun execute(path: String, method: String = "GET", body: JSONObject? = null): String = withContext(Dispatchers.IO) {
        val req = build(path, method, body)
        try {
            client.newCall(req).execute().use { resp ->
                val text = resp.body?.string().orEmpty()
                if (!resp.isSuccessful) throw ApiException(resp.code, errorMessage(resp.code, text))
                text
            }
        } catch (e: ApiException) {
            throw e
        } catch (e: java.io.IOException) {
            val timedOut = e is java.net.SocketTimeoutException ||
                (e is java.io.InterruptedIOException && e.message.orEmpty().contains("timeout", ignoreCase = true))
            if (timedOut) throw ApiException(0, "The server took too long to respond. Check the connection and try again.")
            throw ApiException(0, "Can't reach the server. Check the connection and try again.")
        }
    }

    suspend fun getRaw(path: String): String = execute(path)

    suspend fun postRaw(path: String, body: JSONObject = JSONObject()): String = execute(path, "POST", body)

    suspend fun pairStart(name: String, kind: String): PairStart {
        val body = JSONObject().put("name", name).put("kind", kind).put("app_version", appVersion)
        val o = JSONObject(execute("/api/app/pair/start", "POST", body))
        val code = o.optString("code", "")
        val poll = o.optString("poll_token", "")
        if (code.isBlank() || poll.isBlank()) throw ApiException(0, "The server returned an incomplete pairing response.")
        return PairStart(code, poll, o.optString("expires_at", ""))
    }

    suspend fun pairStatus(pollToken: String): PairStatus {
        val encoded = URLEncoder.encode(pollToken, "UTF-8")
        val o = JSONObject(execute("/api/app/pair/status?token=$encoded"))
        return when (o.optString("status", "")) {
            "approved" -> {
                val device = o.optJSONObject("device")
                val profile = o.optJSONObject("profile")?.toProfile() ?: Profile(0, "Profile")
                PairStatus.Approved(
                    token = o.optString("token", ""),
                    deviceName = device?.optString("name", "")?.ifBlank { "Android device" } ?: "Android device",
                    profile = profile,
                    version = o.optLong("version", 0),
                )
            }
            "pending" -> PairStatus.Pending(o.optString("expires_at", ""))
            "expired" -> PairStatus.Closed("That pairing code expired. Make a new one.")
            "claimed" -> PairStatus.Closed("This pairing request is no longer valid. Start again.")
            else -> PairStatus.Closed("Pairing was declined, or this code is no longer valid.")
        }
    }
}

fun isTvDevice(hasLeanback: Boolean, hasTelevision: Boolean): Boolean = hasLeanback || hasTelevision
