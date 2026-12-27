/*
 * MójTrening — local workout reminders (no Firebase, no Google Play Services).
 */
package io.github.sellthenews.mojtrening;

import android.app.AlarmManager;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Calendar;

final class ReminderScheduler {
    static final String PREFS = "mojtrening_reminders";
    static final String KEY = "schedules";
    static final String CHANNEL_ID = "workout_reminders";
    static final String ACTION_FIRE = "io.github.sellthenews.mojtrening.REMINDER_FIRE";
    static final String EXTRA_PLAN_ID = "planId";
    static final String EXTRA_PLAN_NAME = "planName";
    static final String EXTRA_DAY = "day";
    static final String EXTRA_MODE = "mode";
    static final String EXTRA_INTERVAL = "interval";
    static final String EXTRA_TIME = "time";

    private ReminderScheduler() {}

    static void saveAndSchedule(Context context, String json) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        prefs.edit().putString(KEY, json == null ? "[]" : json).apply();
        rescheduleAll(context);
    }

    static void rescheduleAll(Context context) {
        cancelAllKnown(context);
        String json = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, "[]");
        JSONArray arr;
        try {
            arr = new JSONArray(json);
        } catch (Exception e) {
            return;
        }
        for (int i = 0; i < arr.length(); i++) {
            JSONObject plan = arr.optJSONObject(i);
            if (plan == null || !plan.optBoolean("reminder", false)) continue;
            String id = plan.optString("id", "");
            if (id.isEmpty()) continue;
            String name = plan.optString("name", "Trening");
            String mode = plan.optString("mode", "days");
            String time = plan.optString("time", "18:00");
            int interval = Math.max(1, Math.min(14, plan.optInt("interval", 2)));
            if ("interval".equals(mode)) {
                scheduleOne(context, id, name, -1, "interval", interval, time, nextInterval(time, interval, false));
            } else {
                JSONArray days = plan.optJSONArray("days");
                if (days == null) continue;
                for (int d = 0; d < days.length(); d++) {
                    int day = days.optInt(d, -1);
                    if (day < 0 || day > 6) continue;
                    scheduleOne(context, id, name, day, "days", interval, time, nextWeekday(day, time));
                }
            }
        }
    }

    static void scheduleNextAfterFire(Context context, Intent intent) {
        if (intent == null) return;
        String id = intent.getStringExtra(EXTRA_PLAN_ID);
        if (id == null || id.isEmpty()) return;
        String name = intent.getStringExtra(EXTRA_PLAN_NAME);
        String mode = intent.getStringExtra(EXTRA_MODE);
        String time = intent.getStringExtra(EXTRA_TIME);
        int day = intent.getIntExtra(EXTRA_DAY, -1);
        int interval = intent.getIntExtra(EXTRA_INTERVAL, 2);
        long when;
        if ("interval".equals(mode)) {
            when = nextInterval(time, interval, true);
        } else {
            when = nextWeekday(day, time);
            if (when <= System.currentTimeMillis() + 60_000L) {
                when += 7L * 24L * 60L * 60L * 1000L;
            }
        }
        scheduleOne(context, id, name == null ? "Trening" : name, day, mode == null ? "days" : mode, interval, time == null ? "18:00" : time, when);
    }

    private static void scheduleOne(Context context, String id, String name, int day, String mode, int interval, String time, long when) {
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        PendingIntent pi = pending(context, id, name, day, mode, interval, time, PendingIntent.FLAG_UPDATE_CURRENT);
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, when, pi);
            } else {
                am.set(AlarmManager.RTC_WAKEUP, when, pi);
            }
        } catch (Throwable ignored) {
        }
    }

    private static void cancelAllKnown(Context context) {
        String json = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, "[]");
        JSONArray arr;
        try {
            arr = new JSONArray(json);
        } catch (Exception e) {
            return;
        }
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        for (int i = 0; i < arr.length(); i++) {
            JSONObject plan = arr.optJSONObject(i);
            if (plan == null) continue;
            String id = plan.optString("id", "");
            String name = plan.optString("name", "Trening");
            String time = plan.optString("time", "18:00");
            int interval = plan.optInt("interval", 2);
            cancel(context, am, id, name, -1, "interval", interval, time);
            for (int day = 0; day <= 6; day++) {
                cancel(context, am, id, name, day, "days", interval, time);
            }
        }
    }

    private static void cancel(Context context, AlarmManager am, String id, String name, int day, String mode, int interval, String time) {
        PendingIntent pi = pending(context, id, name, day, mode, interval, time, PendingIntent.FLAG_NO_CREATE);
        if (pi != null) {
            am.cancel(pi);
            pi.cancel();
        }
    }

    private static PendingIntent pending(Context context, String id, String name, int day, String mode, int interval, String time, int flag) {
        Intent intent = new Intent(context, ReminderReceiver.class);
        intent.setAction(ACTION_FIRE);
        intent.setData(android.net.Uri.parse("mojtrening://reminder/" + id + "/" + mode + "/" + day));
        intent.putExtra(EXTRA_PLAN_ID, id);
        intent.putExtra(EXTRA_PLAN_NAME, name);
        intent.putExtra(EXTRA_DAY, day);
        intent.putExtra(EXTRA_MODE, mode);
        intent.putExtra(EXTRA_INTERVAL, interval);
        intent.putExtra(EXTRA_TIME, time);
        int flags = flag | PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getBroadcast(context, requestCode(id, mode, day), intent, flags);
    }

    private static int requestCode(String id, String mode, int day) {
        return (id + "|" + mode + "|" + day).hashCode();
    }

    static long nextWeekday(int jsDay, String time) {
        int[] hm = parseTime(time);
        Calendar now = Calendar.getInstance();
        Calendar cand = Calendar.getInstance();
        cand.set(Calendar.HOUR_OF_DAY, hm[0]);
        cand.set(Calendar.MINUTE, hm[1]);
        cand.set(Calendar.SECOND, 0);
        cand.set(Calendar.MILLISECOND, 0);
        int target = jsDayToCalendar(jsDay);
        int guard = 0;
        while ((cand.get(Calendar.DAY_OF_WEEK) != target || cand.getTimeInMillis() <= now.getTimeInMillis()) && guard < 8) {
            cand.add(Calendar.DAY_OF_YEAR, 1);
            guard++;
        }
        return cand.getTimeInMillis();
    }

    static long nextInterval(String time, int interval, boolean afterFire) {
        int[] hm = parseTime(time);
        Calendar cand = Calendar.getInstance();
        cand.set(Calendar.HOUR_OF_DAY, hm[0]);
        cand.set(Calendar.MINUTE, hm[1]);
        cand.set(Calendar.SECOND, 0);
        cand.set(Calendar.MILLISECOND, 0);
        if (afterFire || cand.getTimeInMillis() <= System.currentTimeMillis()) {
            cand.add(Calendar.DAY_OF_YEAR, Math.max(1, interval));
        }
        return cand.getTimeInMillis();
    }

    private static int jsDayToCalendar(int jsDay) {
        // JS: 0 Sunday .. 6 Saturday. Calendar: 1 Sunday .. 7 Saturday.
        return jsDay + 1;
    }

    private static int[] parseTime(String time) {
        int h = 18, m = 0;
        try {
            String[] p = String.valueOf(time).split(":");
            h = Integer.parseInt(p[0]);
            m = Integer.parseInt(p[1]);
        } catch (Exception ignored) {
        }
        if (h < 0 || h > 23) h = 18;
        if (m < 0 || m > 59) m = 0;
        return new int[]{h, m};
    }

    static void ensureChannel(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "Przypomnienia o treningu", NotificationManager.IMPORTANCE_HIGH);
        ch.setDescription("Lokalne przypomnienia o zaplanowanym treningu");
        ch.enableVibration(true);
        ch.setLockscreenVisibility(android.app.Notification.VISIBILITY_PUBLIC);
        nm.createNotificationChannel(ch);
    }
}
