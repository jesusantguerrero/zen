const admin = require('firebase-admin');
const { notificationWorkers: workers } = require('./notificationWorkers');
const { getUncommittedTasks, filterOverdueTasks, filterStaleTasks } = require('./tasks');

// Reminders found later than this are closed without sending: nobody wants a
// burst of old notifications after an outage.
const MAX_DELAY_MS = 24 * 60 * 60 * 1000;
const BATCH_SIZE = 300;

// Claims the reminder first, so overlapping runs never send it twice.
const runReminder = async (ref) => {
    const reminder = await admin.firestore().runTransaction(async (transaction) => {
        const snap = await transaction.get(ref);
        if (!snap.exists || snap.data().status !== 'scheduled') return null;
        const isExpired = Date.now() - snap.data().due_time.toMillis() > MAX_DELAY_MS;
        transaction.update(ref, { status: isExpired ? 'expired' : 'processing' });
        return isExpired ? null : snap.data();
    });
    if (!reminder) return;

    try {
        const { worker, options, user_uid } = reminder;
        if (!Object.prototype.hasOwnProperty.call(workers, worker)) throw new Error(`Unknown worker: ${worker}`);
        await workers[worker]({ ...options, user_uid });
        await ref.update({ status: 'complete' });
    } catch (err) {
        await ref.update({ status: 'error', errorMessage: String(err) });
    }
}

exports.runReminders = async (refs) => {
    const results = await Promise.allSettled(refs.map(runReminder));
    results.filter(({ status }) => status === 'rejected')
        .forEach(({ reason }) => console.error('Reminder failed', reason));
}

exports.execReminders = async() => {
    const now = Date.now();
    const cutoff = admin.firestore.Timestamp.fromMillis(now - MAX_DELAY_MS);
    const scheduled = admin.firestore().collection('reminders').where("status", "==", "scheduled");
    // Separate queries so a backlog of old reminders never delays the current ones.
    const results = await Promise.all([
        scheduled.where("due_time", ">", cutoff).where("due_time", "<=", admin.firestore.Timestamp.fromMillis(now)).limit(BATCH_SIZE).get(),
        scheduled.where("due_time", "<=", cutoff).limit(BATCH_SIZE).get(),
    ]);

    await exports.runReminders(results.flatMap(({ docs }) => docs.map((snap) => snap.ref)));
}

exports.runDailyNotifications = async(authId) => {
    const now = admin.firestore.Timestamp.now()
    
    const undoneTasks = await getUncommittedTasks(authId);

    const overdue = filterOverdueTasks(undoneTasks, now.toDate())

    const stale = filterStaleTasks(undoneTasks, now.toDate());

    const staleNotification = {
        type: 'system',
        data: {
            title: "Stale tasks",
            message: `You have ${stale.length} task(s) in stale`,
            action: 'stale'
        },
        read_at: null,
        user_uid: authId,
        created_at: now
    }

    const overdueNotification = {
        type: 'system',
        data: {
            title: "Overdue tasks",
            message: `You have ${overdue.length} task(s) in overdue`,
            action: 'overdue'
        },
        user_uid: authId,
        read_at: null,
        created_at: now
    }

    if (stale.length) {
        admin.firestore().collection('notifications').add(staleNotification)
    }

    if (overdue.length) {
        admin.firestore().collection('notifications').add(overdueNotification)
    }
}
