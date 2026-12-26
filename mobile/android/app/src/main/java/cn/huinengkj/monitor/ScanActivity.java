package cn.huinengkj.monitor;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.ImageFormat;
import android.hardware.camera2.CameraAccessException;
import android.hardware.camera2.CameraCaptureSession;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraDevice;
import android.hardware.camera2.CameraManager;
import android.hardware.camera2.CaptureFailure;
import android.hardware.camera2.CaptureRequest;
import android.hardware.camera2.params.StreamConfigurationMap;
import android.media.Image;
import android.media.ImageReader;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Size;
import android.view.Gravity;
import android.view.OrientationEventListener;
import android.view.Surface;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import android.view.View;
import android.view.WindowManager;
import android.widget.FrameLayout;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.util.Arrays;

/** Private Camera2 viewfinder. Only decoded text or a bounded, re-encoded JPEG
 * can leave this activity. Gallery access is scoped to the selected image. */
public final class ScanActivity extends Activity implements SurfaceHolder.Callback {
    static final int MANUAL = Activity.RESULT_FIRST_USER;
    static final String IMAGE_ONLY = "imageOnly";
    static final String DEVICE = "device";
    static final String PHOTO_MODE = "photoMode";
    static final String JPEG = "jpeg";
    static final String TEXT = "text";
    static final String ERROR = "error";
    private static final int CAMERA_REQUEST = 1;
    private static final int PICK_REQUEST = 2;
    private static final String TOO_LONG = "二维码内容过长。";
    private static final int MAX_FILE = 8 * 1024 * 1024;
    private final HandlerThread thread = new HandlerThread("field-image");
    private final Handler main = new Handler(Looper.getMainLooper());
    private Handler decoder;
    private ScanPanel panel;
    private SurfaceView preview;
    private CameraDevice camera;
    private CameraCaptureSession session;
    private CaptureRequest.Builder repeating;
    private ImageReader reader;
    private Size screen;
    private OrientationEventListener orientation;
    private int sensorDegrees, physicalDegrees = -1, surfaceWidth, surfaceHeight;
    private boolean photo, front, external, continuous, hasFlash, torch;
    private boolean resumed, ready, opening, requesting, picking, reading, taking, needsPermission;
    private String problem;
    private volatile int generation;
    private long lastFrame;
    private final Runnable startupTimeout = () -> fallback("相机启动超时");
    private final Runnable captureTimeout = () -> fallback("拍摄超时，请重试");

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        if (getResources().getConfiguration().smallestScreenWidthDp < 600 && !isInMultiWindowMode()) {
            setRequestedOrientation(android.content.pm.ActivityInfo.SCREEN_ORIENTATION_PORTRAIT);
        }
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE | WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        photo = getIntent().getBooleanExtra(PHOTO_MODE, false);
        thread.start();
        decoder = new Handler(thread.getLooper());
        createLayout();
        if (photo) {
            orientation = new OrientationEventListener(this) {
                @Override public void onOrientationChanged(int degrees) {
                    if (degrees == ORIENTATION_UNKNOWN) return;
                    int rounded = (degrees + 45) / 90 * 90;
                    if (Math.abs(degrees - rounded) <= 35) physicalDegrees = rounded % 360;
                }
            };
        }
        if (state != null && state.getBoolean("picking")) {
            picking = true;
            panel.pending("正在选择图片…");
        } else if (getIntent().getBooleanExtra(IMAGE_ONLY, false)) {
            pickImage();
        } else if (state != null && state.getBoolean("requesting")) {
            requesting = true;
            panel.pending("等待相机授权…");
        } else prepare(false);
    }

    private void createLayout() {
        panel = new ScanPanel(this, photo, getIntent().getBooleanExtra(DEVICE, false),
                this::pickImage, this::capture, this::toggleFlash, () -> prepare(true), () -> {
                    setResult(MANUAL);
                    finish();
                });
        preview = panel.preview;
        preview.getHolder().addCallback(this);
        ((View) preview.getParent()).addOnLayoutChangeListener((view, l, t, r, b, oldL, oldT, oldR, oldB) ->
                fitPreview());
        setContentView(panel);
    }

    private boolean permitted() {
        return checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED;
    }

    private void prepare(boolean retry) {
        if (requesting || picking || reading || taking || isFinishing()) return;
        if (!getPackageManager().hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY)) {
            fallback("此设备没有可用相机");
        } else if (!permitted()) {
            needsPermission = true;
            if (!retry) {
                fallback("未开启相机权限");
                return;
            }
            requesting = true;
            panel.pending("等待相机授权…");
            try {
                requestPermissions(new String[]{Manifest.permission.CAMERA}, CAMERA_REQUEST);
            } catch (RuntimeException unsupported) {
                requesting = false;
                fallback("请在系统设置中允许相机权限");
            }
        } else {
            needsPermission = false;
            problem = null;
            panel.waiting();
            startCamera();
        }
    }

    @Override public void onRequestPermissionsResult(int code, String[] names, int[] grants) {
        super.onRequestPermissionsResult(code, names, grants);
        if (code != CAMERA_REQUEST) return;
        requesting = false;
        if (permitted()) prepare(false);
        else fallback(shouldShowRequestPermissionRationale(Manifest.permission.CAMERA)
                ? "未开启相机权限" : "请在系统设置中允许相机权限");
    }

    @Override protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        state.putBoolean("picking", picking);
        state.putBoolean("requesting", requesting);
    }

    @Override protected void onResume() {
        super.onResume();
        resumed = true;
        if (orientation != null && orientation.canDetectOrientation()) orientation.enable();
        if (picking || reading || requesting) return;
        if (problem == null || needsPermission && permitted()) prepare(false);
        else panel.problem(problem);
    }

    @Override protected void onPause() {
        resumed = false;
        if (orientation != null) orientation.disable();
        if (problem == null && !picking && !reading && !requesting) panel.waiting();
        stopCamera();
        super.onPause();
    }

    @Override protected void onDestroy() {
        stopCamera();
        thread.quitSafely();
        super.onDestroy();
    }

    @Override public void surfaceCreated(SurfaceHolder holder) {
        ready = true;
        startCamera();
    }

    @Override public void surfaceChanged(SurfaceHolder holder, int format, int width, int height) {
        surfaceWidth = width;
        surfaceHeight = height;
        fitPreview();
        attachPreview();
    }

    @Override public void surfaceDestroyed(SurfaceHolder holder) {
        ready = false;
        surfaceWidth = surfaceHeight = 0;
        if (resumed && problem == null && !picking && !reading && !requesting) panel.waiting();
        stopCamera();
    }

    private void stopCamera() {
        generation++;
        main.removeCallbacks(startupTimeout);
        main.removeCallbacks(captureTimeout);
        opening = taking = torch = false;
        screen = null;
        repeating = null;
        if (session != null) {
            session.close();
            session = null;
        }
        if (camera != null) {
            camera.close();
            camera = null;
        }
        if (reader != null) {
            ImageReader old = reader;
            reader = null;
            old.setOnImageAvailableListener(null, null);
            // Close behind any already queued decoder using an acquired frame.
            decoder.post(old::close);
        }
        panel.flash(false);
    }

    private void fallback(String reason) {
        stopCamera();
        problem = reason;
        panel.problem(reason);
    }

    // Prefer high effective resolution after the photo compressor's power-of-two sampling.
    private static Size outputSize(StreamConfigurationMap map, boolean photo) {
        if (map == null) return null;
        Size[] display = map.getOutputSizes(SurfaceHolder.class);
        Size[] outputs = map.getOutputSizes(photo ? ImageFormat.JPEG : ImageFormat.YUV_420_888);
        if (display == null || outputs == null) return null;
        Size best = null;
        int score = 0;
        for (Size size : outputs) {
            int w = size.getWidth(), h = size.getHeight(), sample = 1;
            if (photo) {
                if ((long) w * h > 16_000_000) continue;
                while (Math.max(w, h) > 1600 * sample) sample *= 2;
            } else if (w > 1280 || h > 960 || !Arrays.asList(display).contains(size)) continue;
            int pixels = w * h / sample / sample;
            if (pixels > score || (pixels == score && best != null && w < best.getWidth())) {
                best = size;
                score = pixels;
            }
        }
        return best;
    }

    private static Size previewSize(StreamConfigurationMap map, Size jpeg) {
        Size best = null;
        double bestDifference = Double.MAX_VALUE;
        for (Size size : map.getOutputSizes(SurfaceHolder.class)) {
            if (size.getWidth() > 1920 || size.getHeight() > 1080) continue;
            double difference = Math.abs((double) size.getWidth() / size.getHeight()
                    - (double) jpeg.getWidth() / jpeg.getHeight());
            if (difference < bestDifference || (difference == bestDifference && best != null
                    && size.getWidth() > best.getWidth())) {
                best = size;
                bestDifference = difference;
            }
        }
        return best;
    }

    private int displayDegrees() {
        return preview.getDisplay() == null ? 0 : preview.getDisplay().getRotation() * 90;
    }

    private void fitPreview() {
        if (screen == null) return;
        View finder = (View) preview.getParent();
        int width = finder.getWidth(), height = finder.getHeight();
        if (width < 1 || height < 1) return;
        // SurfaceView rotates the buffer. Set its aspect ratio in display coordinates.
        boolean swap = (sensorDegrees + displayDegrees()) % 180 != 0;
        int w = swap ? screen.getHeight() : screen.getWidth();
        int h = swap ? screen.getWidth() : screen.getHeight();
        float x = (float) width / w, y = (float) height / h;
        float scale = photo ? Math.min(x, y) : Math.max(x, y);
        int targetW = Math.round(w * scale), targetH = Math.round(h * scale);
        if (preview.getLayoutParams().width != targetW || preview.getLayoutParams().height != targetH)
            preview.setLayoutParams(new FrameLayout.LayoutParams(targetW, targetH, Gravity.CENTER));
    }

    @SuppressLint("MissingPermission")
    private void startCamera() {
        if (!resumed || !ready || opening || camera != null || picking || reading || requesting
                || problem != null || !permitted() || isFinishing()) return;
        int token = ++generation;
        opening = true;
        panel.waiting();
        main.postDelayed(startupTimeout, 10_000);
        CameraManager manager = getSystemService(CameraManager.class);
        try {
            String id = null;
            Size output = null;
            for (String candidate : manager.getCameraIdList()) {
                CameraCharacteristics info = manager.getCameraCharacteristics(candidate);
                StreamConfigurationMap map = info.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP);
                Size size = outputSize(map, photo);
                if (size == null) continue;
                Size view = photo ? previewSize(map, size) : size;
                if (view == null) continue;
                id = candidate;
                output = size;
                screen = view;
                Integer angle = info.get(CameraCharacteristics.SENSOR_ORIENTATION);
                sensorDegrees = angle == null ? 0 : angle;
                Integer facing = info.get(CameraCharacteristics.LENS_FACING);
                front = Integer.valueOf(CameraCharacteristics.LENS_FACING_FRONT).equals(facing);
                external = Integer.valueOf(CameraCharacteristics.LENS_FACING_EXTERNAL).equals(facing);
                hasFlash = Boolean.TRUE.equals(info.get(CameraCharacteristics.FLASH_INFO_AVAILABLE));
                continuous = false;
                int[] modes = info.get(CameraCharacteristics.CONTROL_AF_AVAILABLE_MODES);
                if (modes != null) {
                    for (int mode : modes)
                        if (mode == CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE) continuous = true;
                }
                if (Integer.valueOf(CameraCharacteristics.LENS_FACING_BACK).equals(facing)) break;
            }
            if (id == null) {
                fallback(photo ? "未找到支持拍摄的相机" : "未找到支持扫码的相机");
                return;
            }
            fitPreview();
            preview.getHolder().setFixedSize(screen.getWidth(), screen.getHeight());
            int format = photo ? ImageFormat.JPEG : ImageFormat.YUV_420_888;
            reader = ImageReader.newInstance(output.getWidth(), output.getHeight(), format, 2);
            if (photo) reader.setOnImageAvailableListener(source -> readJpeg(source, token), decoder);
            else reader.setOnImageAvailableListener(source -> decodeFrame(source, token), decoder);
            manager.openCamera(id, new CameraDevice.StateCallback() {
                @Override public void onOpened(CameraDevice device) {
                    if (token != generation) { device.close(); return; }
                    opening = false;
                    camera = device;
                    attachPreview();
                }

                @Override public void onDisconnected(CameraDevice device) {
                    device.close();
                    if (token == generation) fallback("相机连接已断开");
                }

                @Override public void onError(CameraDevice device, int code) {
                    device.close();
                    if (token == generation) fallback("相机暂时不可用");
                }
            }, main);
        } catch (CameraAccessException | RuntimeException failure) {
            fallback("相机暂时不可用");
        }
    }

    private void controls(CaptureRequest.Builder request) {
        if (continuous) request.set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE);
        if (hasFlash) {
            request.set(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_ON);
            request.set(CaptureRequest.FLASH_MODE, torch ? CaptureRequest.FLASH_MODE_TORCH : CaptureRequest.FLASH_MODE_OFF);
        }
    }

    private void attachPreview() {
        // setFixedSize is asynchronous. Either surfaceChanged or onOpened can run
        // first. Never bind a session to the old, potentially unsupported layout size.
        if (!resumed || !ready || camera == null || repeating != null || screen == null
                || !preview.getHolder().getSurface().isValid()) return;
        if (surfaceWidth == screen.getWidth() && surfaceHeight == screen.getHeight())
            startPreview(camera, generation);
    }

    @SuppressWarnings("deprecation")
    private void startPreview(CameraDevice device, int token) {
        try {
            Surface display = preview.getHolder().getSurface();
            Surface frames = reader.getSurface();
            repeating = device.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW);
            repeating.addTarget(display);
            // JPEG is a one-shot output. Only QR mode continuously streams image data.
            if (!photo) repeating.addTarget(frames);
            controls(repeating);
            device.createCaptureSession(Arrays.asList(display, frames), new CameraCaptureSession.StateCallback() {
                @Override public void onConfigured(CameraCaptureSession active) {
                    if (token != generation) { active.close(); return; }
                    session = active;
                    try {
                        active.setRepeatingRequest(repeating.build(), null, main);
                        main.removeCallbacks(startupTimeout);
                        panel.live(hasFlash);
                        panel.flash(false);
                    } catch (CameraAccessException | RuntimeException failure) {
                        fallback("无法启动相机预览");
                    }
                }

                @Override public void onConfigureFailed(CameraCaptureSession failed) {
                    if (token == generation) fallback("此相机无法启动预览");
                }
            }, main);
        } catch (CameraAccessException | RuntimeException failure) {
            fallback("无法启动相机预览");
        }
    }

    private void toggleFlash() {
        if (!hasFlash || session == null || taking || !resumed) return;
        try {
            torch = !torch;
            controls(repeating);
            session.setRepeatingRequest(repeating.build(), null, main);
            panel.flash(torch);
        } catch (CameraAccessException | RuntimeException failure) {
            fallback("补光灯暂时不可用");
        }
    }

    private int jpegDegrees() {
        if (external) return 0;
        int degrees = physicalDegrees >= 0 ? physicalDegrees : -displayDegrees();
        return (sensorDegrees + (front ? -degrees : degrees) + 360) % 360;
    }

    private void capture() {
        if (!photo || !resumed || camera == null || session == null || taking || isFinishing()) return;
        int token = generation;
        taking = true;
        panel.pending("正在拍摄…");
        main.postDelayed(captureTimeout, 12_000);
        try {
            CaptureRequest.Builder request = camera.createCaptureRequest(CameraDevice.TEMPLATE_STILL_CAPTURE);
            request.addTarget(reader.getSurface());
            request.set(CaptureRequest.JPEG_ORIENTATION, jpegDegrees());
            request.set(CaptureRequest.JPEG_QUALITY, (byte) 92);
            controls(request);
            session.capture(request.build(), new CameraCaptureSession.CaptureCallback() {
                @Override public void onCaptureFailed(CameraCaptureSession current, CaptureRequest req, CaptureFailure failure) {
                    if (token == generation && taking) fallback("未能拍摄，请重试");
                }
                @Override public void onCaptureSequenceAborted(CameraCaptureSession current, int sequenceId) {
                    if (token == generation && taking) fallback("拍摄中断，请重试");
                }
            }, main);
        } catch (CameraAccessException | RuntimeException failure) {
            fallback("未能拍摄，请重试");
        }
    }

    private void readJpeg(ImageReader source, int token) {
        if (token != generation) return;
        try {
            byte[] bytes;
            try (Image image = source.acquireLatestImage()) {
                if (image == null) return;
                ByteBuffer data = image.getPlanes()[0].getBuffer();
                if (data.remaining() <= 0 || data.remaining() > MAX_FILE) throw new IOException();
                bytes = new byte[data.remaining()];
                data.get(bytes);
            }
            byte[] small = FieldTools.photoBytes(bytes);
            main.post(() -> {
                if (generation == token && taking) completePhoto(small);
            });
        } catch (IOException | RuntimeException | OutOfMemoryError failure) {
            main.post(() -> { if (generation == token) fallback("无法处理照片，请重拍或从相册选择"); });
        }
    }

    private void decodeFrame(ImageReader source, int token) {
        if (token != generation) return;
        try (Image image = source.acquireLatestImage()) {
            long now = SystemClock.elapsedRealtime();
            if (image == null || now - lastFrame < 180) return;
            lastFrame = now;
            int w = image.getWidth(), h = image.getHeight();
            Image.Plane y = image.getPlanes()[0];
            ByteBuffer buffer = y.getBuffer();
            int offset = buffer.position();
            byte[] light = new byte[w * h];
            for (int row = 0; row < h; row++) {
                buffer.position(offset + row * y.getRowStride());
                buffer.get(light, row * w, w);
            }
            String text = SiteQr.decodeY(light, w, h);
            if (text != null) runOnUiThread(() -> { if (generation == token) complete(TEXT, text); });
        } catch (IllegalArgumentException invalid) {
            runOnUiThread(() -> { if (generation == token) complete(ERROR, TOO_LONG); });
        } catch (RuntimeException badFrame) {
            runOnUiThread(() -> { if (generation == token) fallback("相机无法读取图像。"); });
        }
    }

    private void pickImage() {
        if (picking || reading || requesting || taking || isFinishing()) return;
        stopCamera();
        picking = true;
        panel.pending("正在选择图片…");
        Intent picker = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                .setType("image/*").putExtra(Intent.EXTRA_LOCAL_ONLY, true);
        try {
            startActivityForResult(picker, PICK_REQUEST);
        } catch (RuntimeException unavailable) {
            picking = false;
            complete(ERROR, "无法打开本机图片选择器。");
        }
    }

    @Override protected void onActivityResult(int code, int status, Intent data) {
        super.onActivityResult(code, status, data);
        if (code != PICK_REQUEST || !picking) return;
        picking = false;
        if (status != RESULT_OK) {
            if (getIntent().getBooleanExtra(IMAGE_ONLY, false)) finish();
            else prepare(false);
            return;
        }
        Uri uri = data == null ? null : data.getData();
        if (uri == null || !"content".equals(uri.getScheme())) {
            complete(ERROR, "请选择本机图片。");
            return;
        }
        reading = true;
        panel.pending(photo ? "正在处理照片…" : "正在本机识别二维码…");
        decoder.post(() -> {
            if (photo) {
                try {
                    byte[] small = FieldTools.photoBytes(getContentResolver(), uri);
                    main.post(() -> completePhoto(small));
                } catch (IOException | RuntimeException | OutOfMemoryError failure) {
                    main.post(() -> complete(ERROR, "无法处理图片，请重新选择。"));
                }
                return;
            }
            try {
                String text = readImage(uri);
                if (text == null) main.post(() -> complete(ERROR, "未识别到二维码，请选择更清晰的图片。"));
                else main.post(() -> complete(TEXT, text));
            } catch (IllegalArgumentException invalid) {
                main.post(() -> complete(ERROR, TOO_LONG));
            } catch (IOException | RuntimeException | OutOfMemoryError failure) {
                main.post(() -> complete(ERROR, "无法读取图片，请选择 8 MB 以内的二维码截图。"));
            }
        });
    }

    private void completePhoto(byte[] bytes) {
        if (isFinishing() || isDestroyed()) return;
        main.removeCallbacks(captureTimeout);
        taking = false;
        setResult(RESULT_OK, new Intent().putExtra(JPEG, bytes));
        finish();
    }

    private String readImage(Uri uri) throws IOException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        try (InputStream input = getContentResolver().openInputStream(uri)) {
            if (input == null) throw new IOException();
            byte[] chunk = new byte[16384];
            int n;
            while ((n = input.read(chunk)) != -1) {
                if (bytes.size() + n > MAX_FILE) throw new IOException();
                bytes.write(chunk, 0, n);
            }
        }
        byte[] encoded = bytes.toByteArray();
        BitmapFactory.Options options = new BitmapFactory.Options();
        options.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(encoded, 0, encoded.length, options);
        int w = options.outWidth, h = options.outHeight;
        if (w < 21 || h < 21 || w > 16384 || h > 16384 || (long) w * h > 100000000L) throw new IOException();
        options.inJustDecodeBounds = false;
        options.inSampleSize = 1;
        while ((long) w * h / options.inSampleSize / options.inSampleSize > 2400000L) options.inSampleSize *= 2;
        Bitmap bitmap = BitmapFactory.decodeByteArray(encoded, 0, encoded.length, options);
        if (bitmap == null) throw new IOException();
        try {
            int width = bitmap.getWidth(), height = bitmap.getHeight();
            int[] pixels = new int[width * height];
            bitmap.getPixels(pixels, 0, width, 0, 0, width, height);
            return SiteQr.decodeArgb(pixels, width, height);
        } finally {
            bitmap.recycle();
        }
    }

    private void complete(String key, String value) {
        if (isFinishing() || isDestroyed()) return;
        setResult(RESULT_OK, new Intent().putExtra(key, value));
        finish();
    }
}
