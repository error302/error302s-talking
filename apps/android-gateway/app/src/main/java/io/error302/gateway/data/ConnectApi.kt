package io.error302.gateway.data

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.util.concurrent.TimeUnit

data class ClaimedJob(
    val id: String,
    val to: String,
    val body: String,
    val claimToken: String,
    val segments: Int,
)

class ConnectApiException(message: String, val statusCode: Int = -1) : Exception(message)

/**
 * error302 Connect client. Outbound HTTPS only — the gateway phone needs no
 * public IP and no inbound port. The device secret travels as a Bearer token
 * over TLS and is never logged.
 */
class ConnectApi(
    private val baseUrlProvider: () -> String,
    private val deviceSecretProvider: () -> String?,
) {
    private val client: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .writeTimeout(15, TimeUnit.SECONDS)
        .build()

    private fun base(): String = baseUrlProvider().trimEnd('/')

    private suspend fun call(method: String, path: String, body: JsonObject?): JsonObject = withContext(Dispatchers.IO) {
        val secret = deviceSecretProvider() ?: throw ConnectApiException("Gateway is not paired yet.")
        val builder = Request.Builder()
            .url("${base()}$path")
            .header("Authorization", "Bearer $secret")
            .header("Accept", "application/json")
        if (body != null) {
            builder.method(method, body.toString().toRequestBody("application/json".toMediaType()))
        } else if (method != "GET") {
            builder.method(method, "".toRequestBody(null))
        }
        val request = builder.build()
        client.newCall(request).execute().use { response ->
            val text = response.body?.string().orEmpty()
            if (!response.isSuccessful) {
                val message = runCatching {
                    Json.parseToJsonElement(text).jsonObject["error"]?.jsonPrimitive?.content
                }.getOrNull()
                throw ConnectApiException(message ?: "Server returned ${response.code}.", response.code)
            }
            if (text.isBlank()) return@withContext JsonObject(emptyMap())
            Json.parseToJsonElement(text).jsonObject
        }
    }

    suspend fun heartbeat(
        batteryLevel: Int?,
        networkName: String,
        simLabel: String,
        queuedLocal: Int,
        submitted: Int,
        delivered: Int,
        failed: Int,
        paused: Boolean,
        appVersion: String,
        subscriptionId: Int?,
    ): JsonObject = call(
        "POST", "/v1/gateways/heartbeat",
        buildJsonObject {
            put("batteryLevel", if (batteryLevel != null) JsonPrimitive(batteryLevel) else JsonNull)
            put("networkName", networkName)
            put("simLabel", simLabel)
            put("queuedLocal", queuedLocal)
            put("submitted", submitted)
            put("delivered", delivered)
            put("failed", failed)
            put("paused", paused)
            put("appVersion", appVersion)
            put("subscriptionId", if (subscriptionId != null) JsonPrimitive(subscriptionId) else JsonNull)
        },
    )

    suspend fun configuration(): JsonObject = call("GET", "/v1/gateways/configuration", null)

    suspend fun claimJobs(max: Int = 5): List<ClaimedJob> {
        val obj = call("POST", "/v1/gateways/jobs/claim", buildJsonObject { put("max", max) })
        val jobs: JsonArray = obj["jobs"]?.jsonArray ?: return emptyList()
        return jobs.mapNotNull { el ->
            val o = el.jsonObject
            val id = o["id"]?.jsonPrimitive?.content ?: return@mapNotNull null
            ClaimedJob(
                id = id,
                to = o["to"]?.jsonPrimitive?.content ?: return@mapNotNull null,
                body = o["body"]?.jsonPrimitive?.content ?: "",
                claimToken = o["claimToken"]?.jsonPrimitive?.content ?: return@mapNotNull null,
                segments = o["segments"]?.jsonPrimitive?.content?.toIntOrNull() ?: 1,
            )
        }
    }

    suspend fun reportStatus(messageId: String, claimToken: String, outcome: String, detail: String): JsonObject =
        call(
            "POST", "/v1/gateways/jobs/$messageId/status",
            buildJsonObject {
                put("claimToken", claimToken)
                put("outcome", outcome)
                put("detail", detail.take(300))
            },
        )
}
