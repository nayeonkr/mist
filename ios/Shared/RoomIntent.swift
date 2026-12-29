import AppIntents
import WidgetKit

// 위젯 설정: 위젯을 길게 눌러 '위젯 편집'에서 방 코드를 넣어요
// (앱과 위젯 둘 다에 들어 있어야 아이폰이 이 설정을 찾을 수 있어요)
struct RoomIntent: WidgetConfigurationIntent {
    static var title: LocalizedStringResource = "mist 방"
    static var description = IntentDescription("낙서를 받을 방 코드를 넣어 주세요.")

    @Parameter(title: "방 코드")
    var room: String?

    init() {}
}
