import AuthenticationServices
import CryptoKit
import Foundation
import Security

struct ServiceError: LocalizedError {
  let status: Int
  let message: String
  var errorDescription: String? { message }
  init(_ message: String, _ status: Int = 0) {
    self.status = status
    self.message = message
  }
}

enum SecureValue {
  static func random(_ length: Int = 32) throws -> String {
    var bytes = [UInt8](repeating: 0, count: length)
    guard SecRandomCopyBytes(kSecRandomDefault, length, &bytes) == errSecSuccess else {
      throw ServiceError("Couldn’t start securely. Try again.")
    }
    return encode(Data(bytes))
  }
  static func encode(_ data: Data) -> String {
    data.base64EncodedString().replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
  }
  static func digest(_ value: String) -> String {
    encode(Data(SHA256.hash(data: Data(value.utf8))))
  }

  private static let query: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: Address.callback,
    kSecAttrAccount as String: "device-session", kSecAttrSynchronizable as String: false,
  ]
  static func load() throws -> String? {
    var search = query
    search[kSecReturnData as String] = true
    var result: CFTypeRef?
    let status = SecItemCopyMatching(search as CFDictionary, &result)
    if status == errSecItemNotFound { return nil }
    guard status == errSecSuccess, let bytes = result as? Data,
      let token = String(data: bytes, encoding: .utf8), token.utf8.count == 43
    else { throw ServiceError("Unlock your iPhone to use Bellmark.") }
    return token
  }
  static func save(_ token: String) throws {
    var item = query
    item[kSecValueData as String] = Data(token.utf8)
    item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
    let status = SecItemAdd(item as CFDictionary, nil)
    guard status == errSecSuccess else {
      throw ServiceError("Couldn’t store this sign-in in Keychain.")
    }
  }
  static func clear() { SecItemDelete(query as CFDictionary) }
}

struct Proof {
  let verifier, state: String
  init() throws {
    verifier = try SecureValue.random()
    state = try SecureValue.random()
  }
  var url: URL {
    var parts = URLComponents(
      url: Address.site.appending(path: "companion/connect"), resolvingAgainstBaseURL: false)!
    parts.queryItems = [
      .init(name: "platform", value: "ios"), .init(name: "state", value: state),
      .init(name: "challenge", value: SecureValue.digest(verifier)),
    ]
    return parts.url!
  }
  func request(_ url: URL) throws -> [String: Any] {
    let parts = URLComponents(url: url, resolvingAgainstBaseURL: false)
    guard parts?.scheme == Address.callback, parts?.host == "signin", parts?.path == "/complete",
      parts?.user == nil, parts?.password == nil, parts?.fragment == nil, parts?.port == nil,
      let items = parts?.queryItems, items.count == 2,
      items.first(where: { $0.name == "state" })?.value == state,
      let code = items.first(where: { $0.name == "code" })?.value,
      code.utf8.count == 43,
      code.range(of: "^[A-Za-z0-9_-]{43}$", options: .regularExpression) != nil
    else { throw ServiceError("Sign-in expired. Start again.") }
    return ["code": code, "verifier": verifier]
  }
}

@MainActor
final class BrowserLogin: NSObject, ASWebAuthenticationPresentationContextProviding {
  private var browser: ASWebAuthenticationSession?
  func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
    UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first
      ?? ASPresentationAnchor()
  }
  func authorize() async throws -> [String: Any] {
    let proof = try Proof()
    let response: URL = try await withCheckedThrowingContinuation { resume in
      let session = ASWebAuthenticationSession(url: proof.url, callbackURLScheme: Address.callback)
      { [weak self] url, error in
        Task { @MainActor in
          self?.browser = nil
          if let url {
            resume.resume(returning: url)
          } else if (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin {
            resume.resume(throwing: CancellationError())
          } else {
            resume.resume(
              throwing: ServiceError("Couldn’t finish Discord sign-in. Please try again."))
          }
        }
      }
      session.presentationContextProvider = self
      browser = session
      if !session.start() {
        browser = nil
        resume.resume(throwing: ServiceError("Open Bellmark in the foreground to sign in."))
      }
    }
    return try proof.request(response)
  }
}

final class NoRedirect: NSObject, URLSessionTaskDelegate {
  func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void
  ) {
    completionHandler(nil)
  }
}
enum API {
  static let session: URLSession = {
    let config = URLSessionConfiguration.ephemeral
    config.httpCookieStorage = nil
    config.httpShouldSetCookies = false
    config.urlCache = nil
    config.urlCredentialStorage = nil
    config.timeoutIntervalForRequest = 17
    config.timeoutIntervalForResource = 22
    return URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: nil)
  }()
  struct ErrorMessage: Decodable {
    let error: String
    let code: String?
  }
  // Only the service can confirm that a presented device credential is no
  // longer valid. An edge error must not erase a working Keychain entry.
  static func failure(status: Int, data: Data) -> ServiceError {
    let message = try? decode(ErrorMessage.self, data)
    if status == 401 && message?.code != "device_invalid" {
      return ServiceError("Couldn’t confirm your sign-in. Please try again.", 503)
    }
    return ServiceError(message?.error ?? "Bellmark couldn’t connect. Please try again.", status)
  }
  struct Grant: Decodable { let token: String }
  static func decode<T: Decodable>(_ type: T.Type, _ data: Data) throws -> T {
    let decoder = JSONDecoder()
    decoder.dateDecodingStrategy = .millisecondsSince1970
    return try decoder.decode(type, from: data)
  }
  /// Only refreshes are repeatable. Never silently resubmit a change,
  /// push test, sign-out or one-time sign-in after a lost reply.
  static func canRetry(_ method: String, status: Int, retryAfter: String?) -> Bool {
    method == "sync" && [429, 502, 503, 504].contains(status) && retryAfter == nil
  }

  static func call(_ method: String, token: String? = nil, body: [String: Any] = [:]) async throws
    -> Data
  {
    var request = URLRequest(url: Address.site.appending(path: "companion/v1/" + method))
    request.httpMethod = "POST"
    request.httpBody = try JSONSerialization.data(withJSONObject: body)
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.setValue("1", forHTTPHeaderField: "X-Bellmark-App")
    if let token { request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization") }
    var (data, response) = try await session.data(for: request)
    if let http = response as? HTTPURLResponse,
      canRetry(
        method, status: http.statusCode, retryAfter: http.value(forHTTPHeaderField: "Retry-After"))
    {
      try await Task.sleep(for: .milliseconds(Int.random(in: 1350...3500)))
      (data, response) = try await session.data(for: request)
    }
    guard let http = response as? HTTPURLResponse, data.count < 2_000_000 else {
      throw ServiceError("Unexpected reply. Please refresh.")
    }
    guard http.statusCode == 200 else {
      throw failure(status: http.statusCode, data: data)
    }
    return data
  }
}
