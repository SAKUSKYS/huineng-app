package cn.huinengkj.monitor;

import android.app.Activity;
import android.content.pm.PackageManager;
import android.nfc.NdefMessage;
import android.nfc.NdefRecord;
import android.nfc.NfcAdapter;
import android.nfc.tech.Ndef;
import android.os.Handler;
import android.os.Looper;
import android.webkit.WebView;

import org.json.JSONObject;

import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;

/** One foreground NDEF read per user action. No tag ID, write access, or background dispatch. */
final class DeviceTagReader {
    private final Activity activity;
    private final WebView web;
    private final Handler timer = new Handler(Looper.getMainLooper());
    private final Runnable timeout = () -> finish("", "读取超时，请重新靠近设备标签。");
    private NfcAdapter adapter;
    private int pending;
    private boolean closed;

    DeviceTagReader(Activity activity, WebView web) {
        this.activity = activity;
        this.web = web;
    }

    boolean supported() {
        return activity.getPackageManager().hasSystemFeature(PackageManager.FEATURE_NFC);
    }

    static String parse(NdefMessage message) {
        if (message == null) return null;
        NdefRecord[] records = message.getRecords();
        if (records.length != 1) return null;
        NdefRecord field = records[0];
        if (field.getTnf() != NdefRecord.TNF_WELL_KNOWN || !Arrays.equals(field.getType(), NdefRecord.RTD_TEXT))
            return null;
        byte[] payload = field.getPayload();
        if (payload.length < 5 || payload.length > 1040 || (payload[0] & 0xc0) != 0) return null;
        int language = payload[0] & 0x3f;
        int start = language + 1;
        if (language < 2 || language > 15 || start >= payload.length || payload.length - start > 1024)
            return null;
        for (int i = 1; i < start; i++) {
            int c = payload[i];
            if (!(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '-'))
                return null;
        }
        try {
            String value = StandardCharsets.UTF_8.newDecoder()
                    .decode(ByteBuffer.wrap(payload, start, payload.length - start)).toString().trim();
            // The renderer validates the exact device schema, origin and visible device list.
            return value.startsWith("{") && value.endsWith("}") ? value : null;
        } catch (CharacterCodingException malformed) {
            return null;
        }
    }

    void request(int token) {
        activity.runOnUiThread(() -> {
            if (closed) return;
            stop();
            if (token <= 0) return;
            pending = token;
            if (!activity.hasWindowFocus()) {
                finish("", "请在前台读取 NFC 标签。");
                return;
            }
            try {
                NfcAdapter nfc = NfcAdapter.getDefaultAdapter(activity);
                if (nfc == null || !nfc.isEnabled()) {
                    finish("", "请在系统设置中开启 NFC。");
                    return;
                }
                int flags = NfcAdapter.FLAG_READER_NFC_A | NfcAdapter.FLAG_READER_NFC_B
                        | NfcAdapter.FLAG_READER_NFC_F | NfcAdapter.FLAG_READER_NFC_V;
                adapter = nfc;
                nfc.enableReaderMode(activity, tag -> {
                    Ndef data = Ndef.get(tag);
                    String value = parse(data == null ? null : data.getCachedNdefMessage());
                    activity.runOnUiThread(() -> {
                        if (pending != token || closed) return;
                        if (value == null) finish("", "未识别到设备标签。");
                        else finish(value, "");
                    });
                }, flags, null);
                timer.postDelayed(timeout, 25000);
            } catch (RuntimeException unavailable) {
                finish("", "暂时无法读取 NFC 标签。");
            }
        });
    }

    private void stop() {
        pending = 0;
        timer.removeCallbacks(timeout);
        if (adapter == null) return;
        try { adapter.disableReaderMode(activity); }
        catch (RuntimeException unavailable) { /* The NFC service may have stopped. */ }
        adapter = null;
    }

    private void finish(String text, String error) {
        int token = pending;
        stop();
        if (closed || token == 0) return;
        web.evaluateJavascript("window.fieldKit?.tag(" + token + "," + JSONObject.quote(text) + ","
                + JSONObject.quote(error) + ")", null);
    }

    void pause() { finish("", "已暂停读取 NFC 标签。"); }
    void close() {
        closed = true;
        stop();
    }
}
