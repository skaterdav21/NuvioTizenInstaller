import UIKit
import WebKit
import SafariServices

// TV Setup for iPad and iPhone: runs the same Node engine as the Android app (nodejs-mobile) and
// shows its web UI in a WKWebView. window.AndroidBridge is provided here so the UI works unchanged.
final class MainViewController: UIViewController, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate {
  private let port = 4795
  private let token = UUID().uuidString.replacingOccurrences(of: "-", with: "")
  private var webView: WKWebView!
  private let status = UILabel()
  private let spinner = UIActivityIndicatorView(style: .large)
  private var ipTimer: Timer?

  override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }

  override func viewDidLoad() {
    super.viewDidLoad()
    let graphite = UIColor(red: 27 / 255, green: 30 / 255, blue: 36 / 255, alpha: 1)
    view.backgroundColor = graphite

    let content = WKUserContentController()
    content.addUserScript(WKUserScript(source: Self.bridgeScript, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    content.add(self, name: "tvsetup")
    let config = WKWebViewConfiguration()
    config.userContentController = content
    config.allowsInlineMediaPlayback = true
    webView = WKWebView(frame: .zero, configuration: config)
    webView.navigationDelegate = self
    webView.uiDelegate = self
    webView.isOpaque = false
    webView.backgroundColor = graphite
    webView.scrollView.backgroundColor = graphite
    webView.scrollView.contentInsetAdjustmentBehavior = .never
    webView.translatesAutoresizingMaskIntoConstraints = false
    webView.isHidden = true
    view.addSubview(webView)

    status.text = "Starting TV Setup…"
    status.textColor = UIColor(white: 0.7, alpha: 1)
    status.font = .systemFont(ofSize: 17, weight: .semibold)
    status.numberOfLines = 0
    status.textAlignment = .center
    status.translatesAutoresizingMaskIntoConstraints = false
    spinner.color = .white
    spinner.translatesAutoresizingMaskIntoConstraints = false
    spinner.startAnimating()
    view.addSubview(status)
    view.addSubview(spinner)

    NSLayoutConstraint.activate([
      webView.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
      webView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
      webView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      webView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      spinner.centerXAnchor.constraint(equalTo: view.centerXAnchor),
      spinner.centerYAnchor.constraint(equalTo: view.centerYAnchor, constant: -20),
      status.topAnchor.constraint(equalTo: spinner.bottomAnchor, constant: 16),
      status.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 32),
      status.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -32)
    ])

    startNode()
    waitForServer(attempt: 0)
    ipTimer = Timer.scheduledTimer(withTimeInterval: 5, repeats: true) { [weak self] _ in self?.pushWifiIp() }
  }

  // ---------------------------------------------------------------- Node engine
  private func startNode() {
    let fm = FileManager.default
    let support = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("TVSetup", isDirectory: true)
    try? fm.createDirectory(at: support, withIntermediateDirectories: true)
    guard let project = Bundle.main.url(forResource: "nodejs-project", withExtension: nil) else {
      showError("The app is missing its engine (nodejs-project). Rebuild the IPA.")
      return
    }
    NodeRunner.start(withScript: project.appendingPathComponent("server.js").path, environment: [
      "NUVIO_UI_PORT": String(port),
      "NUVIO_TOKEN": token,
      "NUVIO_DATA_DIR": support.path,
      "TVSETUP_PLATFORM": "ios",
      "TMPDIR": NSTemporaryDirectory()
    ])
  }

  private func waitForServer(attempt: Int) {
    guard attempt < 120 else { showError("TV Setup's engine didn't start. Close the app fully and open it again."); return }
    var request = URLRequest(url: URL(string: "http://127.0.0.1:\(port)/health")!)
    request.timeoutInterval = 2
    URLSession.shared.dataTask(with: request) { [weak self] _, response, _ in
      DispatchQueue.main.async {
        guard let self else { return }
        if (response as? HTTPURLResponse)?.statusCode == 200 { self.loadUI() }
        else { DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { self.waitForServer(attempt: attempt + 1) } }
      }
    }.resume()
  }

  private func loadUI() {
    webView.load(URLRequest(url: URL(string: "http://127.0.0.1:\(port)/?t=\(token)")!))
  }

  private func showError(_ text: String) {
    spinner.stopAnimating()
    status.text = text
  }

  // ---------------------------------------------------------------- Bridge (same API as Android)
  private static let bridgeScript = """
  (function () {
    var post = function (msg) { try { window.webkit.messageHandlers.tvsetup.postMessage(msg); } catch (e) {} };
    window.__tvsetupWifiIp = window.__tvsetupWifiIp || "";
    window.TVSetupIOS = true;
    window.AndroidBridge = {
      getWifiIp: function () { return window.__tvsetupWifiIp || ""; },
      keepScreenOn: function (on) { post({ type: "keepScreenOn", on: !!on }); },
      copyText: function (text) { post({ type: "copyText", text: String(text == null ? "" : text) }); },
      openLogin: function (url) { post({ type: "openUrl", url: String(url) }); },
      saveFile: function (name, text) { post({ type: "saveFile", name: String(name), text: String(text) }); }
    };
  })();
  """

  private func pushWifiIp() {
    let ip = Self.wifiIPv4() ?? ""
    webView?.evaluateJavaScript("window.__tvsetupWifiIp = \"\(ip)\";", completionHandler: nil)
  }

  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
    guard let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
    switch type {
    case "keepScreenOn":
      UIApplication.shared.isIdleTimerDisabled = (body["on"] as? Bool) ?? false
    case "copyText":
      UIPasteboard.general.string = body["text"] as? String ?? ""
    case "openUrl":
      if let text = body["url"] as? String, let url = URL(string: text) { openInApp(url) }
    case "saveFile":
      saveFile(name: body["name"] as? String ?? "tvsetup.json", text: body["text"] as? String ?? "")
    default:
      break
    }
  }

  // Sign-in pages open inside the app (Safari view), so TV Setup's engine keeps running and the
  // Samsung sign-in can hand its result back to it on this iPad.
  private func openInApp(_ url: URL) {
    guard url.scheme == "http" || url.scheme == "https" else { UIApplication.shared.open(url); return }
    let safari = SFSafariViewController(url: url)
    safari.preferredControlTintColor = UIColor(red: 62 / 255, green: 123 / 255, blue: 250 / 255, alpha: 1)
    safari.modalPresentationStyle = .pageSheet
    present(safari, animated: true)
  }

  // Saved into the app's folder (Files → On My iPad → TV Setup), then offered to share.
  private func saveFile(name: String, text: String) {
    let safeName = (name as NSString).lastPathComponent
    let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
    let file = docs.appendingPathComponent(safeName.isEmpty ? "tvsetup.json" : safeName)
    do { try text.data(using: .utf8)?.write(to: file, options: .atomic) } catch { return }
    let share = UIActivityViewController(activityItems: [file], applicationActivities: nil)
    share.popoverPresentationController?.sourceView = view
    share.popoverPresentationController?.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1)
    share.popoverPresentationController?.permittedArrowDirections = []
    present(share, animated: true)
  }

  // ---------------------------------------------------------------- Web view
  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    pushWifiIp()
    spinner.stopAnimating()
    status.isHidden = true
    webView.isHidden = false
  }

  // Only TV Setup's own pages load in the web view; any other link opens in a Safari view.
  func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    guard let url = navigationAction.request.url else { decisionHandler(.allow); return }
    let local = (url.host == "127.0.0.1" || url.host == "localhost") && url.port == port
    if local || url.scheme == "about" || url.scheme == "blob" || url.scheme == "data" { decisionHandler(.allow); return }
    decisionHandler(.cancel)
    openInApp(url)
  }

  // window.open(...) from the UI.
  func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
    if let url = navigationAction.request.url { openInApp(url) }
    return nil
  }

  func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
    let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
    alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
    present(alert, animated: true)
  }

  func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
    let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
    alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
    alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
    present(alert, animated: true)
  }

  // The engine stops if iOS reclaims the web content process; reload the UI when that happens.
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { loadUI() }

  // ---------------------------------------------------------------- Wi-Fi address
  static func wifiIPv4() -> String? {
    var address: String?
    var fallback: String?
    var ifaddr: UnsafeMutablePointer<ifaddrs>?
    guard getifaddrs(&ifaddr) == 0, let first = ifaddr else { return nil }
    defer { freeifaddrs(ifaddr) }
    for pointer in sequence(first: first, next: { $0.pointee.ifa_next }) {
      let interface = pointer.pointee
      guard let addr = interface.ifa_addr, addr.pointee.sa_family == UInt8(AF_INET) else { continue }
      let name = String(cString: interface.ifa_name)
      var host = [CChar](repeating: 0, count: Int(NI_MAXHOST))
      getnameinfo(addr, socklen_t(addr.pointee.sa_len), &host, socklen_t(host.count), nil, 0, NI_NUMERICHOST)
      let ip = String(cString: host)
      if name == "en0" { address = ip }
      else if fallback == nil, name.hasPrefix("en"), !ip.hasPrefix("169.254.") { fallback = ip }
    }
    return address ?? fallback
  }
}
