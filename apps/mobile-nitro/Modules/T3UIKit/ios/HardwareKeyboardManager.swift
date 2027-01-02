internal import ObjectiveC
internal import NitroModules
public import UIKit

/// Global hardware keyboard command manager for T3 Nitro.
/// `AppDelegate` exposes its `keyCommands` so shortcuts work across every tab, pushed screen,
/// focused text field, and presented sheet without injecting hidden first-responder views.
@MainActor
public final class T3HardwareKeyboardManager {
  public static let shared = T3HardwareKeyboardManager()
  public static let commandSelector = Selector(("handleT3HardwareKeyboardCommand:"))

  private var enabledCommands = Set<String>()
  private var listener: (any Callback<(String), Void>)?
  private var cachedCommands: [UIKeyCommand]?
  private var jumpModifierMonitor: T3JumpModifierMonitor?
  private var jumpModifierReported = false

  private init() {}

  func configure(enabledCommands: [String], onCommand: (any Callback<(String), Void>)?) {
    let next = Set(enabledCommands)
    self.listener = onCommand
    if jumpModifierMonitor == nil {
      jumpModifierMonitor = T3JumpModifierMonitor { held in
        MainActor.assumeIsolated { T3HardwareKeyboardManager.shared.jumpModifierChanged(held) }
      }
    }
    if next != self.enabledCommands {
      self.enabledCommands = next
      self.cachedCommands = nil
    }
  }

  public func keyCommands() -> [UIKeyCommand]? {
    guard listener != nil, !enabledCommands.isEmpty else { return nil }
    if let cachedCommands { return cachedCommands }
    var commands: [UIKeyCommand] = []
    let add = { (id: String, input: String, modifiers: UIKeyModifierFlags, title: String) in
      guard self.enabledCommands.contains(id) else { return }
      let command = UIKeyCommand(
        title: title,
        image: nil,
        action: Self.commandSelector,
        input: input,
        modifierFlags: modifiers,
        propertyList: id)
      command.discoverabilityTitle = title
      command.wantsPriorityOverSystemBehavior = true
      commands.append(command)
    }

    add("commandPalette", "k", .command, "Command Palette")
    add("newTask", "n", .command, "New Thread")
    add("focusSearch", "f", .command, "Find")
    add("paletteNext", UIKeyCommand.inputDownArrow, [], "Next Result")
    add("palettePrevious", UIKeyCommand.inputUpArrow, [], "Previous Result")
    add("paletteSubmit", "\r", [], "Select Result")
    add("paletteSubmitBackground", "\r", .command, "Open in Background Tab")
    add("paletteSubmitBeside", "\r", [.command, .shift], "Open in Split")
    add("paletteDismiss", UIKeyCommand.inputEscape, [], "Close Command Palette")
    add("back", "[", .command, "Back")
    add("files", "f", [.command, .shift], "Open Files")
    add("terminal", "t", [.command, .shift], "Open Terminal")
    add("review", "r", [.command, .shift], "Open Review")
    add("copyThreadReference", "c", [.command, .shift], "Copy PR Link or Thread")
    add("toggleSidebar", "\\", .command, "Toggle Sidebar")
    add("toggleInspector", "i", [.command, .alternate], "Toggle Inspector")
    add("cycleHost", "h", [.command, .shift], "Next Machine")
    add("arrangeThreads", "o", [.command, .alternate], "Arrange Threads")
    add("splitPane", "\\", [.command, .shift], "Open Another Chat")
    add("nextPane", "]", [.command, .alternate], "Next Chat")
    add("previousPane", "[", [.command, .alternate], "Previous Chat")
    add("closePane", "w", [.command, .alternate], "Close Chat")
    add("nextPanel", "]", [.command, .shift], "Next Panel")
    add("closePanel", "w", .command, "Close Panel")
    add("reopenPanel", "t", [.command, .alternate], "Reopen Closed Panel")
    for index in 1...9 {
      add("thread.jump.\(index)", String(index), .command, "Go to Thread \(index)")
    }

    cachedCommands = commands
    return commands
  }

  public func canPerform(sender: Any?) -> Bool {
    guard listener != nil, let command = sender as? UIKeyCommand,
      let id = command.propertyList as? String, enabledCommands.contains(id)
    else { return false }
    if id == "commandPalette" || id == "paletteNext" || id == "palettePrevious"
      || id == "paletteSubmit" || id == "paletteDismiss"
      || id == "paletteSubmitBackground" || id == "paletteSubmitBeside",
      let input = activeFirstResponder() as? UITextInput,
      input.markedTextRange != nil
    {
      return false
    }
    return true
  }

  public func handle(_ command: UIKeyCommand) {
    guard let id = command.propertyList as? String, enabledCommands.contains(id) else { return }
    listener?.callAndForget(id)
  }

  private func jumpModifierChanged(_ held: Bool) {
    if held, !enabledCommands.contains("thread.jump.1") { return }
    if held == jumpModifierReported { return }
    jumpModifierReported = held
    listener?.callAndForget(held ? "threadJumpHold" : "threadJumpRelease")
  }

  private func activeFirstResponder() -> UIResponder? {
    let window = UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .flatMap(\.windows)
      .first(where: \.isKeyWindow)
    return window?.t3FirstResponder
  }
}

private extension UIView {
  var t3FirstResponder: UIResponder? {
    if isFirstResponder { return self }
    for subview in subviews {
      if let responder = subview.t3FirstResponder { return responder }
    }
    return nil
  }
}

/// Reports ⌘ held on its own. It reads every key press in `UIApplication.sendEvent`, because a
/// focused text field takes presses before any responder of ours would see them.
final class T3JumpModifierMonitor {
  private static let monitors = NSHashTable<T3JumpModifierMonitor>.weakObjects()
  private static let digitKeys: Set<UIKeyboardHIDUsage> = [
    .keyboard1, .keyboard2, .keyboard3, .keyboard4, .keyboard5, .keyboard6, .keyboard7,
    .keyboard8, .keyboard9,
  ]
  static let installSendEventHook: Void = {
    guard
      let original = class_getInstanceMethod(
        UIApplication.self, #selector(UIApplication.sendEvent(_:))),
      let hook = class_getInstanceMethod(
        UIApplication.self, #selector(UIApplication.t3JumpModifierSendEvent(_:)))
    else { return }
    method_exchangeImplementations(original, hook)
  }()

  private let onChange: (Bool) -> Void
  private var held = false
  private var observer: NSObjectProtocol?

  init(onChange: @escaping (Bool) -> Void) {
    self.onChange = onChange
    _ = T3JumpModifierMonitor.installSendEventHook
    T3JumpModifierMonitor.monitors.add(self)
    // A release while another app is in front never arrives.
    observer = NotificationCenter.default.addObserver(
      forName: UIApplication.willResignActiveNotification, object: nil, queue: .main
    ) { [weak self] _ in
      self?.set(false)
    }
  }

  deinit {
    if let observer { NotificationCenter.default.removeObserver(observer) }
  }

  fileprivate static func observe(_ event: UIPressesEvent) {
    for monitor in monitors.allObjects { monitor.observe(event) }
  }

  private func observe(_ event: UIPressesEvent) {
    for press in event.allPresses {
      guard let key = press.key else { continue }
      let isCommand = key.keyCode == .keyboardLeftGUI || key.keyCode == .keyboardRightGUI
      switch press.phase {
      case .began:
        if isCommand {
          set(key.modifierFlags.subtracting([.command, .alphaShift, .numericPad]).isEmpty)
        } else if !T3JumpModifierMonitor.digitKeys.contains(key.keyCode) {
          // Any key but a digit makes this another shortcut; a digit keeps the hints up.
          set(false)
        }
      case .ended, .cancelled:
        if isCommand { set(false) }
      default:
        break
      }
    }
  }

  private func set(_ next: Bool) {
    guard held != next else { return }
    held = next
    onChange(next)
  }
}

/// The modifiers held during the latest touch, which a press handler in JavaScript reads. Bits as in
/// client-runtime's PRESS_MODIFIER_BITS.
final class T3PressModifiers {
  /// A press is handled as its touch ends; anything later, such as a VoiceOver activation, has none.
  private static let lifetime: TimeInterval = 1
  private static let lock = NSLock()
  private static var bits = 0
  private static var recordedAt: TimeInterval = 0

  static func record(_ flags: UIKeyModifierFlags) {
    var next = 0
    if flags.contains(.command) { next |= 1 }
    if flags.contains(.control) { next |= 2 }
    if flags.contains(.shift) { next |= 4 }
    if flags.contains(.alternate) { next |= 8 }
    lock.lock()
    defer { lock.unlock() }
    bits = next
    recordedAt = ProcessInfo.processInfo.systemUptime
  }

  static func current() -> Int {
    lock.lock()
    defer { lock.unlock() }
    return ProcessInfo.processInfo.systemUptime - recordedAt < lifetime ? bits : 0
  }
}

extension UIApplication {
  /// Swapped with `sendEvent(_:)`, so this call runs the original.
  @objc fileprivate func t3JumpModifierSendEvent(_ event: UIEvent) {
    // Before the original, which is what delivers the press.
    if event.type == .touches { T3PressModifiers.record(event.modifierFlags) }
    t3JumpModifierSendEvent(event)
    if let presses = event as? UIPressesEvent { T3JumpModifierMonitor.observe(presses) }
  }
}
