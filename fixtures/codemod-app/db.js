const mongoose = require('mongoose');

mongoose.set('skipOriginalStackTraces', true);
mongoose.set({ strictQuery: true });

module.exports = mongoose;
