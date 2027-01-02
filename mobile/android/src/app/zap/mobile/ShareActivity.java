package app.zap.mobile;

import android.app.*;
import android.content.*;
import android.os.*;
import android.view.WindowManager;

/** A user-selected text share. No URL is logged, fetched, opened or forwarded. */
public final class ShareActivity extends Activity {
    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        Intent input = getIntent();
        String url=null;
        if (Intent.ACTION_SEND.equals(input.getAction()) && "text/plain".equals(input.getType())) {
            try {
                CharSequence text = input.getCharSequenceExtra(Intent.EXTRA_TEXT);
                if (text!=null && text.length()<=4096) url=CleanLink.clean(text.toString().trim());
            } catch (RuntimeException malformed) { /* Ignore invalid external extras. */ }
        }
        final String cleaned=url;
        AlertDialog.Builder builder = new AlertDialog.Builder(this).setTitle("Zap · Clean link")
            .setOnDismissListener(d->finish());
        if (cleaned==null) {
            builder.setMessage("No tracking parameters could be safely removed. Share a single web link.")
                .setPositiveButton("Done",null);
        } else {
            builder.setMessage(cleaned).setNegativeButton("Cancel",null)
                .setPositiveButton("Copy clean link",(d,which)-> {
                    ClipData clip = ClipData.newPlainText("Link",cleaned);
                    PersistableBundle options=new PersistableBundle();
                    options.putBoolean(ClipDescription.EXTRA_IS_SENSITIVE,true);
                    clip.getDescription().setExtras(options);
                    getSystemService(ClipboardManager.class).setPrimaryClip(clip);
                });
        }
        AlertDialog dialog=builder.create();
        dialog.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        dialog.show();
    }
}
