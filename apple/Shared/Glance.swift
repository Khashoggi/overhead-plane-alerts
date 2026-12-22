import Foundation

/// The at-a-glance summary app.js sends after every update (see glanceOf in app.js).
/// The iPhone widget and the Mac menu bar both draw from it.
struct Glance: Codable, Equatable {
    /// A plane in the air near you now.
    struct Plane: Codable, Equatable {
        var name: String        // callsign, or tail number
        var kind: String        // "Boeing 737-800"
        var alt: String         // "4,000 ft ↑"
        var dist: Double        // nautical miles
        var dir: String         // compass direction from you, "NE"
        var overhead: Bool
        var link: String        // live map

        var place: String { String(format: "%.1f nm %@", dist, dir) }
    }
    /// The most recent plane that flew overhead.
    struct Last: Codable, Equatable {
        var t: Double           // milliseconds since 1970
        var name: String
        var kind: String
        var alt: String         // empty if unknown

        var date: Date { Date(timeIntervalSince1970: t / 1000) }
    }

    var state: String           // "live", "paused" or "error"
    var t: Double               // when this was made, milliseconds since 1970
    var today: Int
    var last: Last?
    var near: [Plane]           // nearest first

    var date: Date { Date(timeIntervalSince1970: t / 1000) }

    init?(json: String) {
        guard let value = try? JSONDecoder().decode(Glance.self, from: Data(json.utf8)) else { return nil }
        self = value
    }

    /// Planes overhead on the day of `now`, or nil if the app hasn't run that day, so the
    /// number is unknown rather than zero.
    func count(on now: Date) -> Int? {
        Calendar.current.isDate(date, inSameDayAs: now) ? today : nil
    }
}

extension Date {
    /// "3:42 PM" if this is the same day as `now`, otherwise "Dec 21".
    func short(asOf now: Date) -> String {
        Calendar.current.isDate(self, inSameDayAs: now)
            ? formatted(date: .omitted, time: .shortened)
            : formatted(.dateTime.month(.abbreviated).day())
    }
}

#if os(iOS)
/// Where the iPhone app leaves the summary for its widget: a file in the App Group folder,
/// the only place both can reach.
enum GlanceStore {
    /// nil if the App Group isn't set up in signing.
    private static var file: URL? {
        // The widget's identifier is the app's plus ".widget"; the group is named after the app.
        var id = Bundle.main.bundleIdentifier ?? ""
        if id.hasSuffix(".widget") { id.removeLast(".widget".count) }
        return FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: "group." + id)?
            .appendingPathComponent("glance.json")
    }
    static func save(_ glance: Glance) {
        guard let file, let data = try? JSONEncoder().encode(glance) else { return }
        // Readable while the phone is locked, since iOS may redraw widgets then.
        try? data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }
    static func load() -> Glance? {
        guard let file, let data = try? Data(contentsOf: file) else { return nil }
        return try? JSONDecoder().decode(Glance.self, from: data)
    }
}
#endif
