package com.margelo.nitro.app.t3platform

import java.io.IOException
import java.net.URL
import java.security.cert.CertPathValidatorException
import java.security.cert.CertificateException
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLPeerUnverifiedException

/** Reads what on this device stopped a request that got no answer. JavaScript only learns that it failed. */
internal object T3RequestBlock {
  private const val LIMIT_MS = 1_000

  /**
   * `certificate`, or null when it is something else or cannot be told. Blocks the calling thread.
   *
   * Android refuses local network access to apps that target API level 37 or higher.
   * An app that does must read that permission here too.
   */
  fun read(address: String): String? {
    val connection = URL(address).openConnection() as? HttpsURLConnection ?: return null
    connection.requestMethod = "HEAD"
    connection.connectTimeout = LIMIT_MS
    connection.readTimeout = LIMIT_MS
    connection.instanceFollowRedirects = false
    return try {
      connection.connect()
      null
    } catch (error: IOException) {
      if (isCertificateFailure(error)) "certificate" else null
    } finally {
      connection.disconnect()
    }
  }

  private fun isCertificateFailure(error: Throwable): Boolean =
    generateSequence(error) { it.cause }.any {
      it is CertificateException ||
        it is CertPathValidatorException ||
        it is SSLPeerUnverifiedException
    }
}
