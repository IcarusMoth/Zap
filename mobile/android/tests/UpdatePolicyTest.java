package app.zap.mobile;

import static app.zap.mobile.UpdatePolicy.*;

public final class UpdatePolicyTest {
    private static void check(boolean ok) {
        if (!ok) throw new AssertionError();
    }
    public static void main(String[] args) throws Exception {
        long now = 1766000000L;
        check(due(true,now,0,0,APP_INTERVAL));
        check(!due(false,now,0,0,FILTER_INTERVAL));
        check(!due(true,now,now-APP_INTERVAL+1,0,APP_INTERVAL));
        check(due(true,now,now-APP_INTERVAL,0,APP_INTERVAL));
        check(!due(true,now,now-APP_INTERVAL,0,FILTER_INTERVAL));
        check(due(true,now,now-FILTER_INTERVAL,0,FILTER_INTERVAL));
        check(due(true,now,now+86400,now+86400,FILTER_INTERVAL));
        check(!due(true,now,0,now-60,APP_INTERVAL));
        check(due(true,now,0,now-HOUR,APP_INTERVAL));
        check(!upgrade(2,2,0) && upgrade(3,2,3) && upgrade(4,2,3));
        for (long[] older : new long[][]{{1,2,0},{3,2,4}}) {
            try { upgrade(older[0],older[1],older[2]); throw new AssertionError(); }
            catch (java.io.IOException expected) { }
        }
        System.out.println("PASS update intervals, opt-out, retry, clock changes, reinstall and rollback protection");
    }
}
