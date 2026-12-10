const mongoose = require('mongoose');

const getMongoUri = () =>
  process.env.MONGODB_URI ||
  process.env.MONGO_URI ||
  process.env.MONGO_URL ||
  (process.env.NODE_ENV === 'production' ? '' : 'mongodb://127.0.0.1:27017/web_trang_suc');

const connectDB = async () => {
  const uri = getMongoUri();
  if (!uri) {
    console.error('[FATAL] Missing MongoDB connection string (MONGODB_URI / MONGO_URI / MONGO_URL) in production.');
    process.exit(1);
  }
  try {
    const conn = await mongoose.connect(uri);
    console.log(`[MongoDB Connected]: ${conn.connection.host}/${conn.connection.name}`);
  } catch (error) {
    console.error(`[MongoDB Connection Error]: ${error.message}`);
  }
};

module.exports = connectDB;
module.exports.getMongoUri = getMongoUri;
