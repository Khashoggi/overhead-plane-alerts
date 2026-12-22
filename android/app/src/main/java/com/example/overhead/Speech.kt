package com.example.overhead

import android.content.Context
import android.speech.tts.TextToSpeech
import java.util.Locale

/** Reads alerts aloud. Android's WebView has no speech of its own, so this uses the phone's voice. */
class Speech(private val context: Context) {
    private var voice: TextToSpeech? = null
    private var ready = false
    // Text that arrived while the voice was still loading.
    private val waiting = mutableListOf<String>()

    /** Say something after anything already being said. The voice loads on first use. */
    @Synchronized
    fun say(text: String) {
        if (ready) {
            voice?.speak(text, TextToSpeech.QUEUE_ADD, null, text.hashCode().toString())
            return
        }
        waiting.add(text)
        if (voice == null) voice = TextToSpeech(context) { status -> loaded(status == TextToSpeech.SUCCESS) }
    }

    @Synchronized
    private fun loaded(ok: Boolean) {
        ready = ok
        if (ok) {
            voice?.language = Locale.US
            waiting.toList().also { waiting.clear() }.forEach { say(it) }
        } else {
            // No voice engine on this phone: drop what was queued, and try again next time.
            waiting.clear()
            voice = null
        }
    }

    @Synchronized
    fun close() {
        voice?.shutdown()
        voice = null
        ready = false
    }
}
