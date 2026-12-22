import SwiftUI
import WidgetKit

/// The Home Screen widget: the last plane overhead and today's count. It only shows what the
/// app last saved; iOS suspends the app soon after it's closed, so it also says how old that is.
@main
struct PlaneWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "PlaneWidget", provider: PlaneProvider()) { entry in
            PlaneWidgetView(entry: entry)
        }
        .configurationDisplayName("Last plane overhead")
        .description("The last plane that flew over you, and how many have today.")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}

struct PlaneEntry: TimelineEntry {
    let date: Date
    let glance: Glance?
}

struct PlaneProvider: TimelineProvider {
    /// Example shown in the widget gallery before the app has seen any planes.
    private static let sample = Glance(json: """
        {"state":"live","t":\(Date().timeIntervalSince1970 * 1000),"today":12,"near":[],
         "last":{"t":\(Date().timeIntervalSince1970 * 1000),"name":"UAL1175","kind":"Boeing 737-800","alt":"4,000 ft"}}
        """)

    func placeholder(in context: Context) -> PlaneEntry { PlaneEntry(date: Date(), glance: Self.sample) }

    func getSnapshot(in context: Context, completion: @escaping (PlaneEntry) -> Void) {
        let saved = GlanceStore.load()
        completion(PlaneEntry(date: Date(), glance: context.isPreview && saved?.last == nil ? Self.sample : saved))
    }

    /// One entry for now and one for midnight, when today's count stops being today's.
    /// The app asks for a new timeline whenever something changes.
    func getTimeline(in context: Context, completion: @escaping (Timeline<PlaneEntry>) -> Void) {
        let now = Date(), glance = GlanceStore.load()
        let midnight = Calendar.current.nextDate(after: now, matching: DateComponents(hour: 0), matchingPolicy: .nextTime)
        completion(Timeline(entries: [now, midnight].compactMap { $0 }.map { PlaneEntry(date: $0, glance: glance) },
                            policy: .never))
    }
}

struct PlaneWidgetView: View {
    let entry: PlaneEntry
    @Environment(\.widgetFamily) private var family

    var body: some View {
        let content = PlaneWidgetContent(glance: entry.glance, now: entry.date, wide: family == .systemMedium)
        if #available(iOS 17.0, *) {
            content.containerBackground(for: .widget) { PlaneWidgetContent.background }   // iOS adds the margins
        } else {
            content.padding(16).background(PlaneWidgetContent.background)
        }
    }
}
