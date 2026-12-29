import WidgetKit
import SwiftUI
import AppIntents

struct DoodleEntry: TimelineEntry {
    enum State { case needsRoom, empty, failed, doodle }
    let date: Date
    let state: State
    var name = ""
    var sentAt: Date? = nil
    var image: UIImage? = nil
}

struct Provider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> DoodleEntry {
        DoodleEntry(date: .now, state: .empty)
    }

    func snapshot(for config: RoomIntent, in context: Context) async -> DoodleEntry {
        context.isPreview ? DoodleEntry(date: .now, state: .empty) : await load(config, context)
    }

    func timeline(for config: RoomIntent, in context: Context) async -> Timeline<DoodleEntry> {
        let entry = await load(config, context)
        // 아이폰이 허락하는 만큼 자주 새로 고쳐요 (보통 15분~1시간 간격). 앱을 열면 바로 새로 고쳐져요
        return Timeline(entries: [entry], policy: .after(.now.addingTimeInterval(15 * 60)))
    }

    private func load(_ config: RoomIntent, _ context: Context) async -> DoodleEntry {
        let room = (config.room ?? "").trimmingCharacters(in: .whitespaces).uppercased()
        guard MistServer.isValidRoom(room) else { return DoodleEntry(date: .now, state: .needsRoom) }
        do {
            guard let item = try await MistServer.latest(room: room) else { return DoodleEntry(date: .now, state: .empty) }
            let inset: CGFloat = context.family == .accessoryRectangular ? 0 : (context.family == .systemSmall ? 30 : 36)
            let img = Doodle.render(item, size: context.displaySize, bottomInset: inset)
            return DoodleEntry(date: .now, state: img == nil ? .failed : .doodle, name: item.name, sentAt: item.date, image: img)
        } catch {
            return DoodleEntry(date: .now, state: .failed)
        }
    }
}

struct MistWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: DoodleEntry

    var body: some View {
        switch entry.state {
        case .doodle:
            if let img = entry.image {
                ZStack(alignment: .bottomLeading) {
                    Image(uiImage: img).resizable().scaledToFill()
                    if family != .accessoryRectangular {
                        HStack(spacing: 4) {
                            Text(entry.name).fontWeight(.bold)
                            if let at = entry.sentAt { Text(ago(at, now: entry.date)).foregroundStyle(.white.opacity(0.8)) }
                        }
                        .font(.system(size: family == .systemSmall ? 11 : 13))
                        .lineLimit(1)
                        .foregroundStyle(.white)
                        .padding(.horizontal, 9).padding(.vertical, 4)
                        .background(Capsule().fill(Color(red: 0.06, green: 0.23, blue: 0.34)))
                        .padding(10)
                    }
                }
            }
        case .needsRoom:
            message("방 코드를 넣어 주세요", "위젯을 길게 눌러 '위젯 편집'")
        case .empty:
            message("아직 낙서가 없어요", "친구가 보내면 여기에 떠요")
        case .failed:
            message("불러오지 못했어요", "잠시 후 다시 시도해요")
        }
    }

    // '3분 전'처럼 짧게. (위젯이 새로 고쳐질 때마다 다시 계산돼요)
    private func ago(_ at: Date, now: Date) -> String {
        let m = max(0, Int(now.timeIntervalSince(at) / 60))
        if m < 1 { return "방금" }
        if m < 60 { return "\(m)분 전" }
        if m < 60 * 24 { return "\(m / 60)시간 전" }
        return "\(m / (60 * 24))일 전"
    }

    @ViewBuilder
    private func message(_ title: String, _ sub: String) -> some View {
        VStack(spacing: 4) {
            Text("mist").font(.system(size: 20, weight: .heavy, design: .rounded))
                .foregroundStyle(Color(red: 0.21, green: 0.69, blue: 0.95))
            Text(title).font(.system(size: 13, weight: .semibold))
            if family != .accessoryRectangular {
                Text(sub).font(.system(size: 11)).foregroundStyle(.secondary)
            }
        }
        .multilineTextAlignment(.center)
        .foregroundStyle(Color(red: 0.06, green: 0.23, blue: 0.34))
        .padding(8)
    }
}

@main
struct MistWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: "MistDoodle", intent: RoomIntent.self, provider: Provider()) { entry in
            MistWidgetView(entry: entry)
                .containerBackground(.white, for: .widget)
        }
        .configurationDisplayName("mist 낙서")
        .description("친구가 보낸 마지막 낙서를 보여줘요.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .accessoryRectangular])
        .contentMarginsDisabled()
    }
}
