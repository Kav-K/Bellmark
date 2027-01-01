package com.kaveenk.bellmark;

import static com.kaveenk.bellmark.Ui.*;

import android.app.AlertDialog;
import android.text.Editable;
import android.text.TextWatcher;
import android.widget.ArrayAdapter;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ListView;
import android.widget.Switch;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Locale;
import org.json.JSONObject;

final class PreferencesScreen {
  private final MainActivity owner;
  private final State state;
  private final Ui ui;
  private final Board board;
  private final JSONObject p, d;

  PreferencesScreen(MainActivity activity) {
    owner = activity;
    state = owner.state;
    board = state.board;
    ui = owner.ui;
    p = board.preferences;
    d = board.device;
  }

  void show(LinearLayout col) {
    LinearLayout heading = ui.row();
    ui.flex(heading, ui.heading("Settings", 32, ui.ink));
    ui.add(heading, ui.plain("Close", ui.leaf, () -> owner.preferences(false)), 0);
    ui.add(col, heading, 0);
    if (!board.configured) zone(col);
    ui.label(col, "This phone");
    LinearLayout alerts = ui.card(ui.shade);
    boolean enabled = d.optBoolean("enabled");
    if (state.hasPush() || enabled) {
      toggle(
          alerts,
          "Push notifications",
          enabled,
          () -> {
            if (enabled) state.disable();
            else owner.enable();
          });
      if (enabled) {
        toggle(
            alerts,
            "Show note previews",
            d.optBoolean("previews"),
            () -> {
              if (d.optBoolean("previews")) state.enable(false, true);
              else
                owner.confirm(
                    "Show reminder notes?",
                    "Google will process the note, which may appear on your lock screen. You can"
                        + " turn previews off at any time.",
                    "Show previews",
                    () -> state.enable(true, true));
            });
        ui.add(alerts, ui.secondary("Send a test notification", state::test), 10);
      }
      detail(
          alerts,
          d.optBoolean("previews")
              ? "Notes may appear on your lock screen."
              : "Alerts keep the note private until you open Bellmark.");
    } else
      detail(alerts, "Push is unavailable in this build. You can still use Discord reminders.");
    ui.add(col, alerts, 10);
    if (board.configured) zone(col);

    ui.label(col, "Across Bellmark");
    var global = ui.card(ui.shade);
    toggle(
        global,
        "Deliver my reminders",
        p.optBoolean("enabled"),
        () -> {
          if (!p.optBoolean("enabled")) state.settings("enabled", true);
          else
            owner.confirm(
                "Pause all reminders?",
                "Stops delivery across Discord, linked phones, texts and calls. Resume here"
                    + " whenever you like.",
                "Pause delivery",
                () -> state.settings("enabled", false));
        });
    int hour = p.optInt("briefing", 0);
    String[] morning = {"Off", "5 AM", "6 AM", "7 AM", "8 AM", "9 AM", "10 AM", "11 AM"};
    int selected = hour == 0 ? 0 : hour - 4;
    row(
        global,
        "Morning DM",
        morning[selected],
        () -> {
          if (!board.configured) {
            zones();
            return;
          }
          owner.choose(
              "Morning DM",
              morning,
              selected,
              i -> state.settings("briefing", i == 0 ? JSONObject.NULL : i + 4));
        });
    String[] follow = {"Off", "One", "Two"};
    row(
        global,
        "Follow-up DMs",
        follow[p.optInt("follow")],
        () ->
            owner.choose(
                "Follow-up DMs", follow, p.optInt("follow"), i -> state.settings("follow", i)));
    int delay = p.optInt("callDelay");
    int index = delay == 15 ? 2 : delay == 5 ? 1 : 0;
    String[] delays = {"At due time", "5 minutes", "15 minutes"};
    row(
        global,
        "Important call delay",
        delays[index],
        () ->
            owner.choose(
                "Important call delay",
                delays,
                index,
                i -> state.settings("callDelay", new int[] {0, 5, 15}[i])));
    detail(
        global,
        "Turning off follow-ups also stops persistent nudges. Call delay applies only if you’ve"
            + " opted in to calls.");
    ui.add(col, global, 10);

    ui.label(col, "Optional AI");
    var ai = ui.card(ui.shade);
    toggle(
        ai,
        "Suggest times with AI",
        p.optBoolean("timeHelp"),
        () -> state.settings("timeHelp", !p.optBoolean("timeHelp")));
    toggle(
        ai,
        "Chat in Bellmark DMs",
        p.optBoolean("chat"),
        () -> {
          if (p.optBoolean("chat")) state.settings("chat", false);
          else if (!board.configured) zones();
          else
            owner.confirm(
                "Turn on reminder chat?",
                "Bellmark sends your messages to the bot, recent conversation and active reminder"
                    + " notes and schedules to OpenAI. Memory lasts 20 minutes. You review changes"
                    + " before saving.",
                "Enable chat",
                () -> state.settings("chat", true));
        });
    detail(
        ai,
        "Time suggestions send uncertain phrases and your local clock to OpenAI. Chat shares active"
            + " notes and recent conversation. Turn it off to clear memory.");
    ui.add(col, ai, 10);
    ui.label(col, "Account");
    ui.add(
        col,
        ui.secondary(
            "Texts, calls and calendar ↗", () -> owner.open(Service.ORIGIN + "/app#settings")),
        12);
    ui.add(
        col, ui.plain("Privacy policy", ui.leaf, () -> owner.open(Service.ORIGIN + "/privacy")), 5);
    ui.add(col, ui.plain("Terms of use", ui.leaf, () -> owner.open(Service.ORIGIN + "/terms")), 0);
    ui.add(
        col,
        ui.plain(
            "Sign out",
            ui.rust,
            () ->
                owner.confirm(
                    "Sign out on this phone?",
                    "New push notifications stop here. Your reminders stay in Bellmark.",
                    "Sign out",
                    state::signOut)),
        0);
    ui.add(col, ui.text(board.label() + "    ·    Bellmark 1.0", 13, ui.secondary, false), 8);
  }

  private void detail(LinearLayout card, String text) {
    ui.add(card, ui.text(text, 14, ui.secondary, false), 9);
  }

  private void toggle(LinearLayout card, String title, boolean value, Runnable update) {
    Switch control = new Switch(owner);
    control.setSwitchPadding(ui.dp(14));
    control.setText(title);
    control.setTextSize(16);
    control.setTextColor(ui.ink);
    control.setChecked(value);
    control.setMinHeight(ui.dp(52));
    control.setEnabled(!state.working);
    control.setOnClickListener(
        view -> {
          control.setChecked(value);
          update.run();
        });
    ui.add(card, control, 2);
  }

  private void row(LinearLayout card, String title, String value, Runnable open) {
    var row = ui.row();
    var left = ui.column();
    ui.add(left, ui.text(title, 16, ui.ink, false), 0);
    ui.add(left, ui.text(value, 14, ui.leaf, true), 4);
    ui.flex(row, left);
    ui.add(row, ui.text("›", 22, ui.secondary, false), 9);
    ui.pad(row, 0, 10);
    ui.click(row, open);
    row.setEnabled(!state.working);
    ui.add(card, row, 1);
  }

  private void zone(LinearLayout col) {
    var zone = ui.card(ui.shade);
    ui.pad(zone, 16, 6);
    row(
        zone,
        "Time zone",
        board.configured ? board.zone.getId().replace('_', ' ') : "Choose your time zone",
        this::zones);
    ui.add(col, zone, 14);
  }

  private void zones() {
    LinearLayout box = ui.column();
    ui.pad(box, 20, 7);
    EditText search = new EditText(owner);
    search.setHint("Search cities");
    search.setSingleLine(true);
    ui.add(box, search, 5);
    var all = new ArrayList<String>();
    for (String zone : ZoneId.getAvailableZoneIds())
      if (zone.contains("/") || zone.equals("UTC")) all.add(zone);
    Collections.sort(all);
    String current = ZoneId.systemDefault().getId();
    all.remove(current);
    all.add(0, current);
    ListView list = new ListView(owner);
    var zones = new ArrayList<String>();
    var labels = new ArrayAdapter<String>(owner, android.R.layout.simple_list_item_1);
    list.setAdapter(labels);
    Runnable refresh =
        () -> {
          labels.clear();
          zones.clear();
          String q = search.getText().toString().toLowerCase(Locale.ROOT).trim();
          for (String id : all) {
            String name = id.replace('_', ' ');
            if (name.toLowerCase(Locale.ROOT).contains(q)) {
              zones.add(id);
              labels.add(name + (id.equals(current) ? " · This phone" : ""));
            }
          }
        };
    refresh.run();
    search.addTextChangedListener(
        new TextWatcher() {
          public void beforeTextChanged(CharSequence s, int start, int count, int after) {}

          public void onTextChanged(CharSequence s, int start, int before, int count) {
            refresh.run();
          }

          public void afterTextChanged(Editable e) {}
        });
    box.addView(list, FULL, ui.dp(340));
    AlertDialog dialog =
        new AlertDialog.Builder(owner)
            .setTitle("Time zone")
            .setView(box)
            .setNegativeButton("Cancel", null)
            .create();
    list.setOnItemClickListener(
        (a, v, index, n) -> {
          dialog.dismiss();
          state.settings("zone", zones.get(index));
        });
    owner.dialog(dialog);
  }
}
