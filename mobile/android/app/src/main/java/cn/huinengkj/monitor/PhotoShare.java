package cn.huinengkj.monitor;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import java.io.File;
import java.io.FileNotFoundException;
import java.util.UUID;

/** An explicit, temporary camera grant for one file. There is no path mapping. */
public final class PhotoShare extends ContentProvider {
    static volatile Uri grant;
    static File file(Context c) { return new File(c.getCacheDir(), "field-capture.jpg"); }
    static Uri prepare(Context context) {
        file(context).delete();
        grant = Uri.parse("content://" + context.getPackageName() + ".capture/" + UUID.randomUUID());
        return grant;
    }
    static void revoke(Context context) {
        Uri uri = grant;
        grant = null;
        if (uri != null) context.revokeUriPermission(uri, 3);
    }
    @Override public boolean onCreate() { return true; }
    @Override public String getType(Uri uri) { return uri.equals(grant) ? "image/jpeg" : null; }
    @Override public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        if (!uri.equals(grant)) throw new FileNotFoundException();
        return ParcelFileDescriptor.open(file(getContext()), ParcelFileDescriptor.parseMode(mode));
    }
    @Override public Cursor query(Uri uri, String[] fields, String where, String[] args, String order) {
        if (!uri.equals(grant)) return null;
        String[] names = fields != null ? fields : new String[]{OpenableColumns.DISPLAY_NAME,OpenableColumns.SIZE};
        MatrixCursor result = new MatrixCursor(names, 1);
        MatrixCursor.RowBuilder row = result.newRow();
        for (String col : names) row.add(OpenableColumns.DISPLAY_NAME.equals(col) ? "photo.jpg"
                : OpenableColumns.SIZE.equals(col) ? file(getContext()).length() : null);
        return result;
    }
    @Override public Uri insert(Uri uri, ContentValues values) { throw new UnsupportedOperationException(); }
    @Override public int delete(Uri uri, String s, String[] args) { return 0; }
    @Override public int update(Uri uri, ContentValues v, String s, String[] args) { return 0; }
}
