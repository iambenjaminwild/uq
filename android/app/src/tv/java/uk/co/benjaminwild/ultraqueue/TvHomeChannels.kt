package uk.co.benjaminwild.ultraqueue

import android.content.ContentValues
import android.media.tv.TvContract
import android.net.Uri
import android.os.Build

/** Row types published to the Android TV / Google TV Leanback home screen. */
enum class HomeChannelKind(val key: String, val displayName: String) {
    RECENTLY_SUNG("recently_sung", "Recently sung"),
    UP_NEXT("up_next", "Up next"),
    COLLECTIONS("collections", "Collections"),
}

data class HomeProgramItem(
    val id: String,
    val title: String,
    val subtitle: String,
    val posterUrl: String = "",
    val launchUri: String,
)

/** Builds Leanback home-channel rows using pure platform `TvContract` APIs
 *  (zero androidx.tvprovider dependency required). Callers invoke
 *  `ContentResolver.insert(TvContract.Channels.CONTENT_URI, ...)` when running
 *  on Android 8+ Leanback launchers. */
object TvHomeChannels {
    fun buildChannelValues(kind: HomeChannelKind, appLinkUri: String): ContentValues =
        ContentValues().apply {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                put(TvContract.Channels.COLUMN_TYPE, TvContract.Channels.TYPE_PREVIEW)
                put(TvContract.Channels.COLUMN_DISPLAY_NAME, kind.displayName)
                put(TvContract.Channels.COLUMN_INTERNAL_PROVIDER_ID, "uq_${kind.key}")
                put(TvContract.Channels.COLUMN_APP_LINK_INTENT_URI, appLinkUri)
            }
        }

    fun buildProgramValues(channelId: Long, item: HomeProgramItem): ContentValues =
        ContentValues().apply {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                put(TvContract.PreviewPrograms.COLUMN_CHANNEL_ID, channelId)
                put(TvContract.PreviewPrograms.COLUMN_TITLE, item.title)
                put(TvContract.PreviewPrograms.COLUMN_SHORT_DESCRIPTION, item.subtitle)
                put(TvContract.PreviewPrograms.COLUMN_INTERNAL_PROVIDER_ID, item.id)
                put(TvContract.PreviewPrograms.COLUMN_INTENT_URI, item.launchUri)
                if (item.posterUrl.isNotEmpty()) {
                    put(TvContract.PreviewPrograms.COLUMN_POSTER_ART_URI, Uri.parse(item.posterUrl).toString())
                }
            }
        }
}
