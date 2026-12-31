package app.zap.mobile;

import android.app.*;
import android.content.*;
import android.content.pm.*;
import android.service.notification.StatusBarNotification;
import java.io.*;
import java.util.Arrays;

/** The only recipient of the explicit callback given to Android's package installer. */
public final class AndroidInstaller extends BroadcastReceiver {
    private static final String CHANNEL = "app-updates", RESULT = "app.zap.mobile.INSTALL_RESULT.";
    private static final int NOTICE = 12;
    private static int staging = -1;
    private static Intent approval;

    private static SharedPreferences state(Context c) {
        return c.getSharedPreferences("installer", Context.MODE_PRIVATE);
    }

    private static PackageInstaller installer(Context c) {
        return c.getPackageManager().getPackageInstaller();
    }

    private static void verifyPackage(Context c, File apk, long code, String version) throws Exception {
        PackageManager pm = c.getPackageManager();
        PackageManager.PackageInfoFlags flags = PackageManager.PackageInfoFlags.of(
            PackageManager.GET_SIGNING_CERTIFICATES);
        PackageInfo installed = pm.getPackageInfo(c.getPackageName(), flags);
        PackageInfo update = pm.getPackageArchiveInfo(apk.getAbsolutePath(), flags);
        if (update == null || !installed.packageName.equals(update.packageName) ||
                code <= installed.getLongVersionCode() || code != update.getLongVersionCode() ||
                !version.equals(update.versionName) || installed.signingInfo == null ||
                update.signingInfo == null) throw new SecurityException("Unexpected update package");
        Signature[] signers = installed.signingInfo.getApkContentsSigners();
        if (signers == null || signers.length != 1 ||
                !Arrays.equals(signers, update.signingInfo.getApkContentsSigners()))
            throw new SecurityException("Unexpected update signer");
    }

    // Called on a worker with a verified APK in private storage. The caller can delete it on return.
    static void install(Context c, File apk, long code, String version, boolean automatic) throws Exception {
        verifyPackage(c, apk, code, version);
        PackageInstaller pi = installer(c);
        PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(
            PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        params.setAppPackageName(c.getPackageName());
        params.setSize(apk.length());
        params.setPackageSource(PackageInstaller.PACKAGE_SOURCE_DOWNLOADED_FILE);
        params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
        final int id;
        synchronized (AndroidInstaller.class) {
            if (pending(c)) return;
            id = pi.createSession(params);
            staging = id;
        }
        boolean submitted = false;
        try {
            synchronized (AndroidInstaller.class) {
                if (!state(c).edit().clear().putInt("id", id).putLong("code", code)
                        .putLong("started", System.currentTimeMillis()).commit())
                    throw new IOException("Cannot save install session");
            }
            try (PackageInstaller.Session session = pi.openSession(id)) {
                try (InputStream in = new FileInputStream(apk);
                     OutputStream out = session.openWrite("base.apk", 0, apk.length())) {
                    byte[] buf = new byte[65536];
                    int n;
                    while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
                    session.fsync(out);
                }
                synchronized (AndroidInstaller.class) {
                    if (Thread.currentThread().isInterrupted() || state(c).getInt("id", -1) != id ||
                            (automatic && !new RulesStore(c).prefs.getBoolean(UpdateJob.AUTO, true))) return;
                    // Android supplies the result extras. API 35+ requires a mutable callback.
                    Intent result = new Intent(c, AndroidInstaller.class).setAction(RESULT + id);
                    PendingIntent callback = PendingIntent.getBroadcast(c, id, result,
                        PendingIntent.FLAG_MUTABLE | PendingIntent.FLAG_CANCEL_CURRENT);
                    session.commit(callback.getIntentSender());
                    submitted = true;
                }
            }
        } finally {
            synchronized (AndroidInstaller.class) {
                if (staging == id) staging = -1;
                if (!submitted) {
                    abandon(c, id);
                    if (state(c).getInt("id", -1) == id) finish(c, id, null);
                }
            }
        }
    }

    static synchronized boolean pending(Context c) {
        SharedPreferences p = state(c);
        int id = p.getInt("id", -1);
        if (id == -1) return staging != -1;
        if (id == staging) return true;
        try {
            long age = System.currentTimeMillis() - p.getLong("started", 0);
            PackageInstaller.SessionInfo info = installer(c).getSessionInfo(id);
            if (info != null && info.isSealed() && c.getPackageName().equals(info.getInstallerPackageName())
                    && c.getPackageName().equals(info.getAppPackageName())
                    && age >= 0 && age < (p.getBoolean("waiting", false) ? 86400000L : 1800000L))
                return true;
            if (info != null) abandon(c, id);
            long installed = c.getPackageManager().getPackageInfo(c.getPackageName(),
                PackageManager.PackageInfoFlags.of(0)).getLongVersionCode();
            finish(c, id, installed >= p.getLong("code", Long.MAX_VALUE)
                ? null : "Update interrupted. Check for updates again.");
            return false;
        } catch (PackageManager.NameNotFoundException | RuntimeException unavailable) {
            // A transient system error shouldn't create duplicate install sessions.
            return true;
        }
    }

    static synchronized boolean needsConfirmation(Context c) {
        return state(c).getBoolean("waiting", false) && pending(c);
    }

    static synchronized String status(Context c) {
        if (!pending(c)) return state(c).getString("message", null);
        return state(c).getBoolean("waiting", false) ? "Android needs your approval." : "Installing Zap…";
    }

    static synchronized void resetStatus(Context c) {
        if (!pending(c)) state(c).edit().remove("message").apply();
    }

    static synchronized void cancel(Context c) {
        int id = state(c).getInt("id", -1);
        if (id == -1) return;
        abandon(c, id);
        finish(c, id, null);
    }

    private static void abandon(Context c, int id) {
        try { installer(c).abandonSession(id); }
        catch (RuntimeException gone) { /* Already finished. */ }
    }

    private static void finish(Context c, int id, String message) {
        approval = null;
        state(c).edit().clear().putString("message", message).apply();
        try { c.getSystemService(NotificationManager.class).cancel(RESULT + id, NOTICE); }
        catch (RuntimeException ignored) { /* Notifications are optional. */ }
    }

    @Override public void onReceive(Context c, Intent result) {
        synchronized (AndroidInstaller.class) {
            int id = state(c).getInt("id", -1);
            if (id == -1 || !(RESULT + id).equals(result.getAction()) ||
                    result.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, id) != id) return;
            int status = result.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
            if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
                approval = result.getParcelableExtra(Intent.EXTRA_INTENT, Intent.class);
                if (approval != null && pending(c)) {
                    state(c).edit().putBoolean("waiting", true).apply();
                    notifyApproval(c, id);
                    return;
                }
                abandon(c, id);
            }
            finish(c, id, status == PackageInstaller.STATUS_SUCCESS ? null :
                status == PackageInstaller.STATUS_FAILURE_ABORTED ? "Update canceled. Check again to retry." :
                status == PackageInstaller.STATUS_FAILURE_STORAGE ? "Free up space and check for updates again." :
                "Android couldn’t install the update. Check for updates again.");
        }
    }

    private static void notifyApproval(Context c, int id) {
        try {
            NotificationManager nm = c.getSystemService(NotificationManager.class);
            if (!nm.areNotificationsEnabled()) return;
            nm.createNotificationChannel(new NotificationChannel(CHANNEL, "App updates",
                NotificationManager.IMPORTANCE_DEFAULT));
            PendingIntent open = PendingIntent.getActivity(c, id, approval,
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
            nm.notify(RESULT + id, NOTICE, new Notification.Builder(c, CHANNEL)
                .setSmallIcon(R.drawable.bolt).setContentTitle("Update Zap")
                .setContentText("Tap to review the update in Android.").setContentIntent(open)
                .setOnlyAlertOnce(true).build());
        } catch (RuntimeException unavailable) { /* The in-app button works without notifications. */ }
    }

    // Only called on an explicit tap. Never bring the installer to the foreground automatically.
    static synchronized void confirm(Activity activity) {
        if (!needsConfirmation(activity)) return;
        int id = state(activity).getInt("id", -1);
        try {
            if (approval != null) {
                activity.startActivity(approval);
                return;
            }
            // After process death Android can still hold the action in our own notification.
            for (StatusBarNotification n : activity.getSystemService(NotificationManager.class)
                    .getActiveNotifications()) {
                if (n.getId() == NOTICE && (RESULT + id).equals(n.getTag())) {
                    activity.startIntentSender(n.getNotification().contentIntent.getIntentSender(),
                        null, 0, 0, 0);
                    return;
                }
            }
        } catch (RuntimeException | IntentSender.SendIntentException expired) { /* Retry below. */ }
        abandon(activity, id);
        finish(activity, id, "Approval expired. Check for updates again.");
    }
}
