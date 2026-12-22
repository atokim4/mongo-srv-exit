const User = require('./models/user');

async function addTag(id, tag) {
  // update pipeline: concat only when missing
  await User.updateOne({ _id: id }, [
    { $set: { tags: { $cond: [{ $in: [tag, '$tags'] }, '$tags', { $concatArrays: ['$tags', [tag]] }] } } },
  ]);
}

async function renameAndReturn(id, name) {
  return User.findOneAndUpdate({ _id: id }, [{ $set: { name: { $concat: [name, '!'] } } }], { new: true });
}

async function softDelete(id) {
  await User.updateMany({ _id: id }, [{ $set: { deleted: true } }], {});
}

module.exports = { addTag, renameAndReturn, softDelete };
