#if os(iOS)
import CoreLocation
import CoreMotion

/// Which way the phone is pointing, for the "Point me to it" arrow.
///
/// The page can't use the browser's motion events here because overhead:// isn't a secure
/// origin, so this reads Core Motion and sends the page a rotation matrix 30 times a second.
final class MotionBridge {
    static let shared = MotionBridge()
    private let manager = CMMotionManager()

    /// False on devices without a compass, where the page hides the button.
    static var available: Bool {
        CMMotionManager.availableAttitudeReferenceFrames().contains(.xMagneticNorthZVertical)
    }

    /// Start sending readings. The nine numbers turn device axes into east, north, up (row by row),
    /// the layout `pointer` in extras.js expects.
    func start(_ send: @escaping ([Double]) -> Void) {
        guard Self.available else { return }
        // True north needs a location fix; Core Motion falls back to magnetic north without permission.
        let status = CLLocationManager().authorizationStatus
        let allowed = status == .authorizedWhenInUse || status == .authorizedAlways
        let hasTrue = CMMotionManager.availableAttitudeReferenceFrames().contains(.xTrueNorthZVertical)
        manager.deviceMotionUpdateInterval = 1.0 / 30
        manager.showsDeviceMovementDisplay = true   // lets iOS ask for a figure-eight if the compass needs it
        manager.startDeviceMotionUpdates(using: allowed && hasTrue ? .xTrueNorthZVertical : .xMagneticNorthZVertical, to: .main) { motion, _ in
            guard let r = motion?.attitude.rotationMatrix else { return }
            // Core Motion's matrix turns world axes (x north, y west, z up) into device axes, so
            // its columns are north, west and up as seen by the device. East is minus west.
            send([-r.m12, -r.m22, -r.m32, r.m11, r.m21, r.m31, r.m13, r.m23, r.m33])
        }
    }

    func stop() { manager.stopDeviceMotionUpdates() }
}
#endif
