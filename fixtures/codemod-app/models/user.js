const mongoose = require('mongoose');
const crypto = require('node:crypto');
const { promisify } = require('node:util');

const scrypt = promisify(crypto.scrypt);

const userSchema = new mongoose.Schema({
  email: { type: String, required: true },
  name: String,
  password: String,
  hashCount: { type: Number, default: 0 },
  deleted: { type: Boolean, default: false },
  tags: [String],
});

// classic "hash on save" hook
userSchema.pre('save', async function (next) {
  if (!this.isModified('password')) return next();
  try {
    const salt = 'fixture-salt';
    this.password = (await scrypt(this.password, salt, 16)).toString('hex');
    this.hashCount += 1;
  } catch (err) {
    return next(err);
  }
  next();
});

userSchema.pre('validate', function (next) {
  if (this.name === 'forbidden') next(new Error('name is forbidden'));
  else next();
});

// error that may or may not be set: next(x) only fails when x is truthy
userSchema.pre('save', function (next) {
  const problem = this.$locals.problem;
  next(problem);
});

userSchema.pre(/^find/, function (next) {
  this.where({ deleted: { $ne: true } });
  next();
});

module.exports = mongoose.models.User || mongoose.model('User', userSchema);
