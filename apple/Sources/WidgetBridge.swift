#if os(iOS)
import WidgetKit

/// Passes each update from the page to the Home Screen widget.
enum WidgetBridge {
    /// What the widget was last asked to draw.
    private static var shown: (last: Glance.Last?, today: Int)?

    /// Save every update, but redraw the widget only when what it shows has changed.
    static func update(_ glance: Glance) {
        GlanceStore.save(glance)
        if let shown, shown.last == glance.last, shown.today == glance.today { return }
        shown = (glance.last, glance.today)
        reload()
    }

    static func reload() { WidgetCenter.shared.reloadAllTimelines() }
}
#endif
