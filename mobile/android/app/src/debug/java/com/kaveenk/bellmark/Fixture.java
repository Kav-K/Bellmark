package com.kaveenk.bellmark;

import static com.kaveenk.bellmark.Service.object;

import android.content.Context;
import android.content.Intent;
import android.os.Build;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.Arrays;
import org.json.JSONArray;
import org.json.JSONObject;

/** Offline fake data for an empty emulator. Never run this against a linked device. */
final class Fixture implements State.Transport {
  static State.Transport select(Context context, Intent intent) {
    if (intent == null || !Build.PRODUCT.contains("sdk") || new Session(context).exists())
      return null;
    if (!intent.getBooleanExtra("preview", false)) return null;
    return new Fixture(intent.getBooleanExtra("blank", false));
  }

  private final JSONObject state;
  private final long now =
      LocalDate.now().atTime(9, 0).atZone(ZoneId.of("America/Toronto")).toInstant().toEpochMilli();
  private JSONArray items = new JSONArray(), before;
  private final JSONObject device =
      object(
          "id", "demo-A4Kn3", "available", true, "revision", 1, "enabled", true, "previews", false);
  private final JSONObject pref =
      object(
          "enabled",
          true,
          "zone",
          "America/Toronto",
          "follow",
          2,
          "callDelay",
          5,
          "briefing",
          8,
          "timeHelp",
          true,
          "chat",
          false);

  Fixture(boolean blank) {
    if (blank) {
      try {
        device.put("enabled", false);
        pref.put("zone", JSONObject.NULL);
        pref.put("briefing", JSONObject.NULL);
      } catch (Exception e) {
        throw new IllegalStateException();
      }
    } else {
      add("Pick up the library books", -15, true, 0, "Once");
      add("Water the balcony herbs", 60, false, 60, "Every two days");
      add("Call the bike shop", 180, false, 0, "Once");
      add("Send the design notes", 465, false, 0, "Weekdays");
      add("Stock up on coffee", 1560, false, 0, "Every two weeks");
      add("Museum tickets", 1725, false, 0, "Once");
    }
    state =
        object(
            "previous",
            "preview",
            "items",
            items,
            "preferences",
            pref,
            "device",
            device,
            "now",
            now);
  }

  private void add(String text, long minutes, boolean important, int persistent, String rule) {
    items.put(
        object(
            "id",
            Service.random(16),
            "version",
            1,
            "due",
            now + minutes * 60_000,
            "important",
            important,
            "persistent",
            persistent,
            "note",
            text,
            "recurring",
            !rule.equals("Once"),
            "repeat",
            rule));
  }

  public JSONObject call(String route, JSONObject payload) throws Exception {
    state.remove("undo");
    state.remove("settings");
    if (route.equals("sync") && payload.optBoolean("settings")) {
      state.put(
          "settings",
          object(
              "phone",
              object(
                  "revision",
                  "test-phone",
                  "verified",
                  true,
                  "sms",
                  true,
                  "smsAvailable",
                  true,
                  "calls",
                  true),
              "limits",
              object("sms", 3, "call", 1)));
    }
    if (route.equals("alerts")) {
      device.put("enabled", payload.getBoolean("enabled"));
      device.put("previews", payload.optBoolean("previews"));
    }
    if (route.equals("preferences")) {
      JSONObject changes = payload.getJSONObject("changes");
      var keys = changes.keys();
      while (keys.hasNext()) {
        String name = keys.next();
        pref.put(name, changes.get(name));
      }
    }
    if (route.equals("action")) {
      String action = payload.getString("action");
      if (action.equals("undo") && before != null) items = before;
      else if (action.equals("create")) {
        int index = Arrays.asList(Board.RULES).indexOf(payload.getString("rule"));
        add(
            payload.getString("note"),
            (payload.getLong("at") - now) / 60_000,
            payload.getBoolean("important"),
            payload.getInt("persistent"),
            Board.LABELS[index]);
      } else
        for (int i = 0; i < items.length(); i++) {
          JSONObject item = items.getJSONObject(i);
          if (!payload.getString("id").equals(item.getString("id"))) continue;
          before = new JSONArray(items.toString());
          if (action.equals("snooze")) item.put("due", now + payload.getInt("minutes") * 60_000L);
          else {
            if (item.getBoolean("recurring") && !action.equals("cancel"))
              item.put("due", item.getLong("due") + 86400000);
            else items.remove(i);
            state.put(
                "undo",
                object("id", item.getString("id"), "version", 2, "undoUntil", now + 300000));
          }
          break;
        }
      state.put("items", items);
    }
    return new JSONObject(state.toString());
  }
}
