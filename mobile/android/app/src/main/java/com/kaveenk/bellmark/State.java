package com.kaveenk.bellmark;

import static com.kaveenk.bellmark.Service.object;

import android.content.Context;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import com.google.firebase.messaging.FirebaseMessaging;
import java.util.Objects;
import org.json.JSONObject;

/** One serialized stream of mutations. A lost reply never submits an edit twice. */
final class State {
  interface Observer {
    void changed();
  }

  interface Transport {
    JSONObject call(String route, JSONObject body) throws Exception;
  }

  private final Context app;
  private final Session session;
  private final Handler main = new Handler(Looper.getMainLooper());
  private final Transport fixture;
  private boolean anotherRefresh, registering;
  private int permissionRevision = -1;
  private String address;
  private int enrollment;
  private long noticeVersion;
  Observer observer;
  Service.Proof proof;
  Board board;
  boolean working, linked;
  String feedback;
  boolean failed;
  JSONObject undo;

  State(Context context, Transport fixture) {
    app = context.getApplicationContext();
    session = new Session(app);
    this.fixture = fixture;
    linked = fixture != null || session.exists();
  }

  void notifyView() {
    if (observer != null) observer.changed();
  }

  void message(String text, boolean error) {
    noticeVersion++;
    feedback = text;
    failed = error;
    undo = null;
    notifyView();
    if (error) return;
    long n = noticeVersion;
    main.postDelayed(
        () -> {
          if (n == noticeVersion) dismiss();
        },
        12000);
  }

  void dismiss() {
    feedback = null;
    undo = null;
    noticeVersion++;
    notifyView();
  }

  Uri begin() throws Exception {
    proof = new Service.Proof();
    return proof.start();
  }

  void callback(Uri uri) {
    if (linked || working) return;
    try {
      if (proof == null) throw new Service.Failure("Start sign-in again on this phone.", 400);
      JSONObject grant = proof.finish(uri);
      proof = null;
      request("exchange", grant, null, null);
    } catch (Exception e) {
      message("Sign-in expired. Start again.", true);
    }
  }

  private JSONObject send(String route, JSONObject payload) throws Exception {
    if (fixture != null) return fixture.call(route, payload);
    String sessionKey = session.load();
    if (!route.equals("exchange")) return Service.post(route, sessionKey, payload);
    if (sessionKey != null) throw new Service.Failure("Refresh your existing session.", 409);
    JSONObject result = Service.post("exchange", null, payload);
    String key = result.getString("token");
    result.remove("token");
    try {
      new Board(result);
      session.save(key);
    } catch (Exception e) {
      try {
        Service.post("signout", key, object());
      } catch (Exception ignored) {
      }
      throw e;
    }
    return result;
  }

  private void reset() {
    enrollment++;
    registering = false;
    address = null;
    linked = false;
    proof = null;
    board = null;
    permissionRevision = -1;
    anotherRefresh = false;
    if (fixture == null) {
      session.forget();
      Messages.clear(app);
    }
  }

  private void request(String route, JSONObject data, String success, Runnable onSuccess) {
    if (working) return;
    working = true;
    notifyView();
    Messages.NETWORK.execute(
        () -> {
          try {
            JSONObject result = send(route, data);
            Board snapshot = route.equals("signout") ? null : new Board(result);
            main.post(
                () -> {
                  working = false;
                  if (snapshot == null) {
                    reset();
                    dismiss();
                    return;
                  }
                  board = snapshot;
                  linked = true;
                  if (success != null) {
                    message(success, false);
                    undo = board.undo;
                  } else if (failed) {
                    dismiss();
                  }
                  if (onSuccess != null) onSuccess.run();
                  notifyView();
                  if (anotherRefresh) {
                    anotherRefresh = false;
                    refresh();
                  } else if (permissionRevision >= 0) {
                    int approved = permissionRevision;
                    permissionRevision = -1;
                    if (approved == board.device.optInt("revision")
                        && !board.device.optBoolean("enabled")) permissionGranted();
                    else refreshDevice();
                  } else if (route.equals("sync") || route.equals("exchange")) refreshDevice();
                });
          } catch (Exception e) {
            Board newer = null;
            Exception failure = e;
            if (e instanceof Service.Failure f
                && f.status == 409
                && !route.equals("sync")
                && !route.equals("exchange")) {
              try {
                newer = new Board(send("sync", object()));
              } catch (Exception problem) {
                if (problem instanceof Service.Failure revoked && revoked.status == 401)
                  failure = problem;
              }
            }
            Board update = newer;
            Exception reason = failure;
            main.post(
                () -> {
                  working = false;
                  anotherRefresh = false;
                  permissionRevision = -1;
                  if (update != null) board = update;
                  if (reason instanceof Service.Failure f
                      && f.status == 401
                      && !route.equals("exchange")) reset();
                  if (route.equals("alerts")) address = null;
                  message(
                      reason instanceof Service.Failure
                          ? reason.getMessage()
                          : "Couldn’t reach Bellmark. Refresh before retrying a change.",
                      true);
                });
          }
        });
  }

  void refresh() {
    if (!linked) return;
    if (working) {
      anotherRefresh = true;
      return;
    }
    request("sync", object(), null, null);
  }

  void prepareReminder(Runnable ready) {
    if (linked && !working) request("sync", object("settings", true), null, ready);
  }

  boolean shouldOfferPush() {
    return fixture == null
        && linked
        && !working
        && board != null
        && hasPush()
        && board.preferences.optBoolean("enabled")
        && board.device.optInt("revision") == 1
        && !board.device.optBoolean("enabled");
  }

  void signOut() {
    request("signout", object(), null, null);
  }

  void settings(String field, Object value) {
    request(
        "preferences",
        object(
            "previous",
            board.previous,
            "changes",
            object(field, value),
            "chatConsent",
            field.equals("chat") && Boolean.TRUE.equals(value)),
        "Settings saved",
        null);
  }

  void change(Board.Item item, String action, int minutes) {
    JSONObject payload = object("id", item.id, "version", item.version, "action", action);
    if (action.equals("snooze")) {
      payload =
          object("id", item.id, "version", item.version, "action", action, "minutes", minutes);
    }
    String done =
        switch (action) {
          case "done" -> item.recurring ? "Occurrence complete" : "Marked done";
          case "cancel" -> item.recurring ? "Series cancelled" : "Reminder cancelled";
          case "skip" -> "Occurrence skipped";
          default -> "Snoozed for " + minutes + " minutes";
        };
    request("action", payload, done, null);
  }

  void undo() {
    if (undo == null) return;
    request(
        "action",
        object("action", "undo", "id", undo.optString("id"), "version", undo.optInt("version")),
        "Reminder restored",
        null);
  }

  void create(JSONObject payload, Runnable onSuccess) {
    request("action", payload, "Reminder scheduled", onSuccess);
  }

  boolean hasPush() {
    return fixture != null || (BuildConfig.PUSH_CONFIGURED && board.device.optBoolean("available"));
  }

  boolean permitted() {
    return fixture != null || Messages.allowed(app);
  }

  // A permission dialog can resume the activity while its sync is in flight.
  // Wait for that reply. Never replace a newer preference or a revoked session.
  void permissionGranted() {
    if (!linked || board == null || !permitted() || board.device.optBoolean("enabled")) return;
    if (working) {
      permissionRevision = board.device.optInt("revision");
      return;
    }
    enable(false, true);
  }

  private void refreshDevice() {
    if (fixture != null) return;
    if (!board.device.optBoolean("enabled")) {
      if (address != null) {
        address = null;
        Messages.clear(app);
      }
      return;
    }
    if (!permitted()) {
      disable();
      return;
    }
    if (hasPush() && address == null) enable(board.device.optBoolean("previews"), false);
  }

  void enable(boolean previews, boolean explicit) {
    if (!hasPush() || !permitted() || registering || working || !linked) return;
    if (fixture != null) {
      request(
          "alerts",
          object("enabled", true, "previews", previews),
          "Notification settings saved",
          null);
      return;
    }
    int sequence = ++enrollment;
    registering = true;
    int revision = board.device.optInt("revision");
    main.postDelayed(
        () -> {
          if (registering && sequence == enrollment) {
            enrollment++;
            registering = false;
            message("Couldn’t register. Check Google Play services and try again.", true);
          }
        },
        25000);
    FirebaseMessaging.getInstance()
        .getToken()
        .addOnCompleteListener(
            task -> {
              if (sequence != enrollment) return;
              registering = false;
              if (!linked || revision != board.device.optInt("revision") || !permitted()) return;
              if (!task.isSuccessful() || task.getResult() == null) {
                message("Check your internet connection and Google Play services.", true);
                return;
              }
              if (working) {
                if (explicit) message("Finish saving changes, then try notifications again.", true);
                else anotherRefresh = true;
                return;
              }
              String token = task.getResult();
              if (Objects.equals(token, address)
                  && previews == board.device.optBoolean("previews")
                  && board.device.optBoolean("enabled")) return;
              request(
                  "alerts",
                  object(
                      "enabled",
                      true,
                      "revision",
                      revision,
                      "previews",
                      previews,
                      "environment",
                      "android",
                      "token",
                      token),
                  explicit ? "Notification settings saved" : null,
                  () -> {
                    address = token;
                    FirebaseMessaging.getInstance().setAutoInitEnabled(true);
                    if (!previews)
                      app.getSystemService(android.app.NotificationManager.class).cancelAll();
                  });
            });
  }

  void disable() {
    permissionRevision = -1;
    if (working) return;
    ++enrollment;
    registering = false;
    request(
        "alerts",
        object("revision", board.device.optInt("revision"), "enabled", false),
        "Notifications off",
        () -> {
          address = null;
          if (fixture == null) Messages.clear(app);
        });
  }

  void test() {
    request("test", object(), "Test accepted. Check your notifications.", null);
  }
}
