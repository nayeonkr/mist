// 메뉴 막대 아이콘(상태 막대 항목)들의 화면 위치를 JSON으로 출력해요.
// macOS 26부터는 앱이 자기 메뉴 막대 아이콘 위치를 알 수 없어서, mist가 이걸로 자기 아이콘 자리를 찾아요.
// 창 이름은 읽지 않으니 화면 기록 권한이 필요 없어요.
import CoreGraphics
import Foundation

// 아이콘 그림이 아직 투명하면 '화면에 안 보임'으로 잡혀서, 숨은 칸까지 다 읽어요
let windows = CGWindowListCopyWindowInfo([.optionAll], kCGNullWindowID) as? [[String: Any]] ?? []
var items: [[String: Int]] = []
for w in windows {
  guard (w[kCGWindowLayer as String] as? Int) == Int(CGWindowLevelForKey(.statusWindow)),
        let b = w[kCGWindowBounds as String] as? [String: Double] else { continue }
  items.append(["x": Int(b["X"] ?? 0), "y": Int(b["Y"] ?? 0), "w": Int(b["Width"] ?? 0), "h": Int(b["Height"] ?? 0)])
}
let data = try! JSONSerialization.data(withJSONObject: items)
print(String(data: data, encoding: .utf8)!)
