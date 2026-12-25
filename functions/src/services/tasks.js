const admin = require('firebase-admin');
const functions = require('firebase-functions');

const { timeReducer, formatMillisToDuration } = require("../utils");
const { createRecurrenceForTask, createRemindersForTask } = require('../utils/tasks');

exports.setTaskReminder = async (change) => {
    if (change.after.isEqual(change.before)) return;
    await createRemindersForTask(change.before.data(), change.after.data(), change.after.id || change.before.id);
};

exports.setTaskRecurrence = async (data, context) => {
    if (!context.auth) {
        throw new functions.https.HttpsError('unauthenticated', 'Sign in required.');
    }
    if (!data || typeof data.uid !== 'string' || !data.uid || data.uid.includes('/')) {
        throw new functions.https.HttpsError('invalid-argument', 'uid is required.');
    }
    const taskRef = admin.firestore().collection('tasks').doc(data.uid)
    const snap = await taskRef.get();
    // Same error for missing and foreign tasks so ids can't be probed.
    if (!snap.exists || snap.data().user_uid !== context.auth.uid) {
        throw new functions.https.HttpsError('not-found', 'Task not found.');
    }
    return await createRecurrenceForTask(taskRef)
}

// Same fields the client writes: `duration_ms` is the label, `duration` the milliseconds.
const updateTaskTime = async (taskUid, userUid) => {
    const taskRef = admin.firestore().collection('tasks').doc(taskUid);
    const task = await taskRef.get();
    // task_uid is client data: it may point to a missing or foreign task.
    if (!task.exists || task.data().user_uid !== userUid) return;

    const tracks = await admin.firestore().collection('tracks')
        .where('task_uid', '==', taskUid)
        .where('user_uid', '==', userUid)
        .get();
    const duration = timeReducer(tracks.docs.map((doc) => doc.data()));
    await taskRef.update({ duration, duration_ms: formatMillisToDuration(duration) });
}

exports.calcTaskTime = async (change) => {
    try {
        const before = change.before.data();
        const after = change.after.data();
        if (before.task_uid === after.task_uid && before.duration_ms === after.duration_ms) return;

        const taskUids = new Set([before.task_uid, after.task_uid]
            .filter((uid) => typeof uid === 'string' && uid && !uid.includes('/')));
        for (const taskUid of taskUids) {
            await updateTaskTime(taskUid, after.user_uid);
        }
    } catch (e) {
        console.error(e)
    }
}
