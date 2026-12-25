'use strict';

const functions = require('firebase-functions');
const admin = require('firebase-admin');

const RECENT_LOGIN_SECONDS = 5 * 60;
const CHUNK_SIZE = 50;

// connections goes first: it holds third-party and API tokens.
const USER_OWNED_COLLECTIONS = [
    'connections', 'applications', 'tasks', 'tracks', 'standups', 'public_standups',
    'tags', 'contacts', 'notifications', 'reminders', 'tempo', 'settings', 'users',
];

const deleteOwnedDocs = async (db, collection, uid) => {
    const snap = await db.collection(collection).where('user_uid', '==', uid).get();
    for (let i = 0; i < snap.docs.length; i += CHUNK_SIZE) {
        // recursiveDelete also removes subcollections (tasks/{id}/history).
        await Promise.all(snap.docs.slice(i, i + CHUNK_SIZE).map((doc) => db.recursiveDelete(doc.ref)));
    }
};

// Each share is stored twice, once per side: remove the other side's copy too.
const deleteShares = async (db, uid) => {
    for (const [own, other] of [['shared', 'sharing'], ['sharing', 'shared']]) {
        const accounts = await db.collection(own).doc(uid).collection('accounts').get();
        await Promise.all(accounts.docs.map((doc) =>
            db.collection(other).doc(doc.id).collection('accounts').doc(uid).delete()));
        await db.recursiveDelete(db.collection(own).doc(uid));
    }
};

const deleteFiles = (uid) => admin.storage().bucket().deleteFiles({ prefix: `${uid}/` })
    .catch((err) => {
        if (err.code !== 404) throw err;
        functions.logger.warn('deleteAccount: storage bucket not found, no files deleted');
    });

/**
 * Callable: deletes the caller's data and then the account itself. The account
 * goes last so a failed run can be retried.
 */
exports.deleteAccount = functions.runWith({ timeoutSeconds: 300 }).https.onCall(async (_data, context) => {
    if (!context.auth) {
        throw new functions.https.HttpsError('unauthenticated', 'Sign in required.');
    }
    const uid = context.auth.uid;
    if (Date.now() / 1000 - context.auth.token.auth_time > RECENT_LOGIN_SECONDS) {
        throw new functions.https.HttpsError('failed-precondition', 'Recent login required.');
    }

    const db = admin.firestore();
    for (const collection of USER_OWNED_COLLECTIONS) {
        await deleteOwnedDocs(db, collection, uid);
    }
    await deleteShares(db, uid);
    await db.collection('rate_limits').doc(`share_${uid}`).delete();
    await deleteFiles(uid);
    await admin.auth().deleteUser(uid);
    return { deleted: true };
});
