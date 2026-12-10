require('dotenv').config();
const mongoose = require('mongoose');
const { listBackups, restoreBackup } = require('../utils/backupService');

(async () => {
  try {
    const target = process.argv[2] || (listBackups()[0]?.fileName);
    if (!target) {
      console.error('Không tìm thấy file sao lưu nào trong database/backups/');
      process.exit(1);
    }
    await mongoose.connect(process.env.MONGO_URI);
    const result = await restoreBackup(target);
    console.log('✔ Phục hồi thành công từ:', result.fileName, result.restored);
    process.exit(0);
  } catch (err) {
    console.error('Lỗi phục hồi:', err.message);
    process.exit(1);
  }
})();
