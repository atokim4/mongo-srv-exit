const { Types, isValidObjectId } = require('mongoose');
const fromTime = new Types.ObjectId(1700000000);
module.exports = { fromTime, numericOk: isValidObjectId(42) };
