import SwiftUI
import AppKit
@MainActor func shot(_ g: Glance?, _ now: Date, _ wide: Bool) -> some View {
  let s = wide ? CGSize(width: 338, height: 158) : CGSize(width: 158, height: 158)
  return PlaneWidgetContent(glance: g, now: now, wide: wide).padding(16).frame(width: s.width, height: s.height)
    .background(PlaneWidgetContent.background).clipShape(RoundedRectangle(cornerRadius: 22))
}
@MainActor func go() {
  let now = Date(), t = now.timeIntervalSince1970*1000
  let g = Glance(json: "{\"state\":\"live\",\"t\":\(t),\"today\":128,\"near\":[],\"last\":{\"t\":\(t),\"name\":\"UAL1175\",\"kind\":\"McDonnell Douglas MD-80 Super\",\"alt\":\"14,000 ft\"}}")
  let z = Glance(json: "{\"state\":\"live\",\"t\":\(t),\"today\":0,\"near\":[],\"last\":null}")
  let v = VStack { HStack { shot(g, now, false); shot(g, now, true) }
    HStack { shot(g, now+86400, false); shot(z, now, true) }; HStack { shot(nil, now, false); shot(nil, now, true) } }.padding().background(.gray)
  let r = ImageRenderer(content: v); r.scale = 2
  let rep = NSBitmapImageRep(cgImage: r.cgImage!)
  try! rep.representation(using: .jpeg, properties: [.compressionFactor: 0.7])!.write(to: URL(fileURLWithPath: "widget.jpg"))
}
MainActor.assumeIsolated { go() }
