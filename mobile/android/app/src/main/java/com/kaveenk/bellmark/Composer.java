package com.kaveenk.bellmark;

import static com.kaveenk.bellmark.Service.object;
import static com.kaveenk.bellmark.Ui.*;

import android.app.AlertDialog;
import android.app.DatePickerDialog;
import android.app.TimePickerDialog;
import android.text.InputFilter;
import android.view.Gravity;
import android.widget.ArrayAdapter;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.Spinner;
import android.widget.TextView;
import java.time.*;
import java.time.format.DateTimeFormatter;
import java.time.format.FormatStyle;
import java.util.List;

final class Composer {
  private final MainActivity owner;
  private final Board board;
  private final Ui ui;
  private final String once = Service.random(16);
  private LocalDateTime due;
  private Button date, time, save;
  private EditText input;
  private CheckBox important, phone;
  private Spinner repeat, interval;
  private TextView problem;
  private AlertDialog dialog;

  Composer(MainActivity owner) {
    this.owner = owner;
    board = owner.state.board;
    ui = owner.ui;
    due =
        Instant.ofEpochMilli(board.now())
            .atZone(board.zone)
            .toLocalDateTime()
            .plusHours(1)
            .withSecond(0)
            .withNano(0);
  }

  void show() {
    var box = ui.column();
    ui.pad(box, 22, 14);
    var content = new ScrollView(owner);
    content.addView(box, FULL, WRAP);
    input = new EditText(owner);
    input.setSaveEnabled(false);
    input.setImportantForAutofill(android.view.View.IMPORTANT_FOR_AUTOFILL_NO);
    input.setHint("What should I remind you about?");
    input.setTextSize(17);
    input.setMinLines(2);
    input.setMaxLines(6);
    input.setGravity(Gravity.TOP | Gravity.START);
    input.setFilters(new InputFilter[] {new InputFilter.LengthFilter(240)});
    ui.add(box, input, 0);
    ui.add(
        box,
        ui.text("When · " + board.zone.getId().replace('_', ' '), 14, ui.secondary, false),
        12);
    date = ui.secondary("", this::chooseDate);
    time = ui.secondary("", this::chooseTime);
    updateDate();
    ui.add(box, date, 8);
    ui.add(box, time, 6);
    repeat = choice(box, "Repeat", Board.LABELS);
    interval = choice(box, "Keep nudging", Board.CADENCE);
    important = new CheckBox(owner);
    important.setText(R.string.important);
    important.setTextSize(16);
    important.setMinHeight(ui.dp(48));
    ui.add(box, important, 2);
    phone = new CheckBox(owner);
    phone.setText("Use saved phone alerts");
    phone.setTextSize(16);
    phone.setMinHeight(ui.dp(48));
    phone.setChecked(true);
    phone.setVisibility(
        board.phoneFor(false) == null ? android.view.View.GONE : android.view.View.VISIBLE);
    important.setOnCheckedChangeListener(
        (button, value) ->
            phone.setVisibility(
                board.phoneFor(value) == null
                    ? android.view.View.GONE
                    : android.view.View.VISIBLE));
    ui.add(box, phone, 0);
    String hint =
        board.preferences.optBoolean("enabled")
            ? "Discord and enabled push alerts are included. Calls are for important reminders"
                  + " only."
            : "Delivery is paused. Resume it in Settings to receive alerts.";
    if (board.preferences.optInt("follow") == 0) hint += " Turn on follow-ups for nudges.";
    ui.add(box, ui.text(hint, 14, ui.secondary, false), 8);
    problem = ui.text("", 15, ui.rust, false);
    problem.setAccessibilityLiveRegion(android.view.View.ACCESSIBILITY_LIVE_REGION_POLITE);
    ui.add(box, problem, 6);
    dialog =
        new AlertDialog.Builder(owner)
            .setTitle("New reminder")
            .setView(content)
            .setNegativeButton("Cancel", null)
            .setPositiveButton("Schedule", null)
            .create();
    dialog.setCanceledOnTouchOutside(false);
    owner.compose(dialog);
    save = dialog.getButton(AlertDialog.BUTTON_POSITIVE);
    save.setOnClickListener(v -> submit());
  }

  private Spinner choice(LinearLayout layout, String name, String[] values) {
    ui.add(layout, ui.text(name, 14, ui.secondary, false), 12);
    var field = new Spinner(owner, Spinner.MODE_DIALOG);
    field.setPrompt(name);
    field.setContentDescription(name);
    var adapter = new ArrayAdapter<String>(owner, android.R.layout.simple_spinner_item, values);
    adapter.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item);
    field.setAdapter(adapter);
    field.setMinimumHeight(ui.dp(46));
    ui.add(layout, field, 1);
    return field;
  }

  private void updateDate() {
    date.setText(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM).format(due));
    time.setText(DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).format(due));
  }

  private void chooseTime() {
    new TimePickerDialog(
            owner,
            (v, h, m) -> {
              due = due.withHour(h).withMinute(m);
              updateDate();
            },
            due.getHour(),
            due.getMinute(),
            android.text.format.DateFormat.is24HourFormat(owner))
        .show();
  }

  private void chooseDate() {
    new DatePickerDialog(
            owner,
            (v, y, m, d) -> {
              due = LocalDateTime.of(LocalDate.of(y, m + 1, d), due.toLocalTime());
              updateDate();
            },
            due.getYear(),
            due.getMonthValue() - 1,
            due.getDayOfMonth())
        .show();
  }

  private void submit() {
    if (owner.state.working) return;
    String note = input.getText().toString().trim();
    if (note.isEmpty()) {
      input.setError(owner.getString(R.string.no_note));
      input.requestFocus();
      return;
    }
    List<ZoneOffset> offsets = board.zone.getRules().getValidOffsets(due);
    if (offsets.isEmpty()) {
      problem.setText(R.string.time_gap);
      return;
    }
    if (offsets.size() == 2) {
      String[] choices = {"First · UTC" + offsets.get(0), "Second · UTC" + offsets.get(1)};
      new AlertDialog.Builder(owner)
          .setTitle("This time occurs twice")
          .setItems(choices, (d, i) -> save(note, offsets.get(i)))
          .setNegativeButton("Cancel", null)
          .show();
    } else save(note, offsets.get(0));
  }

  private void save(String note, ZoneOffset offset) {
    long at = due.atOffset(offset).toInstant().toEpochMilli();
    if (at < board.now() + 15_000) {
      problem.setText(R.string.too_soon);
      return;
    }
    var payload =
        object(
            "action",
            "create",
            "note",
            note,
            "once",
            once,
            "at",
            at,
            "rule",
            Board.RULES[repeat.getSelectedItemPosition()],
            "persistent",
            Board.INTERVALS[interval.getSelectedItemPosition()],
            "important",
            important.isChecked());
    String revision = board.phoneFor(important.isChecked());
    if (revision != null && phone.isChecked()) {
      try {
        payload.put("delivery", object("confirm", true, "revision", revision));
      } catch (org.json.JSONException invalid) {
        problem.setText("Choose delivery again.");
        return;
      }
    }
    owner.state.create(
        payload,
        () -> {
          if (dialog.isShowing()) dialog.dismiss();
        });
  }
}
