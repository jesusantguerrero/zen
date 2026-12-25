const admin = require('firebase-admin');
const functions = require('firebase-functions');
const axios = require('axios');
const crypto = require('crypto');
const jira = require('./jira');

const services = {
    jira: {
        list: jira.getList,
        projects: jira.getProjects,
        issues: jira.getIssues,
    }
}

const getServiceAccess = async (url, formData) => {
    let data = null;
    let error = false;
    await axios({
        method: 'post',
        url: url,
        headers: {
            'Content-Type': 'application/json'
        },
        data: formData
    })
    .then(({ data: responseData }) => {
        data = typeof responseData == 'string' ? JSON.parse(responseData) : responseData;
        return data;
    })
    .catch((err) => {
        error = err;
        return null
    })
    return { data, error };
}

const saveConnection = (userUid, serviceName, data) => {
    return admin.firestore().collection('connections').add({
        user_uid: userUid,
        service: serviceName,
        code: false,
        accessToken: data,
        created_at: admin.firestore.Timestamp.now(),
        updated_at: admin.firestore.Timestamp.now()
    }, { merge: true });
}

const updateConnection = (connectionUid, data) => {
    return admin.firestore().collection('connections').doc(connectionUid).update({
        ...data,
        updated_at: admin.firestore.Timestamp.now()
    }, { merge: true });
}

const SUPPORTED_SERVICES = Object.keys(services);

const requireAuth = (context) => {
    if (!context.auth) {
        throw new functions.https.HttpsError('unauthenticated', 'Sign in required.');
    }
    return context.auth.uid;
}

const requireService = (name) => {
    if (typeof name !== 'string' || !SUPPORTED_SERVICES.includes(name)) {
        throw new functions.https.HttpsError('invalid-argument', 'Unsupported service.');
    }
    return name;
}

const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

/**
 * Callable: single-use `state` for the provider's consent page. It lives on the
 * server because the flow can return to a different origin than it started from.
 */
exports.createOauthState = functions.https.onCall(async (data, context) => {
    const uid = requireAuth(context);
    const service = requireService(data && data.service);
    const state = crypto.randomBytes(32).toString('hex');
    await admin.firestore().collection('oauth_states').doc(state).set({
        user_uid: uid,
        service,
        expires_at: admin.firestore.Timestamp.fromMillis(Date.now() + OAUTH_STATE_TTL_MS),
    });
    return { state };
})

// Without this, a link carrying somebody else's `code` would connect their
// account to the user who opens it.
const consumeOauthState = async (state, uid, service) => {
    const isWellFormed = typeof state === 'string' && /^[a-f0-9]{64}$/.test(state);
    const isValid = isWellFormed && await admin.firestore().runTransaction(async (tx) => {
        const ref = admin.firestore().collection('oauth_states').doc(state);
        const saved = (await tx.get(ref)).data();
        if (!saved || saved.user_uid !== uid || saved.service !== service) return false;
        tx.delete(ref);
        return saved.expires_at.toMillis() > Date.now();
    });
    if (!isValid) {
        throw new functions.https.HttpsError('permission-denied', 'Invalid or expired connection request.');
    }
}

exports.requestAccess =  functions.https.onCall(async (data, context) => {
    const uid = requireAuth(context);
    requireService(data && data.service);
    await consumeOauthState(data.state, uid, data.service);
    const service =  await admin.firestore().collection('services').doc(data.service).get()
    .then(snap => snap.data());
    if (!service || !service.token_url) {
        throw new functions.https.HttpsError('failed-precondition', 'Service is not configured.');
    }
    const formData = jira.parseRequestData(data);
    const {data: accessData, error } = await getServiceAccess(service.token_url, formData);
    if (error) {
        functions.logger.error('requestAccess failed', { service: data.service, status: error.response && error.response.status });
        throw new functions.https.HttpsError('unavailable', 'Could not connect to the service.');
    }

    const connection = await saveConnection(context.auth.uid, data.service, accessData);

    return {
        connectionId: connection.id,
        service: data.service,
    };
})

// Disabled 2026-10: the client_secret was only checked for presence, so any
// valid `code` could be exchanged for a Firebase custom token (account takeover).
// The OAuth provider flow is not used by the app (Settings > Oauth is inactive).
// Re-enable only with a real client registry + secret comparison + code expiry.
exports.oauthAccess =  functions.https.onRequest(async (_request, response) => {
    return response.status(410).json({ error: 'gone' });
})

exports.integrations = functions.https.onCall(async (data, context) => {
    const uid = requireAuth(context);
    const serviceName = requireService(data && data.service);
    const handlers = services[serviceName];
    const type = data.type;
    if (typeof type !== 'string' || !Object.prototype.hasOwnProperty.call(handlers, type)) {
        throw new functions.https.HttpsError('invalid-argument', 'Unsupported operation.');
    }
    if (typeof data.connectionUid !== 'string' || !data.connectionUid) {
        throw new functions.https.HttpsError('invalid-argument', 'connectionUid is required.');
    }

    const snap = await admin.firestore().collection('connections').doc(data.connectionUid).get();
    // Same error for missing and foreign connections so ids can't be probed.
    if (!snap.exists || snap.data().user_uid !== uid || snap.data().service !== serviceName) {
        throw new functions.https.HttpsError('not-found', 'Connection not found.');
    }
    const serviceConnection = { uid: snap.id, ...snap.data() };

    const service =  await admin.firestore().collection('services').doc(serviceName).get()
    .then(snap => snap.data());

    const response = await handlers[type](data, serviceConnection, service).catch((err) => {
        functions.logger.error('integration call failed', { service: serviceName, type, status: err.response && err.response.status });
        return null;
    });
    if (!response) {
        throw new functions.https.HttpsError('unavailable', 'The service did not respond.');
    }
    return response.data;
})

