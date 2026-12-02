package app.insan.humanizer;

import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import androidx.core.content.pm.PackageInfoCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Locale;

/**
 * In-app updates for the APK from GitHub Releases (not for Google Play installs: Play updates the app itself).
 * JS: info({version}) → can this copy update itself, is that version already downloaded;
 * download({url, version, sha256}) with "progress" events; install({version}).
 * Only release assets of this app's own repository are downloaded. The file's checksum, package and signing
 * key are checked before Android's installer opens (and Android checks the key again itself).
 * The downloaded file is kept until it is installed: Android may stop the app while the user allows installs.
 */
@CapacitorPlugin(name = "AppUpdate")
public class AppUpdatePlugin extends Plugin {
    private static final String ALLOWED = "https://github.com/jake750/insan/releases/download/";
    private final Object lock = new Object(); // one download at a time

    @PluginMethod
    public void info(PluginCall call) {
        JSObject ret = new JSObject();
        String installer = null;
        try {
            String pkg = getContext().getPackageName();
            if (Build.VERSION.SDK_INT >= 30) {
                installer = getContext().getPackageManager().getInstallSourceInfo(pkg).getInstallingPackageName();
            } else {
                installer = getContext().getPackageManager().getInstallerPackageName(pkg);
            }
        } catch (Exception ignored) {}
        File f = file(call.getString("version", ""));
        ret.put("fromStore", "com.android.vending".equals(installer));
        ret.put("canInstall", canInstall());
        ret.put("ready", f != null && f.exists());
        call.resolve(ret);
    }

    @PluginMethod
    public void download(PluginCall call) {
        String url = call.getString("url", "");
        String sha = call.getString("sha256", "");
        File out = file(call.getString("version", ""));
        if (!url.startsWith(ALLOWED) || !url.endsWith(".apk") || out == null) {
            call.reject("Not an Insan release", "invalid");
            return;
        }
        new Thread(() -> {
            synchronized (lock) {
                File part = new File(out.getPath() + ".part");
                try {
                    if (!out.exists()) {
                        File dir = out.getParentFile();
                        if (!dir.exists() && !dir.mkdirs()) throw new IOException("No space for the update");
                        File[] old = dir.listFiles();
                        if (old != null) for (File f : old) f.delete();
                        fetch(url, part);
                        if (!sha.isEmpty() && !sha.equalsIgnoreCase(sha256(part))) throw new UpdateException("hash", "The downloaded file is damaged");
                        check(part);
                        if (!part.renameTo(out)) throw new IOException("Could not save the update");
                    }
                    JSObject ret = new JSObject();
                    ret.put("bytes", out.length());
                    call.resolve(ret);
                } catch (UpdateException e) {
                    part.delete();
                    call.reject(e.getMessage(), e.code);
                } catch (Exception e) {
                    part.delete();
                    call.reject(e.getMessage() == null ? "Download failed" : e.getMessage(), "network");
                }
            }
        }).start();
    }

    @PluginMethod
    public void install(PluginCall call) {
        File apk = file(call.getString("version", ""));
        if (apk == null || !apk.exists()) {
            call.reject("Download the update first", "missing");
            return;
        }
        JSObject ret = new JSObject();
        if (!canInstall()) {
            // Android 8+: the user allows "Install unknown apps" for Insan once, then the install goes on.
            Intent s = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getContext().getPackageName()));
            s.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(s);
            ret.put("needsPermission", true);
            call.resolve(ret);
            return;
        }
        Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", apk);
        Intent i = new Intent(Intent.ACTION_VIEW);
        i.setDataAndType(uri, "application/vnd.android.package-archive");
        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(i);
        ret.put("needsPermission", false);
        call.resolve(ret);
    }

    private static class UpdateException extends Exception {
        final String code;

        UpdateException(String code, String message) {
            super(message);
            this.code = code;
        }
    }

    /** Where the APK of this version is kept; null for anything that is not a plain x.y.z version. */
    private File file(String version) {
        if (version == null || !version.matches("\\d+\\.\\d+\\.\\d+")) return null;
        return new File(new File(getContext().getCacheDir(), "updates"), "Insan-" + version + ".apk");
    }

    private void fetch(String url, File to) throws IOException {
        HttpURLConnection con = (HttpURLConnection) new URL(url).openConnection();
        try {
            con.setInstanceFollowRedirects(true);
            con.setConnectTimeout(20000);
            con.setReadTimeout(30000);
            int code = con.getResponseCode();
            if (code >= 400) throw new IOException("HTTP " + code);
            long total = con.getContentLengthLong();
            long done = 0;
            int lastPct = -1;
            try (InputStream in = con.getInputStream(); OutputStream os = new FileOutputStream(to)) {
                byte[] buf = new byte[64 * 1024];
                int n;
                while ((n = in.read(buf)) > 0) {
                    os.write(buf, 0, n);
                    done += n;
                    int pct = total > 0 ? (int) (done * 100 / total) : 0;
                    if (pct != lastPct) {
                        lastPct = pct;
                        JSObject p = new JSObject();
                        p.put("percent", pct);
                        notifyListeners("progress", p);
                    }
                }
            }
            if (total > 0 && done != total) throw new IOException("Download incomplete");
        } finally {
            con.disconnect();
        }
    }

    private static String sha256(File f) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        try (InputStream in = new FileInputStream(f)) {
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) md.update(buf, 0, n);
        }
        StringBuilder sb = new StringBuilder();
        for (byte b : md.digest()) sb.append(String.format(Locale.ROOT, "%02x", b));
        return sb.toString();
    }

    /** The file must be this app, newer, and signed with the key this copy was signed with. */
    private void check(File apk) throws UpdateException {
        PackageManager pm = getContext().getPackageManager();
        int flags = Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
        PackageInfo next = pm.getPackageArchiveInfo(apk.getPath(), flags);
        PackageInfo mine;
        try {
            mine = pm.getPackageInfo(getContext().getPackageName(), flags);
        } catch (PackageManager.NameNotFoundException e) {
            return;
        }
        if (next == null || !getContext().getPackageName().equals(next.packageName)) throw new UpdateException("hash", "The downloaded file is damaged");
        if (PackageInfoCompat.getLongVersionCode(next) <= PackageInfoCompat.getLongVersionCode(mine)) throw new UpdateException("old", "Not newer than this version");
        Signature[] a = signatures(mine);
        Signature[] b = signatures(next);
        // some Android versions can't read an archive's certificates: then the installer itself decides
        if (a == null || b == null || a.length == 0 || b.length == 0) return;
        if (!new HashSet<>(Arrays.asList(a)).equals(new HashSet<>(Arrays.asList(b)))) throw new UpdateException("signature", "Signed with a different key");
    }

    @SuppressWarnings("deprecation")
    private static Signature[] signatures(PackageInfo p) {
        if (Build.VERSION.SDK_INT >= 28) return p.signingInfo == null ? null : p.signingInfo.getApkContentsSigners();
        return p.signatures;
    }

    private boolean canInstall() {
        return Build.VERSION.SDK_INT < 26 || getContext().getPackageManager().canRequestPackageInstalls();
    }
}
