import SwiftUI
import WebKit
import WidgetKit

// mist 아이폰 앱: 그리기·받기는 휴대폰 웹페이지를 그대로 쓰고, 홈 화면 위젯을 함께 제공해요
@main
struct MistApp: App {
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            WebView(url: MistServer.base)
                .ignoresSafeArea()
                .background(Color.white)
        }
        .onChange(of: phase) { _, now in
            // 앱을 열거나 닫을 때 위젯도 새로 고쳐요
            if now != .inactive { WidgetCenter.shared.reloadAllTimelines() }
        }
    }
}

struct WebView: UIViewRepresentable {
    let url: URL

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()        // 이름·방 코드를 기억해요
        config.allowsInlineMediaPlayback = true
        let web = WKWebView(frame: .zero, configuration: config)
        web.isOpaque = false
        web.backgroundColor = .white
        web.scrollView.isScrollEnabled = false
        web.scrollView.bounces = false
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.allowsBackForwardNavigationGestures = false
        web.navigationDelegate = context.coordinator
        web.uiDelegate = context.coordinator
        web.load(URLRequest(url: url))
        context.coordinator.web = web
        context.coordinator.watchForeground()
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        weak var web: WKWebView?
        private var failed = false

        func watchForeground() {
            NotificationCenter.default.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
                guard let self, self.failed, let web = self.web else { return }
                web.load(URLRequest(url: MistServer.base))   // 인터넷이 없어서 못 열었으면 다시 열어요
            }
        }

        // mist 서버 밖으로 나가는 링크는 Safari로 열어요
        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            if let u = action.request.url, u.host != MistServer.base.host, u.scheme?.hasPrefix("http") == true {
                UIApplication.shared.open(u)
                return decisionHandler(.cancel)
            }
            decisionHandler(.allow)
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { failed = false }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            failed = true
            webView.loadHTMLString("""
            <meta name=viewport content="width=device-width,initial-scale=1">
            <body style="font:16px -apple-system;color:#103b57;display:grid;place-items:center;height:90vh;text-align:center">
            <p>인터넷에 연결되어 있지 않아요<br><small style="color:#486e85">연결되면 앱을 다시 열어 주세요</small></p></body>
            """, baseURL: nil)
        }
    }
}
