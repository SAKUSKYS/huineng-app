package cn.huinengkj.monitor;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Matrix;
import android.media.ExifInterface;
import android.net.Uri;
import android.os.Build;
import android.print.PrintAttributes;
import android.print.PrintManager;
import android.util.Base64;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import com.google.zxing.BarcodeFormat;
import com.google.zxing.EncodeHintType;
import com.google.zxing.common.BitMatrix;
import com.google.zxing.qrcode.QRCodeWriter;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.util.Collections;
import org.json.JSONObject;

/** System UI and camera. Never expose file names, raw camera files or URIs to the renderer. */
final class FieldTools {
    static final int CAMERA = 912;
    private static final int JPEG_LIMIT = 256 * 1024;
    private final Activity activity;
    private final WebView web;
    private final DeviceTagReader nfc;
    private int pending;
    private volatile boolean destroyed;
    FieldTools(Activity activity, WebView web) {
        this.activity = activity;
        this.web = web;
        this.nfc = new DeviceTagReader(activity, web);
        // Remove any temporary capture left by an interrupted older build.
        new File(activity.getCacheDir(), "field-capture.jpg").delete();
    }
    @SuppressWarnings("deprecation")
    void wall(boolean enabled) {
        activity.runOnUiThread(() -> {
            if (destroyed) return;
            Window window = activity.getWindow();
            if (enabled) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            if (Build.VERSION.SDK_INT >= 30) {
                WindowInsetsController ctl = window.getInsetsController();
                if (ctl == null) return;
                if (enabled) {
                    ctl.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                    ctl.hide(WindowInsets.Type.systemBars());
                } else ctl.show(WindowInsets.Type.systemBars());
            } else {
                window.getDecorView().setSystemUiVisibility(enabled ? View.SYSTEM_UI_FLAG_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION : 0);
            }
        });
    }

    @JavascriptInterface public boolean hasNfc() { return nfc.supported(); }
    @JavascriptInterface public void readTag(int token) { nfc.request(token); }
    void pause() { nfc.pause(); }

    @JavascriptInterface public void printReport() {
        print("汇能运行日报", "window.dailyReport?.printFailed()");
    }

    @JavascriptInterface public void printAnalysis(String kind) {
        String title;
        switch (kind == null ? "" : kind) {
            case "month": title = "汇能月度电费账单"; break;
            case "year": title = "汇能年度电费账单"; break;
            case "exchange": title = "汇能分时购售电分析"; break;
            case "shift": title = "汇能日内移峰试算"; break;
            default: return;
        }
        print(title, "window.analysisPrint?.printFailed()");
    }

    private void print(String title, String failure) {
        activity.runOnUiThread(() -> {
            if (destroyed) return;
            if (!activity.hasWindowFocus()) {
                web.evaluateJavascript(failure, null);
                return;
            }
            try {
                PrintManager printer = (PrintManager)activity.getSystemService(Activity.PRINT_SERVICE);
                // Android paints the WebView background even in the A4 margins.
                // MainActivity restores the screen color when the preview closes.
                web.setBackgroundColor(android.graphics.Color.WHITE);
                if (printer.print(title, web.createPrintDocumentAdapter(title),
                        new PrintAttributes.Builder().setMediaSize(PrintAttributes.MediaSize.ISO_A4).build()) == null)
                    throw new IllegalStateException("Printing unavailable");
            } catch (RuntimeException failed) {
                web.setBackgroundColor(android.graphics.Color.rgb(11,22,37));
                web.evaluateJavascript(failure, null);
            }
        });
    }

    @JavascriptInterface public String deviceCode(String text) {
        if (destroyed || text == null || text.length() > 720) return "";
        try {
            BitMatrix bits = new QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, 480, 480,
                    Collections.singletonMap(EncodeHintType.CHARACTER_SET, "UTF-8"));
            Bitmap image = Bitmap.createBitmap(480,480,Bitmap.Config.ARGB_8888);
            int[] row = new int[480];
            for (int y=0; y<480; y++) {
                for (int x=0; x<480; x++) row[x] = bits.get(x,y) ? 0xff000000 : 0xffffffff;
                image.setPixels(row,0,480,0,y,480,1);
            }
            ByteArrayOutputStream output = new ByteArrayOutputStream();
            image.compress(Bitmap.CompressFormat.PNG,100,output);
            image.recycle();
            return Base64.encodeToString(output.toByteArray(),Base64.NO_WRAP);
        } catch (Exception badPayload) { return ""; }
    }

    @JavascriptInterface public void photo(int token, boolean fromAlbum) {
        activity.runOnUiThread(() -> {
            if (destroyed || pending != 0 || token <= 0) return;
            pending = token;
            try {
                activity.startActivityForResult(new Intent(activity, ScanActivity.class)
                        .putExtra(ScanActivity.PHOTO_MODE, true)
                        .putExtra(ScanActivity.IMAGE_ONLY, fromAlbum), CAMERA);
            } catch (RuntimeException unavailable) { finish("", "无法打开相机或相册。"); }
        });
    }
    void result(int status, Intent data) {
        if (pending == 0 || destroyed) return;
        if (status != Activity.RESULT_OK) { finish("", ""); return; }
        byte[] jpeg = data == null ? null : data.getByteArrayExtra(ScanActivity.JPEG);
        if (jpeg == null || jpeg.length == 0 || jpeg.length > JPEG_LIMIT) {
            String error = data == null ? null : data.getStringExtra(ScanActivity.ERROR);
            finish("", error == null ? "无法读取图片。" : error);
            return;
        }
        finish(Base64.encodeToString(jpeg, Base64.NO_WRAP), "");
    }

    private interface ImageSource { InputStream open() throws IOException; }

    static byte[] photoBytes(ContentResolver resolver, Uri uri) throws IOException {
        return compress(() -> resolver.openInputStream(uri));
    }

    static byte[] photoBytes(byte[] data) throws IOException {
        return compress(() -> new ByteArrayInputStream(data));
    }

    // Normalize EXIF orientation, strip all metadata and bound Binder/HTTP payloads.
    // Both picker and sensor input are processed on ScanActivity's decoder thread.
    private static byte[] compress(ImageSource source) throws IOException {
        BitmapFactory.Options opts = new BitmapFactory.Options();
        opts.inJustDecodeBounds = true;
        try (InputStream in = source.open()) { BitmapFactory.decodeStream(in,null,opts); }
        int width = Math.max(opts.outWidth,opts.outHeight);
        if (width < 1 || width > 32000) throw new IllegalArgumentException();
        opts.inJustDecodeBounds = false;
        opts.inSampleSize = 1;
        while (width > 1600 * opts.inSampleSize) opts.inSampleSize *= 2;
        int exif = 1;
        try (InputStream in = source.open()) {
            exif = new ExifInterface(in).getAttributeInt(ExifInterface.TAG_ORIENTATION,1);
        } catch (IOException ignored) {}
        Bitmap image;
        try (InputStream in = source.open()) { image = BitmapFactory.decodeStream(in,null,opts); }
        if (image==null) throw new IllegalArgumentException();
        try {
            Matrix rotation = new Matrix();
            if (exif==3 || exif==4) rotation.postRotate(180);
            else if (exif==6 || exif==5) rotation.postRotate(90);
            else if (exif==8 || exif==7) rotation.postRotate(270);
            if (exif==2 || exif==4 || exif==5 || exif==7) rotation.postScale(-1,1);
            if (!rotation.isIdentity()) {
                Bitmap fixed = Bitmap.createBitmap(image,0,0,image.getWidth(),image.getHeight(),rotation,true);
                if (fixed!=image) image.recycle();
                image = fixed;
            }
            ByteArrayOutputStream output = new ByteArrayOutputStream();
            while (true) {
                int longest = Math.max(image.getWidth(), image.getHeight());
                if (longest <= 1600) {
                    for (int q=86; q>=38; q-=12) {
                        output.reset();
                        if (image.compress(Bitmap.CompressFormat.JPEG,q,output) && output.size()<=JPEG_LIMIT)
                            return output.toByteArray();
                    }
                }
                // Highly textured equipment photos may still exceed the limit.
                if (longest <= 640) throw new IOException();
                float scale = Math.min(.75f, 1600f / longest);
                Bitmap smaller = Bitmap.createScaledBitmap(image,
                        Math.max(1, Math.round(image.getWidth() * scale)),
                        Math.max(1, Math.round(image.getHeight() * scale)), true);
                image.recycle();
                image = smaller;
            }
        } finally { image.recycle(); }
    }
    private void finish(String jpeg, String error) {
        if (destroyed) return;
        int token = pending;
        pending = 0;
        web.evaluateJavascript("window.fieldKit.photo("+token+",'"+jpeg+"',"+JSONObject.quote(error)+")",null);
    }
    void close() {
        destroyed = true;
        nfc.close();
    }
}
