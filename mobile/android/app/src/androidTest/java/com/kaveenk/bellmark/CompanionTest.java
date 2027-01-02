package com.kaveenk.bellmark;

import static org.junit.Assert.*;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import androidx.test.platform.app.InstrumentationRegistry;
import androidx.test.uiautomator.By;
import androidx.test.uiautomator.UiDevice;
import androidx.test.uiautomator.UiObject2;
import androidx.test.uiautomator.Until;
import java.time.*;
import java.util.Arrays;
import org.json.JSONObject;
import org.junit.Assume;
import org.junit.Before;
import org.junit.Test;

/** Uses only a dedicated, unlinked emulator and bundled synthetic data. */
public final class CompanionTest {
  private UiDevice device;
  private Context target;

  @Before
  public void emulatorOnly() {
    var test = InstrumentationRegistry.getInstrumentation();
    target = test.getTargetContext();
    device = UiDevice.getInstance(test);
    Assume.assumeTrue(
        Build.PRODUCT.contains("sdk") && BuildConfig.DEBUG && !new Session(target).exists());
  }

  private void show(boolean blank) {
    Intent start = new Intent(target, MainActivity.class);
    start.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK);
    start.putExtra("preview", true);
    start.putExtra("blank", blank);
    target.startActivity(start);
    device.waitForIdle();
    text("Settings");
  }

  private UiObject2 text(String title) {
    var result = device.wait(Until.findObject(By.text(title)), 8000);
    assertNotNull("Missing control " + title, result);
    return result;
  }

  private UiObject2 description(String name) {
    var result = device.wait(Until.findObject(By.desc(name)), 8000);
    assertNotNull(name, result);
    return result;
  }

  @Test
  public void deviceLoginProof() throws Exception {
    var proof = new Service.Proof();
    assertEquals("https", proof.start().getScheme());
    assertEquals("remind.kaveenk.com", proof.start().getHost());
    assertEquals("/companion/connect", proof.start().getPath());
    String code = Service.random(32);
    String link = "com.kaveenk.bellmark://signin/complete?code=" + code + "&state=" + proof.state;
    JSONObject valid = proof.finish(Uri.parse(link));
    assertEquals(code, valid.getString("code"));
    assertEquals(43, valid.getString("verifier").length());
    assertFalse(proof.start().toString().contains(valid.getString("verifier")));
    for (String bogus :
        Arrays.asList(
            link + "&state=bad",
            link + "#other",
            link.replace("signin", "wrong"),
            link.replace(code, "short"),
            link.replace(proof.state, "bad"))) {
      try {
        proof.finish(Uri.parse(bogus));
        fail("Invalid redirect accepted");
      } catch (Service.Failure expected) {
        assertEquals(400, expected.status);
      }
    }
  }

  @Test
  public void revokedSessionRequiresExplicitStatus() throws Exception {
    assertEquals(503, Service.statusForSession(401, null));
    assertEquals(503, Service.statusForSession(401, Service.object("error", "Header missing")));
    assertEquals(401, Service.statusForSession(401, Service.object("code", "device_invalid")));
    assertEquals(403, Service.statusForSession(403, Service.object("code", "device_invalid")));
  }

  @Test
  public void keystoreRoundTrip() throws Exception {
    Session session = new Session(target);
    String token = Service.random(32);
    try {
      session.save(token);
      assertEquals(token, session.load());
      byte[] data =
          java.nio.file.Files.readAllBytes(
              new java.io.File(target.getNoBackupFilesDir(), "device.bin").toPath());
      assertFalse(new String(data, java.nio.charset.StandardCharsets.US_ASCII).contains(token));
    } finally {
      session.forget();
    }
    assertNull(session.load());
  }

  @Test
  public void localTimeTransitions() {
    var rules = ZoneId.of("America/Toronto").getRules();
    assertTrue(rules.getValidOffsets(LocalDateTime.of(2027, 3, 14, 2, 30)).isEmpty());
    assertEquals(2, rules.getValidOffsets(LocalDateTime.of(2027, 11, 7, 1, 30)).size());
  }

  @Test
  public void permissionDuringResume() throws Exception {
    var run = InstrumentationRegistry.getInstrumentation();
    for (boolean changed : new boolean[] {false, true}) {
      var fixture = new Fixture(true);
      var finished = new java.util.concurrent.CountDownLatch(1);
      State state =
          new State(
              target,
              (route, body) -> {
                var snapshot = fixture.call(route, body);
                if (changed) snapshot.getJSONObject("device").put("revision", 2);
                return snapshot;
              });
      state.board = new Board(fixture.call("sync", Service.object()));
      state.observer =
          () -> {
            if (!state.working && (changed || state.board.device.optBoolean("enabled")))
              finished.countDown();
          };
      run.runOnMainSync(
          () -> {
            state.refresh();
            state.permissionGranted();
          });
      assertTrue(finished.await(4, java.util.concurrent.TimeUnit.SECONDS));
      run.waitForIdleSync();
      assertEquals(!changed, state.board.device.optBoolean("enabled"));
      assertFalse(state.board.device.optBoolean("previews"));
      if (changed) assertNull(state.feedback);
    }
  }

  @Test
  public void agenda() {
    show(false);
    assertFalse(device.hasObject(By.text("Notification settings saved")));
    description("Done").click();
    text("Undo").click();
    description("Snooze 10 minutes").click();
    text("Snoozed for 10 minutes");
    assertFalse(device.hasObject(By.desc("Done")));
  }

  @Test
  public void privacy() {
    show(false);
    text("Settings").click();
    text("Show note previews").click();
    text("Show reminder notes?");
    var cancel = device.wait(Until.findObject(By.res("android", "button2")), 5000);
    assertNotNull(cancel);
    cancel.click();
    assertFalse(text("Show note previews").isChecked());
    device.pressBack();
    description("Done");
  }

  @Test
  public void setup() {
    show(true);
    text("Set time zone").click();
    text("Choose your time zone").click();
    var input = device.wait(Until.findObject(By.clazz("android.widget.EditText")), 5000);
    assertNotNull(input);
    input.setText("Toronto");
    var zone = device.wait(Until.findObject(By.textStartsWith("America/Toronto")), 5000);
    assertNotNull(zone);
    zone.click();
    text("Settings saved");
    text("Close").click();
    text("+   New reminder");
  }

  @Test
  public void savedPhoneChannels() throws Exception {
    var fixture = new Fixture(false);
    var raw = fixture.call("sync", Service.object("settings", true));
    JSONObject phone = raw.getJSONObject("settings").getJSONObject("phone");
    assertEquals("test-phone", new Board(raw).phoneFor(false));
    phone.put("smsPaused", true);
    assertNull(new Board(raw).phoneFor(false));
    assertEquals("test-phone", new Board(raw).phoneFor(true));
    phone.put("verified", false);
    assertNull(new Board(raw).phoneFor(true));
    assertNull(new Board(fixture.call("sync", Service.object())).phoneFor(true));
  }

  @Test
  public void compose() {
    show(false);
    text("+   New reminder").click();
    var input = device.wait(Until.findObject(By.clazz("android.widget.EditText")), 5000);
    assertNotNull(input);
    input.setText("Mail a letter");
    device.waitForIdle();
    if (device.hasObject(By.text("Use saved phone alerts"))) {
      var choice = text("Use saved phone alerts");
      assertTrue(choice.isChecked());
      choice.click();
      assertFalse(choice.isChecked());
    }
    target.startActivity(
        new Intent(target, MainActivity.class)
            .setAction(Messages.REFRESH)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP));
    device.waitForIdle();
    text("Mail a letter");
    var send = device.wait(Until.findObject(By.res("android", "button1")), 5000);
    assertNotNull(send);
    send.click();
    text("Reminder scheduled");
    text("All 7");
  }

  @Test
  public void recurring() {
    show(false);
    var open = device.wait(Until.findObject(By.descStartsWith("Water the balcony herbs")), 5000);
    assertNotNull(open);
    open.click();
    text("Skip this occurrence").click();
    text("Undo").click();
    text("Reminder restored");
    var restored =
        device.wait(Until.findObject(By.descStartsWith("Water the balcony herbs")), 5000);
    assertNotNull(restored);
    restored.click();
    text("Cancel series").click();
    text("Cancel the entire series?");
    device.pressBack();
    assertTrue(device.wait(Until.hasObject(By.descStartsWith("Water the balcony herbs")), 5000));
  }
}
