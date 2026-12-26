package cn.huinengkj.monitor;

import android.animation.ValueAnimator;
import android.app.Activity;
import android.content.res.ColorStateList;
import android.graphics.Canvas;
import android.graphics.Insets;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.Shader;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.os.Build;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.SurfaceView;
import android.view.View;
import android.view.WindowInsets;
import android.view.animation.LinearInterpolator;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

/** Camera chrome is separate from the capture surface and never appears in attachments. */
final class ScanPanel extends FrameLayout {
    private static final int NAVY = 0xff0b1625, WHITE = 0xfff3f7ff, BLUE = 0xff85bcff;
    private static final int BACK = 1, LIGHT = 2, ALBUM = 3, SHUTTER = 4, CAMERA = 5;
    final SurfaceView preview;
    private final boolean photo;
    private final Finder finder;
    private final Glyph torch;
    private final View snap, pick, placeholder;
    private final TextView again;
    private final TextView status;
    private final String guide;

    ScanPanel(Activity host, boolean photo, boolean device, Runnable album, Runnable shutter,
              Runnable light, Runnable retry, Runnable manual) {
        super(host);
        this.photo = photo;
        guide = photo ? "现场照片" : device ? "将设备二维码放入框内" : "将站点二维码放入框内";
        setBackgroundColor(NAVY);
        if (Build.VERSION.SDK_INT >= 30) {
            host.getWindow().setDecorFitsSystemWindows(false);
            setOnApplyWindowInsetsListener((v, insets) -> {
                Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return insets;
            });
        } else setFitsSystemWindows(true);

        LinearLayout layout = column();
        addView(layout, new LayoutParams(-1, -1));
        FrameLayout header = new FrameLayout(host);
        header.setBackgroundColor(0xff112136);
        layout.addView(header, new LinearLayout.LayoutParams(-1, dp(58)));
        header.addView(label(photo ? "现场拍照" : device ? "扫描设备码" : "扫描站点码", 18, WHITE, true),
            new LayoutParams(-2, -1, Gravity.CENTER));
        header.addView(new Glyph(BACK, "返回", host::finish), side(Gravity.START));
        torch = new Glyph(LIGHT, "打开补光灯", light);
        header.addView(torch, side(Gravity.END));

        FrameLayout stage = new FrameLayout(host);
        stage.setBackgroundColor(0xff040912);
        layout.addView(stage, new LinearLayout.LayoutParams(-1, 0, 1));
        preview = new SurfaceView(host);
        stage.addView(preview, new LayoutParams(-1, -1, Gravity.CENTER));
        finder = new Finder();
        stage.addView(finder, new LayoutParams(-1, -1));
        LinearLayout info = column();
        stage.addView(info, new LayoutParams(-1, -2, Gravity.CENTER));
        placeholder = new Glyph(CAMERA, null, null);
        info.addView(placeholder, new LinearLayout.LayoutParams(dp(62), dp(62)));
        status = label("", 15, WHITE, false);
        status.setPadding(dp(16), dp(10), dp(16), dp(16));
        status.setAccessibilityLiveRegion(ACCESSIBILITY_LIVE_REGION_POLITE);
        info.addView(status);
        again = action("重新尝试", retry, true);
        info.addView(again, new LinearLayout.LayoutParams(dp(158), dp(48)));

        FrameLayout footer = new FrameLayout(host);
        layout.addView(footer, new LinearLayout.LayoutParams(-1, dp(photo ? 96 : 78)));
        if (photo) {
            pick = new Glyph(ALBUM, "从相册选择", album);
            snap = new Glyph(SHUTTER, "拍照", shutter);
            if (album != null) footer.addView(pick, side(Gravity.START));
            footer.addView(snap, new LayoutParams(dp(76), dp(76), Gravity.CENTER));
        } else {
            LinearLayout actions = new LinearLayout(host);
            actions.setGravity(Gravity.CENTER);
            footer.addView(actions, new LayoutParams(dp(304), -1, Gravity.CENTER));
            pick = action("相册识别", album, false);
            snap = action("手动输入", manual, false);
            if (album != null) {
                actions.addView(pick, new LinearLayout.LayoutParams(0, dp(48), 1));
                actions.addView(new View(host), new LinearLayout.LayoutParams(dp(12), 1));
            }
            actions.addView(snap, new LinearLayout.LayoutParams(0, dp(48), 1));
        }
        waiting();
    }

    private LayoutParams side(int edge) {
        LayoutParams lp = new LayoutParams(dp(48), dp(48), edge | Gravity.CENTER_VERTICAL);
        lp.leftMargin = lp.rightMargin = dp(12);
        return lp;
    }

    private LinearLayout column() {
        LinearLayout v = new LinearLayout(getContext());
        v.setOrientation(LinearLayout.VERTICAL);
        v.setGravity(Gravity.CENTER_HORIZONTAL);
        return v;
    }

    private TextView label(String text, int size, int color, boolean bold) {
        TextView v = new TextView(getContext());
        v.setGravity(Gravity.CENTER);
        v.setText(text);
        v.setTextSize(TypedValue.COMPLEX_UNIT_SP, size);
        v.setTextColor(color);
        v.setTypeface(Typeface.DEFAULT, bold ? Typeface.BOLD : Typeface.NORMAL);
        return v;
    }

    private TextView action(String text, Runnable onClick, boolean primary) {
        TextView v = label(text, 15, primary ? NAVY : WHITE, true);
        v.setBackground(surface(primary ? BLUE : 0xff1b324e, 13));
        v.setOnClickListener(btn -> onClick.run());
        v.setFocusable(true);
        return v;
    }

    private RippleDrawable surface(int color, int radius) {
        GradientDrawable body = new GradientDrawable();
        body.setCornerRadius(dp(radius));
        body.setColor(color);
        return new RippleDrawable(ColorStateList.valueOf(0x44b9ddff), body, null);
    }

    void waiting() { pending("正在启动相机"); }

    void pending(String message) {
        finder.show(false);
        status.setText(message);
        status.setVisibility(VISIBLE);
        placeholder.setVisibility(VISIBLE);
        again.setVisibility(GONE);
        torch.setVisibility(GONE);
        if (photo) snap.setVisibility(INVISIBLE);
        pick.setEnabled(false);
        pick.setAlpha(.5f);
    }

    void problem(String reason) {
        pending(reason);
        again.setText(reason.contains("权限") ? "开启相机" : "重新尝试");
        again.setVisibility(VISIBLE);
        pick.setEnabled(true);
        pick.setAlpha(1f);
    }

    void live(boolean canFlash) {
        placeholder.setVisibility(GONE);
        status.setVisibility(GONE);
        again.setVisibility(GONE);
        torch.setVisibility(canFlash ? VISIBLE : GONE);
        snap.setVisibility(VISIBLE);
        pick.setEnabled(true);
        pick.setAlpha(1f);
        finder.show(true);
    }

    void flash(boolean enabled) {
        torch.setSelected(enabled);
        torch.setContentDescription(enabled ? "关闭补光灯" : "打开补光灯");
        torch.invalidate();
    }

    private int dp(float value) { return Math.round(value * getResources().getDisplayMetrics().density); }

    private final class Glyph extends View {
        private final int kind;
        private final Paint ink = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Path path = new Path();

        Glyph(int kind, String description, Runnable click) {
            super(ScanPanel.this.getContext());
            this.kind = kind;
            if (click != null) {
                setContentDescription(description);
                setBackground(surface(kind == SHUTTER ? NAVY : 0xff192e47, 40));
                setOnClickListener(v -> click.run());
                setFocusable(true);
            }
        }

        @Override protected void onDraw(Canvas c) {
            c.translate(getWidth() / 2f, getHeight() / 2f);
            float scale = getResources().getDisplayMetrics().density;
            c.scale(scale, scale);
            ink.setStyle(Paint.Style.STROKE);
            ink.setStrokeWidth(2);
            ink.setStrokeCap(Paint.Cap.ROUND);
            ink.setStrokeJoin(Paint.Join.ROUND);
            ink.setColor(isSelected() ? 0xffffd27e : WHITE);
            path.rewind();
            switch (kind) {
                case BACK:
                    path.moveTo(3, -7); path.lineTo(-4, 0); path.lineTo(3, 7);
                    break;
                case LIGHT:
                    path.moveTo(2, -10); path.lineTo(-7, 2); path.lineTo(-1, 2);
                    path.lineTo(-2, 10); path.lineTo(7, -2); path.lineTo(1, -2); path.close();
                    if (isSelected()) ink.setStyle(Paint.Style.FILL);
                    break;
                case SHUTTER:
                    c.drawCircle(0, 0, 34, ink);
                    ink.setStyle(Paint.Style.FILL);
                    c.drawCircle(0, 0, isPressed() ? 25 : 29, ink);
                    break;
                case ALBUM:
                    c.drawRoundRect(-10, -9, 10, 9, 3, 3, ink);
                    c.drawCircle(-4, -3, 1, ink);
                    path.moveTo(-9, 6); path.lineTo(-3, 0); path.lineTo(1, 4);
                    path.lineTo(6, -2); path.lineTo(9, 2);
                    break;
                case CAMERA:
                    ink.setColor(BLUE);
                    c.drawRoundRect(-20, -12, 20, 16, 5, 5, ink);
                    c.drawCircle(0, 2, 8, ink);
                    path.moveTo(-11, -12); path.lineTo(-7, -18); path.lineTo(7, -18); path.lineTo(11, -12);
                    break;
            }
            c.drawPath(path, ink);
        }
    }

    private final class Finder extends View {
        private final Paint pen = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final ValueAnimator sweep = ValueAnimator.ofFloat(0, 1);
        private boolean active;
        private float progress = .5f;
        private LinearGradient beam;

        Finder() {
            super(ScanPanel.this.getContext());
            sweep.setDuration(2100);
            sweep.setInterpolator(new LinearInterpolator());
            sweep.setRepeatCount(ValueAnimator.INFINITE);
            sweep.setRepeatMode(ValueAnimator.REVERSE);
            sweep.addUpdateListener(a -> {
                progress = (float) a.getAnimatedValue();
                invalidate();
            });
        }

        void show(boolean enabled) {
            active = enabled;
            setContentDescription(enabled && !photo ? guide : null);
            animateIfVisible();
            invalidate();
        }

        private void animateIfVisible() {
            if (active && !photo && isShown() && getWindowVisibility() == VISIBLE
                    && ValueAnimator.areAnimatorsEnabled()) {
                if (!sweep.isStarted()) sweep.start();
            } else sweep.cancel();
        }

        @Override protected void onWindowVisibilityChanged(int visibility) {
            super.onWindowVisibilityChanged(visibility);
            animateIfVisible();
        }

        @Override protected void onDetachedFromWindow() {
            sweep.cancel();
            super.onDetachedFromWindow();
        }

        @Override protected void onSizeChanged(int w, int h, int oldW, int oldH) {
            beam = new LinearGradient(0, -dp(33), 0, 0, 0x005dcaff, 0x475dcaff, Shader.TileMode.CLAMP);
        }

        @Override protected void onDraw(Canvas c) {
            if (!active) { c.drawColor(NAVY); return; }
            float w = getWidth(), h = getHeight(), x = w / 2f;
            float side = Math.min(dp(402), Math.min(w * .78f, h * .68f));
            float y = h * .46f;
            float l = x - side / 2, r = x + side / 2, t = y - side / 2, b = y + side / 2;
            if (photo) {
                corners(c, x, h / 2, dp(30), dp(11), 0x99ffffff);
                return;
            }
            pen.setStyle(Paint.Style.FILL);
            pen.setColor(0x99040d1a);
            c.drawRect(0, 0, w, t, pen);
            c.drawRect(0, t, l, b, pen);
            c.drawRect(r, t, w, b, pen);
            c.drawRect(0, b, w, h, pen);
            pen.setColor(0x78cee4ff);
            pen.setStyle(Paint.Style.STROKE);
            pen.setStrokeWidth(dp(1));
            c.drawRect(l, t, r, b, pen);
            c.save();
            c.clipRect(l, t, r, b);
            c.translate(0, t + side * (.05f + .9f * progress));
            pen.setStyle(Paint.Style.FILL);
            pen.setShader(beam);
            c.drawRect(l, -dp(33), r, 0, pen);
            pen.setShader(null);
            pen.setColor(0xff7cf3ed);
            c.drawLine(l, 0, r, 0, pen);
            c.restore();
            corners(c, x, y, side / 2, Math.min(dp(26), side * .2f), 0xff82d8ff);
            pen.setStyle(Paint.Style.FILL);
            pen.setTextSize(dp(15));
            pen.setTextAlign(Paint.Align.CENTER);
            pen.setColor(WHITE);
            c.drawText(guide, x, Math.min(b + dp(38), h - dp(8)), pen);
        }

        private void corners(Canvas c, float x, float y, float radius, float length, int color) {
            pen.setStyle(Paint.Style.STROKE);
            pen.setStrokeWidth(dp(photo ? 1 : 3));
            pen.setStrokeCap(Paint.Cap.ROUND);
            pen.setColor(color);
            c.save();
            c.translate(x, y);
            for (int i = 0; i < 4; i++) {
                c.drawLine(-radius, -radius, -radius + length, -radius, pen);
                c.drawLine(-radius, -radius, -radius, -radius + length, pen);
                c.rotate(90);
            }
            c.restore();
        }
    }
}
