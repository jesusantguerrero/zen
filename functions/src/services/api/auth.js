
 'use strict';
 const admin = require('firebase-admin');
const { hashToken } = require('../apiTokens');

// Only self-service API tokens authenticate the API. Legacy OAuth connections
// stored Firebase custom tokens in the `refreshToken` field.
const API_SERVICES = ['mcp', 'api'];

const findConnection = async (token) => {
  const connections = admin.firestore().collection('connections');
  const hashed = await connections.where('token_hash', '==', hashToken(token)).limit(1).get();
  if (!hashed.empty) return hashed.docs[0];
  // Tokens created before hashing are stored in plain text until their next use.
  const legacy = await connections.where('refreshToken', '==', token).limit(1).get();
  return legacy.empty ? null : legacy.docs[0];
}

const exchangeToken = async (token) => {
  const snap = await findConnection(token);
  if (!snap) return null;

  const connection = snap.data();
  if (!API_SERVICES.includes(connection.service)) return null;
  if (connection.expires_at && connection.expires_at.toMillis() <= Date.now()) return null;

  const user = await admin.auth().getUser(connection.user_uid).catch(() => null);
  if (!user || user.disabled) return null;

  // Best-effort: token telemetry, and hashing of legacy tokens.
  await snap.ref.update({
    last_used_at: admin.firestore.FieldValue.serverTimestamp(),
    ...(connection.refreshToken ? {
      token_hash: hashToken(token),
      refreshToken: admin.firestore.FieldValue.delete(),
    } : {}),
  }).catch(() => null);
  return user;
}

const authenticate = async (req, res, next) => {  
   try {
    if (!req.headers.authorization || !req.headers.authorization.startsWith('Bearer ')) {
      res.status(403).send('Unauthorized');
      return;
    }
    const idToken = req.headers.authorization.split('Bearer ')[1];
    const decodedIdToken = await exchangeToken(idToken).catch(() => null);
    if (!decodedIdToken) {
      res.status(403).send('Unauthorized');
      return;
    }
    req.user = decodedIdToken;
    next();
    return;
  } catch(e) {
    res.status(403).send('Unauthorized');
    return;
  }
};
 
exports.default = authenticate;