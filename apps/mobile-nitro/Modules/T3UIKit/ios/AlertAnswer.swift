/// Answers what awaits an alert exactly once: with what a button gives, or with `unanswered` when the
/// alert is gone without one. UIKit reports neither an alert it did not present nor one that left with
/// its presenter, so only the alert's actions may hold this: they release it with the alert.
/// Used on the main thread alone.
final class AlertAnswer<Value: Sendable>: @unchecked Sendable {
  private var continuation: CheckedContinuation<Value, Never>?
  private let unanswered: Value

  init(_ continuation: CheckedContinuation<Value, Never>, unanswered: Value) {
    self.continuation = continuation
    self.unanswered = unanswered
  }

  func give(_ value: Value) {
    continuation?.resume(returning: value)
    continuation = nil
  }

  deinit {
    continuation?.resume(returning: unanswered)
  }
}
