import AppIntents
import Foundation

@available(iOS 16.0, *)
struct QuickAddExpenseIntent: AppIntent {
    static var title: LocalizedStringResource = "LookUp$ 快速記帳"
    static var description = IntentDescription("快速開啟 LookUp$ 睇數並帶入消費金額與商戶（可配合 Apple Pay 自動化使用）。")
    static var openAppWhenRun: Bool = true

    @Parameter(title: "消費金額 (HKD)")
    var amount: Double

    @Parameter(title: "商戶或項目名稱")
    var merchant: String

    @Parameter(title: "付款卡或戶口關鍵字（選填）", default: "")
    var source: String

    static var parameterSummary: some ParameterSummary {
        Summary("記一筆 \(\.$merchant) HK$\(\.$amount)")
    }

    func perform() async throws -> some IntentResult & OpensIntent {
        var components = URLComponents()
        components.scheme = "lookup"
        components.host = "quick-add"
        components.queryItems = [
            URLQueryItem(name: "action", value: "quick-add"),
            URLQueryItem(name: "amount", value: String(format: "%.2f", amount)),
            URLQueryItem(name: "title", value: merchant),
            URLQueryItem(name: "source", value: source),
            URLQueryItem(name: "auto", value: "0")
        ]
        if let url = components.url {
            return .result(opensIntent: OpenURLIntent(url))
        }
        return .result(opensIntent: OpenURLIntent(URL(string: "lookup://?action=add")!))
    }
}

@available(iOS 16.0, *)
struct LookUpAppShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: QuickAddExpenseIntent(),
            phrases: [
                "用 \(.applicationName) 記帳",
                "在 \(.applicationName) 快速記一筆"
            ],
            shortTitle: "睇數快速記帳",
            systemImageName: "plus.circle.fill"
        )
    }
}
