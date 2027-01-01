package com.kaveenk.bellmark;

import android.net.Uri;
import android.util.Base64;
import androidx.annotation.Nullable;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.List;
import javax.net.ssl.HttpsURLConnection;
import org.json.JSONException;
import org.json.JSONObject;

/** The service origin and redirect destination are fixed at compile time. */
final class Service {
  static final String ORIGIN = "https://remind.kaveenk.com";
  static final List<String> ROUTES =
      Arrays.asList("exchange", "sync", "preferences", "action", "alerts", "test", "signout");

  static final class Failure extends Exception {
    final int status;

    Failure(String message, int status) {
      super(message);
      this.status = status;
    }
  }

  static String encode(byte[] bytes) {
    return Base64.encodeToString(bytes, Base64.NO_PADDING | Base64.NO_WRAP | Base64.URL_SAFE);
  }

  static String random(int n) {
    byte[] bytes = new byte[n];
    new SecureRandom().nextBytes(bytes);
    return encode(bytes);
  }

  static JSONObject object(Object... pairs) {
    JSONObject json = new JSONObject();
    try {
      for (int i = 0; i < pairs.length; i += 2) json.put((String) pairs[i], pairs[i + 1]);
      return json;
    } catch (JSONException e) {
      throw new IllegalArgumentException("Invalid request.");
    }
  }

  /** The verifier stays in this process. Restart sign-in if Android reclaims it. */
  static final class Proof {
    final String state = random(32);
    private final String verifier = random(32);
    private final long created = android.os.SystemClock.elapsedRealtime();

    Uri start() throws Exception {
      String hash =
          encode(
              MessageDigest.getInstance("SHA-256")
                  .digest(verifier.getBytes(StandardCharsets.US_ASCII)));
      return Uri.parse(ORIGIN + "/companion/connect")
          .buildUpon()
          .appendQueryParameter("platform", "android")
          .appendQueryParameter("state", state)
          .appendQueryParameter("challenge", hash)
          .build();
    }

    JSONObject finish(Uri uri) throws Failure {
      if (uri != null
          && "com.kaveenk.bellmark".equals(uri.getScheme())
          && "signin".equals(uri.getEncodedAuthority())
          && "/complete".equals(uri.getEncodedPath())
          && uri.getFragment() == null
          && uri.getQueryParameterNames().size() == 2
          && uri.getQueryParameters("state").size() == 1
          && uri.getQueryParameters("code").size() == 1
          && state.equals(uri.getQueryParameter("state"))
          && android.os.SystemClock.elapsedRealtime() - created < 15 * 60_000) {
        String code = uri.getQueryParameter("code");
        if (code != null && code.matches("[a-zA-Z0-9_-]{43}"))
          return object("code", code, "verifier", verifier);
      }
      throw new Failure("Sign-in expired. Start again.", 400);
    }
  }

  // Only Bellmark can invalidate a device session. An upstream error
  // page or stripped header leaves the device linked for a later retry.
  static int statusForSession(int status, @Nullable JSONObject reply) {
    if (status == 401 && (reply == null || !"device_invalid".equals(reply.optString("code"))))
      return 503;
    return status;
  }

  static JSONObject post(String route, @Nullable String credential, JSONObject payload)
      throws Exception {
    if (!ROUTES.contains(route)) throw new IllegalArgumentException();
    if (!route.equals("exchange") && credential == null) throw new Failure("Sign in again.", 401);
    HttpsURLConnection con =
        (HttpsURLConnection) new URL(ORIGIN + "/companion/v1/" + route).openConnection();
    try {
      con.setInstanceFollowRedirects(false);
      con.setUseCaches(false);
      con.setAllowUserInteraction(false);
      con.setConnectTimeout(12_000);
      con.setReadTimeout(19_000);
      con.setDoOutput(true);
      con.setRequestMethod("POST");
      con.setRequestProperty("Content-Type", "application/json");
      con.setRequestProperty("X-Bellmark-App", "1");
      if (credential != null) con.setRequestProperty("Authorization", "Bearer " + credential);
      byte[] bytes = payload.toString().getBytes(StandardCharsets.UTF_8);
      con.setFixedLengthStreamingMode(bytes.length);
      try (OutputStream out = con.getOutputStream()) {
        out.write(bytes);
      }
      int status = con.getResponseCode();
      if (status >= 300 && status < 400)
        throw new Failure("Couldn’t reach Bellmark. Try again.", status);
      try (InputStream in = status >= 400 ? con.getErrorStream() : con.getInputStream()) {
        if (in == null) throw new Failure("Refresh and try again.", statusForSession(status, null));
        ByteArrayOutputStream data = new ByteArrayOutputStream();
        byte[] block = new byte[8192];
        for (int read; (read = in.read(block)) != -1; ) {
          if (data.size() + read > 2_000_000)
            throw new Failure("Unexpected reply.", statusForSession(status, null));
          data.write(block, 0, read);
        }
        JSONObject result;
        try {
          result = new JSONObject(new String(data.toByteArray(), StandardCharsets.UTF_8));
        } catch (JSONException e) {
          throw new Failure(
              "Bellmark couldn’t connect. Please try again.", statusForSession(status, null));
        }
        if (status != 200)
          throw new Failure(
              status == 401 && statusForSession(status, result) != 401
                  ? "Couldn’t confirm your sign-in. Please try again."
                  : result.optString("error", "Please try again."),
              statusForSession(status, result));
        return result;
      }
    } finally {
      con.disconnect();
    }
  }

  private Service() {}
}
