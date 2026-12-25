const crypto = require('crypto');

const GENESIS_HASH = '0'.repeat(64);

// Chuẩn hóa JSON theo thứ tự khóa cố định (Canonical JSON) để mã băm SHA-256 ổn định 100% giữa mọi lần đọc từ MongoDB
const canonicalizeValue = (val) => {
  if (val === null || val === undefined) return null;
  if (val instanceof Date) return val.toISOString();
  if (Array.isArray(val)) return val.map(canonicalizeValue);
  if (typeof val === 'object') {
    const plain = typeof val.toObject === 'function' ? val.toObject() : val;
    const sorted = {};
    for (const key of Object.keys(plain).sort()) {
      if (key === '_id' || key === '__v') continue;
      if (plain[key] === undefined) continue;
      sorted[key] = canonicalizeValue(plain[key]);
    }
    return sorted;
  }
  return val;
};

const canonicalStringify = (obj) => JSON.stringify(canonicalizeValue(obj));

const sha256Hex = (input) =>
  crypto.createHash('sha256').update(typeof input === 'string' ? input : canonicalStringify(input), 'utf8').digest('hex');

// Khóa niêm phong HMAC-SHA256 nằm hoàn toàn ngoài Database (ưu tiên CONTRACT_SIGNING_SECRET, fallback dẫn xuất tách biệt từ JWT_SECRET)
const getSigningKeyInfo = () => {
  if (process.env.CONTRACT_SIGNING_SECRET && String(process.env.CONTRACT_SIGNING_SECRET).trim().length >= 16) {
    return {
      key: String(process.env.CONTRACT_SIGNING_SECRET).trim(),
      source: 'env_dedicated'
    };
  }
  const baseSecret = process.env.JWT_SECRET || '';
  if (!baseSecret) {
    throw new Error('Thiếu cấu hình khóa bí mật máy chủ cho niêm phong hợp đồng.');
  }
  const derived = crypto
    .createHmac('sha256', baseSecret)
    .update('VELMORA_ECONTRACT_SEAL_SUBKEY_V1')
    .digest('hex');
  return {
    key: derived,
    source: 'env_derived'
  };
};

const hmacSealHex = (payloadString) => {
  const { key } = getSigningKeyInfo();
  return crypto.createHmac('sha256', key).update(payloadString, 'utf8').digest('hex');
};

const timingSafeHexEqual = (a, b) => {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
};

// Chuẩn hóa phần chữ ký tham gia niêm phong (khi đã ký hoặc trong từng bước)
const normalizeSignaturesForSeal = (signatures = []) =>
  (Array.isArray(signatures) ? signatures : []).map((s) => ({
    role: s.role,
    actorId: s.actorId,
    actorName: s.actorName,
    actorEmail: s.actorEmail,
    method: s.method,
    versionNumber: Number(s.versionNumber),
    contentHashAtSign: s.contentHashAtSign,
    consentAccepted: Boolean(s.consentAccepted),
    signedAt: s.signedAt instanceof Date ? s.signedAt.toISOString() : String(s.signedAt || '')
  }));

// Tính mã băm thuần cho riêng nội dung snapshot (để đối chiếu phiên bản trước khi ký)
const computeSnapshotHash = (snapshot) => sha256Hex(canonicalStringify(snapshot));

// Tính mã băm tổng thể + niêm phong HMAC-SHA256 cho hợp đồng (bao gồm snapshot + phiên bản + chữ ký xác nhận)
const computeContractIntegrity = ({ contractCode, orderId, customerId, currentVersion, snapshot, signatures = [] }) => {
  const corePayload = canonicalStringify({
    contractCode,
    orderId,
    customerId,
    currentVersion: Number(currentVersion || 1),
    snapshot,
    signatures: normalizeSignaturesForSeal(signatures)
  });
  const contentHashSha256 = sha256Hex(corePayload);
  const integritySeal = hmacSealHex(`CONTRACT:${contentHashSha256}`);
  return { contentHashSha256, integritySeal };
};

// Tính mã băm & niêm phong cho từng Phụ lục sau khi ký
const computeAddendumIntegrity = (addendum) => {
  const payload = canonicalStringify({
    addendumCode: addendum.addendumCode,
    type: addendum.type,
    title: addendum.title,
    reason: addendum.reason,
    details: addendum.details || '',
    refundAmount: Number(addendum.refundAmount || 0),
    createdBy: addendum.createdBy,
    createdByEmail: addendum.createdByEmail || '',
    createdByRole: addendum.createdByRole || 'admin',
    createdAt: addendum.createdAt instanceof Date ? addendum.createdAt.toISOString() : String(addendum.createdAt || ''),
    parentHashSha256: addendum.parentHashSha256
  });
  const addendumHashSha256 = sha256Hex(payload);
  const integritySeal = hmacSealHex(`ADDENDUM:${addendumHashSha256}`);
  return { addendumHashSha256, integritySeal };
};

// Tính mã băm mắt xích cho Nhật ký kiểm toán (Hash-Chain Audit Log)
const computeAuditEntryHash = (entry, prevHash = GENESIS_HASH) => {
  const payload = canonicalStringify({
    id: entry.id,
    contractId: entry.contractId,
    contractCode: entry.contractCode,
    sequence: Number(entry.sequence),
    action: entry.action,
    actorId: entry.actorId || null,
    actorEmail: entry.actorEmail || null,
    actorRole: entry.actorRole || 'system',
    beforeStatus: entry.beforeStatus || null,
    afterStatus: entry.afterStatus || null,
    details: entry.details || null,
    createdAt: entry.createdAt instanceof Date ? entry.createdAt.toISOString() : String(entry.createdAt || ''),
    prevHash
  });
  return hmacSealHex(`AUDIT:${payload}`);
};

// Kiểm tra toàn vẹn 3 lớp độc lập: (1) SHA-256 nội dung, (2) HMAC-SHA256 khóa ngoài DB, (3) Phụ lục & chuỗi Hash-Chain Audit Log
const verifyContractFullIntegrity = (contract, auditLogs = []) => {
  const recomputed = computeContractIntegrity({
    contractCode: contract.contractCode,
    orderId: contract.orderId,
    customerId: contract.customerId,
    currentVersion: contract.currentVersion,
    snapshot: contract.snapshot,
    signatures: contract.signatures
  });

  const contentHashValid = timingSafeHexEqual(recomputed.contentHashSha256, contract.contentHashSha256);
  const integritySealValid = timingSafeHexEqual(recomputed.integritySeal, contract.integritySeal);

  let addendaValid = true;
  const tamperedAddenda = [];
  const addenda = Array.isArray(contract.addenda) ? contract.addenda : [];
  for (const ad of addenda) {
    const adCheck = computeAddendumIntegrity(ad);
    const okHash = timingSafeHexEqual(adCheck.addendumHashSha256, ad.addendumHashSha256);
    const okSeal = timingSafeHexEqual(adCheck.integritySeal, ad.integritySeal);
    const okParent = timingSafeHexEqual(ad.parentHashSha256, contract.contentHashSha256);
    if (!okHash || !okSeal || !okParent) {
      addendaValid = false;
      tamperedAddenda.push(ad.addendumCode);
    }
  }

  let auditChainValid = true;
  let brokenAuditSequence = null;
  const sortedLogs = [...(Array.isArray(auditLogs) ? auditLogs : [])].sort((a, b) => a.sequence - b.sequence);
  let expectedPrev = GENESIS_HASH;
  for (let idx = 0; idx < sortedLogs.length; idx++) {
    const log = sortedLogs[idx];
    const expectedSeq = idx + 1;
    const expectedHash = computeAuditEntryHash(log, expectedPrev);
    if (
      Number(log.sequence) !== expectedSeq ||
      !timingSafeHexEqual(log.prevHash, expectedPrev) ||
      !timingSafeHexEqual(log.entryHash, expectedHash)
    ) {
      auditChainValid = false;
      brokenAuditSequence = log.sequence || expectedSeq;
      break;
    }
    expectedPrev = log.entryHash;
  }

  const valid = contentHashValid && integritySealValid && addendaValid && auditChainValid;
  return {
    valid,
    tampered: !valid,
    checks: {
      contentHashValid,
      integritySealValid,
      addendaValid,
      auditChainValid
    },
    storedHashSha256: contract.contentHashSha256,
    computedHashSha256: recomputed.contentHashSha256,
    tamperedAddenda,
    brokenAuditSequence,
    auditLogCount: sortedLogs.length,
    sealKeySource: getSigningKeyInfo().source,
    verifiedAt: new Date().toISOString()
  };
};

module.exports = {
  GENESIS_HASH,
  canonicalStringify,
  sha256Hex,
  hmacSealHex,
  timingSafeHexEqual,
  computeSnapshotHash,
  computeContractIntegrity,
  computeAddendumIntegrity,
  computeAuditEntryHash,
  verifyContractFullIntegrity
};
