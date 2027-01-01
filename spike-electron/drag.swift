import CoreGraphics
import Foundation
let a = CommandLine.arguments.dropFirst().map { Double($0)! }
let from = CGPoint(x: a[0], y: a[1]), to = CGPoint(x: a[2], y: a[3])
func post(_ type: CGEventType, _ p: CGPoint) {
  CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: p, mouseButton: .left)!.post(tap: .cghidEventTap)
}
print("may post events: \(CGPreflightPostEventAccess())")
post(.mouseMoved, from); usleep(200_000); post(.leftMouseDown, from); usleep(200_000)
for i in 1...25 { let t = Double(i) / 25; post(.leftMouseDragged, CGPoint(x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t)); usleep(40_000) }
for i in 1...3 { post(.leftMouseDragged, CGPoint(x: to.x + Double(i), y: to.y)); usleep(150_000) }
let shot = Process(); shot.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture"); shot.arguments = ["-x", "shot-\(Int(Date().timeIntervalSince1970)).png"]; try? shot.run(); usleep(600_000)
post(.leftMouseUp, CGPoint(x: to.x + 3, y: to.y)); usleep(100_000)
print("pointer ended at \(CGEvent(source: nil)!.location)")
