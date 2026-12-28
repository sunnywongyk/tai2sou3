import WidgetKit
import SwiftUI

struct LookUpWidgetSnapshot: Codable {
    let netWorthHKD: Double
    let safeToSpendTodayHKD: Double
    let monthExpenseHKD: Double
    let nextCardDueLabel: String
    let hideBalance: Bool
    let updatedAt: String
}

struct LookUpEntry: TimelineEntry {
    let date: Date
    let snapshot: LookUpWidgetSnapshot
}

struct LookUpProvider: TimelineProvider {
    private let suiteName = "group.hk.tai2sou3.app"
    private let storageKey = "lookup_widget_snapshot_v1"

    func placeholder(in context: Context) -> LookUpEntry {
        LookUpEntry(
            date: Date(),
            snapshot: LookUpWidgetSnapshot(
                netWorthHKD: 288000,
                safeToSpendTodayHKD: 350,
                monthExpenseHKD: 8420,
                nextCardDueLabel: "HSBC Red · 01-12 ($3,200)",
                hideBalance: false,
                updatedAt: ""
            )
        )
    }

    func getSnapshot(in context: Context, completion: @escaping (LookUpEntry) -> Void) {
        completion(loadEntry())
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<LookUpEntry>) -> Void) {
        let entry = loadEntry()
        let nextRefresh = Calendar.current.date(byAdding: .minute, value: 30, to: Date()) ?? Date()
        completion(Timeline(entries: [entry], policy: .after(nextRefresh)))
    }

    private func loadEntry() -> LookUpEntry {
        if let defaults = UserDefaults(suiteName: suiteName),
           let raw = defaults.string(forKey: storageKey),
           let data = raw.data(using: .utf8),
           let decoded = try? JSONDecoder().decode(LookUpWidgetSnapshot.self, from: data) {
            return LookUpEntry(date: Date(), snapshot: decoded)
        }
        return LookUpEntry(
            date: Date(),
            snapshot: LookUpWidgetSnapshot(
                netWorthHKD: 0,
                safeToSpendTodayHKD: 0,
                monthExpenseHKD: 0,
                nextCardDueLabel: "",
                hideBalance: false,
                updatedAt: ""
            )
        )
    }
}

struct LookUpWidgetEntryView: View {
    var entry: LookUpProvider.Entry
    @Environment(\.widgetFamily) var family

    private func formatHKD(_ val: Double) -> String {
        let fmt = NumberFormatter()
        fmt.numberStyle = .decimal
        fmt.maximumFractionDigits = 0
        let formatted = fmt.string(from: NSNumber(value: abs(val))) ?? "0"
        return (val < 0 ? "-$" : "$") + formatted
    }

    var body: some View {
        let snap = entry.snapshot
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text("LookUp$ 睇數")
                    .font(.caption.weight(.bold))
                    .foregroundStyle(.secondary)
                Spacer()
                Link(destination: URL(string: "lookup://?action=add")!) {
                    Image(systemName: "plus.circle.fill")
                        .foregroundStyle(Color(red: 0.06, green: 0.72, blue: 0.51))
                }
            }

            VStack(alignment: .leading, spacing: 2) {
                Text("總資產淨值")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                Text(snap.hideBalance ? "HK$ ••••••" : "HK\(formatHKD(snap.netWorthHKD))")
                    .font(.title3.weight(.heavy).monospacedDigit())
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)
            }

            Divider()

            HStack {
                VStack(alignment: .leading, spacing: 1) {
                    Text("今日安全可花")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                    Text(snap.safeToSpendTodayHKD > 0 ? formatHKD(snap.safeToSpendTodayHKD) : "未設預算")
                        .font(.subheadline.weight(.bold).monospacedDigit())
                        .foregroundStyle(Color(red: 0.06, green: 0.72, blue: 0.51))
                }
                if family != .systemSmall {
                    Spacer()
                    VStack(alignment: .trailing, spacing: 1) {
                        Text("本月支出")
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                        Text(formatHKD(snap.monthExpenseHKD))
                            .font(.subheadline.weight(.bold).monospacedDigit())
                    }
                }
            }

            if family != .systemSmall && !snap.nextCardDueLabel.isEmpty {
                Text("下張卡到期：\(snap.nextCardDueLabel)")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
        }
        .padding()
        .widgetURL(URL(string: "lookup://?action=add"))
    }
}

@main
struct LookUpWidget: Widget {
    let kind: String = "LookUpWidget"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: LookUpProvider()) { entry in
            LookUpWidgetEntryView(entry: entry)
        }
        .configurationDisplayName("LookUp$ 睇數 · 淨值與今日可花")
        .description("免開 App 一目了然總資產淨值、今日安全可花金額，點按即快速記帳。")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}
