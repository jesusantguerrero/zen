// Runs the real Cloud Functions code against the Firestore/Auth emulators.
//   cd tests/functions && npm test   (needs Java and `npm ci` in functions/)
if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_AUTH_EMULATOR_HOST) {
    console.error('Refusing to run outside the emulators.');
    process.exit(1);
}
const path = require('path');
const root = path.resolve(__dirname, '../../functions');
const admin = require(path.join(root, 'node_modules/firebase-admin'));
const F = require(path.join(root, 'index.js'));
const taskService = require(path.join(root, 'src/services/tasks'));
const { execReminders } = require(path.join(root, 'src/utils/notifications'));

const db = admin.firestore();
const { Timestamp } = admin.firestore;
const HOUR = 3600 * 1000;
const at = (offset) => Timestamp.fromMillis(Date.now() + offset);
const as = (uid) => ({ auth: { uid, token: {} } });
let failed = 0;
const check = (name, ok, extra = '') => {
    if (!ok) failed++;
    console.log(ok ? 'PASS' : 'FAIL', name, ok ? '' : extra);
};
const run = async (fn) => { try { await fn(); return 'ok'; } catch (e) { return e.code || e.message; } };
const list = async (query) => (await query.get()).docs.map((d) => ({ id: d.id, ...d.data() }));
const get = async (ref) => (await db.doc(ref).get()).data();

// Applies a write and hands the real before/after snapshots to the trigger.
const trigger = async (handler, ref, write) => {
    const before = await db.doc(ref).get();
    await write(db.doc(ref));
    await handler({ before, after: await db.doc(ref).get() });
};

const sharing = async () => {
    await admin.auth().createUser({ uid: 'plain1', email: 'plain1@example.com' });
    await admin.auth().createUser({ uid: 'plain2', email: 'plain2@example.com' });
    // Someone else's pending reminder must not be processed by a share.
    const result = await run(() => F.shareMatrix.run({ method: 'post', email: 'plain2@example.com', matrixes: ['todo'] }, as('plain1')));
    check('share: users without name or photo', result === 'ok', result);
    check('share: receiver gets access', !!(await get('shared/plain2/accounts/plain1')));
    check('share: owner sees the share', !!(await get('sharing/plain1/accounts/plain2')));
    const notes = await list(db.collection('notifications').where('user_uid', '==', 'plain2'));
    check('share: receiver is notified once', notes.length === 1, JSON.stringify(notes));
    check('share: message has no "undefined"', notes.length > 0 && !/undefined|null/.test(notes[0].data.message), JSON.stringify(notes));
};

const reminders = async () => {
    const add = (id, due, extra = {}) => db.doc(`reminders/${id}`).set({
        status: 'scheduled', worker: 'notify', user_uid: 'rem', due_time: at(due), options: { message: id }, ...extra,
    });
    await add('due', -HOUR);
    await add('old', -48 * HOUR);
    await add('future', HOUR);
    await add('unknown', -HOUR, { worker: 'nope' });
    await add('noOptions', -HOUR, { options: null });
    const result = await run(() => Promise.all([execReminders(), execReminders()]));
    check('reminders: run finishes', result === 'ok', result);
    const notes = (await list(db.collection('notifications').where('user_uid', '==', 'rem'))).map((n) => n.data.message);
    check('reminders: only the recent one is sent, once', notes.join() === 'due', notes.join());
    const status = {};
    for (const id of ['due', 'old', 'future', 'unknown', 'noOptions']) status[id] = (await get(`reminders/${id}`)).status;
    check('reminders: statuses', JSON.stringify(status) === JSON.stringify({ due: 'complete', old: 'expired', future: 'scheduled', unknown: 'error', noOptions: 'error' }), JSON.stringify(status));
};

const taskReminders = async () => {
    const ref = 'tasks/reminded';
    const pending = () => list(db.collection('reminders').where('task_uid', '==', 'reminded').where('status', '==', 'scheduled'));
    const write = (fn) => trigger(taskService.setTaskReminder, ref, fn);
    await write((d) => d.set({ title: 'A', user_uid: 'tr', due_date: at(HOUR), done: false }));
    check('task reminder: created with the task', (await pending()).length === 1);
    await write((d) => d.update({ title: 'B' }));
    let p = await pending();
    check('task reminder: title follows the task', p.length === 1 && p[0].options.message === 'B', JSON.stringify(p));
    await write((d) => d.update({ done: true }));
    check('task reminder: removed when done', (await pending()).length === 0);
    await write((d) => d.update({ done: false }));
    check('task reminder: back when reopened', (await pending()).length === 1);
    await write((d) => d.update({ due_date: null }));
    check('task reminder: removed without due date', (await pending()).length === 0);
    await write((d) => d.update({ due_date: at(-HOUR) }));
    await write((d) => d.update({ title: 'C' }));
    check('task reminder: editing an overdue task schedules nothing', (await pending()).length === 0);
    await write((d) => d.update({ due_date: at(HOUR) }));
    await write((d) => d.delete());
    check('task reminder: removed with the task', (await pending()).length === 0);
};

const taskTime = async () => {
    await db.doc('tasks/timed').set({ user_uid: 'tt', title: 't' });
    await db.doc('tasks/timed2').set({ user_uid: 'tt', title: 't' });
    await db.doc('tasks/foreign').set({ user_uid: 'victim', title: 't', duration_ms: '01:00:00' });
    const track = (task_uid, duration_ms, user_uid = 'tt') => ({ task_uid, user_uid, duration_ms });
    await db.doc('tracks/one').set(track('timed', HOUR));
    await db.doc('tracks/two').set(track('timed', 0));
    await db.doc('tracks/intruder').set(track('timed', 9 * HOUR, 'mallory'));
    const write = (id, data) => trigger(taskService.calcTaskTime, `tracks/${id}`, (d) => d.update(data));
    await write('two', { duration_ms: HOUR / 2 });
    let t = await get('tasks/timed');
    check('task time: adds only the owner\'s tracks', t.duration_ms === '01:30:00' && t.duration === 1.5 * HOUR, JSON.stringify(t));
    await write('two', { task_uid: 'timed2' });
    check('task time: moving a track updates both tasks', (await get('tasks/timed')).duration_ms === '01:00:00' && (await get('tasks/timed2')).duration_ms === '00:30:00');
    await db.doc('tracks/evil').set(track('foreign', 0, 'mallory'));
    await write('evil', { duration_ms: HOUR * 5 });
    check('task time: foreign task untouched', (await get('tasks/foreign')).duration_ms === '01:00:00');
    await write('two', { task_uid: 'missing' });
    check('task time: missing task not created', !(await get('tasks/missing')));
};

const recurrence = async () => {
    const due = Timestamp.fromDate(new Date('2027-01-04T04:00:00Z')); // Monday
    const base = { user_uid: 'rc', title: 'r', due_date: due, done: false, tracks: [{ a: 1 }], duration_ms: '01:00:00', duration: HOUR };
    const call = (uid) => run(() => F.setRecurrence.run({ uid }, as('rc')));
    const children = (uid) => list(db.collection('tasks').where('parent', '==', uid));

    await db.doc('tasks/weekly').set({ ...base, schedule: { frequency: 'WEEKLY', interval: '1', weekDays: ['MO', 'WE'] } });
    let r = await call('weekly');
    check('recurrence: rule saved', r === 'ok' && /FREQ=WEEKLY/.test((await get('tasks/weekly')).string), r);
    await db.doc('tasks/weekly').update({ done: true });
    r = [await call('weekly'), await call('weekly')].join();
    const next = await children('weekly');
    check('recurrence: finishing creates one next task', r === 'ok,ok' && next.length === 1, `${r} ${next.length}`);
    const n = next[0] || {};
    check('recurrence: next date', n.due_date && n.due_date.toDate().toISOString() === '2027-01-06T04:00:00.000Z', JSON.stringify(n));
    check('recurrence: next task starts clean', n.done === false && n.tracks.length === 0 && n.duration === 0 && !!n.schedule, JSON.stringify(n));
    check('recurrence: finished task stops repeating', (await get('tasks/weekly')).schedule === null);

    await db.doc('tasks/none').set({ ...base, done: true, schedule: { frequency: '', weekDays: [] } });
    await db.doc('tasks/undated').set({ ...base, due_date: null, schedule: { frequency: 'DAILY' } });
    r = [await call('none'), await call('undated')].join();
    check('recurrence: no frequency or no date is a no-op', r === 'ok,ok' && (await children('none')).length === 0, r);
};

// Every group uses its own documents except `reminders`, which scans them all.
(async () => {
    const group = (name, fn) => fn().catch((e) => check(`${name}: crashed`, false, e.stack));
    await Promise.all([group('sharing', sharing), group('taskReminders', taskReminders), group('taskTime', taskTime), group('recurrence', recurrence)]);
    await group('reminders', reminders);
    console.log(failed ? `${failed} FAILED` : 'ALL OK');
    process.exit(failed ? 1 : 0);
})();
