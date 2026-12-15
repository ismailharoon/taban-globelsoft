import { ALL_ADMIN_PERMISSIONS, ensureAdminBootstrap, nextSequence } from '../_lib/mongo.js';
import { hashPasswordServer, verifyPasswordServer, invalidateAuthCache } from '../_lib/jwtService.js';
import { logAudit } from '../_lib/auditService.js';
import { formatNowServer } from '../_lib/pricing.js';

function httpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function sanitizeAdmin(adm) {
  if (!adm) return null;
  const { PassCode, TwoFactorSecret, ...safe } = adm;
  return safe;
}

function validateStrongPasswordServer(password) {
  const str = String(password || '');
  if (str.length < 8) {
    throw httpError(400, 'Password must be at least 8 characters long.');
  }
  if (!/[A-Za-z]/.test(str) || !/[0-9]/.test(str) || !/[^A-Za-z0-9]/.test(str)) {
    throw httpError(400, 'Password must include letters, numbers, and at least one symbol.');
  }
}

export async function listAdmins(db) {
  await ensureAdminBootstrap(db);
  const list = await db.collection('admin_users').find({}).toArray();
  return list.map(sanitizeAdmin);
}

export async function createAdminAtomic(db, actor, payload) {
  const cleanLogin = String(payload?.LoginID || '').trim();
  if (!cleanLogin || !payload?.PassCode || !payload?.FullName) {
    throw httpError(400, 'Login ID, Password, and Full Name are required.');
  }
  validateStrongPasswordServer(payload.PassCode);

  const dup = await db
    .collection('admin_users')
    .findOne({ LoginID: { $regex: `^${cleanLogin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, $options: 'i' } });
  if (dup) throw httpError(409, `Login ID "${cleanLogin}" is already in use.`);

  const seq = await nextSequence(db, 'admin_seq', 2001);
  const adminId = `ADM-${seq}`;
  const nowMs = Date.now();
  const isMaster = payload.Role === 'Master Admin';

  const doc = {
    _id: adminId,
    AdminID: adminId,
    LoginID: cleanLogin,
    PassCode: hashPasswordServer(payload.PassCode),
    FullName: String(payload.FullName).trim(),
    Email: String(payload.Email || '').trim(),
    Phone: String(payload.Phone || '').trim(),
    Designation: String(payload.Designation || 'Operations Admin').trim(),
    Role: isMaster ? 'Master Admin' : 'Admin',
    AccountStatus: payload.AccountStatus || 'Enable',
    Permissions: isMaster ? { ...ALL_ADMIN_PERMISSIONS } : { ...(payload.Permissions || {}) },
    Created: formatNowServer(),
    _updatedAtMs: nowMs
  };

  await db.collection('admin_users').insertOne(doc);
  await logAudit(db, {
    actor,
    action: 'ADMIN_CREATE',
    resourceType: 'admin',
    resourceId: adminId,
    summary: `Created Admin ${doc.FullName} (${cleanLogin})`
  });
  return sanitizeAdmin(doc);
}

export async function updateAdminAtomic(db, actor, adminId, patch) {
  const existing = await db.collection('admin_users').findOne({ AdminID: adminId });
  if (!existing) throw httpError(404, 'Admin account not found.');

  const isMaster = existing.Role === 'Master Admin';
  const cleanPatch = { ...patch };
  delete cleanPatch._id;
  delete cleanPatch.AdminID;
  delete cleanPatch.LoginID;

  if (cleanPatch.PassCode && String(cleanPatch.PassCode).trim()) {
    validateStrongPasswordServer(cleanPatch.PassCode);
    cleanPatch.PassCode = hashPasswordServer(String(cleanPatch.PassCode).trim());
  } else {
    delete cleanPatch.PassCode;
  }

  if (isMaster) {
    cleanPatch.Role = 'Master Admin';
    cleanPatch.AccountStatus = 'Enable';
    cleanPatch.Permissions = { ...ALL_ADMIN_PERMISSIONS };
  }
  cleanPatch._updatedAtMs = Date.now();

  await db.collection('admin_users').updateOne({ _id: existing._id }, { $set: cleanPatch });
  invalidateAuthCache(`adm:${existing.LoginID}`);
  const updated = { ...existing, ...cleanPatch };
  await logAudit(db, {
    actor,
    action: 'ADMIN_UPDATE',
    resourceType: 'admin',
    resourceId: adminId,
    summary: `Updated Admin ${updated.FullName}`
  });
  return sanitizeAdmin(updated);
}

export async function resetAdmin2FAAtomic(db, actor, adminId) {
  const existing = await db.collection('admin_users').findOne({ AdminID: adminId });
  if (!existing) throw httpError(404, 'Admin account not found.');

  await db.collection('admin_users').updateOne(
    { _id: existing._id },
    { $set: { TwoFactorEnrolled: false, Reset2FA: true, _updatedAtMs: Date.now() } }
  );
  await logAudit(db, {
    actor,
    action: 'ADMIN_RESET_2FA',
    resourceType: 'admin',
    resourceId: adminId,
    summary: `Reset Google Authenticator 2FA for ${existing.FullName}`
  });
  return { reset: true, adminId };
}

export async function deleteAdminAtomic(db, actor, adminId) {
  const existing = await db.collection('admin_users').findOne({ AdminID: adminId });
  if (!existing) throw httpError(404, 'Admin account not found.');
  if (existing.Role === 'Master Admin') {
    throw httpError(400, 'Master Admin account cannot be deleted.');
  }

  await db.collection('admin_users').deleteOne({ _id: existing._id });
  invalidateAuthCache(`adm:${existing.LoginID}`);
  await logAudit(db, {
    actor,
    action: 'ADMIN_DELETE',
    resourceType: 'admin',
    resourceId: adminId,
    summary: `Deleted Admin ${existing.FullName} (${existing.LoginID})`
  });
  return { deletedId: adminId };
}

export async function changeOwnPasswordAtomic(db, actor, { currentPassword, newPassword }) {
  if (!currentPassword || !newPassword) {
    throw httpError(400, 'Current password and new password are required.');
  }
  validateStrongPasswordServer(newPassword);

  const isAdmin = actor.SubCompanyID === 'ADMIN';
  if (isAdmin) {
    const adm = await db.collection('admin_users').findOne({ LoginID: actor.LoginID });
    if (!adm || !verifyPasswordServer(currentPassword, adm.PassCode)) {
      throw httpError(401, 'Current password is incorrect.');
    }
    await db.collection('admin_users').updateOne(
      { _id: adm._id },
      { $set: { PassCode: hashPasswordServer(newPassword), _updatedAtMs: Date.now() } }
    );
  } else {
    const ag = await db.collection('sub_agents').findOne({ SubCompanyID: actor.SubCompanyID });
    if (!ag || !verifyPasswordServer(currentPassword, ag.PassCode)) {
      throw httpError(401, 'Current password is incorrect.');
    }
    await db.collection('sub_agents').updateOne(
      { _id: ag._id },
      { $set: { PassCode: hashPasswordServer(newPassword), _updatedAtMs: Date.now() } }
    );
  }

  await logAudit(db, {
    actor,
    action: 'PASSWORD_CHANGE',
    resourceType: 'session',
    resourceId: actor.LoginID,
    summary: `${actor.LoginID} changed their account password`
  });
  return { changed: true };
}
