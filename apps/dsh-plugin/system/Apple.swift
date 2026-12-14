import CryptoKit
import Foundation
import Security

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

@_cdecl("ac_system")
public func systemCall(_ input: UnsafePointer<CChar>) -> UnsafeMutablePointer<CChar>? {
    autoreleasepool {
        do {
            guard let args = try JSONSerialization.jsonObject(with: Data(String(cString: input).utf8)) as? [String: Any],
                  let op = args["op"] as? String else { throw failure("请求无效") }
            let result: [String: Any]
            switch op {
            case "create", "get", "sign": result = try deviceKey(op, args)
            default: throw failure("不支持的操作")
            }
            return strdup(String(decoding: try JSONSerialization.data(withJSONObject: result), as: UTF8.self))
        } catch {
            let data = try? JSONSerialization.data(withJSONObject: ["error": error.localizedDescription])
            return strdup(String(decoding: data ?? Data("{}".utf8), as: UTF8.self))
        }
    }
}
