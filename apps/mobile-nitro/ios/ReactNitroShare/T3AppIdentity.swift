import Foundation

enum T3AppIdentity {
  static let appGroup = appGroup(in: .main)
  static let apsEnvironment = apsEnvironment(in: .main)

  static func appGroup(in bundle: Bundle) -> String {
    if let groups = profileEntitlements(in: bundle)?["com.apple.security.application-groups"] as? [String],
      let group = groups.first
    {
      return group
    }
    return bundle.object(forInfoDictionaryKey: "T3AppGroup") as? String ?? "group.com.t3tools.nitrotrial"
  }

  static func apsEnvironment(in bundle: Bundle) -> String? {
    switch profileEntitlements(in: bundle)?["aps-environment"] as? String {
    case "development": "sandbox"
    case "production": "production"
    default: nil
    }
  }

  private static func profileEntitlements(in bundle: Bundle) -> [String: Any]? {
    guard let url = bundle.url(forResource: "embedded", withExtension: "mobileprovision"),
      let data = try? Data(contentsOf: url),
      let start = data.range(of: Data("<?xml".utf8)),
      let end = data.range(of: Data("</plist>".utf8), in: start.lowerBound..<data.endIndex),
      let profile = try? PropertyListSerialization.propertyList(
        from: data.subdata(in: start.lowerBound..<end.upperBound), options: PropertyListSerialization.ReadOptions(), format: nil) as? [String: Any]
    else { return nil }
    return profile["Entitlements"] as? [String: Any]
  }
}
