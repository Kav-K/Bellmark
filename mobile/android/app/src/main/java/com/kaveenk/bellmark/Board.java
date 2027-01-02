package com.kaveenk.bellmark;

import java.time.*;
import java.time.format.DateTimeFormatter;
import java.time.format.FormatStyle;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

final class Board {
  final JSONObject preferences, device, undo;
  private final String phoneRevision;
  private final boolean texts, calls;
  final String previous;
  final ZoneId zone;
  final boolean configured;
  final List<Item> items = new ArrayList<>();
  private final long offset;
  static final String[] RULES = {
    "once", "hourly", "daily", "weekdays", "weekends", "weekly", "biweekly", "monthly", "yearly"
  };
  static final String[] LABELS = {
    "Once",
    "Every hour",
    "Every day",
    "Weekdays",
    "Weekends",
    "Every week",
    "Every two weeks",
    "Every month",
    "Every year"
  };
  static final int[] INTERVALS = {0, 15, 30, 60, 180, 360, 1440};
  static final String[] CADENCE = {
    "Off",
    "Every 15 minutes",
    "Every 30 minutes",
    "Every hour",
    "Every 3 hours",
    "Every 6 hours",
    "Every day"
  };

  Board(JSONObject json) throws JSONException {
    device = json.getJSONObject("device");
    preferences = json.getJSONObject("preferences");
    // Keep only eligibility and the consent version in the draft, never a phone number.
    JSONObject panel = json.optJSONObject("settings");
    JSONObject phone = panel == null ? null : panel.optJSONObject("phone");
    JSONObject limits = panel == null ? null : panel.optJSONObject("limits");
    boolean active =
        preferences.optBoolean("enabled")
            && phone != null
            && limits != null
            && phone.optBoolean("verified")
            && !phone.optString("revision").isEmpty();
    phoneRevision = active ? phone.optString("revision") : null;
    texts =
        active
            && limits.optInt("sms") > 0
            && phone.optBoolean("sms")
            && phone.optBoolean("smsAvailable")
            && !phone.optBoolean("smsPaused")
            && !phone.optBoolean("smsStopped");
    calls = active && limits.optInt("call") > 0 && phone.optBoolean("calls");
    previous = json.getString("previous");
    undo = json.optJSONObject("undo");
    offset = json.getLong("now") - System.currentTimeMillis();
    configured = !preferences.isNull("zone");
    zone = configured ? ZoneId.of(preferences.getString("zone")) : ZoneId.systemDefault();
    JSONArray rows = json.getJSONArray("items");
    for (int i = 0; i < rows.length(); i++) items.add(new Item(rows.getJSONObject(i)));
    items.sort(Comparator.comparingLong(item -> item.due));
  }

  String phoneFor(boolean important) {
    return texts || (important && calls) ? phoneRevision : null;
  }

  long now() {
    return System.currentTimeMillis() + offset;
  }

  String label() {
    String id = device.optString("id");
    return "Android · " + id.substring(Math.max(0, id.length() - 5));
  }

  LocalDate day(long t) {
    return Instant.ofEpochMilli(t).atZone(zone).toLocalDate();
  }

  String time(long t) {
    return DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT)
        .format(Instant.ofEpochMilli(t).atZone(zone));
  }

  String date(long t) {
    return DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM).format(day(t));
  }

  String group(long time) {
    if (time <= now()) return "Due now";
    LocalDate today = day(now());
    if (day(time).equals(today)) return "Later today";
    return day(time).equals(today.plusDays(1)) ? "Tomorrow" : date(time);
  }

  static final class Item {
    final String id, note, repeat;
    final boolean recurring, important;
    final int persistent, version;
    final long due, next;

    Item(JSONObject row) throws JSONException {
      id = row.getString("id");
      note = row.getString("note");
      repeat = row.getString("repeat");
      recurring = row.getBoolean("recurring");
      important = row.getBoolean("important");
      persistent = row.getInt("persistent");
      due = row.getLong("due");
      next = row.optLong("next", 0);
      version = row.getInt("version");
    }

    String detail() {
      String label = recurring ? repeat : "";
      for (int i = 1; i < INTERVALS.length; i++) {
        if (INTERVALS[i] == persistent)
          return label
              + (label.isEmpty() ? "" : "  ·  ")
              + "Nudge "
              + CADENCE[i].toLowerCase(java.util.Locale.ROOT);
      }
      return label;
    }
  }
}
