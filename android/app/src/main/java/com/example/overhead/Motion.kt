package com.example.overhead

import android.content.Context
import android.hardware.GeomagneticField
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager

/** Which way the phone is pointing, for the "Point me to it" arrow. */
class Motion(context: Context) : SensorEventListener {
    private val manager = context.getSystemService(SensorManager::class.java)
    // Combines the compass, gyroscope and accelerometer into one steady reading.
    private val sensor: Sensor? = manager.getDefaultSensor(Sensor.TYPE_ROTATION_VECTOR)
    private var send: ((String, Float) -> Unit)? = null
    private var north = 0f
    private val matrix = FloatArray(9)

    val available get() = sensor != null

    /** Start sending (matrix, correction). The matrix turns device axes into east, magnetic north,
     *  up; the correction in degrees turns magnetic north at (lat, lon) into true north. */
    fun start(lat: Double, lon: Double, onReading: (String, Float) -> Unit) {
        stop()
        north = GeomagneticField(lat.toFloat(), lon.toFloat(), 0f, System.currentTimeMillis()).declination
        send = onReading
        sensor?.let { manager.registerListener(this, it, 33_000) }   // about 30 readings a second
    }

    fun stop() {
        manager.unregisterListener(this)
        send = null
    }

    override fun onSensorChanged(event: SensorEvent) {
        SensorManager.getRotationMatrixFromVector(matrix, event.values)
        send?.invoke(matrix.joinToString(","), north)
    }

    override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}
}
