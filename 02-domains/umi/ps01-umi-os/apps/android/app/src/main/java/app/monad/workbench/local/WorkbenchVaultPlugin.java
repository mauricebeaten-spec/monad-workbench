package app.monad.workbench.local;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/** Ciphertext only in app-private preferences; non-exportable AES key in Keystore.
 * No credential logging, backup, URL, IndexedDB or plaintext preferences. */
@CapacitorPlugin(name = "WorkbenchVault")
public class WorkbenchVaultPlugin extends Plugin {
    private static final String ALIAS = "mwb-device-auth-v1";
    private SharedPreferences storage() { return getContext().getSharedPreferences("mwb-encrypted-vault", Context.MODE_PRIVATE); }
    private SecretKey key() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore"); store.load(null);
        if (!store.containsAlias(ALIAS)) {
            KeyGenerator gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
            gen.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setRandomizedEncryptionRequired(true).build()); gen.generateKey();
        }
        return (SecretKey) store.getKey(ALIAS, null);
    }
    private String field(PluginCall call) {
        String name = call.getString("key");
        if (name == null || !name.matches("[a-z_]{1,40}")) throw new IllegalArgumentException("INVALID_VAULT_KEY");
        return name;
    }
    @PluginMethod public synchronized void set(PluginCall call) {
        try {
            String name = field(call), value = call.getString("value");
            if (value == null || value.length() > 100000) throw new IllegalArgumentException();
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");cipher.init(Cipher.ENCRYPT_MODE, key());
            cipher.updateAAD(name.getBytes(StandardCharsets.UTF_8));
            String encrypted = Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP) + ":" + Base64.encodeToString(cipher.doFinal(value.getBytes(StandardCharsets.UTF_8)), Base64.NO_WRAP);
            if (!storage().edit().putString(name, encrypted).commit()) throw new IllegalStateException();
            call.resolve();
        } catch (Exception ignored) { call.reject("SECURE_STORAGE_WRITE_FAILED"); }
    }
    @PluginMethod public synchronized void get(PluginCall call) {
        try {
            String name = field(call), encrypted = storage().getString(name, null);JSObject out = new JSObject();
            if (encrypted == null) { out.put("value", org.json.JSONObject.NULL);call.resolve(out);return; }
            String[] parts = encrypted.split(":", 2);Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE,key(),new GCMParameterSpec(128,Base64.decode(parts[0],Base64.NO_WRAP)));cipher.updateAAD(name.getBytes(StandardCharsets.UTF_8));
            out.put("value",new String(cipher.doFinal(Base64.decode(parts[1],Base64.NO_WRAP)),StandardCharsets.UTF_8));call.resolve(out);
        } catch (Exception ignored) { call.reject("SECURE_STORAGE_READ_FAILED_REAUTH_REQUIRED"); }
    }
    @PluginMethod public synchronized void clear(PluginCall call) {
        try { if(!storage().edit().clear().commit())throw new IllegalStateException();KeyStore store=KeyStore.getInstance("AndroidKeyStore");store.load(null);store.deleteEntry(ALIAS);call.resolve(); }
        catch(Exception ignored){call.reject("SECURE_STORAGE_CLEAR_FAILED");}
    }
}
