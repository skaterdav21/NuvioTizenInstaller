package tv.setup;

import android.app.Activity;
import android.app.PendingIntent;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.widget.Toast;

import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.io.OutputStream;

/**
 * TV Setup's self-update installer. The web UI downloads the new APK into the app's own files
 * folder, then navigates to tvsetup-update://install?file=PATH. The shell's WebView hands every
 * non-local URL to ACTION_VIEW, which lands here. Android's installer then asks the user to confirm.
 *
 * Only APKs inside this app's private files folder are accepted, and the system confirmation is
 * always shown, so another app pointing at this activity can't install anything on its own.
 */
public class UpdateActivity extends Activity {
    private static final String ACTION_STATUS = "tv.setup.UPDATE_STATUS";

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        handle(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        handle(intent);
    }

    private void handle(Intent intent) {
        try {
            if (intent != null && ACTION_STATUS.equals(intent.getAction())) {
                onStatus(intent);
                return;
            }
            Uri uri = intent == null ? null : intent.getData();
            String path = uri == null ? null : uri.getQueryParameter("file");
            if (path == null) { finish(); return; }
            File apk = new File(path).getCanonicalFile();
            String root = getFilesDir().getCanonicalPath() + File.separator;
            if (!apk.getPath().startsWith(root) || !apk.getName().endsWith(".apk") || !apk.isFile()) {
                toast("That update file isn't from TV Setup.");
                finish();
                return;
            }
            if (Build.VERSION.SDK_INT >= 26 && !getPackageManager().canRequestPackageInstalls()) {
                toast("Allow TV Setup to install updates, then tap Install again.");
                startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getPackageName())));
                finish();
                return;
            }
            install(apk);
        } catch (Exception e) {
            toast("Update failed: " + e.getMessage());
            finish();
        }
    }

    private void install(File apk) throws Exception {
        PackageInstaller installer = getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        params.setAppPackageName(getPackageName());
        int id = installer.createSession(params);
        PackageInstaller.Session session = installer.openSession(id);
        try (InputStream in = new FileInputStream(apk); OutputStream out = session.openWrite("tvsetup", 0, apk.length())) {
            byte[] buffer = new byte[256 * 1024];
            int n;
            while ((n = in.read(buffer)) > 0) out.write(buffer, 0, n);
            session.fsync(out);
        }
        Intent callback = new Intent(this, UpdateActivity.class).setAction(ACTION_STATUS);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? 0x02000000 /* FLAG_MUTABLE */ : 0);
        PendingIntent pending = PendingIntent.getActivity(this, id, callback, flags);
        session.commit(pending.getIntentSender());
        session.close();
        toast("Installing the update…");
    }

    private void onStatus(Intent intent) {
        int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            Intent confirm = (Intent) intent.getParcelableExtra(Intent.EXTRA_INTENT);
            if (confirm != null) {
                confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(confirm);
            }
            return; // stay until Android reports the result
        }
        if (status == PackageInstaller.STATUS_SUCCESS) {
            toast("TV Setup updated.");
        } else if (status != PackageInstaller.STATUS_FAILURE_ABORTED) {
            String message = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
            toast("Update didn't install" + (message == null ? "." : ": " + message));
        }
        finish();
    }

    private void toast(String text) {
        Toast.makeText(getApplicationContext(), text, Toast.LENGTH_LONG).show();
    }
}
