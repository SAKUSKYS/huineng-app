package cn.huinengkj.monitor;

import android.Manifest;
import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Matrix;
import android.media.ExifInterface;
import android.net.Uri;
import android.os.Build;
import android.print.PrintAttributes;
import android.print.PrintManager;
import android.provider.MediaStore;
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

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.InputStream;
import java.util.Collections;
import org.json.JSONObject;

/** System UI and camera. Never expose file names, raw camera files or URIs to the renderer. */
final class FieldTools {
    static final int CAMERA = 912, ALBUM = 913, PERMISSION = 914;
    private final Activity activity;
    private final WebView web;
    private int pending;
    private volatile boolean destroyed;
    FieldTools(Activity activity, WebView web) {
        this.activity = activity;
        this.web = web;
        PhotoShare.file(activity).delete();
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

    @JavascriptInterface public void printReport() {
        activity.runOnUiThread(() -> {
            if (destroyed) return;
            if (!activity.hasWindowFocus()) {
                web.evaluateJavascript("window.dailyReport?.printFailed()", null);
                return;
            }
            try {
                PrintManager printer = (PrintManager)activity.getSystemService(Activity.PRINT_SERVICE);
                // Android paints the WebView background even in the A4 margins.
                // MainActivity restores the screen color when the preview closes.
                web.setBackgroundColor(android.graphics.Color.WHITE);
                if (printer.print("汇能运行日报", web.createPrintDocumentAdapter("汇能运行日报"),
                        new PrintAttributes.Builder().setMediaSize(PrintAttributes.MediaSize.ISO_A4).build()) == null)
                    throw new IllegalStateException("Printing unavailable");
            } catch (RuntimeException failed) {
                web.setBackgroundColor(android.graphics.Color.rgb(11,22,37));
                web.evaluateJavascript("window.dailyReport?.printFailed()", null);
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
                if (fromAlbum) {
                    Intent picker = new Intent(Intent.ACTION_GET_CONTENT).setType("image/*")
                            .addCategory(Intent.CATEGORY_OPENABLE).putExtra(Intent.EXTRA_LOCAL_ONLY,true);
                    activity.startActivityForResult(picker,ALBUM);
                } else if (activity.checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
                    activity.requestPermissions(new String[]{Manifest.permission.CAMERA}, PERMISSION);
                } else capture();
            } catch (RuntimeException unavailable) { finish("", "无法打开相机或相册。"); }
        });
    }
    void capture() {
        if (pending == 0 || destroyed) return;
        if (activity.checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            finish("", "相机权限未开启，可从相册选择。");
            return;
        }
        try {
            Uri target = PhotoShare.prepare(activity);
            Intent camera = new Intent(MediaStore.ACTION_IMAGE_CAPTURE)
                    .putExtra(MediaStore.EXTRA_OUTPUT, target)
                    .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            camera.setClipData(ClipData.newRawUri("photo", target));
            activity.startActivityForResult(camera,CAMERA);
        } catch (RuntimeException unavailable) { finish("", "系统相机不可用，请从相册选择。"); }
    }

    void result(int code, int status, Intent data) {
        if (pending == 0 || destroyed) return;
        PhotoShare.revoke(activity);
        if (status != Activity.RESULT_OK) { finish("", ""); return; }
        Uri uri = code==CAMERA ? Uri.fromFile(PhotoShare.file(activity)) : data == null ? null : data.getData();
        if (uri == null || (code==ALBUM && !"content".equals(uri.getScheme()))) {
            finish("", "无法读取图片。");
            return;
        }
        new Thread(() -> {
            try {
                String jpg = compress(uri);
                activity.runOnUiThread(() -> finish(jpg, ""));
            } catch (Exception | OutOfMemoryError badImage) {
                activity.runOnUiThread(() -> finish("", "无法处理图片，请重新选择。"));
            }
        }, "field-photo").start();
    }

    private String compress(Uri uri) throws Exception {
        android.content.ContentResolver resolver = activity.getContentResolver();
        BitmapFactory.Options opts = new BitmapFactory.Options();
        opts.inJustDecodeBounds = true;
        try (InputStream in = resolver.openInputStream(uri)) { BitmapFactory.decodeStream(in,null,opts); }
        int width = Math.max(opts.outWidth,opts.outHeight);
        if (width < 1 || width > 32000) throw new IllegalArgumentException();
        opts.inJustDecodeBounds = false;
        opts.inSampleSize = 1;
        while (width/opts.inSampleSize > 1599) opts.inSampleSize *= 2;
        int exif = 1;
        try (InputStream in = resolver.openInputStream(uri)) {
            exif = new ExifInterface(in).getAttributeInt(ExifInterface.TAG_ORIENTATION,1);
        } catch (java.io.IOException ignored) {}
        Bitmap image;
        try (InputStream in = resolver.openInputStream(uri)) { image = BitmapFactory.decodeStream(in,null,opts); }
        if (image==null) throw new IllegalArgumentException();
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
        try {
            ByteArrayOutputStream output = new ByteArrayOutputStream();
            for (int q=86; q>=38; q-=12) {
                output.reset();
                if (image.compress(Bitmap.CompressFormat.JPEG,q,output) && output.size()<=262144)
                    return Base64.encodeToString(output.toByteArray(),Base64.NO_WRAP);
            }
            throw new IllegalArgumentException();
        } finally { image.recycle(); }
    }
    private void finish(String jpeg, String error) {
        if (destroyed) return;
        PhotoShare.revoke(activity);
        PhotoShare.file(activity).delete();
        int token = pending;
        pending = 0;
        web.evaluateJavascript("window.fieldKit.photo("+token+",'"+jpeg+"',"+JSONObject.quote(error)+")",null);
    }
    void close() {
        destroyed = true;
        PhotoShare.revoke(activity);
        PhotoShare.file(activity).delete();
    }
}
