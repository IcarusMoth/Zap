package app.zap.mobile;

import android.Manifest;
import android.app.*;
import android.content.*;
import android.content.pm.PackageManager;
import android.graphics.*;
import android.graphics.drawable.*;
import android.net.VpnService;
import android.os.Bundle;
import android.provider.Settings;
import android.text.InputType;
import android.view.*;
import android.widget.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.text.DateFormat;
import java.util.*;

public final class MainActivity extends Activity {
    private static final int WHITE = 0xfff7f7f8, SILVER = 0xffacacb3, BLACK = 0xff070708;
    private RulesStore store;
    private TextView state, count, feed, foot, custom, appFeed, snapshot, breakdown;
    private Button action, update, appAction;
    private String buildVersion;
    private boolean installAccess;
    private LinearLayout content;
    private final Runnable tick = new Runnable() {
        public void run() {
            render();
            content.postDelayed(this, 2000);
        }
    };

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        store = new RulesStore(this);
        buildVersion = UpdateJob.installed(this).versionName;
        UpdateJob.start(this);
        getWindow().setDecorFitsSystemWindows(false);
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setBackgroundColor(BLACK);
        scroll.setOnApplyWindowInsetsListener((v,i) -> {
            Insets insets = i.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout()
                | WindowInsets.Type.ime());
            v.setPadding(insets.left,insets.top,insets.right,insets.bottom);
            return WindowInsets.CONSUMED;
        });
        content = column();
        content.setPadding(dp(22),dp(24),dp(22),dp(30));
        LinearLayout center = column();
        center.setGravity(Gravity.CENTER_HORIZONTAL);
        center.addView(content,new LinearLayout.LayoutParams(-1,-2));
        center.addOnLayoutChangeListener((v,l,t,r,b,l0,t0,r0,b0) -> {
            int width = Math.min(dp(540),r-l);
            if (width>0 && content.getLayoutParams().width!=width) {
                content.setLayoutParams(new LinearLayout.LayoutParams(width,-2));
            }
        });
        scroll.addView(center,new ScrollView.LayoutParams(-1,-2));
        setContentView(scroll);

        LinearLayout header = row();
        ImageView logo = new ImageView(this);
        logo.setImageResource(R.drawable.bolt);
        header.addView(logo,dp(26),dp(26));
        TextView wordmark = text("Zap",24,WHITE,true);
        wordmark.setPadding(dp(6),0,0,0);
        header.addView(wordmark,new LinearLayout.LayoutParams(0,-2,1));
        TextView build = text("ANDROID  /  "+buildVersion,11,SILVER,true);
        build.setLetterSpacing(.10f);
        header.addView(build);
        content.addView(header);

        LinearLayout card = column();
        card.setBackground(surface(0xff161618,24,true));
        card.setPadding(dp(21),dp(23),dp(21),dp(19));
        place(content,card,26);
        TextView mode = text("DNS PROTECTION",11,SILVER,true);
        mode.setLetterSpacing(.12f);
        card.addView(mode);
        state = text("",34,WHITE,true);
        state.setLetterSpacing(-.035f);
        place(card,state,8);
        count = text("",15,SILVER,false);
        place(card,count,4);
        action = button("",true);
        action.setOnClickListener(v -> {
            ZapVpn running = ZapVpn.current;
            if (running != null) {
                running.stopProtection();
                content.postDelayed(this::render,250);
            } else prepare();
        });
        place(card,action,22);
        foot = text("",13,SILVER,false);
        place(card,foot,14);
        LinearLayout rules = section("Filtering");
        toggle(rules,"Malware and phishing","Block exact hosts from the verified threat list.",RulesStore.THREATS);
        divider(rules);
        toggle(rules,"Fingerprinting hosts","Block four dedicated hosts. Can affect sign-in and fraud checks.",RulesStore.FINGERPRINT);
        divider(rules);
        toggle(rules,"Streaming compatibility","Allow two playback hosts across apps.",RulesStore.STREAM);
        divider(rules);
        custom = item(rules,"Website rules", this::rulesDialog);
        divider(rules);
        breakdown = item(rules,"Check a hostname",this::checkRule);
        LinearLayout updates = section("Updates");
        toggle(updates,"Automatic app updates","Check GitHub every 12 hours.",UpdateJob.AUTO);
        divider(updates);
        toggle(updates,"Daily filter updates","Refresh the signed blocklists.",RulesStore.AUTO);
        appFeed = text("",14,SILVER,false);
        place(content,appFeed,18);
        appAction = button("",false);
        appAction.setOnClickListener(v -> appUpdate());
        place(content,appAction,10);
        feed = text("",14,SILVER,false);
        place(content,feed,18);
        update = button("Refresh filters",false);
        update.setOnClickListener(v -> {
            UpdateJob.checkNow(this,false);
            update.setEnabled(false);
            content.postDelayed(this::render,250);
        });
        place(content,update,10);
        LinearLayout info = section("Settings");
        snapshot = item(info,"Local backup",this::backupDialog);
        divider(info);
        item(info,"Always-on VPN",this::vpnSettings).setText("Set startup in Android settings");
        divider(info);
        item(info,"Privacy and filter sources",this::notices).setText("How Zap handles requests");
        render();
    }

    private void prepare() {
        try {
            Intent consent = VpnService.prepare(this);
            if (consent != null) startActivityForResult(consent,11);
            else startProtection();
        } catch (RuntimeException e) { message("VPN access is unavailable on this device."); }
    }

    private void startProtection() {
        try {
            action.setEnabled(false);
            startForegroundService(new Intent(this,ZapVpn.class));
            content.postDelayed(this::render,400);
            if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED &&
                    !store.prefs.getBoolean("asked",false)) {
                store.prefs.edit().putBoolean("asked",true).apply();
                requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS},12);
            }
        } catch (RuntimeException e) { action.setEnabled(true); message("Android couldn’t start the service."); }
    }
    @Override protected void onActivityResult(int code,int result,Intent data) {
        super.onActivityResult(code,result,data);
        if (code == 11) {
            if (result == RESULT_OK) startProtection();
            else message("VPN request canceled. Protection is off.");
        } else if (code == 13 && UpdateJob.canInstall(this)) {
            UpdateJob.checkNow(this,true);
        }
    }
    private void reload() {
        ZapVpn vpn = ZapVpn.current;
        if (vpn != null) vpn.reload();
    }
    private void appUpdate() {
        if (AndroidInstaller.needsConfirmation(this)) {
            AndroidInstaller.confirm(this);
        } else if (!UpdateJob.canInstall(this)) {
            try {
                startActivityForResult(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    android.net.Uri.parse("package:"+getPackageName())),13);
            } catch (RuntimeException unavailable) {
                message("In Android settings, open Install unknown apps and select Zap.");
            }
        } else {
            UpdateJob.checkNow(this,true);
            appAction.setEnabled(false);
            content.postDelayed(this::render,300);
        }
    }
    @Override protected void onResume() {
        super.onResume();
        installAccess = UpdateJob.canInstall(this);
        content.removeCallbacks(tick);
        tick.run();
    }
    @Override protected void onPause() { content.removeCallbacks(tick); super.onPause(); }

    private void render() {
        ZapVpn vpn = ZapVpn.current;
        boolean live = vpn!=null && vpn.active;
        String title = vpn==null ? "Off" : !live ? "Starting…" : vpn.privateDns ? "Check DNS" :
            !vpn.online() ? "Waiting for network" : "On";
        state.setText(title);
        count.setText(live ? String.format(Locale.getDefault(),"%,d of %,d requests blocked this session",vpn.blocked,vpn.requests)
            : "On-device ad filtering");
        breakdown.setText(live ? String.format(Locale.getDefault(),"%,d threat blocks · %,d custom blocks",vpn.malicious,vpn.custom)
            : "Test an active rule without a DNS request");
        snapshot.setText(store.backupTime()==0 ? "Save rules and filtering settings on this device" :
            "Saved "+DateFormat.getDateTimeInstance(DateFormat.MEDIUM,DateFormat.SHORT)
                .format(new Date(store.backupTime()*1000)));
        action.setText(vpn==null ? "Enable protection" : "Stop protection");
        action.setEnabled(true);
        foot.setText(vpn==null && ZapVpn.error!=null ? ZapVpn.error :
            live && vpn.privateDns ? "A custom Private DNS provider may bypass Zap. Check Android’s Private DNS settings." :
            "Uses the VPN slot for DNS only. Allowed requests use your network’s resolver.");
        int n=store.names(RulesStore.ALLOW).size()+store.names(RulesStore.BLOCK).size();
        custom.setText(n==0 ? "Allow or block a hostname" : n==1 ? "1 custom rule" : n+" custom rules");
        update.setEnabled(!UpdateJob.checkingFilters);
        update.setAlpha(update.isEnabled() ? 1 : .55f);
        long filter = live ? vpn.version : store.prefs.getLong(RulesStore.VERSION,0);
        String version = filter==0 ? "Built-in list" :
            (live ? "Active filters" : "Last downloaded filters")+" · "+
            DateFormat.getDateInstance().format(new Date(filter*1000));
        if (store.prefs.getBoolean(UpdateJob.FILTER_ERROR,false)) version+=" · Update failed";
        if (store.prefs.getBoolean(RulesStore.THREATS,true)) {
            long stamp = live ? vpn.rules.threatVersion : store.prefs.getLong(RulesStore.WEB_VERSION,0);
            long now = RulesStore.now();
            String threatStatus = stamp==0 ? "Waiting for verified data" :
                stamp < now-864000 || stamp > now+3600 ? "Expired" :
                DateFormat.getDateInstance().format(new Date(stamp*1000));
            version+="\n"+(live ? "Threat list" : "Last threat download")+" · "+threatStatus;
            if (store.prefs.getBoolean(UpdateJob.WEB_ERROR,false)) version+=" · Update failed";
        }
        feed.setText(UpdateJob.checkingFilters ? "Checking signed filters…" : version);
        renderUpdates();
    }

    private void renderUpdates() {
        boolean confirm = AndroidInstaller.needsConfirmation(this);
        String status = AndroidInstaller.status(this);
        String available = store.prefs.getString(UpdateJob.AVAILABLE,null);
        boolean check = UpdateJob.checkingApp;
        boolean auto = store.prefs.getBoolean(UpdateJob.AUTO,true);
        long last = store.prefs.getLong(UpdateJob.CHECKED,0);
        String detail = status != null ? status : check ? "Checking signed app update…" :
            store.prefs.getBoolean(UpdateJob.APP_ERROR,false) ? "Update failed. Current version retained." :
            available != null ? "Zap "+available+" available" :
            last == 0 ? "Zap "+buildVersion :
            "Zap "+buildVersion+" · Checked "+DateFormat.getDateTimeInstance(
                DateFormat.SHORT,DateFormat.SHORT).format(new Date(last*1000));
        if (!installAccess && !confirm && (auto || available != null))
            detail += "\nTurn on “Allow from this source” for Zap to install verified updates.";
        if (UpdateJob.scheduleFailed) detail += "\nBackground checks unavailable. Reopen Zap to retry.";
        appFeed.setText(detail);
        appAction.setText(confirm ? "Review update" : !installAccess ? "Allow Zap to install updates" :
            available != null ? "Install update" : "Check for app updates");
        appAction.setEnabled(confirm || (!check && !AndroidInstaller.pending(this)));
        appAction.setAlpha(appAction.isEnabled() ? 1 : .55f);
    }

    private void vpnSettings() {
        new AlertDialog.Builder(this).setTitle("Start with Android")
            .setMessage("After first connecting Zap, open its VPN settings and enable Always-on VPN. Leave “Block connections without VPN” off. Zap routes DNS only. To stop automatic restarts, turn off Always-on VPN.")
            .setPositiveButton("VPN settings",(d,i) -> {
                try { startActivity(new Intent(Settings.ACTION_VPN_SETTINGS)); }
                catch (ActivityNotFoundException e) { message("Open VPN settings on this device."); }
            }).setNegativeButton("Close",null).show();
    }
    private void notices() {
        try (InputStream in=getAssets().open("NOTICE.txt")) {
            String info="Zap checks DNS names on this device. It saves your custom rules, settings and update status, with no browsing log. Allowed lookups go to your network’s resolver. App and filter checks contact GitHub and reveal your IP address. Apps using their own DNS and ads delivered with content can bypass filtering.\n\n";
            new AlertDialog.Builder(this).setTitle("Privacy and sources")
                .setMessage(info + store.prefs.getString(RulesStore.WEB_NOTICE,"") + "\n\n" +
                    new String(FilterFeed.read(in,65536), StandardCharsets.UTF_8))
                .setPositiveButton("Done",null).show();
        } catch (IOException e) { message("Filter notice unavailable."); }
    }
    private void backupDialog() {
        boolean saved = store.backupTime()!=0;
        String[] options = saved ? new String[]{"Replace backup","Restore backup","Delete backup"} :
            new String[]{"Save backup"};
        new AlertDialog.Builder(this).setTitle("Local backup").setItems(options,(d,choice)-> {
            String detail = choice==0 ? "Save current website rules and filtering switches in Zap on this device? "+
                (saved ? "The existing copy will be replaced." : "Uninstalling Zap also removes this copy.") :
                choice==1 ? "Replace current website rules and filtering switches? Update and VPN settings stay unchanged." :
                    "Remove the saved copy from this device? Current settings stay unchanged.";
            new AlertDialog.Builder(this).setTitle(options[choice]).setMessage(detail)
                .setPositiveButton(options[choice],(confirm,which)-> {
                    if (choice==0) store.saveBackup();
                    else if (choice==1) {
                        if (store.restoreBackup()) { reload(); recreate(); }
                        return;
                    } else store.removeBackup();
                    render();
                }).setNegativeButton("Cancel",null).show();
        }).setNegativeButton("Cancel",null).show();
    }

    private void checkRule() {
        ZapVpn running=ZapVpn.current;
        if (running==null || !running.active) { message("Enable protection to check active rules."); return; }
        EditText field = hostnameField();
        LinearLayout input=column();
        input.setPadding(dp(21),dp(8),dp(21),dp(8));
        input.addView(field,-1,-2);
        TextView result=text("",15,WHITE,false);
        place(input,result,8);
        AlertDialog dialog=new AlertDialog.Builder(this).setTitle("Check a hostname")
            .setMessage("Checks active DNS rules locally. No request is sent and no hostname is saved.")
            .setView(input).setNegativeButton("Done",null).setPositiveButton("Check",null).show();
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v-> {
            result.setText("");
            String name=DomainRules.normalize(field.getText().toString());
            if (name==null) { field.setError("Enter a hostname without a URL or path."); return; }
            ZapVpn vpn=ZapVpn.current;
            if (vpn==null || !vpn.active) { result.setText("Protection is off."); return; }
            String verdict;
            switch (vpn.rules.decision(name)) {
                case DomainRules.EXCEPTION: verdict="Allowed by exception"; break;
                case DomainRules.CUSTOM: verdict="Blocked by custom rule"; break;
                case DomainRules.THREAT: verdict="Blocked by threat list"; break;
                case DomainRules.FINGERPRINT: verdict="Blocked by fingerprinting protection"; break;
                case DomainRules.FILTER: verdict="Blocked by filter list"; break;
                default: verdict="No matching block";
            }
            result.setText(name+"\n"+verdict);
        });
    }

    private void rulesDialog() {
        List<String> entries = new ArrayList<>(), hosts = new ArrayList<>();
        entries.add("Add a rule");
        for (String key : new String[]{RulesStore.ALLOW,RulesStore.BLOCK})
            for (String host : store.names(key)) {
                entries.add((key.equals(RulesStore.ALLOW)?"Allow  ·  ":"Block  ·  ")+host);
                hosts.add(host);
            }
        new AlertDialog.Builder(this).setTitle("Website rules")
            .setItems(entries.toArray(new String[0]),(d,i) -> {
                if (i==0) addRule();
                else {
                    String host=hosts.get(i-1);
                    new AlertDialog.Builder(this).setTitle(host).setMessage("Return this hostname to automatic filtering?")
                        .setPositiveButton("Remove rule",(dialog,which)->save(host,""))
                        .setNegativeButton("Cancel",null).show();
                }
            }).setNegativeButton("Close",null).show();
    }
    private EditText hostnameField() {
        EditText field = new EditText(this);
        field.setHint("ads.example.com");
        field.setSingleLine();
        field.setInputType(InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_VARIATION_URI|InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        field.setImeOptions(android.view.inputmethod.EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING);
        field.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        return field;
    }

    private void addRule() {
        EditText field = hostnameField();
        LinearLayout input = column();
        input.setPadding(dp(21),dp(8),dp(21),dp(8));
        input.addView(field,-1,-2);
        AlertDialog d = new AlertDialog.Builder(this).setTitle("Exact hostname")
            .setMessage("Applies to every app using Zap. A new rule replaces the previous rule for this host.")
            .setView(input).setNegativeButton("Cancel",null)
            .setPositiveButton("Block",null).setNeutralButton("Allow",null).show();
        for(int which : new int[]{AlertDialog.BUTTON_POSITIVE,AlertDialog.BUTTON_NEUTRAL}) {
            d.getButton(which).setOnClickListener(v -> {
                String host=DomainRules.normalize(field.getText().toString());
                if (host==null) { field.setError("Enter a hostname without a URL or path."); return; }
                save(host,which==AlertDialog.BUTTON_POSITIVE?RulesStore.BLOCK:RulesStore.ALLOW);
                d.dismiss();
            });
        }
    }
    private void save(String host,String action) {
        store.edit(host,action);
        reload();
        render();
        message("Rule saved. Cached results may take time to expire.");
    }
    private void message(String s) { Toast.makeText(this,s,Toast.LENGTH_SHORT).show(); }
    private int dp(int n) { return Math.round(n*getResources().getDisplayMetrics().density); }
    private LinearLayout column() {
        LinearLayout l=new LinearLayout(this); l.setOrientation(LinearLayout.VERTICAL); return l;
    }
    private LinearLayout row() {
        LinearLayout l=new LinearLayout(this); l.setGravity(Gravity.CENTER_VERTICAL); return l;
    }
    private TextView text(String label,int size,int color,boolean emphasis) {
        TextView t=new TextView(this);
        t.setText(label); t.setTextColor(color); t.setTextSize(size);
        t.setTypeface(Typeface.create(emphasis ? "sans-serif-medium":"sans-serif",Typeface.NORMAL));
        t.setLineSpacing(0,1.08f);
        return t;
    }
    private GradientDrawable surface(int color,int radius,boolean border) {
        GradientDrawable d=new GradientDrawable();
        d.setCornerRadius(dp(radius)); d.setColor(color);
        if(border)d.setStroke(dp(1),0xff29292d);
        return d;
    }
    private Button button(String title,boolean bright) {
        Button b=new Button(this);
        b.setText(title); b.setTextColor(bright?BLACK:WHITE); b.setTextSize(16);
        b.setAllCaps(false); b.setMinHeight(dp(52)); b.setStateListAnimator(null);
        b.setBackground(new RippleDrawable(android.content.res.ColorStateList.valueOf(0x44888888),
                surface(bright?WHITE:0xff1a1a1d,16,!bright),null));
        return b;
    }
    private void place(LinearLayout box, View child,int top) {
        LinearLayout.LayoutParams p=new LinearLayout.LayoutParams(-1,-2);
        p.topMargin=dp(top); box.addView(child,p);
    }
    private LinearLayout section(String heading) {
        place(content,text(heading,18,WHITE,true),26);
        LinearLayout box=column(); box.setPadding(dp(16),dp(3),dp(16),dp(3));
        box.setBackground(surface(0xff121214,20,true));
        place(content,box,12);
        return box;
    }
    private void divider(LinearLayout parent) {
        View v=new View(this); v.setBackgroundColor(0xff252529); parent.addView(v,-1,dp(1));
    }
    private LinearLayout labels(LinearLayout parent,String label,String detail) {
        LinearLayout textBox=column();
        textBox.setPadding(0,dp(15),dp(9),dp(15));
        textBox.addView(text(label,16,WHITE,true));
        place(textBox,text(detail,13,SILVER,false),3);
        parent.addView(textBox,new LinearLayout.LayoutParams(0,-2,1)); return textBox;
    }
    private TextView item(LinearLayout parent,String title,Runnable run) {
        LinearLayout r=row();
        TextView detail=(TextView)labels(r,title,"").getChildAt(1);
        TextView arrow=text("›",25,SILVER,false);
        arrow.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        r.addView(arrow);
        r.setOnClickListener(v -> run.run());
        r.setBackgroundResource(android.R.drawable.list_selector_background);
        parent.addView(r,-1,-2); return detail;
    }
    private void toggle(LinearLayout parent,String label,String detail,String key) {
        LinearLayout r=row(); labels(r,label,detail);
        Switch toggle = new Switch(this);
        toggle.setContentDescription(label);
        toggle.setChecked(store.prefs.getBoolean(key,!key.equals(RulesStore.FINGERPRINT)));
        toggle.setOnCheckedChangeListener((v,on) -> {
            store.prefs.edit().putBoolean(key,on).apply();
            if (key.equals(RulesStore.STREAM) || key.equals(RulesStore.THREATS) || key.equals(RulesStore.FINGERPRINT)) {
                reload();
                if (on && key.equals(RulesStore.THREATS)) UpdateJob.start(this);
            } else {
                if (!on && key.equals(UpdateJob.AUTO)) AndroidInstaller.cancel(this);
                UpdateJob.start(this);
            }
            render();
        });
        r.addView(toggle); r.setOnClickListener(v->toggle.toggle()); parent.addView(r,-1,-2);
    }
}
