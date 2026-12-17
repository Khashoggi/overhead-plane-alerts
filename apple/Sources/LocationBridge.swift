import CoreLocation

/// Native location for the web app's "Use my current location" button.
///
/// The page asks for a position through a JavaScript shim (see WebView.swift); this
/// gets it from Core Location and calls back once with a location or an error.
final class LocationBridge: NSObject, CLLocationManagerDelegate {
    /// One instance for the whole app, so permission prompts and callbacks stay in one place.
    static let shared = LocationBridge()
    private let manager = CLLocationManager()
    /// Callbacks waiting for the next fix. Several requests can share one lookup.
    private var pending: [(Result<CLLocation, Error>) -> Void] = []

    override init() {
        super.init()
        manager.delegate = self
        // Roughly 100 m is plenty to place planes overhead, and is quicker and lighter on battery than GPS-level accuracy.
        manager.desiredAccuracy = kCLLocationAccuracyHundredMeters
    }

    /// Ask for a single location fix. Prompts for permission the first time; fails
    /// immediately with advice if the user has turned location off for the app.
    func request(_ done: @escaping (Result<CLLocation, Error>) -> Void) {
        pending.append(done)
        switch manager.authorizationStatus {
        case .notDetermined: manager.requestWhenInUseAuthorization()
        case .denied, .restricted: finish(.failure(Self.error("Location access is off for Overhead. Turn it on in Settings, or type your latitude and longitude.")))
        default: manager.requestLocation()
        }
    }

    /// Called after the user answers the permission prompt (and on any later change).
    /// If someone is waiting, either fetch the location now or report the refusal.
    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        guard !pending.isEmpty else { return }
        switch manager.authorizationStatus {
        case .notDetermined: break
        case .denied, .restricted: finish(.failure(Self.error("Location access was not allowed.")))
        default: manager.requestLocation()
        }
    }

    /// A fix arrived; the last one in the list is the newest.
    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        if let loc = locations.last { finish(.success(loc)) }
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        finish(.failure(error))
    }

    /// Deliver the result to every waiting callback and clear the queue.
    private func finish(_ result: Result<CLLocation, Error>) {
        let callbacks = pending
        pending = []
        callbacks.forEach { $0(result) }
    }

    /// An NSError carrying a readable message for the page to show.
    private static func error(_ text: String) -> Error {
        NSError(domain: "Overhead", code: 1, userInfo: [NSLocalizedDescriptionKey: text])
    }
}
