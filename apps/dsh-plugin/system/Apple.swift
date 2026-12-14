import CryptoKit
import AppKit
import WebKit

// The private key never leaves Secure Enclave. Node persists the opaque
// representation next to the plugin's other encrypted credentials.
private func failure(_ message: String) -> Error {
    NSError(domain: "AgentConnect", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
}
private func deviceKey(_ op: String, _ args: [String: Any]) throws -> [String: Any] {
    typealias Key = SecureEnclave.P256.Signing.PrivateKey
    guard SecureEnclave.isAvailable else { throw failure("此 Mac 不支持 Codex 所需的安全隔区") }
    let key: Key
    if op == "create" {
        var error: Unmanaged<CFError>?
        guard let control = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly, .privateKeyUsage, &error)
        else { throw failure("无法创建密钥访问策略") }
        key = try Key(accessControl: control)
    } else {
        guard let blob = args["sealed"] as? String, let data = Data(base64Encoded: blob) else { throw failure("设备密钥无效") }
        key = try Key(dataRepresentation: data)
    }
    if op == "sign" {
        guard let value = args["payload"] as? String, let bytes = Data(base64Encoded: value), bytes.count <= 16384,
              let body = try JSONSerialization.jsonObject(with: bytes) as? [String: Any],
              body["domain"] as? String == "codex-device-key-sign-payload/v1" else { throw failure("无效设备签名请求") }
        return ["signatureDerBase64": try key.signature(for: bytes).derRepresentation.base64EncodedString()]
    }
    return ["sealed": key.dataRepresentation.base64EncodedString(),
            "publicKeySpkiDerBase64": key.publicKey.derRepresentation.base64EncodedString()]
}

// Transient official sign-in surface. Only this nonpersistent WebKit session
// is accessible. No access to a user's existing browser or SSO cookie store.
@MainActor private final class Login {
    static let shared = Login()
    private var window: NSWindow?
    private var view: WKWebView?
    private var cookies: [[String: Any]] = []
    private var reading = false
    private var owner = ""
    func run(_ op: String, _ args: [String: Any]) throws -> [String: Any] {
        guard let id = args["id"] as? String, !id.isEmpty else { throw failure("缺少登录标识") }
        if op == "open" {
            guard view == nil else { throw failure("已有登录正在进行") }
            owner = id
            let show = args["show"] as? Bool == true
            if show { _ = NSApplication.shared }
            let config = WKWebViewConfiguration()
            config.websiteDataStore = .nonPersistent()
            let web = WKWebView(frame: NSRect(x: 0, y: 0, width: 720, height: 820), configuration: config)
            web.customUserAgent = args["ua"] as? String
            view = web
            if show {
                let w = NSWindow(contentRect: web.frame, styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
                w.title = "登录 Qoder 在线"; w.contentView = web; w.isReleasedWhenClosed = false
                window = w; w.center(); w.makeKeyAndOrderFront(nil)
                NSApp.activate()
            }
            let group = DispatchGroup()
            for row in args["cookies"] as? [[String: String]] ?? [] {
                guard let name = row["name"], let value = row["value"], let domain = row["domain"],
                      ["qoder.com", ".qoder.com"].contains(domain), name != "qoder_mobile_device_id" else { continue }
                let props: [HTTPCookiePropertyKey: Any] = [.name: name, .value: value, .domain: domain, .path: row["path"] ?? "/", .secure: "TRUE", HTTPCookiePropertyKey("HttpOnly"): "TRUE"]
                if let cookie = HTTPCookie(properties: props) {
                    group.enter()
                    config.websiteDataStore.httpCookieStore.setCookie(cookie) { group.leave() }
                }
            }
            group.notify(queue: .main) { [weak web] in
                if let web, self.view === web { web.load(URLRequest(url: URL(string: "https://qoder.com/m/sessions")!)) }
            }
            return [:]
        }
        guard id == owner, let web = view else { throw failure("登录已结束") }
        if op == "close" {
            window?.close(); window = nil; web.stopLoading(); view = nil
            cookies.removeAll(); reading = false; owner = ""
            return [:]
        }
        // The DSH Node host owns the event loop. Pump only during login.
        CFRunLoopRunInMode(.defaultMode, 0.0005, true)
        if window != nil {
            for _ in 0..<8 {
                guard let e = NSApp.nextEvent(matching: .any, until: .distantPast, inMode: .default, dequeue: true) else { break }
                NSApp.sendEvent(e)
            }
            NSApp.updateWindows()
        }
        if args["read"] as? Bool == true && !reading {
            reading = true
            web.configuration.websiteDataStore.httpCookieStore.getAllCookies { [weak web] values in
                guard self.view === web, self.owner == id else { return }
                self.reading = false
                self.cookies = values.compactMap { c -> [String: Any]? in
                    guard ["qoder.com",".qoder.com"].contains(c.domain), c.name != "qoder_mobile_device_id" else { return nil }
                    return ["domain": c.domain, "name": c.name, "value": c.value, "path": c.path, "expires": c.expiresDate?.timeIntervalSinceReferenceDate ?? 0, "secure": c.isSecure, "httpOnly": c.isHTTPOnly]
                }
            }
        }
        return ["closed": window?.isVisible == false, "cookies": args["read"] as? Bool == true ? cookies : []]
    }
}

@_cdecl("ac_system")
public func systemCall(_ input: UnsafePointer<CChar>) -> UnsafeMutablePointer<CChar>? {
    autoreleasepool {
        do {
            guard let args = try JSONSerialization.jsonObject(with: Data(String(cString: input).utf8)) as? [String: Any],
                  let op = args["op"] as? String else { throw failure("请求无效") }
            let result: [String: Any]
            switch op {
            case "create", "get", "sign": result = try deviceKey(op, args)
            case "open", "poll", "close":
                guard Thread.isMainThread else { throw failure("Qoder 登录需要 DSH 主线程") }
                result = try MainActor.assumeIsolated { try Login.shared.run(op, args) }
            default: throw failure("不支持的操作")
            }
            return strdup(String(decoding: try JSONSerialization.data(withJSONObject: result), as: UTF8.self))
        } catch {
            let data = try? JSONSerialization.data(withJSONObject: ["error": error.localizedDescription])
            return strdup(String(decoding: data ?? Data("{}".utf8), as: UTF8.self))
        }
    }
}
