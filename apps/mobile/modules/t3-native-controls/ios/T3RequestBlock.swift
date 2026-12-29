import Foundation
import Network

/// Keeps a request at the address that was asked. Another one's certificate says nothing about it.
private final class OneAddress: NSObject, URLSessionTaskDelegate {
  func urlSession(
    _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest
  ) async -> URLRequest? { nil }
}

/// Reads what on this device stopped a request that got no answer. JavaScript only learns that it failed.
enum T3RequestBlock {
  private static let limit: TimeInterval = 1

  /// `certificate`, `local-network`, or nil when it is something else or cannot be told.
  static func read(address: String, localNetwork: Bool) async -> String? {
    guard let url = URL(string: address) else { return nil }
    async let denied = localNetwork ? isLocalNetworkDenied(url) : false
    async let refused = url.scheme == "https" ? isCertificateRefused(url) : false
    if await denied { return "local-network" }
    return await refused ? "certificate" : nil
  }

  private static func isCertificateRefused(_ url: URL) async -> Bool {
    var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: limit)
    request.httpMethod = "HEAD"
    let session = URLSession(configuration: .ephemeral)
    defer { session.finishTasksAndInvalidate() }
    do {
      _ = try await session.data(for: request, delegate: OneAddress())
      return false
    } catch let error as URLError {
      switch error.code {
      case .serverCertificateUntrusted, .serverCertificateHasBadDate, .serverCertificateHasUnknownRoot,
        .serverCertificateNotYetValid:
        return true
      default:
        return false
      }
    } catch {
      return false
    }
  }

  /// A refused connection waits, and its path says why.
  private static func isLocalNetworkDenied(_ url: URL) async -> Bool {
    guard let host = url.host,
      let port = UInt16(exactly: url.port ?? (url.scheme == "https" ? 443 : 80)).flatMap(NWEndpoint.Port.init)
    else { return false }
    let connection = NWConnection(host: NWEndpoint.Host(host), port: port, using: .tcp)
    let queue = DispatchQueue(label: "t3.request-block")
    return await withCheckedContinuation { continuation in
      // Only touched on `queue`.
      var isSettled = false
      let settle = { (denied: Bool) in
        guard !isSettled else { return }
        isSettled = true
        connection.cancel()
        continuation.resume(returning: denied)
      }
      connection.stateUpdateHandler = { state in
        switch state {
        case .waiting:
          settle(connection.currentPath?.unsatisfiedReason == .localNetworkDenied)
        case .ready, .failed, .cancelled:
          settle(false)
        default:
          break
        }
      }
      connection.start(queue: queue)
      queue.asyncAfter(deadline: .now() + limit) { settle(false) }
    }
  }
}
