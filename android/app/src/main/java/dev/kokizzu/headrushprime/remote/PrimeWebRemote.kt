package dev.kokizzu.headrushprime.remote

import android.content.Context
import android.content.Intent
import android.net.Uri
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.net.HttpURLConnection
import java.net.URL

data class EditorProbe(val reachable: Boolean, val httpStatus: Int? = null, val detail: String)

/** Opens HeadRush Remote in the user's browser; editing stays in the official web interface. */
object PrimeWebRemote {
    fun normalizedHost(value: String): String {
        val host = value.trim().removePrefix("http://").removePrefix("https://").trimEnd('/')
        require(host.isNotBlank() && '/' !in host && ':' !in host) { "Enter a host name or private IP" }
        require(host.matches(Regex("(?i)^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\\.local$")) || isPrivateAddress(host)) {
            "For safety, use headrushprime.local or the Prime's private Wi-Fi address"
        }
        return host
    }

    fun open(context: Context, host: String) {
        val uri = Uri.parse("http://${normalizedHost(host)}")
        context.startActivity(Intent(Intent.ACTION_VIEW, uri))
    }

    suspend fun check(host: String): EditorProbe = withContext(Dispatchers.IO) {
        runCatching {
            val safeHost = normalizedHost(host)
            val connection = URL("http://$safeHost/").openConnection() as HttpURLConnection
            connection.connectTimeout = 2500
            connection.readTimeout = 2500
            connection.instanceFollowRedirects = false
            connection.requestMethod = "GET"
            val status = connection.responseCode
            connection.disconnect()
            if (status in 200..399 || status == 401 || status == 403) {
                EditorProbe(true, status, "Web editor host responded with HTTP $status; verify the Prime model in the editor")
            } else {
                EditorProbe(false, status, "Host responded with HTTP $status; HeadRush Prime was not verified")
            }
        }.getOrElse { EditorProbe(false, detail = it.message ?: "Web editor host could not be reached") }
    }

    private fun isPrivateAddress(host: String): Boolean {
        val octets = host.split('.').map { it.toIntOrNull() ?: return false }
        if (octets.size != 4 || octets.any { it !in 0..255 }) return false
        return octets[0] == 10 || (octets[0] == 192 && octets[1] == 168) ||
            (octets[0] == 172 && octets[1] in 16..31) || (octets[0] == 169 && octets[1] == 254)
    }
}
