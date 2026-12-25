const admin = require('firebase-admin');
const { RRule } = require("rrule");
const { differenceInCalendarDays } = require("date-fns");

const toMillis = (date) => (date && date.toMillis ? date.toMillis() : null);

// beforeData is undefined when the task is new, afterData when it was deleted.
exports.createRemindersForTask = async (beforeData, afterData, taskUid) => {
    try {
        const before = beforeData || {};
        const after = afterData || {};
        const dueTime = toMillis(after.due_date);
        // Timestamps are objects: comparing them with != is always true.
        if (toMillis(before.due_date) === dueTime
            && Boolean(before.done) === Boolean(after.done)
            && before.title === after.title) return;

        const reminders = admin.firestore().collection('reminders');
        const { docs } = await reminders
            .where("status", "==", "scheduled")
            .where('task_uid', '==', taskUid)
            .get()

        // A date already in the past would notify right away on every edit.
        const isPending = !after.done && dueTime !== null && dueTime > Date.now();
        const [current, ...extra] = docs;
        const stale = isPending ? extra : docs;
        await Promise.all(stale.map((snap) => snap.ref.delete()));
        if (!isPending) return;

        const reminder = {
            status: 'scheduled',
            due_time: after.due_date,
            user_uid: after.user_uid,
            task_uid: taskUid,
            worker: 'notify',
            options: {
                message: after.title || 'Task',
                user_uid: after.user_uid,
                task_uid: taskUid
            }
        };
        await (current ? current.ref.set(reminder) : reminders.add(reminder));
    } catch (e) {
        console.error(e)
    }
}

const buildRule = ({ frequency, interval, weekDays }, startDate) => new RRule({
    freq: RRule[frequency],
    dtstart: startDate,
    interval: Number(interval) || 1,
    byweekday: (weekDays || []).map((day) => RRule[day])
});

exports.createRecurrenceForTask = async(documentRef) => {
    const tasks = admin.firestore().collection('tasks');
    // In a transaction so two calls for the same task create one occurrence.
    await admin.firestore().runTransaction(async (transaction) => {
        const task = (await transaction.get(documentRef)).data();
        if (!task || !task.schedule || !task.schedule.frequency || !task.due_date) return;

        const rule = buildRule(task.schedule, task.due_date.toDate());
        if (!task.done) {
            transaction.update(documentRef, { string: rule.toString(), text: rule.toText() });
            return;
        }

        const existing = await transaction.get(tasks.where('parent', '==', documentRef.id).limit(1));
        const nextDueDate = rule.after(task.due_date.toDate());
        transaction.update(documentRef, { done: true, schedule: null });
        if (!existing.empty || !nextDueDate) return;

        const nextTask = { ...task };
        delete nextTask.uid;
        const nextRule = buildRule(task.schedule, nextDueDate);
        transaction.set(tasks.doc(), {
            ...nextTask,
            parent: documentRef.id,
            tracks: [],
            duration: 0,
            duration_ms: 0,
            done: false,
            commit_date: null,
            due_date: nextDueDate,
            last_commit: task.due_date,
            string: nextRule.toString(),
            text: nextRule.toText()
        });
    });
}

exports.filterOverdueTasks = (tasks, date) => {
    return tasks.filter((item) => {
        return item.due_date && item.due_date < date;
    })
}
const STALE_DAYS = 14;
exports.filterStaleTasks = (tasks, date ,days = STALE_DAYS) => {
    return tasks.filter((item) => {
        return differenceInCalendarDays(date, item.created_at.toDate()) > days;
    })
}

// // Firestore helper functions
exports.getUncommittedTasks = async (userUid) => {
    return admin.firestore().collection('tasks')
    .where("user_uid", "==", userUid)
    .where("done", "==", false)
    .orderBy("order")
    .get().then( snap => {
        const tasks = [];
        snap.forEach( item => {
            tasks.push({
                ...item.data(),
                uid: item.id
            })
        })

        return tasks;
    })
}

