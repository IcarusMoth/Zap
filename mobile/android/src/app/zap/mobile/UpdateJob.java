package app.zap.mobile;

import android.app.job.*;
import android.content.*;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.os.Handler;
import java.io.File;
import java.util.concurrent.*;

/** One persisted job for all feeds, also checked when Zap starts. No polling loop or wake lock. */
public final class UpdateJob extends JobService {
    static final String AUTO = "appAuto", CHECKED = "appChecked", AVAILABLE = "appAvailable",
        APP_ERROR = "appError", FILTER_ERROR = "filterError", HIGH = "appHigh", WEB_ERROR = "webError";
    private static final String LAST_APP = "appAttempt", LAST_FILTER = "filterAttempt", LAST_WEB = "webAttempt";
    private static final int JOB_ID = 31;
    private static final ExecutorService work = Executors.newSingleThreadExecutor();
    static volatile boolean checkingApp, checkingFilters, scheduleFailed;
    private Future<?> task;
    private JobParameters active;

    static void schedule(Context context) {
        SharedPreferences prefs = new RulesStore(context).prefs;
        JobScheduler scheduler = context.getSystemService(JobScheduler.class);
        boolean enabled = prefs.getBoolean(AUTO,true) || prefs.getBoolean(RulesStore.AUTO,true);
        try {
            JobInfo job = scheduler.getPendingJob(JOB_ID);
            if (!enabled) {
                if (job != null) scheduler.cancel(JOB_ID);
            } else if (job == null) {
                JobInfo plan = new JobInfo.Builder(JOB_ID, new ComponentName(context, UpdateJob.class))
                    .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                    .setPeriodic(TimeUnit.HOURS.toMillis(4))
                    .setPersisted(true).build();
                scheduleFailed = scheduler.schedule(plan) != JobScheduler.RESULT_SUCCESS;
                return;
            }
            scheduleFailed = false;
        } catch (RuntimeException unsupported) { scheduleFailed = enabled; }
    }

    static void start(Context context) {
        Context app = context.getApplicationContext();
        schedule(app);
        work.execute(() -> runChecks(app));
    }

    static void checkNow(Context context, boolean appUpdate) {
        RulesStore store = new RulesStore(context);
        Context app = context.getApplicationContext();
        work.execute(() -> {
            if (appUpdate) updateApp(app, store.prefs, false);
            else updateFilters(store,true,true);
        });
    }

    @Override public boolean onStartJob(JobParameters params) {
        active = params;
        Handler main = new Handler(getMainLooper());
        task = work.submit(() -> {
            try { runChecks(getApplicationContext()); }
            finally {
                main.post(() -> {
                    if (active != params) return;
                    active = null;
                    jobFinished(params, false);
                });
            }
        });
        return true;
    }

    @Override public boolean onStopJob(JobParameters params) {
        if (active == params) {
            active = null;
            task.cancel(true);
        }
        return true;
    }

    private static void runChecks(Context app) {
        RulesStore store = new RulesStore(app);
        SharedPreferences prefs = store.prefs;
        long now = RulesStore.now();
        boolean auto = prefs.getBoolean(RulesStore.AUTO,true);
        boolean filters = UpdatePolicy.due(auto,now,prefs.getLong(RulesStore.CHECKED,0),
                prefs.getLong(LAST_FILTER,0),UpdatePolicy.FILTER_INTERVAL);
        boolean web = UpdatePolicy.due(auto && prefs.getBoolean(RulesStore.THREATS,true),now,
                prefs.getLong(RulesStore.WEB_CHECKED,0),prefs.getLong(LAST_WEB,0),UpdatePolicy.FILTER_INTERVAL);
        if (filters || web) updateFilters(store,filters,web);
        if (!Thread.currentThread().isInterrupted() && UpdatePolicy.due(prefs.getBoolean(AUTO,true),now,
                prefs.getLong(CHECKED,0), prefs.getLong(LAST_APP,0),UpdatePolicy.APP_INTERVAL))
            updateApp(app, prefs, true);
    }

    private static void updateFilters(RulesStore store, boolean filters, boolean web) {
        checkingFilters = true;
        boolean changed = false;
        try {
            if (filters) {
                store.prefs.edit().putLong(LAST_FILTER,RulesStore.now()).apply();
                try {
                    store.load(true);
                    store.prefs.edit().remove(FILTER_ERROR).apply();
                    changed = true;
                } catch (Exception failure) {
                    store.prefs.edit().putBoolean(FILTER_ERROR,true).apply();
                }
            }
            if (web && store.prefs.getBoolean(RulesStore.THREATS,true) && !Thread.currentThread().isInterrupted()) {
                store.prefs.edit().putLong(LAST_WEB,RulesStore.now()).apply();
                try {
                    store.refreshWeb();
                    store.prefs.edit().remove(WEB_ERROR).apply();
                    changed = true;
                } catch (Exception failure) {
                    store.prefs.edit().putBoolean(WEB_ERROR,true).apply();
                }
            }
            // Reload once and include any user edits made while downloading.
            ZapVpn running = ZapVpn.current;
            if (running != null && changed) running.reload();
        } finally { checkingFilters = false; }
    }

    static PackageInfo installed(Context app) {
        try {
            return app.getPackageManager().getPackageInfo(app.getPackageName(),0);
        } catch (PackageManager.NameNotFoundException impossible) { throw new IllegalStateException(impossible); }
    }

    static boolean canInstall(Context app) {
        try { return app.getPackageManager().canRequestPackageInstalls(); }
        catch (RuntimeException restricted) { return false; }
    }

    private static void updateApp(Context app, SharedPreferences prefs, boolean automatic) {
        if (AndroidInstaller.pending(app)) return;
        checkingApp = true;
        File target = new File(app.getCacheDir(),"zap-update.apk");
        try {
            AndroidInstaller.resetStatus(app);
            prefs.edit().putLong(LAST_APP,RulesStore.now()).apply();
            AppFeed release = AppFeed.fetch();
            long current = installed(app).getLongVersionCode();
            boolean newer = UpdatePolicy.upgrade(release.code,current,prefs.getLong(HIGH,0));
            prefs.edit().putLong(HIGH,release.code).remove(APP_ERROR)
                .putString(AVAILABLE,newer ? release.version : null).apply();
            if (newer && canInstall(app)) {
                if (stopped(prefs,automatic)) return;
                release.download(target);
                if (stopped(prefs,automatic)) return;
                release.verify(target);
                AndroidInstaller.install(app,target,release.code,release.version,automatic);
            }
            prefs.edit().putLong(CHECKED,RulesStore.now()).apply();
        } catch (Exception failure) {
            prefs.edit().putBoolean(APP_ERROR,true).apply();
        } finally {
            target.delete();
            checkingApp = false;
        }
    }

    private static boolean stopped(SharedPreferences prefs, boolean automatic) {
        return Thread.currentThread().isInterrupted() || (automatic && !prefs.getBoolean(AUTO,true));
    }
}
