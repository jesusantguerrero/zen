// Matrix sharing
const functions = require('firebase-functions');
const admin = require('firebase-admin');
const { default: Paypal } = require('../libraries/paypal/index');
const { getUserSettings } = require('../utils');

// Lazy — avoids crashing module load when functions.config().env.paypal
// isn't set (e.g. local dev without Firebase config, or environments where
// PayPal is disabled). Throw only when actually called.
let _paypal = null
const getPaypal = () => {
    if (_paypal) return _paypal
    const cfg = functions.config().env && functions.config().env.paypal
    if (!cfg) {
        throw new functions.https.HttpsError(
            'failed-precondition',
            'PayPal is not configured. Set functions.config().env.getPaypal().* to enable subscriptions.'
        )
    }
    _paypal = new Paypal({
        client_id: cfg.client_id,
        secret: cfg.secret,
        live: cfg.env == 'live' ? true : false,
    })
    return _paypal
}

exports.default = functions.https.onCall(async(data, context) => {
    if (!context.auth) {
        throw new functions.https.HttpsError('unauthenticated', 'Sign in required.');
    }
    const types = {
        transactions,
        cancel,
        suspend,
        resume,
        upgrade 
    }
    
    const type = data && data.type;
    if (typeof type !== 'string' || !Object.prototype.hasOwnProperty.call(types, type)) {
        throw new functions.https.HttpsError('invalid-argument', 'Unsupported operation.');
    }

    const user = await getUserSettings(context.auth.uid);
    const subscriptionID = user && user.subscription && user.subscription.subscriptionID;
    // The id goes into a PayPal URL path, so it must not carry `/`, `..` or `?`.
    if (typeof subscriptionID !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(subscriptionID)) {
        throw new functions.https.HttpsError('failed-precondition', 'No active subscription.');
    }

    return types[type](data, user, context);
})

async function cancel (_data, user, context)  {
    await getPaypal().cancel(user.subscription.subscriptionID).then(async () => {
        await admin.firestore().collection('settings').doc(context.auth.uid).set({
            subscription_canceled: admin.firestore.Timestamp.now(),
            subscription: {},
            selectedPrice: null
        }, { merge: true })
    }).catch(err => {
        console.log(err, "Error")
    })
    return "OK";
}

async function transactions (_data, user, _context)  {
    const data = await getPaypal().invoices(user.subscription.subscriptionID)
    .catch(err => {
        console.log(err, "Error")
    })
    return data;
}

async function resume (data, user, _context)  {
    getPaypal().reactivateSubscription(user.subscription.subscriptionID, data);
    return res.send('activated');
}

async function suspend (data, user, _context) {
    getPaypal().suspendSubscription(user.subscription.subscriptionID, data);
    return res.send('suspended')
}

async function upgrade (data, user, _context)  {
    getPaypal().upgradeSubscription(user.subscription.subscriptionID, data);
    res.send('upgraded')
}
