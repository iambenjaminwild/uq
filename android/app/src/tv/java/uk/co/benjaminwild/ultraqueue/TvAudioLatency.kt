package uk.co.benjaminwild.ultraqueue

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTrack

/** TV-only audio output latency estimator (AudioManager properties +
 *  reflection-safe AudioTrack.getLatency) clamped to a safe 0..500 ms range. */
object TvAudioLatency {
    const val MIN_LATENCY_MS = 0
    const val MAX_LATENCY_MS = 500

    fun clampMs(raw: Int): Int = raw.coerceIn(MIN_LATENCY_MS, MAX_LATENCY_MS)

    fun estimateBufferLatencyMs(framesPerBuffer: Int, sampleRateHz: Int): Int {
        if (framesPerBuffer <= 0 || sampleRateHz <= 0) return 0
        // Double-buffered output approximation (ms)
        val ms = (framesPerBuffer.toDouble() * 2.0 / sampleRateHz.toDouble()) * 1000.0
        return clampMs(ms.toInt())
    }

    fun getOutputLatencyMs(context: Context): Int {
        val am = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return 0
        val sampleRate = am.getProperty(AudioManager.PROPERTY_OUTPUT_SAMPLE_RATE)?.toIntOrNull() ?: 48000
        val frames = am.getProperty(AudioManager.PROPERTY_OUTPUT_FRAMES_PER_BUFFER)?.toIntOrNull() ?: 0
        val propLatency = estimateBufferLatencyMs(frames, sampleRate)

        val trackLatency = try {
            val minBuf = AudioTrack.getMinBufferSize(
                sampleRate,
                AudioFormat.CHANNEL_OUT_STEREO,
                AudioFormat.ENCODING_PCM_16BIT,
            )
            if (minBuf > 0) {
                val track = AudioTrack.Builder()
                    .setAudioAttributes(
                        AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_MEDIA)
                            .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                            .build(),
                    )
                    .setAudioFormat(
                        AudioFormat.Builder()
                            .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                            .setSampleRate(sampleRate)
                            .setChannelMask(AudioFormat.CHANNEL_OUT_STEREO)
                            .build(),
                    )
                    .setBufferSizeInBytes(minBuf)
                    .setTransferMode(AudioTrack.MODE_STREAM)
                    .build()
                try {
                    val m = AudioTrack::class.java.getMethod("getLatency")
                    (m.invoke(track) as? Int) ?: 0
                } finally {
                    track.release()
                }
            } else 0
        } catch (_: Exception) { 0 }

        return clampMs(if (trackLatency > 0) trackLatency else propLatency)
    }
}
