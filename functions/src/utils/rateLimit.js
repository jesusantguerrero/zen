const admin = require('firebase-admin');

/**
 * Counts one use of `key` and returns false once `max` is reached in the window.
 */
exports.consumeRateLimit = (key, max, windowMs) => {
    const db = admin.firestore();
    const ref = db.collection('rate_limits').doc(key);
    return db.runTransaction(async (tx) => {
        const data = (await tx.get(ref)).data();
        const now = Date.now();
        const isActive = data && now - data.window_start < windowMs;
        if (isActive && data.count >= max) return false;
        tx.set(ref, isActive
            ? { window_start: data.window_start, count: data.count + 1 }
            : { window_start: now, count: 1 });
        return true;
    });
};
