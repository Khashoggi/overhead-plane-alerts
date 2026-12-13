import CoreLocation

/// Native location for the web app's "Use my current location" button.
final class LocationBridge: NSObject, CLLocationManagerDelegate {
    static let shared = LocationBridge()
    private let manager = CLLocationManager()
    private var pending: [(Result<CLLocation, Error>) -> Void] = []

    override init() {
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyHundredMeters
    }

    func request(_ done: @escaping (Result<CLLocation, Error>) -> Void) {
        pending.append(done)
        switch manager.authorizationStatus {
        case .notDetermined: manager.requestWhenInUseAuthorization()
        case .denied, .restricted: finish(.failure(Self.error("Location access is off for Overhead. Turn it on in Settings, or type your latitude and longitude.")))
        default: manager.requestLocation()
        }
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        guard !pending.isEmpty else { return }
        switch manager.authorizationStatus {
        case .notDetermined: break
        case .denied, .restricted: finish(.failure(Self.error("Location access was not allowed.")))
        default: manager.requestLocation()
        }
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        if let loc = locations.last { finish(.success(loc)) }
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        finish(.failure(error))
    }

    private func finish(_ result: Result<CLLocation, Error>) {
        let callbacks = pending
        pending = []
        callbacks.forEach { $0(result) }
    }

    private static func error(_ text: String) -> Error {
        NSError(domain: "Overhead", code: 1, userInfo: [NSLocalizedDescriptionKey: text])
    }
}
