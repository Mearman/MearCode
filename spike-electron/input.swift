import CoreGraphics
import Foundation
let a = Array(CommandLine.arguments.dropFirst())
func p(_ i: Int) -> CGPoint { CGPoint(x: Double(a[i])!, y: Double(a[i + 1])!) }
func mouse(_ t: CGEventType, _ at: CGPoint) { CGEvent(mouseEventSource: nil, mouseType: t, mouseCursorPosition: at, mouseButton: .left)!.post(tap: .cghidEventTap) }
func key(_ code: CGKeyCode, _ flags: CGEventFlags = []) { for down in [true, false] { let e = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down)!; e.flags = flags; e.post(tap: .cghidEventTap); usleep(40_000) } }
switch a[0] {
case "click": mouse(.mouseMoved, p(1)); usleep(150_000); mouse(.leftMouseDown, p(1)); usleep(80_000); mouse(.leftMouseUp, p(1))
case "move": mouse(.mouseMoved, p(1))
case "drag":
  let f = p(1), t = p(3); mouse(.mouseMoved, f); usleep(200_000); mouse(.leftMouseDown, f); usleep(200_000)
  for i in 1...20 { let k = Double(i) / 20; mouse(.leftMouseDragged, CGPoint(x: f.x + (t.x - f.x) * k, y: f.y + (t.y - f.y) * k)); usleep(30_000) }
  usleep(200_000); mouse(.leftMouseUp, t)
case "key": key(48, a[1] == "shift+Tab" ? .maskShift : [])
case "type": for c in a[1] { key(c == "a" ? 0 : c == "b" ? 11 : 7) }
default: break
}
usleep(100_000)
