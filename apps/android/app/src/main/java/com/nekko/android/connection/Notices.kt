package com.nekko.android.connection

import com.nekko.protocol.LiveLevel
import com.nekko.protocol.LiveChatState
import com.nekko.protocol.LiveCardState
import com.nekko.protocol.E2E
import com.nekko.protocol.RunnerAlert

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.nekko.android.MainActivity
import com.nekko.android.R
import com.nekko.android.chat.PhoneEvent
import com.nekko.android.data.PhonePrefs

/** The app's notification channels and the local notifications about computer chats. */
class Notices(private val context: Context) {
    private val manager = NotificationManagerCompat.from(context)

    /** The chats with a needs-you notification up, by their tag: what a relay `dismiss` can take down. */
    private val needsYou = java.util.concurrent.ConcurrentHashMap<String, String>()
    private val waitingNotices = HashMap<String, EventNotice>()
    private var attentionComputer: String? = null
    private val ended = EndedChats()

    /** Reconcile local notifications with actual waiting inputs, including resolutions missed offline. */
    @Synchronized fun syncAttention(computer: String?, waiting: List<EventNotice>, silent: Boolean, authoritative: Boolean = true, resolved: Set<String> = emptySet()) {
        val allowed = allowed()
        val wanted = if (allowed) waiting.associateBy { it.sessionId } else emptyMap()
        val switched = attentionComputer != null && computer != attentionComputer
        if (computer != attentionComputer) {
            waitingNotices.clear()
            needsYou.clear()
        }
        val activeAttention = manager.activeNotifications.filter { it.id == ID_EVENT && it.notification.channelId == CHANNEL_NEEDS_YOU && it.tag?.startsWith("chat:") == true }
        // Unknown after process restart/offline is not resolved. Keep OS notices until a snapshot or explicit resolution.
        activeAttention.filter { active ->
            val previousComputer = active.notification.extras.getString(EXTRA_COMPUTER)
            !allowed || switched || (previousComputer != null && previousComputer != computer) ||
                ((authoritative || resolved.any { EventNotice.tag(it) == active.tag }) && wanted.keys.none { EventNotice.tag(it) == active.tag })
        }.forEach { manager.cancel(it.tag, it.id) }
        attentionComputer = computer
        (waitingNotices.keys - wanted.keys).filter { authoritative || it in resolved || !allowed }.forEach { id ->
            waitingNotices.remove(id)
            needsYou.values.remove(id)
        }
        val active = manager.activeNotifications.filter { it.id == ID_EVENT }.map { it.tag }.toSet()
        wanted.forEach { (id, notice) ->
            if (waitingNotices[id] != notice || EventNotice.tag(id) !in active) {
                post(notice, silent = silent)
                waitingNotices[id] = notice
            }
        }
    }

    init {
        createChannels()
        migrateReplies()
    }

    /** Channel badge settings cannot be changed after creation. Move old replies without losing unread alerts. */
    private fun migrateReplies() {
        if (!allowed()) return
        manager.activeNotifications.filter { it.notification.channelId == LEGACY_CHANNEL_REPLIES }.forEach { active ->
            val notification = Notification.Builder.recoverBuilder(context, active.notification)
                .setChannelId(CHANNEL_REPLIES)
                .setNumber(0)
                .setBadgeIconType(Notification.BADGE_ICON_NONE)
                .setOnlyAlertOnce(true)
                // Platform equivalent of Compat.setSilent: silence group children, with no alerting summary.
                .setGroup("nekko-silent-migration")
                .setGroupSummary(false)
                .setGroupAlertBehavior(Notification.GROUP_ALERT_SUMMARY)
                .build()
            try {
                manager.notify(active.tag, ID_REPLY, notification)
                if (active.id != ID_REPLY) manager.cancel(active.tag, active.id)
            } catch (_: SecurityException) {
                // Permission changed while migrating; no new notification is delivered.
            }
        }
    }

    /** Notifications need POST_NOTIFICATIONS on Android 13+; the user can also turn them off. */
    fun allowed(): Boolean {
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) return false
        return manager.areNotificationsEnabled()
    }

    fun post(n: EventNotice, silent: Boolean = false) {
        if (!allowed()) return
        // One chat is named and opens; with more, the notification counts them and opens the list.
        val counts = if (n.needsYou) null else ended.add(n.sessionId, n.event).takeIf { it.all > 1 }
        val notification = NotificationCompat.Builder(context, if (n.needsYou) CHANNEL_NEEDS_YOU else CHANNEL_REPLIES)
            .setSmallIcon(R.drawable.ic_launcher_foreground)
            .setContentTitle(counts?.let(::endedTitle) ?: title(n))
            .setContentText(if (counts == null) text(n) else context.getString(R.string.chat_notice_open_to_see))
            .setCategory(if (n.needsYou) NotificationCompat.CATEGORY_REMINDER else NotificationCompat.CATEGORY_STATUS)
            .setPriority(if (n.needsYou) NotificationCompat.PRIORITY_HIGH else NotificationCompat.PRIORITY_DEFAULT)
            // Text is already free of content; PRIVATE still hides it on a secure lock screen.
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setAutoCancel(!n.needsYou)
            .setOngoing(n.needsYou)
            // A chat that ends while the notification is up only updates it: no second sound.
            .setOnlyAlertOnce(true)
            .setSilent(silent)
            // Android launchers may show this as a number or just a dot. One unit per chat.
            .setNumber(if (n.needsYou) 1 else 0)
            .setBadgeIconType(if (n.needsYou) NotificationCompat.BADGE_ICON_SMALL else NotificationCompat.BADGE_ICON_NONE)
            .setContentIntent(if (counts == null) openChat(n.sessionId) else openApp())
            .apply {
                if (n.needsYou) addExtras(android.os.Bundle().apply {
                    putString(EXTRA_COMPUTER, attentionComputer)
                })
                // Deny is safe to answer unseen (nothing runs), so it skips the app lock;
                // Allow needs the command in view, so it is only in the chat.
                // Always allow (MCP tools only) opens the chat on an unlocked phone: its card saves the
                // tool for the chat with a Change proof, then releases this call.
                if (n.canAlwaysAllow) addAction(
                    NotificationCompat.Action.Builder(0, context.getString(R.string.chat_always_allow_tool), alwaysAllow(n.sessionId, n.callId!!))
                        .setAuthenticationRequired(true)
                        .build(),
                )
                if (n.canDeny) addAction(0, context.getString(R.string.chat_notice_deny), deny(n.sessionId, n.callId!!))
            }
            .build()
        if (n.needsYou) needsYou[E2E.activityTag(n.sessionId)] = n.sessionId
        try {
            // A reply cannot replace a waiting notification, nor can a racing dismissal cancel the reply.
            if (n.needsYou) manager.notify(EventNotice.tag(n.sessionId), ID_EVENT, notification)
            else manager.notify(TAG_ENDED, ID_REPLY, notification)
        } catch (_: SecurityException) {
            // Permission revoked between the check and the post.
        }
    }

    /** "7 chats finished, 1 stopped with an error", for more than one chat. */
    private fun endedTitle(c: EndedChats.Counts): String = when {
        c.failed == 0 -> context.getString(R.string.chat_notice_ended_finished, c.finished)
        c.finished == 0 -> context.getString(R.string.chat_notice_ended_failed, c.failed)
        c.finished == 1 -> context.getString(R.string.chat_notice_ended_one_and_failed, c.failed)
        else -> context.getString(R.string.chat_notice_ended_both, c.finished, c.failed)
    }

    /** The app is open: its chat list says what finished, and the next count starts at one. */
    fun clearEnded() {
        ended.clear()
        manager.cancel(TAG_ENDED, ID_REPLY)
    }

    /**
     * A finished reply while the phone is on Android Auto (#2782): a conversation the car reads
     * aloud ([CarReply.spoken], at most about 200 characters), with **Reply** (dictated, read back
     * and confirmed by Android Auto) and **Mark as read**, the two actions Android Auto takes.
     * It replaces the chat's "Reply ready".
     */
    fun postCar(sessionId: String, chatTitle: String, computerId: String, reply: String) {
        if (!allowed()) return
        val chat = androidx.core.app.Person.Builder().setName(chatTitle.trim().ifEmpty { "Nekko" }).setKey("chat:$sessionId").build()
        val style = NotificationCompat.MessagingStyle(me())
            .setConversationTitle(chatTitle)
            .addMessage(reply, System.currentTimeMillis(), chat)
        carNotify(sessionId, computerId, style)
    }

    /** After Reply: the car shows it sent (or why not), so it stops waiting on the notification. */
    fun carReplied(sessionId: String, text: String, sent: Boolean) {
        val shown = manager.activeNotifications.firstOrNull { it.tag == EventNotice.tag(sessionId) && it.id == ID_REPLY } ?: return
        val style = NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(shown.notification) ?: return
        val computerId = shown.notification.extras.getString(EXTRA_CAR_COMPUTER) ?: return
        style.addMessage(if (sent) text else context.getString(R.string.car_not_sent), System.currentTimeMillis(), if (sent) null else androidx.core.app.Person.Builder().setName("Nekko").build())
        carNotify(sessionId, computerId, style, silent = true)
    }

    fun clearCar(sessionId: String) = manager.cancel(EventNotice.tag(sessionId), ID_REPLY)

    private fun me() = androidx.core.app.Person.Builder().setName(context.getString(R.string.car_you)).build()

    private fun carNotify(sessionId: String, computerId: String, style: NotificationCompat.MessagingStyle, silent: Boolean = false) {
        fun intent(action: String) = Intent(context, CarReplyReceiver::class.java).setAction(action)
            .putExtra(CarReplyReceiver.SESSION, sessionId).putExtra(CarReplyReceiver.COMPUTER, computerId)
        // Reply's PendingIntent must be mutable: the system adds the dictated words to it.
        val reply = PendingIntent.getBroadcast(context, "carReply:$sessionId".hashCode(), intent(CarReplyReceiver.ACTION_REPLY),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE)
        val read = PendingIntent.getBroadcast(context, "carRead:$sessionId".hashCode(), intent(CarReplyReceiver.ACTION_READ),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val notification = NotificationCompat.Builder(context, CHANNEL_REPLIES)
            .setSmallIcon(R.drawable.ic_launcher_foreground)
            .setStyle(style)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setSilent(silent)
            .setContentIntent(openChat(sessionId))
            .addExtras(android.os.Bundle().apply { putString(EXTRA_CAR_COMPUTER, computerId) })
            .addAction(
                NotificationCompat.Action.Builder(0, context.getString(R.string.car_reply), reply)
                    .addRemoteInput(androidx.core.app.RemoteInput.Builder(CarReplyReceiver.KEY).setLabel(context.getString(R.string.car_reply)).build())
                    .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_REPLY)
                    .setShowsUserInterface(false)
                    .build(),
            )
            .addInvisibleAction(
                NotificationCompat.Action.Builder(0, context.getString(R.string.car_mark_read), read)
                    .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_MARK_AS_READ)
                    .setShowsUserInterface(false)
                    .build(),
            )
            .build()
        try {
            manager.notify(EventNotice.tag(sessionId), ID_REPLY, notification)
        } catch (_: SecurityException) {
            // Permission revoked between the check and the post.
        }
    }

    /** Explicit resolution only. Opening a chat must not call this. */
    fun clear(sessionId: String) {
        needsYou.values.remove(sessionId)
        manager.cancel(EventNotice.tag(sessionId), ID_EVENT)
    }

    /**
     * An approval or a question was answered somewhere (the desktop, another
     * phone, this one) or its run ended: the relay's `dismiss` names the chat by
     * its tag, and its needs-you notification goes. A finished or failed one stays.
     */
    fun dismissNeedsYou(tag: String) {
        needsYou.remove(tag)?.let { manager.cancel(EventNotice.tag(it), ID_EVENT) }
        // Android may retain the notification after this process lost its in-memory tag index.
        manager.activeNotifications.filter { it.id == ID_EVENT && it.tag?.takeIf { it.startsWith("chat:") }?.removePrefix("chat:")?.let(E2E::activityTag) == tag }
            .forEach { manager.cancel(it.tag, it.id) }
    }

    /**
     * A fleet runner alert. Every Mac in the organization sends the same one, so the
     * alert's tag is the notification's and a second copy replaces the first. A tap
     * opens [computerId]'s page, where the CI runners are.
     */
    fun postRunner(computerId: String, alert: RunnerAlert, hideContent: Boolean) {
        if (!allowed()) return
        val title = alert.title.takeUnless { hideContent || it.isEmpty() } ?: context.getString(R.string.chat_notice_runner_title)
        val text = alert.body.takeUnless { hideContent || it.isEmpty() } ?: context.getString(R.string.chat_notice_runner_text)
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse("nekko-agent://computer/${Uri.encode(computerId)}"), context, MainActivity::class.java)
        val notification = NotificationCompat.Builder(context, CHANNEL_REPLIES)
            .setSmallIcon(R.drawable.ic_launcher_foreground)
            .setContentTitle(title)
            .setContentText(text)
            .setCategory(NotificationCompat.CATEGORY_STATUS)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setAutoCancel(true)
            .setContentIntent(PendingIntent.getActivity(context, "runner:$computerId".hashCode(), intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
            .build()
        try {
            manager.notify("runner:${alert.tag}", ID_REPLY, notification)
        } catch (_: SecurityException) {
            // Permission revoked between the check and the post.
        }
    }

    /**
     * An automation waits for the owner's yes (#5806). It names neither the automation nor what it asks, and
     * has no buttons: a yes is only given in the app, below the whole question, once the phone is unlocked.
     */
    fun postAutomation(computerId: String, run: com.nekko.protocol.WaitingAutomation, now: Long = System.currentTimeMillis()) {
        if (!allowed()) return
        val uri = Uri.parse("nekko-agent://automation/${Uri.encode(computerId)}/${Uri.encode(run.runId)}")
        val intent = Intent(Intent.ACTION_VIEW, uri, context, MainActivity::class.java)
        val notification = NotificationCompat.Builder(context, CHANNEL_NEEDS_YOU)
            .setSmallIcon(R.drawable.ic_launcher_foreground)
            .setContentTitle(context.getString(R.string.automation_notice_title))
            .setContentText(context.getString(R.string.automation_notice_text))
            .setCategory(NotificationCompat.CATEGORY_STATUS)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setAutoCancel(true)
            .setContentIntent(PendingIntent.getActivity(context, uri.hashCode(), intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
            .apply { run.expiresAt?.let { it - now }?.takeIf { it > 0 }?.let(::setTimeoutAfter) }
            .build()
        try {
            manager.notify(automationTag(run.runId), ID_EVENT, notification)
        } catch (_: SecurityException) {
            // Permission revoked between the check and the post.
        }
    }

    fun clearAutomation(runId: String) = manager.cancel(automationTag(runId), ID_EVENT)

    private fun automationTag(runId: String) = "automation:$runId"

    /**
     * *Send a test notification*: one shown by the app now, on the non-badging replies
     * channel (a test is not an awaiting chat). Android has no push from the relay yet (AN-6), so this is what
     * a notification from a chat looks like while the app runs in the background.
     */
    fun postTest(computer: String): Boolean {
        if (!allowed()) return false
        val notification = NotificationCompat.Builder(context, CHANNEL_REPLIES)
            .setSmallIcon(R.drawable.ic_launcher_foreground)
            .setContentTitle(context.getString(R.string.chat_notice_test_title))
            .setContentText(context.getString(R.string.chat_notice_test_text, computer))
            .setCategory(NotificationCompat.CATEGORY_STATUS)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setAutoCancel(true)
            .setContentIntent(openApp())
            .build()
        return try {
            manager.notify(TAG_TEST, ID_EVENT, notification)
            true
        } catch (_: SecurityException) {
            false
        }
    }

    /**
     * The ongoing notification of [KeepAliveService]. On Android 16+ it asks to
     * be a Live Update: a chip in the status bar and a place at the top of the
     * lock screen, like the iPhone's Live Activity. The user can turn that off
     * per app; it then stays an ordinary ongoing notification.
     *
     * With a [card], all enabled privacy levels show content-free scoped totals.
     * Voice leads the action row and opens a foreground sheet behind the app lock;
     * Android, not this app, chooses notification action styling. No background mic.
     */
    fun keepAlive(status: KeepAlive.Status, card: LiveCardState? = null, level: LiveLevel = LiveLevel.NONE): Notification {
        if (card == null || level == LiveLevel.NONE) {
            return base(chip(status))
                .setContentTitle(context.getString(R.string.chat_notice_staying_connected))
                .setContentText(line(status))
                .setContentIntent(openDashboard())
                .build()
        }
        // Never include chat text, transcripts or focused-chat controls on the resting card.
        val freshness = if (status.fresh) "" else "Offline or stale. Last known: "
        return base(if (status.fresh) chip(status) else "Stale")
            .setContentTitle(context.getString(R.string.app_name))
            .setSubText(status.line)
            .setContentText(freshness + StatusDashboard.summary(card))
            .setStyle(NotificationCompat.BigTextStyle().bigText(
                StatusDashboard.lines(card, context.getString(R.string.dashboard_voice_fallback), freshness).joinToString("\n")))
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setContentIntent(openDashboard())
            .addAction(NotificationCompat.Action.Builder(R.drawable.ic_launcher_foreground,
                context.getString(R.string.dashboard_talk), openVoice()).setAuthenticationRequired(true).build())
            .addAction(0, context.getString(R.string.dashboard_open), openDashboard())
            .build()
    }

    private fun openVoice(): PendingIntent = PendingIntent.getActivity(
        context, 901, Intent(context, MainActivity::class.java).setAction(MainActivity.TALK_TO_NEKKO)
            .setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)

    private fun openDashboard(): PendingIntent = PendingIntent.getActivity(
        context, 902, Intent(context, MainActivity::class.java).setAction(MainActivity.OPEN_DASHBOARD)
            .setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)

    private fun base(chip: String) = NotificationCompat.Builder(context, CHANNEL_CONNECTION)
        .setSmallIcon(R.drawable.ic_launcher_foreground)
        .setRequestPromotedOngoing(true)
        .setShortCriticalText(chip)
        .setOngoing(true)
        .setSilent(true)
        .setOnlyAlertOnce(true)
        .setCategory(NotificationCompat.CATEGORY_SERVICE)
        .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)

    /** [LiveCards.generic] in the phone's language. */
    private fun generic(state: LiveChatState): String = context.getString(
        when (state) {
            LiveChatState.NEEDS_YOU -> R.string.chat_card_needs_you
            LiveChatState.WORKING -> R.string.chat_card_working
            LiveChatState.WATCHING -> R.string.chat_card_watching
            LiveChatState.DONE -> R.string.chat_card_done
            LiveChatState.FAILED -> R.string.chat_card_failed
        },
    )

    /** A card step in the phone's language when it is one of [LiveCards]' own words; a tool label or question stays as it is. */
    private fun step(step: String): String = when (step) {
        "Writing…" -> context.getString(R.string.chat_card_writing)
        "Thinking…" -> context.getString(R.string.chat_card_thinking)
        "Compacting context" -> context.getString(R.string.chat_compacting)
        else -> LiveChatState.entries.firstOrNull { LiveCards.generic(it) == step }?.let(::generic) ?: step
    }

    /** [EventNotice]'s title in the phone's language: it is English, by the event's kind. */
    private fun title(n: EventNotice): String = context.getString(
        when (n.event) {
            PhoneEvent.FINISHED -> R.string.chat_notice_reply_ready
            PhoneEvent.FAILED -> R.string.chat_notice_reply_failed
            PhoneEvent.NEEDS_INPUT -> R.string.chat_notice_question_waiting
            PhoneEvent.APPROVAL -> R.string.chat_notice_approval_needed
        },
    )

    /**
     * [EventNotice]'s line in the phone's language. Its two fixed forms are
     * recognised by building them again; "chat · computer" has no words of its own.
     */
    private fun text(n: EventNotice): String {
        val hidden = EventNotice.of(n.sessionId, n.event, null, "", hideContent = true).text
        if (n.text == hidden) return context.getString(R.string.chat_notice_open_to_see)
        val computer = n.text.removePrefix(A_CHAT_ON)
        if (computer != n.text && EventNotice.of(n.sessionId, n.event, null, computer, hideContent = false).text == n.text) {
            return context.getString(R.string.chat_notice_a_chat_on, computer)
        }
        return n.text
    }

    /** The keep-alive line in the phone's language, from the count and computer [KeepAlive.line] put in it. */
    private fun line(status: KeepAlive.Status): String {
        if (status == KeepAlive.FINISHING) return context.getString(R.string.chat_notice_finishing_up)
        val m = KEEP_ALIVE_LINE.matchEntire(status.line) ?: return status.line
        val busy = m.groupValues[1].toIntOrNull() ?: return status.line
        val computer = m.groupValues[2]
        if (KeepAlive.line(busy, computer) != status.line) return status.line
        return if (busy == 1) context.getString(R.string.chat_notice_running_one, computer) else context.getString(R.string.chat_notice_running_other, busy, computer)
    }

    /** The Live Update's chip in the phone's language: "Running" or "N running". */
    private fun chip(status: KeepAlive.Status): String {
        if (status.chip == KeepAlive.chip(1)) return context.getString(R.string.chat_notice_chip_running)
        val busy = status.chip.substringBefore(' ').toIntOrNull() ?: return status.chip
        return if (KeepAlive.chip(busy) == status.chip) context.getString(R.string.chat_notice_chip_n_running, busy) else status.chip
    }

    private fun openChat(sessionId: String): PendingIntent {
        // The same deep link as nekko-agent://chat/<id>; it goes through the app lock like any other.
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse("nekko-agent://chat/${Uri.encode(sessionId)}"), context, MainActivity::class.java)
        return PendingIntent.getActivity(context, sessionId.hashCode(), intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    private fun alwaysAllow(sessionId: String, callId: String): PendingIntent {
        val intent = Intent(Intent.ACTION_VIEW, alwaysAllowUri(sessionId, callId), context, MainActivity::class.java)
        // Its own request code, so it never replaces the notification's tap (openChat) or Deny.
        return PendingIntent.getActivity(context, "alwaysAllow:$sessionId".hashCode(), intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    private fun deny(sessionId: String, callId: String): PendingIntent {
        val intent = Intent(context, DenyReceiver::class.java)
            .setAction(DenyReceiver.ACTION)
            .putExtra(DenyReceiver.SESSION, sessionId)
            .putExtra(DenyReceiver.CALL, callId)
        return PendingIntent.getBroadcast(context, sessionId.hashCode(), intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    private fun openApp(): PendingIntent {
        val intent = Intent(context, MainActivity::class.java).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
        return PendingIntent.getActivity(context, 0, intent, PendingIntent.FLAG_IMMUTABLE)
    }

    private fun createChannels() {
        if (Build.VERSION.SDK_INT < 26) return
        val nm = context.getSystemService(NotificationManager::class.java) ?: return
        // Copy legacy reply controls once; badge eligibility itself is immutable after channel creation.
        val previous = if (nm.getNotificationChannel(CHANNEL_REPLIES) == null) nm.getNotificationChannel(LEGACY_CHANNEL_REPLIES) else null
        nm.createNotificationChannels(
            listOf(
                NotificationChannel(CHANNEL_NEEDS_YOU, context.getString(R.string.chat_channel_needs_you), NotificationManager.IMPORTANCE_HIGH).apply {
                    description = context.getString(R.string.chat_channel_needs_you_description)
                    setShowBadge(true)
                },
                NotificationChannel(CHANNEL_REPLIES, context.getString(R.string.chat_channel_replies), previous?.importance ?: NotificationManager.IMPORTANCE_DEFAULT).apply {
                    description = context.getString(R.string.chat_channel_replies_description)
                    setShowBadge(false)
                    previous?.let { old ->
                        setSound(old.sound, old.audioAttributes)
                        vibrationPattern = old.vibrationPattern
                        enableVibration(old.shouldVibrate())
                        enableLights(old.shouldShowLights())
                        lightColor = old.lightColor
                        lockscreenVisibility = old.lockscreenVisibility
                        group = old.group
                        if (nm.isNotificationPolicyAccessGranted) setBypassDnd(old.canBypassDnd())
                    }
                },
                NotificationChannel(CHANNEL_CONNECTION, context.getString(R.string.chat_channel_connection), NotificationManager.IMPORTANCE_LOW).apply {
                    description = context.getString(R.string.chat_channel_connection_description)
                    setShowBadge(false)
                },
            ),
        )
    }

    companion object {
        /**
         * The single *Notify me* switch from before the per-kind ones: read once
         * to start them as it was ([migrate]), and kept in step for older code paths.
         */
        val ENABLED = PhonePrefs.boolean("notify_events", default = true)

        /** *Notify me about* (the iPhone's IO-30): one switch per kind, only while the app is out of sight. */
        val NEEDS_YOU = PhonePrefs.boolean("notify.needs_you", default = true)
        val FINISHED = PhonePrefs.boolean("notify.finished", default = true)
        val FAILED = PhonePrefs.boolean("notify.failed", default = true)
        /** A Mac in the organization went offline mid-job or a CI runner went into Error (decision 0064). */
        val RUNNERS = PhonePrefs.boolean("notify.runners", default = true)
        private val MIGRATED = PhonePrefs.boolean("notify.kinds_migrated", default = false)

        /** Each kind starts as the old single switch was, once. */
        fun migrate(prefs: PhonePrefs) {
            if (prefs.get(MIGRATED)) return
            val was = prefs.get(ENABLED)
            listOf(NEEDS_YOU, FINISHED, FAILED, RUNNERS).forEach { prefs.set(it, was) }
            prefs.set(MIGRATED, true)
        }

        /** The switch for [e]'s kind. */
        fun keyOf(e: PhoneEvent) = when (e) {
            PhoneEvent.APPROVAL, PhoneEvent.NEEDS_INPUT -> NEEDS_YOU
            PhoneEvent.FINISHED -> FINISHED
            PhoneEvent.FAILED -> FAILED
        }

        /** Whether the user wants a notification for [e]. */
        fun wants(prefs: PhonePrefs, e: PhoneEvent): Boolean {
            migrate(prefs)
            return prefs.get(keyOf(e))
        }

        /** All kinds on or off at once (the first run's answer). */
        fun setAll(prefs: PhonePrefs, on: Boolean) {
            migrate(prefs)
            listOf(NEEDS_YOU, FINISHED, FAILED, RUNNERS).forEach { prefs.set(it, on) }
            prefs.set(ENABLED, on)
        }

        /** `nekko-agent://chat/<id>?alwaysAllow=<call id>`, the link `DeepLink.Chat` reads. */
        fun alwaysAllowUri(sessionId: String, callId: String): Uri =
            Uri.parse("nekko-agent://chat/${Uri.encode(sessionId)}?alwaysAllow=${Uri.encode(callId)}")

        private const val EXTRA_COMPUTER = "attention.computer"
        const val TAG_TEST = "test"
        /** The one notification about finished and failed chats. */
        const val TAG_ENDED = "ended"

        /** The start of [EventNotice]'s line for a chat without a title. */
        private const val A_CHAT_ON = "A chat on "

        /** [KeepAlive.line]: "1 chat running on Mac", "3 chats running on Mac". */
        private val KEEP_ALIVE_LINE = Regex("""(\d+) chats? running on (.+)""", RegexOption.DOT_MATCHES_ALL)

        const val CHANNEL_NEEDS_YOU = "needs_you"
        private const val LEGACY_CHANNEL_REPLIES = "replies"
        const val CHANNEL_REPLIES = "replies_no_badge"
        const val CHANNEL_CONNECTION = "connection"
        const val ID_EVENT = 1
        const val ID_KEEP_ALIVE = 2
        const val ID_REPLY = 3
        private const val EXTRA_CAR_COMPUTER = "nekko.carComputer"

        /** Which channel a [PhoneEvent] goes to. */
        fun channelOf(e: PhoneEvent) = if (e == PhoneEvent.APPROVAL || e == PhoneEvent.NEEDS_INPUT) CHANNEL_NEEDS_YOU else CHANNEL_REPLIES
    }
}
