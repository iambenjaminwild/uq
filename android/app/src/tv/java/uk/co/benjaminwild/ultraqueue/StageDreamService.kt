package uk.co.benjaminwild.ultraqueue

import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.service.dreams.DreamService
import android.view.Gravity
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.TextView
import org.json.JSONArray

/** Android TV screensaver / idle attract mode (`DreamService`) displaying the
 *  cached join code, host URL, and last-known room leaderboard. Strictly local —
 *  makes zero network requests. */
class StageDreamService : DreamService() {
    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        isInteractive = false
        isFullscreen = true
        isScreenBright = false

        val prefs = getSharedPreferences("uq", Context.MODE_PRIVATE)
        val serverUrl = prefs.getString("server_url", null).orEmpty()
        val roomCode = prefs.getString("idle_room_code", "----").orEmpty()
        val leadersJson = prefs.getString("idle_leaderboard_json", "[]").orEmpty()

        val d = resources.displayMetrics.density
        val pad = (48 * d).toInt()
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(pad, pad, pad, pad)
            setBackgroundColor(Color.parseColor("#0c0914"))
        }

        val title = TextView(this).apply {
            text = "UQ STAGE"
            textSize = 52f
            typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD_ITALIC)
            setTextColor(Color.parseColor("#f4edff"))
            gravity = Gravity.CENTER
        }
        val subtitle = TextView(this).apply {
            text = if (roomCode.isNotBlank() && roomCode != "----") {
                "JOIN CODE: $roomCode"
            } else {
                "Press OK to launch karaoke"
            }
            textSize = 26f
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(Color.parseColor("#c084fc"))
            gravity = Gravity.CENTER
            setPadding(0, (12 * d).toInt(), 0, (6 * d).toInt())
        }
        val urlNote = TextView(this).apply {
            text = if (serverUrl.isNotBlank()) "${serverUrl.trimEnd('/')}/play" else "No server paired yet"
            textSize = 15f
            setTextColor(Color.parseColor("#9a8eb8"))
            gravity = Gravity.CENTER
            setPadding(0, 0, 0, (24 * d).toInt())
        }

        root.addView(title)
        root.addView(subtitle)
        root.addView(urlNote)

        val rows = parseLeaderboard(leadersJson)
        if (rows.isNotEmpty()) {
            val head = TextView(this).apply {
                text = "TONIGHT'S TOP SCORES"
                textSize = 12f
                typeface = Typeface.DEFAULT_BOLD
                setTextColor(Color.parseColor("#a78bfa"))
                gravity = Gravity.CENTER
                setPadding(0, 0, 0, (10 * d).toInt())
            }
            root.addView(head)
            for ((idx, entry) in rows.take(5).withIndex()) {
                val line = TextView(this).apply {
                    text = "${idx + 1}.  ${entry.first}  —  ${entry.second}"
                    textSize = 17f
                    setTextColor(Color.parseColor("#ece7f8"))
                    gravity = Gravity.CENTER
                    layoutParams = LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.WRAP_CONTENT,
                        ViewGroup.LayoutParams.WRAP_CONTENT,
                    ).apply { bottomMargin = (4 * d).toInt() }
                }
                root.addView(line)
            }
        }

        setContentView(root)
    }

    companion object {
        fun cacheIdleState(context: Context, roomCode: String, leaderboardJson: String) {
            context.getSharedPreferences("uq", Context.MODE_PRIVATE).edit()
                .putString("idle_room_code", roomCode.trim().uppercase())
                .putString("idle_leaderboard_json", leaderboardJson)
                .apply()
        }

        fun parseLeaderboard(raw: String): List<Pair<String, Int>> {
            return try {
                val arr = JSONArray(raw)
                buildList {
                    for (i in 0 until arr.length()) {
                        val obj = arr.optJSONObject(i) ?: continue
                        val name = obj.optString("name", "").trim()
                        val score = obj.optInt("score", -1)
                        if (name.isNotEmpty() && score >= 0) add(name to score)
                    }
                }
            } catch (_: Exception) { emptyList() }
        }
    }
}
