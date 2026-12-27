/*
 * MójTrening — Free & Open-Source Offline Workout Tracker
 * Copyright (C) 2026 Mateusz Płaszczyński (sellthenews)
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, version 3 of the License.
 */
package io.github.sellthenews.mojtrening;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.NotificationManager;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

public class MainActivity extends Activity {

    private static final String TAG = "MojTrening";
    private static final String APP_HOST = "appassets.androidplatform.net";
    private static final String START_URL = "https://" + APP_HOST + "/index.html";
    private static final int FILE_CHOOSER_REQUEST_CODE = 1001;
    private static final int BG_DARK = Color.parseColor("#081016");
    private static final int FG_LIGHT = Color.parseColor("#E6F1F5");

    private WebView webView;
    private FrameLayout root;
    private ValueCallback<Uri[]> filePathCallback;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        try {
            startApp(savedInstanceState);
        } catch (Throwable t) {
            // Never close silently: show the exact error so it can be reported.
            Log.e(TAG, "Startup failed", t);
            showErrorScreen(t);
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void startApp(Bundle savedInstanceState) {
        Window window = getWindow();
        try {
            window.setStatusBarColor(BG_DARK);
            window.setNavigationBarColor(BG_DARK);
        } catch (Throwable ignored) {
        }

        root = new FrameLayout(this);
        root.setBackgroundColor(BG_DARK);

        // Ensure edge-to-edge on Android 15+ (targetSdk 35) never overlaps status bar or gesture bar
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    android.graphics.Insets bars = insets.getInsets(
                            WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                    v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                } else {
                    v.setPadding(
                            insets.getSystemWindowInsetLeft(),
                            insets.getSystemWindowInsetTop(),
                            insets.getSystemWindowInsetRight(),
                            insets.getSystemWindowInsetBottom());
                }
            } catch (Throwable ignored) {
            }
            return insets;
        });

        webView = new WebView(this);
        webView.setBackgroundColor(BG_DARK);
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);

        webView.setWebViewClient(new LocalAssetWebViewClient());
        webView.addJavascriptInterface(new ReminderBridge(), "AndroidReminders");
        webView.addJavascriptInterface(new ShareBridge(), "AndroidShare");
        ReminderScheduler.ensureChannel(this);
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(
                    WebView view,
                    ValueCallback<Uri[]> callback,
                    FileChooserParams params) {
                if (filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                }
                filePathCallback = callback;
                try {
                    Intent intent = params.createIntent();
                    startActivityForResult(intent, FILE_CHOOSER_REQUEST_CODE);
                    return true;
                } catch (Exception e) {
                    filePathCallback = null;
                    return false;
                }
            }
        });

        root.addView(webView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT));
        setContentView(root);

        // v1.0.55 fix: the DecorView does not exist before setContentView(), so
        // Window.getInsetsController() threw NullPointerException here in v1.0.54
        // and the app closed immediately on launch. Call it only after the content view exists.
        applySystemBarAppearance();

        if (savedInstanceState != null) {
            webView.restoreState(savedInstanceState);
        } else {
            webView.loadUrl(START_URL);
        }
    }

    private static final int NOTIF_PERMISSION_REQUEST = 5601;
    private boolean awaitingNotificationSettings = false;

    private boolean notificationsAllowed() {
        try {
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            if (nm != null && !nm.areNotificationsEnabled()) return false;
            if (Build.VERSION.SDK_INT >= 33) {
                return checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)
                        == android.content.pm.PackageManager.PERMISSION_GRANTED;
            }
            return true;
        } catch (Throwable t) {
            return false;
        }
    }

    private void notifyJsPermission(boolean granted) {
        if (webView == null) return;
        final String js = "window.__onAndroidNotificationPermission && window.__onAndroidNotificationPermission(" + (granted ? "true" : "false") + ")";
        webView.post(() -> {
            try {
                if (webView != null) webView.evaluateJavascript(js, null);
            } catch (Throwable ignored) {
            }
        });
    }

    private void openNotificationSettings() {
        try {
            Intent intent = new Intent();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                intent.setAction(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS);
                intent.putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, getPackageName());
            } else {
                intent.setAction(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                intent.setData(Uri.parse("package:" + getPackageName()));
            }
            startActivity(intent);
        } catch (Throwable t) {
            Log.w(TAG, "Cannot open notification settings", t);
        }
    }

    private final class ReminderBridge {
        @JavascriptInterface
        public void syncSchedules(String json) {
            try {
                ReminderScheduler.saveAndSchedule(getApplicationContext(), json);
            } catch (Throwable t) {
                Log.w(TAG, "Reminder sync failed", t);
            }
        }

        @JavascriptInterface
        public boolean hasPermission() {
            return notificationsAllowed();
        }

        @JavascriptInterface
        public boolean sendTestNotification() {
            try {
                if (!notificationsAllowed()) return false;
                ReminderScheduler.ensureChannel(MainActivity.this);
                Intent open = new Intent(MainActivity.this, MainActivity.class);
                open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
                android.app.PendingIntent content = android.app.PendingIntent.getActivity(
                        MainActivity.this, 57, open,
                        android.app.PendingIntent.FLAG_UPDATE_CURRENT | android.app.PendingIntent.FLAG_IMMUTABLE);
                android.app.Notification.Builder builder;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    builder = new android.app.Notification.Builder(MainActivity.this, ReminderScheduler.CHANNEL_ID);
                } else {
                    builder = new android.app.Notification.Builder(MainActivity.this);
                }
                builder.setSmallIcon(R.mipmap.ic_launcher)
                        .setContentTitle("MójTrening")
                        .setContentText("Powiadomienia działają")
                        .setAutoCancel(true)
                        .setContentIntent(content)
                        .setDefaults(android.app.Notification.DEFAULT_ALL)
                        .setPriority(android.app.Notification.PRIORITY_HIGH);
                NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
                if (nm == null) return false;
                nm.notify(5701, builder.build());
                return true;
            } catch (Throwable t) {
                Log.w(TAG, "Test notification failed", t);
                return false;
            }
        }

        @JavascriptInterface
        public void requestPermission() {
            runOnUiThread(() -> {
                try {
                    if (notificationsAllowed()) {
                        notifyJsPermission(true);
                        return;
                    }
                    if (Build.VERSION.SDK_INT >= 33
                            && checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)
                            != android.content.pm.PackageManager.PERMISSION_GRANTED) {
                        android.content.SharedPreferences prefs = getSharedPreferences("mojtrening_reminders", MODE_PRIVATE);
                        boolean asked = prefs.getBoolean("notif_asked", false);
                        boolean rationale = shouldShowRequestPermissionRationale(android.Manifest.permission.POST_NOTIFICATIONS);
                        if (asked && !rationale) {
                            awaitingNotificationSettings = true;
                            openNotificationSettings();
                            return;
                        }
                        prefs.edit().putBoolean("notif_asked", true).apply();
                        requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS}, NOTIF_PERMISSION_REQUEST);
                        return;
                    }
                    // Permission granted at runtime, but notifications are disabled in system settings.
                    awaitingNotificationSettings = true;
                    openNotificationSettings();
                } catch (Throwable t) {
                    Log.w(TAG, "Notification permission request failed", t);
                }
            });
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode != NOTIF_PERMISSION_REQUEST) return;
        boolean granted = grantResults != null && grantResults.length > 0
                && grantResults[0] == android.content.pm.PackageManager.PERMISSION_GRANTED
                && notificationsAllowed();
        notifyJsPermission(granted);
    }

    private final class ShareBridge {
        @JavascriptInterface
        public void shareImage(String base64Png, String text) {
            try {
                if (base64Png == null || base64Png.isEmpty()) return;
                String payload = base64Png;
                int comma = payload.indexOf(',');
                if (payload.startsWith("data:") && comma > 0) payload = payload.substring(comma + 1);
                byte[] bytes = android.util.Base64.decode(payload, android.util.Base64.DEFAULT);
                File dir = new File(getCacheDir(), "share");
                if (!dir.exists() && !dir.mkdirs()) return;
                File out = new File(dir, "mojtrening-wynik.png");
                try (FileOutputStream fos = new FileOutputStream(out)) {
                    fos.write(bytes);
                }
                Uri uri = Uri.parse("content://" + ShareImageProvider.AUTHORITY + "/mojtrening-wynik.png");
                Intent send = new Intent(Intent.ACTION_SEND);
                send.setType("image/png");
                send.putExtra(Intent.EXTRA_STREAM, uri);
                send.putExtra(Intent.EXTRA_TEXT, text == null ? "" : text);
                send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                Intent chooser = Intent.createChooser(send, "Udostępnij wynik");
                chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                runOnUiThread(() -> {
                    try {
                        startActivity(chooser);
                    } catch (Throwable t) {
                        Log.w(TAG, "Share failed", t);
                    }
                });
            } catch (Throwable t) {
                Log.w(TAG, "Share image failed", t);
            }
        }
    }

    private void applySystemBarAppearance() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            return;
        }
        try {
            Window window = getWindow();
            WindowInsetsController controller = null;
            View decor = window.peekDecorView();
            if (decor != null) {
                controller = decor.getWindowInsetsController();
            }
            if (controller == null) {
                controller = window.getInsetsController();
            }
            if (controller != null) {
                controller.setSystemBarsAppearance(0,
                        WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                                | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS);
            }
        } catch (Throwable t) {
            Log.w(TAG, "System bar appearance not applied", t);
        }
    }

    private void showErrorScreen(Throwable t) {
        try {
            StringWriter sw = new StringWriter();
            t.printStackTrace(new PrintWriter(sw));
            String message = "MójTrening — błąd startu / startup error\n\n"
                    + "Android " + Build.VERSION.RELEASE + " (API " + Build.VERSION.SDK_INT + "), "
                    + Build.MANUFACTURER + " " + Build.MODEL + "\n\n"
                    + sw.toString();

            TextView tv = new TextView(this);
            tv.setText(message);
            tv.setTextColor(FG_LIGHT);
            tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
            tv.setTextIsSelectable(true);
            int pad = (int) (16 * getResources().getDisplayMetrics().density);
            tv.setPadding(pad, pad, pad, pad);
            tv.setGravity(Gravity.START);

            ScrollView scroll = new ScrollView(this);
            scroll.setBackgroundColor(BG_DARK);
            scroll.addView(tv);
            setContentView(scroll);
            applySystemBarAppearance();
        } catch (Throwable ignored) {
            // If even the fallback fails, there is nothing more we can show.
        }
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (webView != null) {
            try {
                webView.saveState(outState);
            } catch (Throwable ignored) {
            }
        }
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    @Override
    @SuppressWarnings("deprecation")
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == FILE_CHOOSER_REQUEST_CODE && filePathCallback != null) {
            Uri[] results = WebChromeClient.FileChooserParams.parseResult(resultCode, data);
            filePathCallback.onReceiveValue(results);
            filePathCallback = null;
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) {
            webView.onResume();
            if (awaitingNotificationSettings) {
                awaitingNotificationSettings = false;
                notifyJsPermission(notificationsAllowed());
            }
        }
    }

    @Override
    protected void onPause() {
        if (webView != null) {
            webView.onPause();
        }
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    private class LocalAssetWebViewClient extends WebViewClient {

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            try {
                return serveAsset(request);
            } catch (Throwable t) {
                Log.w(TAG, "Asset request failed", t);
                return notFound();
            }
        }

        private WebResourceResponse serveAsset(WebResourceRequest request) throws IOException {
            Uri uri = request.getUrl();
            if (uri == null || !"https".equals(uri.getScheme()) || !APP_HOST.equals(uri.getHost())) {
                return null;
            }

            String path = uri.getPath();
            if (path == null || path.isEmpty() || "/".equals(path)) {
                path = "index.html";
            } else if (path.startsWith("/")) {
                path = path.substring(1);
            }

            if (path.contains("..")) {
                return notFound();
            }

            // Map light-theme animation requests to the single bundled 3d-anim directory
            if (path.startsWith("assets/3d-anim-light/")) {
                path = "assets/3d-anim/" + path.substring("assets/3d-anim-light/".length());
            }

            byte[] data;
            try (InputStream stream = getAssets().open("www/" + path)) {
                data = readAll(stream);
            } catch (IOException e) {
                return notFound();
            }

            String mime = guessMimeType(path);
            String encoding = isTextMime(mime) ? "UTF-8" : null;
            Map<String, String> headers = new HashMap<>();
            headers.put("Access-Control-Allow-Origin", "https://" + APP_HOST);
            headers.put("Cache-Control", "public, max-age=31536000");
            headers.put("Accept-Ranges", "bytes");

            // Honour Range requests (media elements) with 206 Partial Content
            String range = null;
            Map<String, String> reqHeaders = request.getRequestHeaders();
            if (reqHeaders != null) {
                for (Map.Entry<String, String> e : reqHeaders.entrySet()) {
                    if ("range".equalsIgnoreCase(e.getKey())) {
                        range = e.getValue();
                    }
                }
            }
            if (range != null && range.startsWith("bytes=") && data.length > 0) {
                long[] se = parseRange(range.substring(6), data.length);
                if (se == null) {
                    headers.put("Content-Range", "bytes */" + data.length);
                    return new WebResourceResponse(mime, encoding, 416, "Range Not Satisfiable",
                            headers, new ByteArrayInputStream(new byte[0]));
                }
                int start = (int) se[0];
                int end = (int) se[1];
                byte[] part = new byte[end - start + 1];
                System.arraycopy(data, start, part, 0, part.length);
                headers.put("Content-Range", "bytes " + start + "-" + end + "/" + data.length);
                return new WebResourceResponse(mime, encoding, 206, "Partial Content",
                        headers, new ByteArrayInputStream(part));
            }

            return new WebResourceResponse(mime, encoding, 200, "OK", headers,
                    new ByteArrayInputStream(data));
        }

        /** Returns [start, end] inclusive, or null if unsatisfiable. Only the first range is used. */
        private long[] parseRange(String spec, int length) {
            try {
                int comma = spec.indexOf(',');
                if (comma >= 0) spec = spec.substring(0, comma);
                spec = spec.trim();
                int dash = spec.indexOf('-');
                if (dash < 0) return null;
                String a = spec.substring(0, dash).trim();
                String b = spec.substring(dash + 1).trim();
                long start;
                long end;
                if (a.isEmpty()) {
                    // suffix range: last N bytes
                    long n = Long.parseLong(b);
                    if (n <= 0) return null;
                    start = Math.max(0, length - n);
                    end = length - 1;
                } else {
                    start = Long.parseLong(a);
                    end = b.isEmpty() ? length - 1 : Math.min(Long.parseLong(b), length - 1);
                }
                if (start < 0 || start >= length || end < start) return null;
                return new long[]{start, end};
            } catch (NumberFormatException e) {
                return null;
            }
        }

        private byte[] readAll(InputStream in) throws IOException {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) != -1) {
                out.write(buf, 0, n);
            }
            return out.toByteArray();
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            // Keep the app alive if the WebView renderer dies; reload the UI instead.
            try {
                if (root != null && view != null) {
                    root.removeView(view);
                    view.destroy();
                }
                if (view == webView) {
                    webView = null;
                }
                startApp(null);
            } catch (Throwable t) {
                showErrorScreen(t);
            }
            return true;
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (uri == null) return false;
            if ("https".equals(uri.getScheme()) && APP_HOST.equals(uri.getHost())) {
                return false;
            }
            try {
                Intent intent = new Intent(Intent.ACTION_VIEW, uri);
                startActivity(intent);
            } catch (Exception ignored) {
            }
            return true;
        }

        private WebResourceResponse notFound() {
            return new WebResourceResponse(
                    "text/plain",
                    "UTF-8",
                    404,
                    "Not Found",
                    null,
                    new ByteArrayInputStream("Not Found".getBytes(StandardCharsets.UTF_8)));
        }

        private String guessMimeType(String path) {
            String lower = path.toLowerCase(Locale.ROOT);
            if (lower.endsWith(".html") || lower.endsWith(".htm")) return "text/html";
            if (lower.endsWith(".js") || lower.endsWith(".mjs")) return "application/javascript";
            if (lower.endsWith(".css")) return "text/css";
            if (lower.endsWith(".json") || lower.endsWith(".webmanifest")) return "application/json";
            if (lower.endsWith(".webp")) return "image/webp";
            if (lower.endsWith(".png")) return "image/png";
            if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
            if (lower.endsWith(".svg")) return "image/svg+xml";
            if (lower.endsWith(".mp4")) return "video/mp4";
            if (lower.endsWith(".woff2")) return "font/woff2";
            return "application/octet-stream";
        }

        private boolean isTextMime(String mime) {
            return mime.startsWith("text/")
                    || "application/javascript".equals(mime)
                    || "application/json".equals(mime)
                    || "image/svg+xml".equals(mime);
        }
    }
}
