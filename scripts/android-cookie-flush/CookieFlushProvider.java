package org.symbia.session;

import android.app.Activity;
import android.app.Application;
import android.content.ContentProvider;
import android.content.ContentValues;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.util.Log;
import android.view.View;
import android.view.ViewGroup;
import android.view.ViewTreeObserver;
import android.webkit.CookieManager;
import android.webkit.WebView;
import java.lang.ref.WeakReference;
import java.util.Collections;
import java.util.Set;
import java.util.WeakHashMap;
import java.util.concurrent.Executor;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/** Startup hook for the packaged NSH app. No exported endpoints or cookie access. */
public final class CookieFlushProvider extends ContentProvider
        implements Application.ActivityLifecycleCallbacks {
    private static final Executor WRITER = Executors.newSingleThreadExecutor();
    private static final AtomicBoolean QUEUED = new AtomicBoolean();
    private final Set<View> roots = Collections.newSetFromMap(new WeakHashMap<>());
    private boolean seenWebView;

    @Override public boolean onCreate() {
        Application app = (Application) getContext().getApplicationContext();
        app.registerActivityLifecycleCallbacks(this);
        return true;
    }

    private static void flush() {
        // flush() can block on disk I/O. Coalesce pending writes but allow a new
        // request to follow an in-flight write if another WebView is detached.
        if (QUEUED.compareAndSet(false, true)) {
            WRITER.execute(() -> {
                QUEUED.set(false);
                try {
                    CookieManager.getInstance().flush();
                } catch (RuntimeException unavailable) {
                    Log.w("Symbia", "WebView cookie flush unavailable");
                }
            });
        }
    }

    @Override public void onActivityStarted(Activity activity) {
        View root = activity.getWindow().getDecorView();
        if (roots.add(root)) {
            root.getViewTreeObserver().addOnGlobalLayoutListener(new Watch(root));
        }
    }

    @Override public void onActivityPaused(Activity activity) {
        if (seenWebView) flush();
    }

    // Only device authentication needs a WebView. Stop looking as
    // soon as a WebView appears. Its detach event re-arms discovery for the next.
    private final class Watch implements ViewTreeObserver.OnGlobalLayoutListener,
            View.OnAttachStateChangeListener {
        private final WeakReference<View> root;

        Watch(View view) { root = new WeakReference<>(view); }

        @Override public void onGlobalLayout() {
            View decor = root.get();
            if (decor == null) return;
            WebView web = findWebView(decor);
            if (web != null) {
                seenWebView = true;
                decor.getViewTreeObserver().removeOnGlobalLayoutListener(this);
                web.addOnAttachStateChangeListener(this);
            }
        }

        @Override public void onViewDetachedFromWindow(View web) {
            web.removeOnAttachStateChangeListener(this);
            flush();
            View decor = root.get();
            if (decor != null && decor.getViewTreeObserver().isAlive()) {
                decor.getViewTreeObserver().addOnGlobalLayoutListener(this);
            }
        }

        @Override public void onViewAttachedToWindow(View view) {}
    }

    private static WebView findWebView(View view) {
        if (view instanceof WebView) return (WebView) view;
        if (view instanceof ViewGroup) {
            ViewGroup group = (ViewGroup) view;
            for (int i = 0; i < group.getChildCount(); i++) {
                WebView child = findWebView(group.getChildAt(i));
                if (child != null) return child;
            }
        }
        return null;
    }

    @Override public void onActivityCreated(Activity activity, Bundle state) {}
    @Override public void onActivityResumed(Activity activity) {}
    @Override public void onActivityStopped(Activity activity) {}
    @Override public void onActivitySaveInstanceState(Activity activity, Bundle state) {}
    @Override public void onActivityDestroyed(Activity activity) {}
    @Override public String getType(Uri uri) { return null; }
    @Override public Cursor query(Uri uri, String[] columns, String where, String[] args, String order) { return null; }
    @Override public Uri insert(Uri uri, ContentValues values) { return null; }
    @Override public int update(Uri uri, ContentValues values, String where, String[] args) { return 0; }
    @Override public int delete(Uri uri, String where, String[] args) { return 0; }
}
