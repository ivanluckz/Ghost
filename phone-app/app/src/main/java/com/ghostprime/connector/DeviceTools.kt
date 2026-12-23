package com.ghostprime.connector

import android.content.Context
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import android.media.AudioManager
import android.os.BatteryManager
import android.view.KeyEvent
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

// Switches that work at once, without opening an app, and that are harmless enough for a locked phone.
object DeviceTools {
    val ACTIONS = listOf("flashlight_on", "flashlight_off", "play_pause", "next_track", "previous_track", "volume_up", "volume_down", "mute", "unmute", "time_and_battery")

    fun run(c: Context, action: String): String {
        val audio = c.getSystemService(AudioManager::class.java)
        fun key(k: Int) { for (a in listOf(KeyEvent.ACTION_DOWN, KeyEvent.ACTION_UP)) audio.dispatchMediaKeyEvent(KeyEvent(a, k)) }
        fun volume(d: Int) = audio.adjustStreamVolume(AudioManager.STREAM_MUSIC, d, AudioManager.FLAG_SHOW_UI)
        when (action) {
            "flashlight_on", "flashlight_off" -> {
                val cm = c.getSystemService(CameraManager::class.java)
                val id = cm.cameraIdList.firstOrNull { cm.getCameraCharacteristics(it).get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true }
                    ?: throw IllegalStateException("This phone has no flashlight.")
                cm.setTorchMode(id, action == "flashlight_on")
            }
            "play_pause" -> key(KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE)
            "next_track" -> key(KeyEvent.KEYCODE_MEDIA_NEXT)
            "previous_track" -> key(KeyEvent.KEYCODE_MEDIA_PREVIOUS)
            "volume_up" -> repeat(2) { volume(AudioManager.ADJUST_RAISE) }
            "volume_down" -> repeat(2) { volume(AudioManager.ADJUST_LOWER) }
            "mute" -> volume(AudioManager.ADJUST_MUTE)
            "unmute" -> volume(AudioManager.ADJUST_UNMUTE)
            "time_and_battery" -> return "It is ${SimpleDateFormat("EEEE d MMMM yyyy, HH:mm", Locale.ENGLISH).format(Date())}. Battery ${
                c.getSystemService(BatteryManager::class.java).getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)}%."
            else -> throw IllegalArgumentException("action must be one of ${ACTIONS.joinToString(", ")}")
        }
        return "Done."
    }
}
