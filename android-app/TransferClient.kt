package com.localdrop.app

import android.content.ContentResolver
import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.provider.OpenableColumns
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.*
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okio.BufferedSink
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.net.URLEncoder
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

data class TransferProgress(
    val id: String,
    val filename: String,
    val totalBytes: Long,
    val bytesTransferred: Long,
    val percentage: Int,
    val speedBps: Long,
    val status: String,
    val error: String? = null
)

class TransferClient(private val context: Context) {
    private val client = OkHttpClient.Builder()
        .connectTimeout(8, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.SECONDS)
        .writeTimeout(0, TimeUnit.SECONDS)
        .build()

    private val activeCalls = ConcurrentHashMap<String, Call>()
    private var webSocket: WebSocket? = null

    fun connectWebSocket(
        baseUrl: String,
        phoneName: String = Build.MODEL ?: "Android Phone",
        onDevicesUpdate: (List<String>) -> Unit,
        onTransferUpdate: (TransferProgress) -> Unit,
        onDisconnected: () -> Unit
    ) {
        disconnectWebSocket()
        val wsUrl = baseUrl.replaceFirst("http://", "ws://").replaceFirst("https://", "wss://") + "/ws"
        val req = Request.Builder().url(wsUrl).build()
        webSocket = client.newWebSocket(req, object : WebSocketListener() {
            override fun onOpen(ws: WebSocket, response: Response) {
                val hello = JSONObject()
                    .put("event", "device:hello")
                    .put("payload", JSONObject().put("role", "phone").put("name", phoneName))
                ws.send(hello.toString())
            }

            override fun onMessage(ws: WebSocket, text: String) {
                runCatching {
                    val root = JSONObject(text)
                    val ev = root.optString("event")
                    val payload = root.optJSONObject("payload") ?: return
                    if (ev == "devices:update" || ev == "session:init") {
                        val arr = payload.optJSONArray("devices")
                        val names = mutableListOf<String>()
                        if (arr != null) {
                            for (i in 0 until arr.length()) {
                                val d = arr.getJSONObject(i)
                                names.add("${d.optString("name")} (${d.optString("role")})")
                            }
                        }
                        onDevicesUpdate(names)
                    } else if (ev == "transfer:update") {
                        onTransferUpdate(
                            TransferProgress(
                                id = payload.optString("id"),
                                filename = payload.optString("filename"),
                                totalBytes = payload.optLong("sizeBytes"),
                                bytesTransferred = payload.optLong("bytesTransferred"),
                                percentage = payload.optInt("progress"),
                                speedBps = payload.optLong("speedBps"),
                                status = payload.optString("status"),
                                error = payload.optString("errorMessage").takeIf { it.isNotEmpty() }
                            )
                        )
                    } else if (ev == "session:disconnected") {
                        onDisconnected()
                    }
                }
            }

            override fun onClosed(ws: WebSocket, code: Int, reason: String) {
                onDisconnected()
            }
        })
    }

    fun disconnectWebSocket() {
        webSocket?.send(JSONObject().put("event", "device:disconnect").put("payload", JSONObject()).toString())
        webSocket?.close(1000, "Disconnected")
        webSocket = null
    }

    fun cancelTransfer(transferId: String) {
        activeCalls[transferId]?.cancel()
        activeCalls.remove(transferId)
    }

    suspend fun checkConnection(baseUrl: String): Result<String> = withContext(Dispatchers.IO) {
        try {
            val req = Request.Builder().url("$baseUrl/api/network").get().build()
            client.newCall(req).execute().use { res ->
                if (!res.isSuccessful) {
                    return@withContext Result.failure(Exception("PC responded with HTTP ${res.code}"))
                }
                val json = JSONObject(res.body?.string() ?: "{}")
                Result.success(json.optString("hostname", "Windows PC"))
            }
        } catch (e: Exception) {
            Result.failure(Exception("Cannot reach Windows PC. Ensure both devices share the same Wi-Fi or hotspot."))
        }
    }

    suspend fun uploadFileToPc(
        baseUrl: String,
        uri: Uri,
        transferId: String,
        onProgress: (TransferProgress) -> Unit
    ): Result<Unit> = withContext(Dispatchers.IO) {
        val resolver = context.contentResolver
        val (fileName, queriedSize) = queryFileMeta(resolver, uri)
        val mimeType = resolver.getType(uri) ?: "application/octet-stream"
        val startedAt = System.currentTimeMillis()

        // Step 1: Compute exact SHA-256 and byte length of the unmodified original file in 64KB chunks
        val (originalSha256, exactFileSize) = try {
            computeUriSha256AndSize(resolver, uri)
        } catch (e: Exception) {
            val msg = "Failed to read file for SHA-256 verification: ${e.message}"
            onProgress(TransferProgress(transferId, fileName, queriedSize.coerceAtLeast(0), 0, 0, 0, "failed", msg))
            return@withContext Result.failure(e)
        }

        val streamingBody = object : RequestBody() {
            override fun contentType() = "application/octet-stream".toMediaTypeOrNull()
            override fun contentLength() = exactFileSize

            override fun writeTo(sink: BufferedSink) {
                val buffer = ByteArray(64 * 1024) // 64KB chunk streaming, zero full-file RAM buffering
                var uploaded = 0L
                resolver.openInputStream(uri)?.use { input ->
                    while (true) {
                        val read = input.read(buffer)
                        if (read == -1) break
                        sink.write(buffer, 0, read)
                        uploaded += read
                        val elapsed = (System.currentTimeMillis() - startedAt).coerceAtLeast(1)
                        val speed = (uploaded * 1000) / elapsed
                        val pct = if (exactFileSize > 0) ((uploaded * 100) / exactFileSize).toInt().coerceIn(0, 99) else 99
                        onProgress(
                            TransferProgress(transferId, fileName, exactFileSize, uploaded, pct, speed, "transferring")
                        )
                    }
                } ?: throw IllegalStateException("Could not open selected file.")
            }
        }

        val encodedName = URLEncoder.encode(fileName, "UTF-8").replace("+", "%20")
        val request = Request.Builder()
            .url("$baseUrl/api/upload")
            .header("X-Transfer-Id", transferId)
            .header("X-Transfer-Direction", "phone-to-pc")
            .header("X-Filename", encodedName)
            .header("X-Mime-Type", mimeType)
            .header("X-File-Size", exactFileSize.toString())
            .header("X-File-Sha256", originalSha256)
            .post(streamingBody)
            .build()

        val call = client.newCall(request)
        activeCalls[transferId] = call
        return@withContext try {
            call.execute().use { res ->
                activeCalls.remove(transferId)
                val bodyText = res.body?.string() ?: "{}"
                if (res.isSuccessful) {
                    val json = JSONObject(bodyText)
                    val transferJson = json.optJSONObject("transfer") ?: json
                    val serverSha = transferJson.optString("sha256", "")
                    val serverSize = transferJson.optLong("sizeBytes", -1L)
                    val verified = transferJson.optBoolean("integrityVerified", false)

                    if (verified && serverSha.equals(originalSha256, ignoreCase = true) && serverSize == exactFileSize) {
                        onProgress(TransferProgress(transferId, fileName, exactFileSize, exactFileSize, 100, 0, "completed"))
                        Result.success(Unit)
                    } else {
                        val msg = "Transfer integrity error: server SHA-256 or file size mismatch."
                        onProgress(TransferProgress(transferId, fileName, exactFileSize, 0, 0, 0, "failed", msg))
                        Result.failure(Exception(msg))
                    }
                } else {
                    val errMsg = runCatching { JSONObject(bodyText).optString("error") }.getOrNull()
                        ?.takeIf { it.isNotEmpty() } ?: "Transfer failed (${res.code})"
                    onProgress(TransferProgress(transferId, fileName, exactFileSize, 0, 0, 0, "failed", errMsg))
                    Result.failure(Exception(errMsg))
                }
            }
        } catch (e: Exception) {
            activeCalls.remove(transferId)
            val cancelled = call.isCanceled()
            onProgress(
                TransferProgress(
                    transferId,
                    fileName,
                    exactFileSize,
                    0,
                    0,
                    0,
                    if (cancelled) "cancelled" else "failed",
                    if (cancelled) "Cancelled by user" else e.message
                )
            )
            Result.failure(e)
        }
    }

    suspend fun downloadFileFromPc(
        baseUrl: String,
        transferId: String,
        filename: String,
        mimeType: String,
        onProgress: (TransferProgress) -> Unit
    ): Result<Uri> = withContext(Dispatchers.IO) {
        val request = Request.Builder()
            .url("$baseUrl/api/files/$transferId/download")
            .get()
            .build()

        val call = client.newCall(request)
        activeCalls[transferId] = call
        val startedAt = System.currentTimeMillis()

        return@withContext try {
            call.execute().use { res ->
                activeCalls.remove(transferId)
                if (!res.isSuccessful) return@withContext Result.failure(Exception("HTTP ${res.code}"))
                val body = res.body ?: return@withContext Result.failure(Exception("Empty response"))
                val expectedSha = res.header("X-File-Sha256")?.trim()?.lowercase()
                val expectedSize = res.header("X-File-Size")?.toLongOrNull() ?: body.contentLength()

                val (savedUri, actualSha, actualBytes) = saveStreamToDownloads(filename, mimeType, body.byteStream()) { downloaded ->
                    val elapsed = (System.currentTimeMillis() - startedAt).coerceAtLeast(1)
                    val speed = (downloaded * 1000) / elapsed
                    val pct = if (expectedSize > 0) ((downloaded * 100) / expectedSize).toInt().coerceIn(0, 99) else 0
                    onProgress(TransferProgress(transferId, filename, expectedSize, downloaded, pct, speed, "transferring"))
                }

                if ((expectedSize >= 0 && actualBytes != expectedSize) ||
                    (!expectedSha.isNullOrEmpty() && actualSha != expectedSha)
                ) {
                    runCatching { context.contentResolver.delete(savedUri, null, null) }
                    val msg = "Transfer integrity error: downloaded file failed SHA-256 checksum verification."
                    onProgress(TransferProgress(transferId, filename, expectedSize, 0, 0, 0, "failed", msg))
                    return@withContext Result.failure(Exception(msg))
                }

                onProgress(TransferProgress(transferId, filename, expectedSize, actualBytes, 100, 0, "completed"))
                Result.success(savedUri)
            }
        } catch (e: Exception) {
            activeCalls.remove(transferId)
            Result.failure(e)
        }
    }

    private fun computeUriSha256AndSize(resolver: ContentResolver, uri: Uri): Pair<String, Long> {
        val digest = MessageDigest.getInstance("SHA-256")
        val buffer = ByteArray(64 * 1024)
        var total = 0L
        resolver.openInputStream(uri)?.use { input ->
            while (true) {
                val read = input.read(buffer)
                if (read == -1) break
                digest.update(buffer, 0, read)
                total += read
            }
        } ?: throw IllegalStateException("Unable to open file stream for hashing.")
        val hex = digest.digest().joinToString("") { "%02x".format(it) }
        return hex to total
    }

    private fun saveStreamToDownloads(
        filename: String,
        mimeType: String,
        input: java.io.InputStream,
        onBytes: (Long) -> Unit
    ): Triple<Uri, String, Long> {
        val digest = MessageDigest.getInstance("SHA-256")
        val buffer = ByteArray(64 * 1024)
        var totalRead = 0L

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val values = ContentValues().apply {
                put(MediaStore.Downloads.DISPLAY_NAME, filename)
                put(MediaStore.Downloads.MIME_TYPE, mimeType)
                put(MediaStore.Downloads.RELATIVE_PATH, "${Environment.DIRECTORY_DOWNLOADS}/LocalDrop")
            }
            val uri = context.contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                ?: throw IllegalStateException("Unable to create file in Downloads/LocalDrop")
            context.contentResolver.openOutputStream(uri)?.use { out ->
                while (true) {
                    val read = input.read(buffer)
                    if (read == -1) break
                    out.write(buffer, 0, read)
                    digest.update(buffer, 0, read)
                    totalRead += read
                    onBytes(totalRead)
                }
                out.flush()
            }
            val hex = digest.digest().joinToString("") { "%02x".format(it) }
            return Triple(uri, hex, totalRead)
        } else {
            val dir = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "LocalDrop")
            if (!dir.exists()) dir.mkdirs()
            val target = File(dir, filename)
            FileOutputStream(target).use { out ->
                while (true) {
                    val read = input.read(buffer)
                    if (read == -1) break
                    out.write(buffer, 0, read)
                    digest.update(buffer, 0, read)
                    totalRead += read
                    onBytes(totalRead)
                }
                out.flush()
                out.fd.sync()
            }
            val hex = digest.digest().joinToString("") { "%02x".format(it) }
            return Triple(Uri.fromFile(target), hex, totalRead)
        }
    }

    private fun queryFileMeta(resolver: ContentResolver, uri: Uri): Pair<String, Long> {
        var name = "shared_file"
        var size = -1L
        resolver.query(uri, null, null, null, null)?.use { cursor ->
            val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
            val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
            if (cursor.moveToFirst()) {
                if (nameIdx >= 0) name = cursor.getString(nameIdx) ?: name
                if (sizeIdx >= 0) size = cursor.getLong(sizeIdx)
            }
        }
        return name to size
    }
}
