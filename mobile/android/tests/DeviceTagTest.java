package cn.huinengkj.monitor;

import android.nfc.NdefMessage;
import android.nfc.NdefRecord;

import java.nio.charset.StandardCharsets;

public final class DeviceTagTest {
    private static void rejected(NdefRecord field) {
        if (DeviceTagReader.parse(new NdefMessage(field)) != null) throw new AssertionError("unexpected NFC text");
    }
    public static void main(String[] args) {
        String json = "{\"type\":\"huineng-device\",\"version\":1,\"origin\":\"https://example.test\",\"code\":\"in1\"}";
        NdefRecord valid = NdefRecord.createTextRecord("zh-CN", json);
        if (!json.equals(DeviceTagReader.parse(new NdefMessage(valid)))) throw new AssertionError("text tag");
        if (DeviceTagReader.parse(null) != null || DeviceTagReader.parse(new NdefMessage(valid,valid)) != null)
            throw new AssertionError("expected one text field");
        rejected(NdefRecord.createUri("https://example.test"));
        rejected(NdefRecord.createMime("application/json", json.getBytes(StandardCharsets.UTF_8)));
        rejected(NdefRecord.createTextRecord("en", "in1"));
        rejected(NdefRecord.createTextRecord("en", "{" + "x".repeat(1024) + "}"));
        rejected(new NdefRecord(NdefRecord.TNF_WELL_KNOWN,NdefRecord.RTD_TEXT,null,
                new byte[]{2,'e','n','{',(byte)0xff,'}'}));
        rejected(new NdefRecord(NdefRecord.TNF_WELL_KNOWN,NdefRecord.RTD_TEXT,null,
                new byte[]{(byte)0x82,'e','n','{','}'}));
        System.out.println("NFC NDEF text, size, URI, malformed UTF-8 and multi-record checks passed.");
    }
}
