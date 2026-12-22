import SwiftUI

/// What the widget draws, in the web app's colours.
struct PlaneWidgetContent: View {
    let glance: Glance?
    let now: Date
    let wide: Bool

    static let background = LinearGradient(
        colors: [Color(red: 0.09, green: 0.14, blue: 0.24), Color(red: 11 / 255, green: 18 / 255, blue: 32 / 255)],
        startPoint: .top, endPoint: .bottom)
    private static let accent = Color(red: 0.310, green: 0.820, blue: 0.647)
    private static let muted = Color.white.opacity(0.62)

    var body: some View {
        Group {
            if wide {
                HStack(spacing: 14) {
                    plane
                    Rectangle().fill(.white.opacity(0.14)).frame(width: 1)
                    VStack(spacing: 2) {
                        Text(count).font(.system(size: 40, weight: .bold, design: .rounded)).foregroundColor(Self.accent)
                            .lineLimit(1).minimumScaleFactor(0.5)
                        Text("today").font(.caption).foregroundColor(Self.muted)
                        Spacer(minLength: 0)
                        updated.multilineTextAlignment(.center)
                    }
                    .frame(width: 84)
                }
            } else {
                VStack(alignment: .leading, spacing: 0) {
                    plane
                    HStack(alignment: .firstTextBaseline, spacing: 4) {
                        Text(count).font(.system(.title3, design: .rounded).bold()).foregroundColor(Self.accent)
                        Text("today").font(.caption).foregroundColor(Self.muted)
                        Spacer(minLength: 0)
                    }
                    updated
                }
            }
        }
        .foregroundColor(.white)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    /// The last plane overhead, filling the space it's given.
    private var plane: some View {
        VStack(alignment: .leading, spacing: 2) {
            Label("Last overhead", systemImage: "airplane").font(.caption2.weight(.semibold)).foregroundColor(Self.accent)
            if let last = glance?.last {
                Text(last.name).font(.title3.bold()).lineLimit(1).minimumScaleFactor(0.6)
                Text(last.kind).font(.caption).lineLimit(wide ? 2 : 1).minimumScaleFactor(0.8)
                Text([last.date.short(asOf: now), last.alt].filter { !$0.isEmpty }.joined(separator: " · "))
                    .font(.caption).foregroundColor(Self.muted).lineLimit(1).minimumScaleFactor(0.7)
            } else {
                Text(glance == nil ? "Open Overhead to start watching" : "No planes yet").font(.subheadline.weight(.medium))
            }
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// A dash when the app hasn't run today, because the real number isn't known.
    private var count: String { glance?.count(on: now).map(String.init) ?? "–" }

    @ViewBuilder private var updated: some View {
        if let glance {
            Text("As of \(glance.date.short(asOf: now))").font(.system(size: 10)).foregroundColor(Self.muted).lineLimit(1)
                .minimumScaleFactor(0.8)
        }
    }
}
