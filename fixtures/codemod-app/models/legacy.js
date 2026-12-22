// Patterns the codemod must NOT rewrite (reported for a human instead). Not loaded by the scenario.
const mongoose = require('mongoose');

const legacySchema = new mongoose.Schema({ a: String, id2: 'UUID' });

legacySchema.pre('save', function (next) {
  setTimeout(() => next(), 1); // next inside a callback
});

legacySchema.pre('save', true, function (next, done) {
  next();
  setTimeout(done, 1);
});

legacySchema.pre('validate', function (next) {
  next();
  this.a = 'after next'; // code after next(): not terminal
});

module.exports = { legacySchema, ok: mongoose.isValidObjectId(6) };
