package app.zap.mobile;

final class UpdatePolicy {
    static final long HOUR = 3600, APP_INTERVAL = 12 * HOUR, FILTER_INTERVAL = 24 * HOUR;

    // Wall-clock timestamps survive reboots. A large backward clock correction must not stall updates.
    static boolean due(boolean enabled, long now, long checked, long attempt, long interval) {
        return enabled && elapsed(now, checked, interval) && elapsed(now, attempt, HOUR);
    }

    private static boolean elapsed(long now, long then, long interval) {
        return then <= 0 || then > now + HOUR || now - then >= interval;
    }

    static boolean upgrade(long code, long installed, long highestSeen) throws java.io.IOException {
        if (code < installed || code < highestSeen) throw new java.io.IOException("Older release");
        return code > installed;
    }
}
