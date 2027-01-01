// Render the repository's own vector at the size required by the asset catalog.
import AppKit
import Foundation
import ImageIO
import UniformTypeIdentifiers

let catalog = URL(fileURLWithPath: "Generated/Brand.xcassets")
let dir = catalog.appendingPathComponent("AppIcon.appiconset")
try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
let metadata: [String: Any] = ["version": 1, "author": "xcode"]
func write(_ obj: [String: Any], _ path: URL) throws {
  try JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys, .prettyPrinted])
    .write(to: path.appendingPathComponent("Contents.json"))
}
try write(["info": metadata], catalog)
try write(
  [
    "info": metadata,
    "images": [
      ["size": "1024x1024", "filename": "Bellmark.png", "platform": "ios", "idiom": "universal"]
    ],
  ], dir)
guard let image = NSImage(contentsOfFile: "../../static/assets/bell.svg"),
  let bitmap = CGContext(
    data: nil, width: 1024, height: 1024, bitsPerComponent: 8, bytesPerRow: 4096,
    space: CGColorSpace(name: CGColorSpace.sRGB)!,
    bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
else {
  fatalError("Missing bell.svg or graphics context")
}
let graphics = NSGraphicsContext(cgContext: bitmap, flipped: false)
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = graphics
NSColor(srgbRed: 18 / 255, green: 62 / 255, blue: 55 / 255, alpha: 1).setFill()
let frame = NSRect(x: 0, y: 0, width: 1024, height: 1024)
frame.fill()
image.draw(in: frame)
NSGraphicsContext.restoreGraphicsState()
let url = dir.appendingPathComponent("Bellmark.png")
guard let png = bitmap.makeImage(),
  let target = CGImageDestinationCreateWithURL(
    url as CFURL, UTType.png.identifier as CFString, 1, nil)
else {
  fatalError("Cannot render app icon")
}
CGImageDestinationAddImage(target, png, nil)
guard CGImageDestinationFinalize(target) else { fatalError("Cannot write icon") }
