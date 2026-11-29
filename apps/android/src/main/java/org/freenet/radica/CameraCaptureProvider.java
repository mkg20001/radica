package org.freenet.radica;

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
import java.io.IOException;
import java.util.regex.Pattern;

/**
 * Minimal zero-dependency ContentProvider for temporary camera captures handed to WebChromeClient.
 * Only files created inside {@code cacheDir/camera_capture} with safe filenames can be opened.
 */
public class CameraCaptureProvider extends ContentProvider {
    private static final String SUBDIR = "camera_capture";
    private static final long STALE_MS = 60L * 60L * 1000L;
    private static final Pattern SAFE_NAME = Pattern.compile("^[A-Za-z0-9._-]+$");

    public static final class CaptureTarget {
        public final File file;
        public final Uri uri;

        CaptureTarget(File file, Uri uri) {
            this.file = file;
            this.uri = uri;
        }
    }

    public static CaptureTarget createCaptureTarget(Context ctx) throws IOException {
        File dir = new File(ctx.getCacheDir(), SUBDIR);
        if (!dir.exists() && !dir.mkdirs()) {
            throw new IOException("Could not create camera cache directory");
        }
        long cutoff = System.currentTimeMillis() - STALE_MS;
        File[] existing = dir.listFiles();
        if (existing != null) {
            for (File f : existing) {
                if (f.isFile() && f.lastModified() < cutoff) {
                    //noinspection ResultOfMethodCallIgnored
                    f.delete();
                }
            }
        }
        File out = File.createTempFile("radica_cam_", ".jpg", dir);
        Uri uri = Uri.parse("content://" + ctx.getPackageName() + ".camera/capture/" + out.getName());
        return new CaptureTarget(out, uri);
    }

    private File resolveFile(Uri uri) throws FileNotFoundException {
        Context ctx = getContext();
        if (ctx == null || uri == null) throw new FileNotFoundException("Missing context or URI");
        String name = uri.getLastPathSegment();
        if (name == null || !SAFE_NAME.matcher(name).matches()) {
            throw new FileNotFoundException("Invalid capture filename");
        }
        File dir = new File(ctx.getCacheDir(), SUBDIR);
        File target = new File(dir, name);
        try {
            String dirCanon = dir.getCanonicalPath();
            String targetCanon = target.getCanonicalPath();
            if (!targetCanon.startsWith(dirCanon + File.separator)) {
                throw new FileNotFoundException("Path outside capture directory");
            }
        } catch (IOException e) {
            throw new FileNotFoundException("Invalid capture path");
        }
        return target;
    }

    @Override
    public boolean onCreate() {
        return true;
    }

    @Override
    public String getType(Uri uri) {
        return "image/jpeg";
    }

    @Override
    public Cursor query(Uri uri, String[] projection, String selection, String[] selectionArgs, String sortOrder) {
        File file;
        try {
            file = resolveFile(uri);
        } catch (FileNotFoundException e) {
            return null;
        }
        String[] cols = (projection != null && projection.length > 0)
                ? projection
                : new String[]{ OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE };
        MatrixCursor cursor = new MatrixCursor(cols, 1);
        Object[] row = new Object[cols.length];
        for (int i = 0; i < cols.length; i++) {
            if (OpenableColumns.DISPLAY_NAME.equals(cols[i])) {
                row[i] = file.getName();
            } else if (OpenableColumns.SIZE.equals(cols[i])) {
                row[i] = file.length();
            }
        }
        cursor.addRow(row);
        return cursor;
    }

    @Override
    public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        File file = resolveFile(uri);
        int pfdMode = ParcelFileDescriptor.parseMode(mode != null ? mode : "r");
        return ParcelFileDescriptor.open(file, pfdMode);
    }

    @Override
    public Uri insert(Uri uri, ContentValues values) {
        throw new UnsupportedOperationException("Insert not supported");
    }

    @Override
    public int delete(Uri uri, String selection, String[] selectionArgs) {
        try {
            File file = resolveFile(uri);
            return file.delete() ? 1 : 0;
        } catch (FileNotFoundException e) {
            return 0;
        }
    }

    @Override
    public int update(Uri uri, ContentValues values, String selection, String[] selectionArgs) {
        throw new UnsupportedOperationException("Update not supported");
    }
}
