package com.nekko.protocol

import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.net.UnknownHostException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * OkHttp WebSocket transport. The relay URL is `wss://` in production; `ws://`
 * is accepted toward a tailnet or the LAN (a computer's own relay) and refused
 * toward the open internet before anything is sent. Payloads are E2E-sealed
 * either way. The network security config permits cleartext app-wide, so this
 * check, not the system, is what stops a public `ws://` dial.
 */
class OkHttpTransport(
    private val client: OkHttpClient = OkHttpClient.Builder()
        .pingInterval(25, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .build(),
) : WsTransport {
    override fun open(url: String, listener: WsListener): WsConnection = open(url, emptyList(), listener)

    override fun open(url: String, protocols: List<String>, listener: WsListener): WsConnection {
        require(!RelayRoute.publicCleartext(url)) { "plain ws:// to the open internet is refused: use wss://" }
        // OkHttp wants http(s) schemes for the upgrade request.
        val httpUrl = url.replaceFirst(Regex("^ws", RegexOption.IGNORE_CASE), "http")
        val closed = AtomicBoolean(false)
        val ws = client.newWebSocket(Request.Builder().url(httpUrl).apply { if (protocols.isNotEmpty()) header("Sec-WebSocket-Protocol", protocols.joinToString(", ")) }.build(), object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) = listener.onOpen()
            override fun onMessage(webSocket: WebSocket, text: String) = listener.onMessage(text)
            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(1000, null)
                if (closed.compareAndSet(false, true)) listener.onClosed(code, reason)
            }
            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                if (closed.compareAndSet(false, true)) listener.onClosed(code, reason)
            }
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                if (closed.compareAndSet(false, true)) listener.onClosed(1006, reason(t))
            }
        })
        return object : WsConnection {
            override fun send(text: String) = ws.send(text)
            override fun close(code: Int, reason: String) {
                ws.close(code, reason.take(120))
            }
        }
    }

    companion object {
        /**
         * The close reason for a failed socket. A name that doesn't resolve gets
         * [RelayStatus.HOST_NOT_FOUND] whatever the phone's language, so the app can
         * say the paired address is gone instead of "Connecting…" forever.
         */
        fun reason(t: Throwable): String =
            if (generateSequence(t) { it.cause }.take(8).any { it is UnknownHostException }) RelayStatus.HOST_NOT_FOUND
            else t.message ?: "connection failed"
    }
}
