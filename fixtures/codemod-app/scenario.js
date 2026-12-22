// Runs the same user journey on whatever `mongoose` resolves to and prints one JSON line of observable results.
const settle = (p) => p.then((v) => ({ ok: v }), (e) => ({ error: e.message }));

async function main() {
  // required here so that a load-time throw is reported as JSON too
  const mongoose = require('./db');
  const User = require('./models/user');
  const { addTag, renameAndReturn, softDelete } = require('./service');
  await mongoose.connect(process.env.MONGO_URI, { dbName: process.env.DB_NAME });
  const out = { mongoose: mongoose.version.split('.')[0] };
  const u = await User.create({ email: 'a@example.test', password: 'pw' });
  out.hashedOnCreate = u.password !== 'pw' && u.hashCount === 1;
  u.name = 'Ann';
  await u.save();
  out.noRehashWhenUnchanged = u.hashCount === 1;
  out.forbidden = await settle(User.create({ email: 'b@example.test', name: 'forbidden' }).then(() => 'saved'));
  const p = new User({ email: 'c@example.test' });
  p.$locals.problem = new Error('locals problem');
  out.localsProblem = await settle(p.save().then(() => 'saved'));
  const q = new User({ email: 'd@example.test' });
  q.$locals.problem = 0; // falsy: not an error in Mongoose 8
  out.falsyProblem = await settle(q.save().then(() => 'saved'));
  out.addTag = await settle(addTag(u._id, 'x').then(() => addTag(u._id, 'x')).then(() => User.findById(u._id)).then((d) => d.tags));
  out.rename = await settle(renameAndReturn(u._id, 'Bob').then((d) => d && d.name));
  out.softDelete = await settle(softDelete(u._id).then(() => User.findById(u._id)).then((d) => d === null));
  out.visibleCount = await User.countDocuments({});
  console.log(JSON.stringify(out));
  await mongoose.disconnect();
}

main().catch((e) => {
  console.log(JSON.stringify({ crashed: e.message }));
  process.exit(1); // an open connection would keep the process alive
});
