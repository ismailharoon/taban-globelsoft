import { MongoClient } from 'mongodb';

export const DEFAULT_MASTER_ADMIN = {
  _id: 'ADM-MASTER',
  AdminID: 'ADM-MASTER',
  LoginID: 'shamil_zafar',
  PassCode:
    'sha256$d4e5f6a7b8c90123$0391b59337a448298bf00cbfecdaa914abad46ae81f70699699b3db853a4285a',
  FullName: 'Shamil Zafar',
  Email: 'info@kynexasoft.com',
  Phone: '',
  Designation: 'Master Administrator',
  Role: 'Master Admin',
  AccountStatus: 'Enable',
  Permissions: {
    dashboard: true,
    searchFlight: true,
    bookings: true,
    bookingActions: true,
    segments: true,
    flights: true,
    subAgents: true
  },
  Created: 'System Default'
};

export const ALL_ADMIN_PERMISSIONS = {
  dashboard: true,
  searchFlight: true,
  bookings: true,
  bookingActions: true,
  segments: true,
  flights: true,
  subAgents: true
};

let cachedClient = null;
let cachedDb = null;
let cachedDbName = null;

function getMongoUri() {
  return (
    process.env.MONGODB_URI ||
    process.env.STORAGE_URL ||
    process.env.STORAGE_MONGODB_URI ||
    process.env.MONGODB_URL ||
    process.env.DATABASE_URL ||
    ''
  );
}

export async function getDatabase() {
  const uri = getMongoUri();
  const dbName = process.env.MONGODB_DB || 'bookly_ota_db';
  if (!uri) {
    throw new Error(
      'MongoDB connection string not found in environment variables (expected MONGODB_URI or STORAGE_URL).'
    );
  }
  if (cachedClient && cachedDb && cachedDbName === dbName) {
    return cachedDb;
  }
  const client = new MongoClient(uri, {
    maxPoolSize: 10,
    serverSelectionTimeoutMS: 8000
  });
  await client.connect();
  const db = client.db(dbName);
  cachedClient = client;
  cachedDb = db;
  cachedDbName = dbName;
  return db;
}

export async function getMongoClient() {
  await getDatabase();
  return cachedClient;
}

// Atomic collision-free sequential counter using MongoDB $inc
export async function nextSequence(db, counterName, startAt = 100001) {
  const col = db.collection('counters');
  const res = await col.findOneAndUpdate(
    { _id: counterName },
    { $inc: { seq: 1 } },
    { upsert: true, returnDocument: 'after' }
  );
  const current = Number(res?.seq || res?.value?.seq || 0);
  if (current < startAt) {
    const bumped = await col.findOneAndUpdate(
      { _id: counterName },
      { $set: { seq: startAt } },
      { returnDocument: 'after' }
    );
    return Number(bumped?.seq || bumped?.value?.seq || startAt);
  }
  return current;
}

// Ensure admin_users always contains at least the Master Admin record (safe zero-downtime bootstrap)
export async function ensureAdminBootstrap(db) {
  const col = db.collection('admin_users');
  const count = await col.countDocuments();
  if (count === 0) {
    const stateDoc = await db.collection('portal_state').findOne({ _id: 'bookly_live_state_v2' });
    const seedAdmins =
      Array.isArray(stateDoc?.adminUsers) && stateDoc.adminUsers.length > 0
        ? stateDoc.adminUsers
        : [DEFAULT_MASTER_ADMIN];
    const ops = seedAdmins
      .filter((a) => a && a.AdminID)
      .map((a) => ({
        updateOne: {
          filter: { _id: a.AdminID },
          update: { $setOnInsert: { ...a, _id: a.AdminID } },
          upsert: true
        }
      }));
    if (ops.length > 0) {
      await col.bulkWrite(ops, { ordered: false });
    }
  }
}

export function setApiHeaders(req, res) {
  const origin = req.headers?.origin || '';
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  } else {
    res.setHeader('Access-Control-Allow-Origin', '*');
  }
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
}

export function parseJsonBody(req) {
  if (!req.body) return {};
  if (typeof req.body === 'string') {
    try {
      return JSON.parse(req.body);
    } catch {
      return {};
    }
  }
  return req.body;
}

export function sendJson(res, statusCode, payload) {
  return res.status(statusCode).json(payload);
}
