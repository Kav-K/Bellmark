package com.kaveenk.bellmark;

import static com.kaveenk.bellmark.Service.object;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import androidx.annotation.NonNull;
import com.google.firebase.messaging.FirebaseMessaging;
import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

/** Android owns background notification display. Keep the foreground copy private too. */
public final class Messages extends FirebaseMessagingService {
  static final String CHANNEL = "reminders";
  static final String REFRESH = "com.kaveenk.bellmark.REFRESH";
  static final ExecutorService NETWORK = Executors.newSingleThreadExecutor();

  static void channel(Context context) {
    NotificationChannel channel =
        new NotificationChannel(CHANNEL, "Reminders", NotificationManager.IMPORTANCE_HIGH);
    channel.setDescription("Due reminders, nudges and test notifications");
    channel.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
    context.getSystemService(NotificationManager.class).createNotificationChannel(channel);
  }

  static boolean allowed(Context context) {
    if (Build.VERSION.SDK_INT >= 33
        && context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
            != PackageManager.PERMISSION_GRANTED) return false;
    NotificationManager manager = context.getSystemService(NotificationManager.class);
    NotificationChannel channel = manager.getNotificationChannel(CHANNEL);
    return manager.areNotificationsEnabled()
        && channel != null
        && channel.getImportance() != NotificationManager.IMPORTANCE_NONE;
  }

  static void clear(Context context) {
    context.getSystemService(NotificationManager.class).cancelAll();
    if (BuildConfig.PUSH_CONFIGURED) {
      FirebaseMessaging fcm = FirebaseMessaging.getInstance();
      fcm.setAutoInitEnabled(false);
      fcm.deleteToken();
    }
  }

  @Override
  public void onNewToken(@NonNull String token) {
    // Never enroll a new installation from an SDK callback. A user action
    // and a current server revision are required to turn notifications on.
    if (!BuildConfig.PUSH_CONFIGURED || !allowed(this)) return;
    Session session = new Session(this);
    if (!session.exists()) return;
    NETWORK.execute(
        () -> {
          try {
            String credential = session.load();
            if (credential == null) return;
            JSONObject device = Service.post("sync", credential, object()).getJSONObject("device");
            if (!device.getBoolean("enabled") || !allowed(this)) return;
            Service.post(
                "alerts",
                credential,
                object(
                    "revision",
                    device.getInt("revision"),
                    "enabled",
                    true,
                    "token",
                    token,
                    "environment",
                    "android",
                    "previews",
                    device.getBoolean("previews")));
          } catch (Exception ignored) {
            // The next foreground sync retries registration without logging the address.
          }
        });
  }

  @Override
  @SuppressLint("MissingPermission")
  public void onMessageReceived(@NonNull RemoteMessage message) {
    RemoteMessage.Notification notice = message.getNotification();
    if (notice == null || notice.getBody() == null || !new Session(this).exists()) return;
    channel(this);
    if (!allowed(this)) return;
    Intent open =
        new Intent(this, MainActivity.class)
            .setAction(REFRESH)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
    PendingIntent tap =
        PendingIntent.getActivity(
            this, 0, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    Notification n =
        new Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.notify)
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setCategory(Notification.CATEGORY_REMINDER)
            .setContentTitle("Bellmark")
            .setContentText(notice.getBody())
            .setColor(getColor(R.color.green))
            .setStyle(new Notification.BigTextStyle().bigText(notice.getBody()))
            .setContentIntent(tap)
            .setAutoCancel(true)
            .build();
    String tag = notice.getTag();
    getSystemService(NotificationManager.class).notify(tag == null ? "bellmark" : tag, 0, n);
    sendBroadcast(new Intent(REFRESH).setPackage(getPackageName()));
  }
}
