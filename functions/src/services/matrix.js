// Matrix sharing
const functions = require('firebase-functions');
const admin = require('firebase-admin');
const { Notification }  = require('../services/notifications/Notification')
const { SharedNotification } = require('../services/notifications/sharedNotification')
const { consumeRateLimit } = require('../utils/rateLimit')

const MATRIX_VALUES = ['todo', 'schedule', 'delegate', 'delete', 'backlog'];
// Sharing tells whether an email has an account and notifies its owner.
const MAX_SHARES_PER_DAY = 20;
const DAY_MS = 24 * 60 * 60 * 1000;

exports.shareMatrix = functions.https.onCall(async (data, context) => {
    const user = context.auth;
    const methods = {
        post: createShare,
        delete: removeShare,
    }
    if (user) {
        const method = data && data.method;
        if (typeof method !== 'string' || !Object.prototype.hasOwnProperty.call(methods, method)) {
            throw new functions.https.HttpsError('invalid-argument', 'Unsupported operation.');
        }
        const { data: responseData, error } = await methods[method](data, user);
        if (error) {
            throw new functions.https.HttpsError('not-found', error.message);
        }

        return responseData;
    }

    throw new functions.https.HttpsError('not-found', "User not found");
})

async function createShare (data, user) {
    if (typeof data.email !== 'string' || !data.email || !Array.isArray(data.matrixes)) {
        throw new functions.https.HttpsError('invalid-argument', 'email and matrixes are required.');
    }
    const matrixes = data.matrixes.filter((matrix) => MATRIX_VALUES.includes(matrix));
    if (!await consumeRateLimit(`share_${user.uid}`, MAX_SHARES_PER_DAY, DAY_MS)) {
        throw new functions.https.HttpsError('resource-exhausted', 'Daily sharing limit reached. Try again tomorrow.');
    }
    const shareReceiver = await admin.auth().getUserByEmail(data.email).then(record => record).catch(() => null);
    const userData = await admin.auth().getUser(user.uid).then(record => record).catch(() => null);
    let responseData = ""
    let error = null;
    if (shareReceiver) {
        // Email/password accounts have no name or photo, and Firestore rejects undefined.
        const ownerName = userData.displayName || userData.email;
        const ownerPhoto = userData.photoURL || null;
        const receiverName = shareReceiver.displayName || shareReceiver.email;
        const receiverPhoto = shareReceiver.photoURL || null;

        await admin.firestore().collection('shared').doc(shareReceiver.uid).collection('accounts').doc(user.uid).set({
            matrix: matrixes,
            name: ownerName,
            photoUrl: ownerPhoto,
            email: userData.email
        }, { merge: true})
        .catch((error) => {
            functions.logger.error(error)
        });;

        await admin.firestore().collection('sharing').doc(user.uid).collection('accounts').doc(shareReceiver.uid).set({
            matrix: matrixes,
            photoUrl: receiverPhoto,
            receiver_name: receiverName,
            receiver_email: data.email
        }, { merge: true})
        .catch((error) => {
            functions.logger.error(error)
        });
        
        await admin.firestore().collection('contacts').doc(`${userData.email}${shareReceiver.email}`).set({
            photoUrl: receiverPhoto,
            name: receiverName,
            email: data.email,
            receiver_uid: shareReceiver.uid,
            user_uid: userData.uid
        }, {merge: true })
        .catch((error) => {
            functions.logger.error(error)
        });

        await Notification.send(shareReceiver, new SharedNotification({
            receiver: receiverName,
            owner: ownerName,
            photoURL: ownerPhoto,
            ownerEmail: userData.email,
            boardLink: userData.uid,
        })).catch((error) => {
            // The share is already saved: a failed notice must not report it as failed.
            functions.logger.error(error)
        });

        responseData = "completed";
    } else {
       error = Error("This user doent have a Zen account'"); 
    }
    return { data: responseData, error };
}

async function removeShare (data, user) {
    let responseData = ""
    let error = null;
    
    if (typeof data.receiverUid === 'string' && data.receiverUid && !data.receiverUid.includes('/')) {
        await admin.firestore().collection('shared').doc(data.receiverUid).collection('accounts').doc(user.uid).delete()
        .catch((error) => {
            functions.logger.error(error)
        });

        await admin.firestore().collection('sharing').doc(user.uid).collection('accounts').doc(data.receiverUid).delete( {
            exists: true
        })
        .catch((error) => {
            functions.logger.error(error)
        });
        responseData = "completed";
    } else {
        error = Error("This user doent have a Zen account'");
    }

    return { data: responseData, error };
}