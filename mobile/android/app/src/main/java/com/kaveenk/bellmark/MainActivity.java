package com.kaveenk.bellmark;

import static com.kaveenk.bellmark.Ui.*;

import android.Manifest;
import android.app.AlertDialog;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.view.Gravity;
import android.view.View;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.Toast;
import androidx.activity.ComponentActivity;
import androidx.activity.OnBackPressedCallback;
import androidx.browser.customtabs.CustomTabsIntent;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;

public final class MainActivity extends ComponentActivity implements State.Observer {
  private final Handler handler = new Handler(Looper.getMainLooper());
  private final Runnable poll =
      new Runnable() {
        public void run() {
          if (!settings && state.linked && !state.working && !state.failed && !dialogOpen)
            state.refresh();
          handler.postDelayed(this, 60_000);
        }
      };
  private final BroadcastReceiver updates =
      new BroadcastReceiver() {
        @Override
        public void onReceive(Context ctx, Intent event) {
          state.refresh();
        }
      };
  private boolean settings, showAll, resetScroll = true;
  boolean dialogOpen;
  private boolean active;
  private ScrollView scroll;
  private LinearLayout root;
  Ui ui;
  State state;
  private AlertDialog popup;
  private AlertDialog draft;

  @Override
  protected void onCreate(Bundle saved) {
    super.onCreate(saved);
    if (Build.VERSION.SDK_INT >= 33) setRecentsScreenshotEnabled(false);
    else getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE);
    Messages.channel(this);
    ui = new Ui(this);
    root = ui.column();
    WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
    ViewCompat.setOnApplyWindowInsetsListener(
        root,
        (v, insets) -> {
          Insets area =
              insets.getInsets(
                  WindowInsetsCompat.Type.systemBars()
                      | WindowInsetsCompat.Type.displayCutout()
                      | WindowInsetsCompat.Type.ime());
          v.setPadding(area.left, area.top, area.right, area.bottom);
          return insets;
        });
    setContentView(root);
    state = (State) getLastCustomNonConfigurationInstance();
    if (state == null) state = new State(this, Fixture.select(this, getIntent()));
    state.observer = this;
    if (saved != null) {
      settings = saved.getBoolean("settings");
      showAll = saved.getBoolean("all");
    }
    if (saved == null) handle(getIntent());
    getOnBackPressedDispatcher()
        .addCallback(
            this,
            new OnBackPressedCallback(true) {
              @Override
              public void handleOnBackPressed() {
                back();
              }
            });
    changed();
  }

  @Override
  public Object onRetainCustomNonConfigurationInstance() {
    return state;
  }

  @Override
  protected void onSaveInstanceState(Bundle out) {
    out.putBoolean("settings", settings);
    out.putBoolean("all", showAll);
    super.onSaveInstanceState(out);
  }

  @Override
  protected void onNewIntent(Intent intent) {
    super.onNewIntent(intent);
    handle(intent);
  }

  private void handle(Intent intent) {
    if (intent == null) return;
    if (Intent.ACTION_VIEW.equals(intent.getAction())) {
      Uri uri = intent.getData();
      intent.setData(null);
      state.callback(uri);
    } else if (Messages.REFRESH.equals(intent.getAction()) || intent.hasExtra("event")) {
      // A notification tap should never discard a note the user is still writing.
      if (popup != null && popup != draft) popup.dismiss();
      settings = false;
      showAll = false;
      resetScroll = true;
      state.refresh();
    }
  }

  @Override
  protected void onStart() {
    super.onStart();
    active = true;
    androidx.core.content.ContextCompat.registerReceiver(
        this,
        updates,
        new IntentFilter(Messages.REFRESH),
        androidx.core.content.ContextCompat.RECEIVER_NOT_EXPORTED);
    if (state.linked && !state.working) state.refresh();
    handler.postDelayed(poll, 60_000);
  }

  @Override
  protected void onStop() {
    super.onStop();
    active = false;
    unregisterReceiver(updates);
    handler.removeCallbacks(poll);
  }

  @Override
  protected void onDestroy() {
    if (popup != null) popup.dismiss();
    if (state.observer == this) state.observer = null;
    super.onDestroy();
  }

  private void back() {
    if (settings) preferences(false);
    else finish();
  }

  void preferences(boolean show) {
    settings = show;
    resetScroll = true;
    changed();
  }

  void mode(boolean all) {
    showAll = all;
    resetScroll = true;
    changed();
  }

  void open(String url) {
    try {
      new CustomTabsIntent.Builder().build().launchUrl(this, Uri.parse(url));
    } catch (Exception error) {
      state.message("A browser is needed to open this page.", true);
    }
  }

  private void begin() {
    try {
      open(state.begin().toString());
    } catch (Exception e) {
      state.message("Couldn’t start sign-in. Try again.", true);
    }
  }

  private void offerPush() {
    if (!active
        || isFinishing()
        || isDestroyed()
        || state.observer != this
        || !state.shouldOfferPush()) return;
    var first = getSharedPreferences("notifications", MODE_PRIVATE);
    if (first.getBoolean("offered", false)) return;
    first.edit().putBoolean("offered", true).apply();
    if (Build.VERSION.SDK_INT >= 33) {
      if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
              != PackageManager.PERMISSION_GRANTED
          && !shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS))
        enable();
    } else if (state.permitted()) state.permissionGranted();
  }

  void enable() {
    if (state.permitted()) {
      state.permissionGranted();
      return;
    }
    if (Build.VERSION.SDK_INT >= 33
        && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
            != PackageManager.PERMISSION_GRANTED) {
      requestPermissions(new String[] {Manifest.permission.POST_NOTIFICATIONS}, 17);
    } else {
      systemNotifications();
    }
  }

  private void systemNotifications() {
    startActivity(
        new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
            .putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName()));
  }

  @Override
  public void onRequestPermissionsResult(int code, String[] names, int[] results) {
    super.onRequestPermissionsResult(code, names, results);
    if (code != 17 || !state.linked) return;
    if (results.length > 0
        && results[0] == PackageManager.PERMISSION_GRANTED
        && Messages.allowed(this)) {
      state.permissionGranted();
    } else
      confirm(
          "Notifications are off",
          "Allow Bellmark notifications in Android Settings, then enable them here.",
          "Open settings",
          this::systemNotifications);
  }

  void compose(AlertDialog d) {
    dialog(d);
    draft = d;
  }

  void dialog(AlertDialog d) {
    if (popup != null) popup.dismiss();
    popup = d;
    dialogOpen = true;
    d.setOnDismissListener(
        x -> {
          if (draft == d) draft = null;
          if (popup == d) {
            dialogOpen = false;
            popup = null;
          }
        });
    d.show();
  }

  void confirm(String title, String text, String button, Runnable action) {
    dialog(
        new AlertDialog.Builder(this)
            .setTitle(title)
            .setMessage(text)
            .setPositiveButton(button, (d, w) -> action.run())
            .setNegativeButton("Cancel", null)
            .create());
  }

  void choose(String title, String[] options, int index, java.util.function.IntConsumer action) {
    dialog(
        new AlertDialog.Builder(this)
            .setTitle(title)
            .setSingleChoiceItems(
                options,
                index,
                (d, which) -> {
                  d.dismiss();
                  action.accept(which);
                })
            .setNegativeButton("Cancel", null)
            .create());
  }

  @Override
  public void changed() {
    if (isDestroyed() || isFinishing()) return;
    boolean welcome = !state.linked;
    if (active && state.shouldOfferPush()) handler.post(this::offerPush);
    if (welcome) {
      settings = false;
      showAll = false;
      if (popup != null) popup.dismiss();
    }
    boolean light =
        !welcome
            && (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK)
                != Configuration.UI_MODE_NIGHT_YES;
    var bars = WindowCompat.getInsetsController(getWindow(), root);
    bars.setAppearanceLightStatusBars(light);
    bars.setAppearanceLightNavigationBars(light);
    int previous = scroll == null || resetScroll ? 0 : scroll.getScrollY();
    resetScroll = false;
    root.setBackgroundColor(welcome ? GREEN : ui.paper);
    root.removeAllViews();
    scroll = new ScrollView(this);
    scroll.setFillViewport(true);
    LinearLayout col = ui.column();
    scroll.addView(col, FULL, WRAP);
    ui.flex(root, scroll);
    if (welcome) {
      welcome(col);
      return;
    }
    ui.pad(col, 20, 12);
    if (state.board == null) {
      ui.add(col, ui.logo(false), 6);
      if (state.working) ui.add(col, new ProgressBar(this), 40);
      else ui.add(col, ui.primary("Refresh", state::refresh), 32);
    } else if (settings) {
      new PreferencesScreen(this).show(col);
    } else {
      new AgendaScreen(this).show(col, showAll);
    }
    if (state.feedback != null) {
      if (dialogOpen && state.failed && active && !state.working)
        Toast.makeText(this, state.feedback, Toast.LENGTH_LONG).show();
      LinearLayout snack = ui.row();
      snack.setBackgroundColor(state.failed ? 0xff802c1a : GREEN);
      ui.pad(snack, 16, 6);
      ui.flex(snack, ui.text(state.feedback, 14, WHITE, false));
      if (state.undo != null) ui.add(snack, ui.plain("Undo", GOLD, state::undo), 4);
      else ui.add(snack, ui.plain("Dismiss", WHITE, state::dismiss), 3);
      root.addView(snack, FULL, WRAP);
    }
    if (!settings && state.board != null) {
      LinearLayout bar = ui.column();
      ui.pad(bar, 20, 10);
      boolean ready = state.board.configured;
      var create =
          ui.primary(
              ready ? "+   New reminder" : "Set time zone",
              () -> {
                if (ready)
                  state.prepareReminder(
                      () -> {
                        if (active
                            && !isFinishing()
                            && !isDestroyed()
                            && state.observer == this
                            && state.board.configured) new Composer(this).show();
                      });
                else preferences(true);
              });
      create.setEnabled(!state.working);
      ui.add(bar, create, 0);
      ui.add(root, bar, 0);
    }
    ScrollView sc = scroll;
    if (previous > 0) sc.post(() -> sc.scrollTo(0, previous));
  }

  private void welcome(LinearLayout col) {
    ui.pad(col, 28, 28);
    ui.add(col, ui.logo(true), 0);
    ui.flex(col, new View(this));
    ui.add(col, ui.heading("A little nudge,", 40, WHITE), 36);
    ui.add(col, ui.heading("right on time.", 40, GOLD), 5);
    ui.add(
        col,
        ui.text(
            "Get reminders on this phone with notes hidden. Manage notifications in Settings.",
            19,
            0xffd7e5df,
            false),
        22);
    ui.flex(col, new View(this));
    if (state.feedback != null) ui.add(col, ui.text(state.feedback, 16, GOLD, false), 15);
    var button =
        ui.button(
            state.working ? "Connecting…" : "Continue with Discord   →", GREEN, GOLD, this::begin);
    button.setMinHeight(ui.dp(56));
    button.setEnabled(!state.working);
    ui.add(col, button, 32);
    ui.add(
        col,
        ui.text(
            "Use your Discord account. Bellmark won’t read your other chats.",
            14,
            0xffcbdcd6,
            false),
        20);
    var policy = ui.plain("Privacy policy", GOLD, () -> open(Service.ORIGIN + "/privacy"));
    policy.setGravity(Gravity.START | Gravity.CENTER_VERTICAL);
    ui.pad(policy, 0, 6);
    ui.add(col, policy, 8);
  }
}
