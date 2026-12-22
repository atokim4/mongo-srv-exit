const { MongoClient } = require('mongodb');
module.exports = new MongoClient('mongodb://db1.internal:27017,db2.internal:27017/app?replicaSet=rs0');
