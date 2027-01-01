package com.kaveenk.bellmark;

import android.content.Context;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.AtomicFile;
import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import javax.crypto.AEADBadTagException;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/** No reminder text or phone notification address is written to this file. */
final class Session {
  private static final String ALIAS = "com.kaveenk.bellmark.device.v1";
  private final AtomicFile file;

  Session(Context app) {
    file = new AtomicFile(new File(app.getNoBackupFilesDir(), "device.bin"));
  }

  boolean exists() {
    return file.getBaseFile().exists();
  }

  private static KeyStore keys() throws Exception {
    KeyStore store = KeyStore.getInstance("AndroidKeyStore");
    store.load(null);
    return store;
  }

  synchronized void save(String token) throws Exception {
    if (exists() || !token.matches("[a-zA-Z0-9_-]{43}")) throw new IllegalStateException();
    KeyGenerator generator =
        KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
    generator.init(
        new KeyGenParameterSpec.Builder(
                ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setKeySize(256)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .build());
    Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
    cipher.init(Cipher.ENCRYPT_MODE, generator.generateKey());
    cipher.updateAAD(ALIAS.getBytes(StandardCharsets.US_ASCII));
    byte[] data = cipher.doFinal(token.getBytes(StandardCharsets.US_ASCII));
    if (cipher.getIV().length != 12) throw new IllegalStateException();
    FileOutputStream out = file.startWrite();
    try {
      out.write(cipher.getIV());
      out.write(data);
      file.finishWrite(out);
    } catch (Exception e) {
      file.failWrite(out);
      throw e;
    }
  }

  synchronized String load() throws Exception {
    if (!exists()) return null;
    byte[] data = file.readFully();
    if (data.length != 71) throw new Service.Failure("Link this phone again.", 401);
    SecretKey key = (SecretKey) keys().getKey(ALIAS, null);
    if (key == null) throw new Service.Failure("Link this phone again.", 401);
    Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
    cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, data, 0, 12));
    cipher.updateAAD(ALIAS.getBytes(StandardCharsets.US_ASCII));
    try {
      String credential =
          new String(cipher.doFinal(data, 12, data.length - 12), StandardCharsets.US_ASCII);
      if (!credential.matches("[a-zA-Z0-9_-]{43}"))
        throw new Service.Failure("Link this phone again.", 401);
      return credential;
    } catch (AEADBadTagException invalid) {
      throw new Service.Failure("Link this phone again.", 401);
    }
  }

  synchronized void forget() {
    file.delete();
    try {
      keys().deleteEntry(ALIAS);
    } catch (Exception ignored) {
    }
  }
}
