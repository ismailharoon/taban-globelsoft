import { nextSequence } from '../_lib/mongo.js';
import { hashPasswordServer, invalidateAuthCache } from '../_lib/jwtService.js';
import { logAudit } from '../_lib/auditService.js';
import { formatNowServer } from '../_lib/pricing.js';

function httpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function sanitizeAgent(ag) {
  if (!ag) return null;
  const { PassCode, TwoFactorSecret, ...rest } = ag;
  return {
    ...rest,
    Users: (ag.Users || []).map(({ PassCode: _p, TwoFactorSecret: _s, ...u }) => u)
  };
}

export async function listSubAgents(db, actor) {
  const isSubAgent = actor.SubCompanyID && actor.SubCompanyID !== 'ADMIN';
  const filter = isSubAgent ? { SubCompanyID: actor.SubCompanyID } : {};
  const list = await db.collection('sub_agents').find(filter).toArray();
  return list.map(sanitizeAgent);
}

export async function listCreditTransactions(db, actor, query = {}) {
  const isSubAgent = actor.SubCompanyID && actor.SubCompanyID !== 'ADMIN';
  const filter = {};
  if (isSubAgent) {
    filter.SubCompanyID = actor.SubCompanyID;
  } else if (query.subCompanyId && query.subCompanyId !== 'ALL') {
    filter.SubCompanyID = query.subCompanyId;
  }
  return db
    .collection('credit_transactions')
    .find(filter)
    .sort({ createdAtMs: -1 })
    .toArray();
}

export async function createSubAgentAtomic(db, actor, payload) {
  if (!payload?.CompanyName || !payload?.LoginID || !payload?.PassCode) {
    throw httpError(400, 'CompanyName, LoginID, and PassCode are required.');
  }
  const cleanLogin = String(payload.LoginID).trim();
  const dupAdmin = await db
    .collection('admin_users')
    .findOne({ LoginID: { $regex: `^${cleanLogin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, $options: 'i' } });
  const dupAgent = await db
    .collection('sub_agents')
    .findOne({ LoginID: { $regex: `^${cleanLogin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, $options: 'i' } });
  if (dupAdmin || dupAgent) {
    throw httpError(409, `Login ID "${cleanLogin}" is already in use.`);
  }

  const seq = await nextSequence(db, 'sub_agent_seq', 2001);
  const subCompanyId = `SUB-${seq}`;
  const nowMs = Date.now();
  const initialCredit = Number(payload.CreditLimitBalance ?? payload.CreditLimit ?? 0) || 0;
  const hashedPass = hashPasswordServer(payload.PassCode);

  const doc = {
    _id: subCompanyId,
    SubCompanyID: subCompanyId,
    CompanyName: String(payload.CompanyName).trim(),
    ContactPerson: String(payload.ContactPerson || payload.CompanyName).trim(),
    Email: String(payload.Email || '').trim(),
    MobileNumber: String(payload.MobileNumber || payload.Phone || '').trim(),
    City: String(payload.City || '').trim(),
    Address: String(payload.Address || '').trim(),
    LoginID: cleanLogin,
    PassCode: hashedPass,
    AccountStatus: payload.AccountStatus || 'Enable',
    CreditLimit: Number(payload.CreditLimit) || initialCredit,
    CreditLimitBalance: initialCredit,
    Users: [],
    Created: formatNowServer(),
    _updatedAtMs: nowMs
  };

  await db.collection('sub_agents').insertOne(doc);

  if (initialCredit > 0) {
    const txnSeq = await nextSequence(db, 'txn_seq', 100001);
    await db.collection('credit_transactions').insertOne({
      _id: `TXN-${txnSeq}`,
      TransactionID: `TXN-${txnSeq}`,
      SubCompanyID: subCompanyId,
      SubCompanyName: doc.CompanyName,
      Type: 'CREDIT',
      Amount: initialCredit,
      PreviousBalance: 0,
      CurrentBalance: initialCredit,
      ReferencePNR: 'OPENING',
      Description: 'Opening Credit Balance',
      CreatedBy: actor.LoginID,
      Date: formatNowServer(),
      createdAtMs: nowMs
    });
  }

  await logAudit(db, {
    actor,
    action: 'SUB_AGENT_CREATE',
    resourceType: 'sub_agent',
    resourceId: subCompanyId,
    summary: `Created Sub-Agent ${doc.CompanyName} (${cleanLogin}) with opening balance PKR ${initialCredit}`
  });

  return sanitizeAgent(doc);
}

export async function updateSubAgentAtomic(db, actor, subCompanyId, patch) {
  const existing = await db.collection('sub_agents').findOne({ SubCompanyID: subCompanyId });
  if (!existing) throw httpError(404, 'Sub-Agent not found.');

  const cleanPatch = { ...patch };
  delete cleanPatch._id;
  delete cleanPatch.SubCompanyID;
  delete cleanPatch.CreditLimitBalance; // Must go through atomic topup endpoint
  if (cleanPatch.PassCode && String(cleanPatch.PassCode).trim()) {
    cleanPatch.PassCode = hashPasswordServer(String(cleanPatch.PassCode).trim());
  } else {
    delete cleanPatch.PassCode;
  }
  cleanPatch._updatedAtMs = Date.now();

  await db.collection('sub_agents').updateOne({ _id: existing._id }, { $set: cleanPatch });
  invalidateAuthCache(`sub:${subCompanyId}`);
  const updated = { ...existing, ...cleanPatch };
  await logAudit(db, {
    actor,
    action: 'SUB_AGENT_UPDATE',
    resourceType: 'sub_agent',
    resourceId: subCompanyId,
    summary: `Updated Sub-Agent ${updated.CompanyName}`
  });
  return sanitizeAgent(updated);
}

export async function topUpSubAgentAtomic(db, actor, subCompanyId, { amount, type = 'CREDIT', description = '' }) {
  const numAmount = Number(amount);
  if (!numAmount || numAmount <= 0) {
    throw httpError(400, 'Top-up amount must be greater than zero.');
  }
  const txType = String(type).toUpperCase() === 'DEBIT' ? 'DEBIT' : 'CREDIT';
  const delta = txType === 'CREDIT' ? numAmount : -numAmount;
  const nowMs = Date.now();

  const filter =
    txType === 'DEBIT'
      ? { SubCompanyID: subCompanyId, CreditLimitBalance: { $gte: numAmount } }
      : { SubCompanyID: subCompanyId };

  const res = await db.collection('sub_agents').findOneAndUpdate(
    filter,
    { $inc: { CreditLimitBalance: delta }, $set: { _updatedAtMs: nowMs } },
    { returnDocument: 'after' }
  );
  const updatedAgent = res?.value !== undefined ? res.value : res;
  if (!updatedAgent) {
    throw httpError(400, 'Sub-Agent not found or insufficient balance for debit.');
  }

  const newBal = Number(updatedAgent.CreditLimitBalance) || 0;
  const prevBal = newBal - delta;
  const txnSeq = await nextSequence(db, 'txn_seq', 100001);
  const txn = {
    _id: `TXN-${txnSeq}`,
    TransactionID: `TXN-${txnSeq}`,
    SubCompanyID: subCompanyId,
    SubCompanyName: updatedAgent.CompanyName,
    Type: txType,
    Amount: numAmount,
    PreviousBalance: prevBal,
    CurrentBalance: newBal,
    ReferencePNR: txType === 'CREDIT' ? 'TOP-UP' : 'ADJUSTMENT',
    Description: description || (txType === 'CREDIT' ? 'Wallet Credit Top-Up' : 'Wallet Debit Adjustment'),
    CreatedBy: actor.LoginID,
    Date: formatNowServer(),
    createdAtMs: nowMs
  };
  await db.collection('credit_transactions').insertOne(txn);

  await logAudit(db, {
    actor,
    action: `WALLET_${txType}`,
    resourceType: 'sub_agent',
    resourceId: subCompanyId,
    summary: `${txType} PKR ${numAmount} for ${updatedAgent.CompanyName} (${prevBal} -> ${newBal})`,
    after: { Amount: numAmount, PreviousBalance: prevBal, CurrentBalance: newBal }
  });

  return { agent: sanitizeAgent(updatedAgent), transaction: txn };
}

export async function deleteSubAgentAtomic(db, actor, subCompanyId) {
  const existing = await db.collection('sub_agents').findOne({ SubCompanyID: subCompanyId });
  if (!existing) throw httpError(404, 'Sub-Agent not found.');
  await db.collection('sub_agents').deleteOne({ _id: existing._id });
  invalidateAuthCache(`sub:${subCompanyId}`);
  await logAudit(db, {
    actor,
    action: 'SUB_AGENT_DELETE',
    resourceType: 'sub_agent',
    resourceId: subCompanyId,
    summary: `Deleted Sub-Agent ${existing.CompanyName}`,
    before: sanitizeAgent(existing)
  });
  return { deletedId: subCompanyId };
}

export async function manageSubAgentUserAtomic(db, actor, subCompanyId, op, userData = {}, userId = '') {
  const existing = await db.collection('sub_agents').findOne({ SubCompanyID: subCompanyId });
  if (!existing) throw httpError(404, 'Sub-Agent not found.');
  const users = Array.isArray(existing.Users) ? [...existing.Users] : [];
  const nowMs = Date.now();

  if (op === 'create') {
    if (!userData.LoginID || !userData.PassCode) {
      throw httpError(400, 'LoginID and PassCode are required.');
    }
    const newUser = {
      UserID: `USR-${nowMs}-${Math.floor(10 + Math.random() * 89)}`,
      LoginID: String(userData.LoginID).trim(),
      PassCode: hashPasswordServer(userData.PassCode),
      FullName: String(userData.FullName || userData.LoginID).trim(),
      Email: String(userData.Email || '').trim(),
      Designation: userData.Designation || 'Agency Staff',
      AccountType: 'Sub Agent',
      AccountStatus: userData.AccountStatus || 'Enable'
    };
    users.push(newUser);
  } else if (op === 'update') {
    const idx = users.findIndex((u) => u.UserID === userId);
    if (idx === -1) throw httpError(404, 'Sub-Agent user not found.');
    const nextPatch = { ...userData };
    if (nextPatch.PassCode && String(nextPatch.PassCode).trim()) {
      nextPatch.PassCode = hashPasswordServer(String(nextPatch.PassCode).trim());
    } else {
      delete nextPatch.PassCode;
    }
    users[idx] = { ...users[idx], ...nextPatch, UserID: userId };
  } else if (op === 'delete') {
    const nextUsers = users.filter((u) => u.UserID !== userId);
    await db.collection('sub_agents').updateOne(
      { _id: existing._id },
      { $set: { Users: nextUsers, _updatedAtMs: nowMs } }
    );
    return sanitizeAgent({ ...existing, Users: nextUsers });
  }

  await db.collection('sub_agents').updateOne(
    { _id: existing._id },
    { $set: { Users: users, _updatedAtMs: nowMs } }
  );
  return sanitizeAgent({ ...existing, Users: users });
}
