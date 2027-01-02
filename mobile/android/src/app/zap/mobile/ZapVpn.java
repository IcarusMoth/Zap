package app.zap.mobile;

import android.app.*;
import android.content.Intent;
import android.net.*;
import android.os.*;
import android.system.*;
import java.io.*;
import java.util.*;
import java.util.concurrent.*;

/** One host route to a virtual DNS IP. No default route, packet logging or external VPN gateway. */
public final class ZapVpn extends VpnService {
    private static final String STOP = "app.zap.mobile.STOP";
    private static final int NOTICE = 11;
    static volatile ZapVpn current;
    static volatile String error;
    volatile boolean active, privateDns;
    volatile long requests, blocked, malicious, custom, version;
    private HandlerThread thread;
    private Handler io;
    private RulesStore store;
    private ParcelFileDescriptor tunnel;
    private ConnectivityManager manager;
    private boolean registered;
    private volatile boolean closed;
    private volatile Network physical;
    boolean online() { return physical != null; }
    volatile DomainRules rules;
    private final ExecutorService loader = Executors.newSingleThreadExecutor();
    private final Set<Lookup> pending = new HashSet<>();
    private final byte[] buffer = new byte[DnsPacket.MTU];
    private int failures;

    private final ConnectivityManager.NetworkCallback networks = new ConnectivityManager.NetworkCallback() {
        @Override public void onAvailable(Network network) {
            physical = network;
            failures = 0;
        }
        @Override public void onLinkPropertiesChanged(Network n, LinkProperties p) {
            if (n.equals(physical)) privateDns = p.getPrivateDnsServerName() != null;
        }
        @Override public void onLost(Network n) {
            if (n.equals(physical)) { physical = null; privateDns = false; }
        }
    };

    @Override public void onCreate() {
        super.onCreate();
        store = new RulesStore(this);
        manager = getSystemService(ConnectivityManager.class);
        thread = new HandlerThread("Zap DNS");
        thread.start();
        io = new Handler(thread.getLooper());
    }

    private void foreground() {
        String channel = "protection";
        NotificationManager nm = getSystemService(NotificationManager.class);
        nm.createNotificationChannel(new NotificationChannel(channel, "DNS protection", NotificationManager.IMPORTANCE_LOW));
        int flags = PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT;
        PendingIntent open = PendingIntent.getActivity(this,1,new Intent(this,MainActivity.class),flags);
        PendingIntent stop = PendingIntent.getService(this,2,new Intent(this,ZapVpn.class).setAction(STOP),flags);
        Notification notice = new Notification.Builder(this,channel)
            .setSmallIcon(R.drawable.bolt).setContentTitle("Zap")
            .setContentText("Local DNS filtering").setContentIntent(open)
            .setOngoing(true).setOnlyAlertOnce(true).setShowWhen(false)
            .addAction(new Notification.Action.Builder(null,"Stop",stop).build()).build();
        startForeground(NOTICE,notice);
    }

    @Override public int onStartCommand(Intent intent, int flags, int id) {
        String action = intent == null ? null : intent.getAction();
        if (STOP.equals(action)) { stopProtection(); return START_NOT_STICKY; }
        if (current != this) {
            try {
                error = null;
                if (VpnService.prepare(this)!=null) throw new IllegalStateException();
                foreground();
                current = this;
                reload();
                UpdateJob.start(this);
            } catch (RuntimeException failure) {
                fail("Allow the VPN connection in Android settings and try again.");
                return START_NOT_STICKY;
            }
        }
        return START_STICKY;
    }

    void reload() {
        if (closed) return;
        try { loader.execute(this::load); }
        catch (RejectedExecutionException stopped) { /* Service was stopped during refresh. */ }
    }

    private void load() {
        if (closed) return;
        try {
            FilterFeed.Pack pack = store.load(false);
            io.post(() -> {
                if (closed) return;
                rules = pack.rules;
                version = pack.version;
                if (tunnel == null) connect();
            });
        } catch (Exception bad) {
            fail("The local filter lists could not be loaded.");
        }
    }

    private void connect() {
        try {
            if (isLockdownEnabled()) {
                fail("Turn off “Block connections without VPN” for DNS-only filtering.");
                return;
            }
            NetworkRequest request = new NetworkRequest.Builder()
                .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                .addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN).build();
            manager.registerBestMatchingNetworkCallback(request,networks,io);
            registered = true;
            tunnel = new Builder().setSession("Zap DNS").setMtu(DnsPacket.MTU)
                .addAddress(DnsPacket.TUN_ADDRESS,32).addDnsServer(DnsPacket.DNS_ADDRESS)
                .addRoute(DnsPacket.DNS_ADDRESS,32).allowFamily(OsConstants.AF_INET6)
                .addDisallowedApplication(getPackageName())
                .setBlocking(false).setMetered(false).establish();
            if (tunnel == null) throw new IOException();
            io.getLooper().getQueue().addOnFileDescriptorEventListener(tunnel.getFileDescriptor(),
                MessageQueue.OnFileDescriptorEventListener.EVENT_INPUT, this::receive);
            active = true;
            if (!closed) store.prefs.edit().putBoolean(RulesStore.PROTECTED,true).apply();
        } catch (Exception e) { fail("Couldn’t start DNS filtering. Check VPN settings."); }
    }

    // Sleep in Android's event loop until the kernel reports a DNS request.
    private int receive(FileDescriptor fd, int events) {
        if (closed) return 0;
        if ((events & MessageQueue.OnFileDescriptorEventListener.EVENT_ERROR) != 0) {
            fail("The VPN connection ended."); return 0;
        }
        try {
            int count = Os.read(fd,buffer,0,buffer.length);
            if (count <= 0) { fail("The VPN connection ended."); return 0; }
            DnsPacket p = DnsPacket.parse(buffer,count);
            if (p != null) {
                requests++;
                if (block(p)) return MessageQueue.OnFileDescriptorEventListener.EVENT_INPUT;
                else if (physical == null || pending.size() >= 96) send(p.failed());
                else new Lookup(p,physical).start();
            }
        } catch (ErrnoException ex) {
            if (ex.errno != OsConstants.EAGAIN && ex.errno != OsConstants.EINTR) {
                fail("Couldn’t read DNS requests."); return 0;
            }
        } catch (Exception e) { fail("DNS filtering stopped. Try again."); return 0; }
        return MessageQueue.OnFileDescriptorEventListener.EVENT_INPUT;
    }

    // Session totals only. Hostnames are never written to a history or log.
    private boolean block(DnsPacket packet) {
        int reason = rules.decision(packet.host);
        if (reason < DomainRules.CUSTOM) return false;
        blocked++;
        if (reason == DomainRules.THREAT) malicious++;
        if (reason == DomainRules.CUSTOM) custom++;
        send(packet.blocked());
        return true;
    }

    private void send(byte[] bytes) {
        if (closed || tunnel==null) return;
        try { Os.write(tunnel.getFileDescriptor(),bytes,0,bytes.length); }
        catch (ErrnoException e) {
            if (e.errno != OsConstants.EAGAIN && e.errno != OsConstants.EINTR) fail("DNS connection closed.");
        } catch (InterruptedIOException e) { fail("DNS connection interrupted."); }
    }

    // Bind every allowed query to the underlying network. Android supplies its DNS
    // servers and transports, so Wi-Fi and cellular changes need no fixed upstream.
    private final class Lookup implements DnsResolver.Callback<byte[]>, Runnable {
        final DnsPacket packet;
        final Network net;
        final CancellationSignal cancel = new CancellationSignal();
        Lookup(DnsPacket packet, Network net) { this.packet=packet; this.net=net; }
        void start() {
            pending.add(this);
            io.postDelayed(this,6500);
            try {
                DnsResolver.getInstance().rawQuery(net, packet.query.clone(), DnsResolver.FLAG_EMPTY,
                    r -> io.post(r), cancel, this);
            } catch (RuntimeException e) { finish(null); }
        }
        @Override public void run() { cancel.cancel(); finish(null); }
        @Override public void onError(DnsResolver.DnsException e) { finish(null); }
        @Override public void onAnswer(byte[] wire, int rcode) {
            // The OS can randomize the transaction ID on its outgoing socket.
            // The callback belongs to this query. Validate its question before delivery.
            if (wire.length >= 2) { wire[0] = packet.query[0]; wire[1] = packet.query[1]; }
            finish(packet.reply(wire));
        }
        private void finish(byte[] response) {
            if (!pending.remove(this)) return;
            io.removeCallbacks(this);
            if (closed) return;
            if (!net.equals(physical)) { send(packet.failed()); return; }
            if (response == null) {
                send(packet.failed());
                if (++failures >= 12) fail("DNS isn’t responding. Stopped to restore normal networking.");
            } else {
                failures = 0;
                if (!block(packet)) send(response);
            }
        }
    }

    void stopProtection() {
        closed = true;
        store.prefs.edit().remove(RulesStore.PROTECTED).apply();
        stopSelf();
    }
    private void fail(String reason) {
        if (!closed) { error = reason; stopProtection(); }
    }
    @Override public void onRevoke() { stopProtection(); }
    @Override public void onDestroy() {
        closed = true;
        active = false;
        if (current == this) current = null;
        loader.shutdownNow();
        io.post(() -> {
            for (Lookup q : new ArrayList<>(pending)) { io.removeCallbacks(q); q.cancel.cancel(); }
            pending.clear();
            if (tunnel != null) {
                io.getLooper().getQueue().removeOnFileDescriptorEventListener(tunnel.getFileDescriptor());
                try { tunnel.close(); } catch (IOException ignored) { }
            }
            if (registered) manager.unregisterNetworkCallback(networks);
            thread.quit();
        });
        stopForeground(STOP_FOREGROUND_REMOVE);
        super.onDestroy();
    }
}
