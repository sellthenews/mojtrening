package io.github.sellthenews.mojtrening;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Build;

public class ReminderReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null) return;
        ReminderScheduler.ensureChannel(context);
        String name = intent.getStringExtra(ReminderScheduler.EXTRA_PLAN_NAME);
        if (name == null || name.isEmpty()) name = "Trening";
        Intent open = new Intent(context, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent content = PendingIntent.getActivity(
                context,
                0,
                open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
        Notification.Builder builder;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            builder = new Notification.Builder(context, ReminderScheduler.CHANNEL_ID);
        } else {
            builder = new Notification.Builder(context);
        }
        builder.setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle("Czas na trening")
                .setContentText(name)
                .setAutoCancel(true)
                .setContentIntent(content)
                .setDefaults(Notification.DEFAULT_ALL);
        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            int id = Math.abs((intent.getStringExtra(ReminderScheduler.EXTRA_PLAN_ID) + ":" + intent.getIntExtra(ReminderScheduler.EXTRA_DAY, 0)).hashCode());
            try {
                nm.notify(id, builder.build());
            } catch (Throwable ignored) {
            }
        }
        ReminderScheduler.scheduleNextAfterFire(context, intent);
    }
}
