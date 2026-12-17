import Foundation
import UserNotifications

/// Native notifications for the web app: the page's Notification API is mapped onto these.
final class NotificationBridge: NSObject, UNUserNotificationCenterDelegate {
    /// One instance for the whole app; it is also the notification center's delegate.
    static let shared = NotificationBridge()
    /// "default", "granted" or "denied", in the web Notification API's terms.
    private(set) var status = "default"

    /// Called at launch: become the delegate (to handle taps and foreground alerts) and read the current permission.
    func setUp() {
        UNUserNotificationCenter.current().delegate = self
        refresh()
    }

    /// Re-read the permission from the system and translate it to the web's terms.
    /// The optional callback gets the new value on the main thread.
    func refresh(_ done: ((String) -> Void)? = nil) {
        UNUserNotificationCenter.current().getNotificationSettings { settings in
            let value: String
            switch settings.authorizationStatus {
            case .authorized, .provisional: value = "granted"
            case .denied: value = "denied"
            default: value = "default"
            }
            DispatchQueue.main.async {
                self.status = value
                done?(value)
            }
        }
    }

    /// Show the system permission prompt (only appears once; later calls just report the answer).
    func requestPermission(_ done: @escaping (String) -> Void) {
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { _, _ in
            self.refresh(done)
        }
    }

    /// Post an alert right away (no trigger). The flight link is stored so a tap can open it.
    func notify(title: String, body: String, url: String?) {
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.sound = .default
        if let url { content.userInfo = ["url": url] }
        let request = UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil)
        UNUserNotificationCenter.current().add(request)
    }

    // Show alerts even while the app is open.
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .list, .sound])
    }

    // Tapping an alert opens the flight on the live map.
    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                withCompletionHandler completionHandler: @escaping () -> Void) {
        if let s = response.notification.request.content.userInfo["url"] as? String, let url = URL(string: s) {
            DispatchQueue.main.async { openExternally(url) }
        }
        completionHandler()
    }
}
