require('dotenv').config();
const mongoose = require('mongoose');
const { createBackup } = require('../utils/backupService');

(async () => {
  try {
    await mongoose.connect(process.env.MONGO_URI);
    const result = await createBackup('cli');
    console.log('✔ Sao lưu thành công:', result);
    process.exit(0);
  } catch (err) {
    console.error('Lỗi sao lưu:', err.message);
    process.exit(1);
  }
})();
