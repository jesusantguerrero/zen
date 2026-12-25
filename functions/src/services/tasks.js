const admin = require('firebase-admin');
const functions = require('firebase-functions');
const firestore = require('firebase-admin/firestore');

const { getTaskDuration } = require("../utils");
const { createRecurrenceForTask, createRemindersForTask } = require('../utils/tasks');

exports.setTaskReminder = async (change) => {
    if (change.after.isEqual(change.before)) return;
    await createRemindersForTask(change.before.data(), change.after.data(), change.after.id);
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

exports.calcTaskTime = async (change) => {
    try {
        const taskUid = change.after.data().task_uid;
        const tracksData = await firestore().collection('tracks')
        .where('task_uid', '==', taskUid)
        .where('uid', '!=', change.after.data().uid)
        .get()
        const tracks = [];

        tracksData.forEach(doc => {
            tracks.push({...doc.data(), uid: doc.id})
        })

        if (tracks.length) {
            const timeTracked = getTaskDuration(tracks, change.after.data().duration_ms || 0);

            firestore().collection('tasks').doc(taskUid).set({
                duration_ms: timeTracked
            }, { merge: true })
        }
    } catch (e) {
        console.log(e)
    }
}