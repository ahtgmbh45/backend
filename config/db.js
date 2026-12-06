const mongoose = require('mongoose');

async function connectDB() {
  const uri = process.env.MONGO_URI;
  if (!uri) throw new Error('MONGO_URI is missing in .env');
  await mongoose.connect(uri, { family: 4 });
  console.log('MongoDB Atlas connected');
}

module.exports = connectDB;
