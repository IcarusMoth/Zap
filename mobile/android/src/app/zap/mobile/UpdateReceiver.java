package app.zap.mobile;

import android.content.*;
import android.net.VpnService;

/** Android may terminate the VPN process while replacing its APK. Respect Stop and revocation. */
public final class UpdateReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context app, Intent intent) {
        if (!Intent.ACTION_MY_PACKAGE_REPLACED.equals(intent.getAction())) return;
        SharedPreferences prefs = new RulesStore(app).prefs;
        prefs.edit().remove(UpdateJob.AVAILABLE).remove(UpdateJob.APP_ERROR).apply();
        AndroidInstaller.resetStatus(app);
        UpdateJob.schedule(app);
        if (prefs.getBoolean(RulesStore.PROTECTED,false) && ZapVpn.current == null) {
            try {
                if (VpnService.prepare(app) == null)
                    app.startForegroundService(new Intent(app,ZapVpn.class));
                else prefs.edit().remove(RulesStore.PROTECTED).apply();
            } catch (RuntimeException restricted) {
                prefs.edit().remove(RulesStore.PROTECTED).apply();
                ZapVpn.error = "Open Zap to resume protection after the update.";
            }
        }
    }
}
