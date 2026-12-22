#!/usr/bin/env node
// Smoke-test a real mongoose install against a throwaway mongod.
// Usage: smoke-override.cjs <app dir that has node_modules/mongoose> <mongodb uri>
const path = require('node:path');
const [appDir, uri] = process.argv.slice(2);
const mongoose = require(require.resolve('mongoose', { paths: [path.resolve(appDir)] }));

async function step(name, fn) {
  try {
    const value = await fn();
    console.log(`ok   ${name}${value === undefined ? '' : ` -> ${value}`}`);
  } catch (err) {
    console.log(`FAIL ${name} -> ${err.name}: ${err.message.split('\n')[0]}`);
  }
}

(async () => {
  process.on('unhandledRejection', (e) => console.log(`UNHANDLED ${e.name}: ${e.message}`));
  const conn = await mongoose.createConnection(uri).asPromise();
  const Author = conn.model('Author', new mongoose.Schema({ name: String }));
  const Post = conn.model('Post', new mongoose.Schema({ title: String, author: { type: mongoose.Schema.Types.ObjectId, ref: 'Author' }, tags: [String] }));
  let authorId;
  await step('driver version', () => require(require.resolve('mongodb/package.json', { paths: [path.dirname(require.resolve('mongoose', { paths: [path.resolve(appDir)] }))] })).version);
  await step('create', async () => (authorId = (await Author.create({ name: 'a' }))._id, 'saved'));
  await step('insertMany + populate', async () => {
    await Post.insertMany([{ title: 't', author: authorId, tags: ['x'] }]);
    const p = await Post.findOne({ title: 't' }).populate('author');
    return p.author.name;
  });
  await step('findById(string)', async () => (await Author.findById(String(authorId))).name);
  await step('updateOne $push', async () => (await Post.updateOne({ title: 't' }, { $push: { tags: 'y' } })).modifiedCount);
  await step('aggregate $lookup', async () => (await Post.aggregate([{ $lookup: { from: 'authors', localField: 'author', foreignField: '_id', as: 'a' } }]))[0].a.length);
  await step('new Types.ObjectId(1700000000)', () => String(new mongoose.Types.ObjectId(1700000000)));
  await step('isValidObjectId(42)', () => mongoose.isValidObjectId(42));
  await conn.close();
})().catch((e) => {
  console.log(`FATAL ${e.name}: ${e.message}`);
  process.exitCode = 1;
});
