package com.example.overhead

import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.database.MatrixCursor
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.OpenableColumns
import android.util.Base64
import java.io.File
import java.io.FileNotFoundException

/**
 * Hands share cards and CSV exports to the app picked in the share sheet. Android won't pass plain
 * file paths between apps, and its ready-made FileProvider needs a library this app doesn't use.
 */
class ShareProvider : ContentProvider() {
    companion object {
        private fun folder(context: Context) = File(context.cacheDir, "share").apply { mkdirs() }

        /** Save a file the page made and return the address to share, or null if it can't be read. */
        fun save(context: Context, name: String, base64: String): Uri? {
            val safe = name.replace(Regex("[^A-Za-z0-9._-]"), "_").trimStart('.').ifEmpty { "overhead" }
            return try {
                File(folder(context), safe).writeBytes(Base64.decode(base64, Base64.DEFAULT))
                Uri.parse("content://${context.packageName}.share/$safe")
            } catch (e: Exception) {
                null
            }
        }
    }

    override fun onCreate() = true

    // Only the last part of the address is used, so nothing outside the share folder can be opened.
    private fun file(uri: Uri): File {
        val f = File(folder(context!!), File(uri.lastPathSegment.orEmpty()).name)
        if (!f.isFile) throw FileNotFoundException(uri.toString())
        return f
    }

    override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor =
        ParcelFileDescriptor.open(file(uri), ParcelFileDescriptor.MODE_READ_ONLY)

    override fun getType(uri: Uri): String = if (uri.toString().endsWith(".csv")) "text/csv" else "image/png"

    /** Name and size, which receiving apps ask for before opening the file. */
    override fun query(uri: Uri, projection: Array<out String>?, selection: String?, args: Array<out String>?, sort: String?): Cursor {
        val f = file(uri)
        val columns = projection ?: arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE)
        return MatrixCursor(columns).apply {
            addRow(columns.map { if (it == OpenableColumns.DISPLAY_NAME) f.name else if (it == OpenableColumns.SIZE) f.length() else null })
        }
    }

    // Read-only: nothing can be added, changed or deleted through here.
    override fun insert(uri: Uri, values: ContentValues?): Uri? = null
    override fun update(uri: Uri, values: ContentValues?, selection: String?, args: Array<out String>?) = 0
    override fun delete(uri: Uri, selection: String?, args: Array<out String>?) = 0
}
