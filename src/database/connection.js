const mongoose = require('mongoose');
const config = require('../config');

async function connectDB() {
  if (!config.mongoUri) {
    console.warn('MONGODB_URI is not defined; continuing without MongoDB persistence.');
    return false;
  }

  try {
    await mongoose.connect(config.mongoUri, {
      autoIndex: true,
      serverSelectionTimeoutMS: 5000,  // Fail fast — don't block bot startup
      connectTimeoutMS: 5000
    });

    console.log('MongoDB connected successfully.');
    return true;
  } catch (error) {
    console.warn(`MongoDB connection failed (${error.message}); continuing without database persistence.`);
    return false;
  }
}

module.exports = { connectDB };
