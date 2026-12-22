import AVFoundation
import SwiftUI
import WebKit

/// Reads alerts aloud with the system voice.
final class SpeechBridge {
    static let shared = SpeechBridge()
    private let voice = AVSpeechSynthesizer()

    func speak(_ text: String) {
        #if os(iOS)
        // Speak even with the ring switch on silent (the person turned this on), and lower
        // any music for a moment instead of stopping it.
        try? AVAudioSession.sharedInstance().setCategory(.playback, options: [.duckOthers, .interruptSpokenAudioAndMixWithOthers])
        voice.usesApplicationAudioSession = true
        #endif
        let utterance = AVSpeechUtterance(string: text)
        utterance.voice = AVSpeechSynthesisVoice(language: "en-US")
        voice.speak(utterance)
    }
}

/// Opens the system share sheet for a file the page made (a share card or a CSV export).
enum ShareBridge {
    /// Writes the file to the temporary folder, then offers it. Only the last part of the name is used.
    static func share(name: String, base64: String, from view: WKWebView) {
        guard let data = Data(base64Encoded: base64) else { return }
        let file = FileManager.default.temporaryDirectory.appendingPathComponent((name as NSString).lastPathComponent)
        do { try data.write(to: file, options: .atomic) } catch { return }
        #if os(iOS)
        // Present from whatever is on top, or the sheet wouldn't appear.
        var top = view.window?.rootViewController
        while let next = top?.presentedViewController { top = next }
        let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
        // iPad shows the sheet as a popover and needs somewhere to anchor it.
        sheet.popoverPresentationController?.sourceView = view
        sheet.popoverPresentationController?.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1)
        top?.present(sheet, animated: true)
        #else
        let middle = NSRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1)
        NSSharingServicePicker(items: [file]).show(relativeTo: middle, of: view, preferredEdge: .minY)
        #endif
    }
}
