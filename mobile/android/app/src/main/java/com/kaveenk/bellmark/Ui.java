package com.kaveenk.bellmark;

import android.content.Context;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;

/** Shared spacing and controls for the single-column phone layout. */
final class Ui {
  static final int GOLD = 0xffffd46e;
  static final int GREEN = 0xff123e37;
  static final int WHITE = Color.WHITE;
  static final int FULL = ViewGroup.LayoutParams.MATCH_PARENT;
  static final int WRAP = ViewGroup.LayoutParams.WRAP_CONTENT;
  final Context context;
  final int paper, ink, secondary, mint, leaf, shade, line, blush, rust;

  Ui(Context context) {
    this.context = context;
    paper = context.getColor(R.color.paper);
    ink = context.getColor(R.color.ink);
    secondary = context.getColor(R.color.muted);
    shade = context.getColor(R.color.shade);
    mint = context.getColor(R.color.mint);
    leaf = context.getColor(R.color.leaf);
    line = context.getColor(R.color.line);
    blush = context.getColor(R.color.blush);
    rust = context.getColor(R.color.rust);
  }

  int dp(int n) {
    return Math.round(n * context.getResources().getDisplayMetrics().density);
  }

  void pad(View view, int x, int y) {
    view.setPadding(dp(x), dp(y), dp(x), dp(y));
  }

  LinearLayout column() {
    LinearLayout v = new LinearLayout(context);
    v.setOrientation(LinearLayout.VERTICAL);
    return v;
  }

  LinearLayout row() {
    LinearLayout v = new LinearLayout(context);
    v.setOrientation(LinearLayout.HORIZONTAL);
    v.setGravity(Gravity.CENTER_VERTICAL);
    return v;
  }

  void add(LinearLayout view, View child, int margin) {
    LinearLayout.LayoutParams params =
        new LinearLayout.LayoutParams(
            view.getOrientation() == LinearLayout.VERTICAL ? FULL : WRAP, WRAP);
    if (view.getOrientation() == LinearLayout.VERTICAL) params.topMargin = dp(margin);
    else params.setMarginStart(dp(margin));
    view.addView(child, params);
  }

  void flex(LinearLayout view, View child) {
    if (view.getOrientation() == LinearLayout.VERTICAL)
      view.addView(child, new LinearLayout.LayoutParams(FULL, 0, 1));
    else view.addView(child, new LinearLayout.LayoutParams(0, WRAP, 1));
  }

  LinearLayout card(int background) {
    LinearLayout c = column();
    c.setBackground(shape(background, 20, true));
    pad(c, 16, 16);
    return c;
  }

  TextView text(String value, float size, int color, boolean medium) {
    TextView t = new TextView(context);
    t.setText(value);
    t.setTextSize(size);
    t.setTextColor(color);
    t.setTypeface(Typeface.create(medium ? "sans-serif-medium" : "sans-serif", Typeface.NORMAL));
    t.setLineSpacing(dp(1), 1);
    t.setIncludeFontPadding(false);
    return t;
  }

  TextView heading(String title, int size, int color) {
    TextView t = text(title, size, color, true);
    t.setTypeface(Typeface.create("serif", Typeface.BOLD));
    t.setLetterSpacing(-0.035f);
    t.setAccessibilityHeading(true);
    return t;
  }

  GradientDrawable shape(int color, int radius, boolean edge) {
    GradientDrawable bg = new GradientDrawable();
    bg.setCornerRadius(dp(radius));
    bg.setColor(color);
    if (edge) bg.setStroke(Math.max(1, dp(1)), line);
    return bg;
  }

  void click(View control, Runnable handler) {
    control.setClickable(true);
    control.setFocusable(true);
    control.setOnClickListener(v -> handler.run());
  }

  Button button(String label, int color, int background, Runnable action) {
    Button b = new Button(context);
    b.setAllCaps(false);
    b.setText(label);
    b.setTextSize(16);
    b.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
    b.setLetterSpacing(0);
    b.setTextColor(color);
    b.setMinimumWidth(0);
    b.setMinWidth(0);
    b.setMinHeight(dp(48));
    b.setGravity(Gravity.CENTER);
    b.setStateListAnimator(null);
    b.setBackground(
        new RippleDrawable(
            android.content.res.ColorStateList.valueOf(0x3377958a),
            shape(background, 16, false),
            shape(Color.WHITE, 16, false)));
    pad(b, 15, 11);
    click(b, action);
    return b;
  }

  Button primary(String label, Runnable action) {
    return button(label, WHITE, GREEN, action);
  }

  Button secondary(String label, Runnable action) {
    return button(label, ink, mint, action);
  }

  Button plain(String label, int color, Runnable action) {
    return button(label, color, Color.TRANSPARENT, action);
  }

  LinearLayout logo(boolean dark) {
    LinearLayout brand = row();
    ImageView icon = new ImageView(context);
    icon.setImageResource(R.drawable.bell);
    icon.setBackground(shape(GREEN, 11, false));
    int side = dp(dark ? 48 : 35);
    brand.addView(icon, side, side);
    add(brand, text("Bellmark", dark ? 22 : 18, dark ? WHITE : ink, true), 8);
    return brand;
  }

  void label(LinearLayout col, String title) {
    TextView t = text(title, 17, ink, true);
    t.setAccessibilityHeading(true);
    add(col, t, 22);
  }
}
