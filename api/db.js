import { MongoClient } from 'mongodb';
import { initialSeedData } from '../src/data/seedData.js';

// Support any environment variable name created by Vercel MongoDB Atlas integration
const MONGO_URI =
  process.env.MONGODB_URI ||
  process.env.STORAGE_URL ||
  process.env.STORAGE_MONGODB_URI ||
  process.env.MONGODB_URL ||
  process.env.DATABASE_URL;

const DB_NAME = process.env.MONGODB_DB || 'bookly_ota_db';
const COLLECTION_NAME = 'portal_state';
const STATE_DOC_ID = 'bookly_live_state_v2';

const DEFAULT_MASTER_ADMIN = {
  AdminID: 'ADM-MASTER',
  LoginID: 'shamil_zafar',
  PassCode:
    'sha256$d4e5f6a7b8c90123$0391b59337a448298bf00cbfecdaa914abad46ae81f70699699b3db853a4285a',
  FullName: 'Shamil Zafar',
  Email: 'info@kynexasoft.com',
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

let cachedClient = null;
let cachedDb = null;

async function getDatabase() {
  if (!MONGO_URI) {
    throw new Error(
      'MongoDB connection string not found in environment variables (expected MONGODB_URI or STORAGE_URL).'
    );
  }
  if (cachedClient && cachedDb) {
    return cachedDb;
  }
  const client = new MongoClient(MONGO_URI, {
    maxPoolSize: 10,
    serverSelectionTimeoutMS: 8000
  });
  await client.connect();
  const db = client.db(DB_NAME);
  cachedClient = client;
  cachedDb = db;
  return db;
}

const BACKUP_COLLECTION = 'portal_state_backups';
const BACKUP_INTERVAL_MS = 30 * 60 * 1000; // Auto-snapshot every 30 minutes
const MAX_BACKUPS = 48; // Keep 24 hours of rolling snapshots

const BOOKING_STATUS_RANK = {
  Pending: 1,
  Approved: 2,
  'Ticket Issued': 3,
  'Ticket Void': 4,
  Cancelled: 4,
  Rejected: 4
};

function formatServerNow() {
  return new Date().toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true
  });
}

// Server-side Sub-Agent PNR auto-expiry (never rely on stale client tabs to push expiries)
function expireStaleSubAgentBookings(bookings = []) {
  const nowMs = Date.now();
  let changed = false;
  const next = (Array.isArray(bookings) ? bookings : []).map((b) => {
    if (!b || !b.SubCompanyID || b.SubCompanyID === 'DIRECT') return b;
    if (
      b.ApprovalStatus === 'Ticket Issued' ||
      b.ApprovalStatus === 'Cancelled' ||
      b.ApprovalStatus === 'Rejected' ||
      b.ApprovalStatus === 'Ticket Void'
    ) {
      return b;
    }
    if (!b.PnrExpiresAt) return b;
    const expMs = new Date(b.PnrExpiresAt).getTime();
    if (!isNaN(expMs) && nowMs >= expMs) {
      changed = true;
      return {
        ...b,
        ApprovalStatus: 'Cancelled',
        VoidLoginID: 'SYSTEM (PNR EXPIRED)',
        VoidDateTime: formatServerNow(),
        VoidReason: 'Auto-cancelled: PNR expiry time elapsed before ticket issuance',
        _updatedAtMs: nowMs
      };
    }
    return b;
  });
  return { bookings: next, changed };
}

// Merge incoming array with existing DB array by primary key with per-record timestamp protection
// so a stale browser tab can NEVER overwrite a newer edited or issued record.
function mergeArrayByKey(
  existingArr = [],
  incomingArr,
  idKey,
  deletedSet,
  appendOnly = false,
  isBookings = false
) {
  if (!Array.isArray(incomingArr)) {
    return Array.isArray(existingArr) ? existingArr : [];
  }
  const existingList = Array.isArray(existingArr) ? existingArr : [];
  const existingById = new Map();
  for (const item of existingList) {
    if (item && item[idKey]) existingById.set(item[idKey], item);
  }

  const incomingIds = new Set();
  const mergedIncoming = [];

  for (const inc of incomingArr) {
    if (!inc || !inc[idKey]) continue;
    const id = inc[idKey];
    if (deletedSet.has(id)) continue;
    incomingIds.add(id);

    const ex = existingById.get(id);
    if (!ex) {
      mergedIncoming.push(inc);
      continue;
    }

    const exTs = Number(ex._updatedAtMs) || 0;
    const incTs = Number(inc._updatedAtMs) || 0;

    // 1. Strict stale-timestamp guard: older client copy can never overwrite newer server record
    if (exTs > 0 && incTs < exTs) {
      mergedIncoming.push(ex);
      continue;
    }

    // 2. Booking status downgrade guard when timestamps are equal or missing on legacy records
    if (isBookings && incTs <= exTs) {
      const exRank = BOOKING_STATUS_RANK[ex.ApprovalStatus] || 0;
      const incRank = BOOKING_STATUS_RANK[inc.ApprovalStatus] || 0;
      if (exRank > incRank) {
        mergedIncoming.push(ex);
        continue;
      }
      if (exTs > 0 && incTs === exTs) {
        mergedIncoming.push(ex);
        continue;
      }
    }

    mergedIncoming.push(inc);
  }

  const preservedConcurrent = existingList.filter((item) => {
    const id = item && item[idKey];
    if (!id) return false;
    if (deletedSet.has(id)) return false;
    if (incomingIds.has(id)) return false;
    if (appendOnly) return true;
    return true;
  });

  return [...mergedIncoming, ...preservedConcurrent];
}

// Rolling automatic snapshot backup in MongoDB Atlas (every 30 mins, keeps latest 48 snapshots)
async function maybeSaveBackupSnapshot(db, state) {
  try {
    const backupCol = db.collection(BACKUP_COLLECTION);
    const latest = await backupCol.find({}, { projection: { createdAtMs: 1 } }).sort({ createdAtMs: -1 }).limit(1).toArray();
    const nowMs = Date.now();
    if (latest.length > 0 && nowMs - (Number(latest[0].createdAtMs) || 0) < BACKUP_INTERVAL_MS) {
      return;
    }
    await backupCol.insertOne({
      createdAtMs: nowMs,
      createdAt: new Date(nowMs).toISOString(),
      bookingsCount: (state.bookings || []).length,
      segmentsCount: (state.segments || []).length,
      state
    });
    const oldDocs = await backupCol
      .find({}, { projection: { _id: 1 } })
      .sort({ createdAtMs: -1 })
      .skip(MAX_BACKUPS)
      .toArray();
    if (oldDocs.length > 0) {
      await backupCol.deleteMany({ _id: { $in: oldDocs.map((d) => d._id) } });
    }
  } catch (err) {
    console.warn('Backup snapshot warning:', err.message);
  }
}

// Sync normalized collections in MongoDB for enterprise reporting, backup, and scalability
async function syncNormalizedCollections(db, state, deletedSet) {
  try {
    const syncCol = async (colName, items = [], idKey) => {
      const col = db.collection(colName);
      if (deletedSet.size > 0) {
        await col.deleteMany({ _id: { $in: Array.from(deletedSet) } });
      }
      if (!Array.isArray(items) || items.length === 0) return;
      const ops = items
        .filter((it) => it && it[idKey])
        .map((it) => ({
          updateOne: {
            filter: { _id: it[idKey] },
            update: { $set: { ...it, _id: it[idKey], updatedAt: state.updatedAt } },
            upsert: true
          }
        }));
      if (ops.length > 0) {
        await col.bulkWrite(ops, { ordered: false });
      }
    };

    await Promise.all([
      syncCol('segments', state.segments, 'AirGroupSegmentID'),
      syncCol('sub_agents', state.subAgents, 'SubCompanyID'),
      syncCol('bookings', state.bookings, 'AirGroupBookingID'),
      syncCol('credit_transactions', state.creditTransactions, 'TransactionID'),
      syncCol('admin_users', state.adminUsers, 'AdminID')
    ]);
  } catch (syncErr) {
    console.warn('Normalized collection sync warning:', syncErr.message);
  }
}

async function loadOrInitState(collection, db) {
  let doc = await collection.findOne({ _id: STATE_DOC_ID });
  if (!doc) {
    const fresh = {
      _id: STATE_DOC_ID,
      airports: initialSeedData.airports || [],
      airlines: initialSeedData.airlines || [],
      suppliers: initialSeedData.suppliers || [],
      segments: [],
      flights: [],
      subAgents: [],
      bookings: [],
      creditTransactions: [],
      adminUsers: [DEFAULT_MASTER_ADMIN],
      _deletedIds: [],
      updatedAt: new Date().toISOString()
    };
    await collection.insertOne(fresh);
    // Clean old testing records from normalized collections on fresh production state initialization
    if (db) {
      try {
        await Promise.all([
          db.collection('segments').deleteMany({}),
          db.collection('sub_agents').deleteMany({}),
          db.collection('bookings').deleteMany({}),
          db.collection('credit_transactions').deleteMany({}),
          db.collection('admin_users').deleteMany({})
        ]);
        await db.collection('admin_users').insertOne({
          ...DEFAULT_MASTER_ADMIN,
          _id: DEFAULT_MASTER_ADMIN.AdminID,
          updatedAt: fresh.updatedAt
        });
      } catch {}
    }
    doc = fresh;
  }
  return doc;
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  try {
    const db = await getDatabase();
    const collection = db.collection(COLLECTION_NAME);

    if (req.method === 'GET') {
      const state = await loadOrInitState(collection, db);
      const { bookings: checkedBookings, changed: expiredAny } = expireStaleSubAgentBookings(
        state.bookings || []
      );
      if (expiredAny) {
        const nowIso = new Date().toISOString();
        await collection.updateOne(
          { _id: STATE_DOC_ID },
          { $set: { bookings: checkedBookings, updatedAt: nowIso } }
        );
        state.bookings = checkedBookings;
        state.updatedAt = nowIso;
      }
      return res.status(200).json({
        ok: true,
        state: {
          airports: initialSeedData.airports,
          airlines: state.airlines || initialSeedData.airlines || [],
          suppliers: state.suppliers || initialSeedData.suppliers || [],
          segments: state.segments || [],
          flights: state.flights || [],
          subAgents: state.subAgents || [],
          bookings: state.bookings || [],
          creditTransactions: state.creditTransactions || [],
          adminUsers: state.adminUsers || [],
          _deletedIds: state._deletedIds || [],
          updatedAt: state.updatedAt
        }
      });
    }

    if (req.method === 'POST' || req.method === 'PUT') {
      const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
      const current = await loadOrInitState(collection, db);

      const combinedDeletedIds = Array.from(
        new Set([...(current._deletedIds || []), ...(Array.isArray(body._deletedIds) ? body._deletedIds : [])])
      ).slice(-500);
      const deletedSet = new Set(combinedDeletedIds);

      const mergedBookingsRaw = mergeArrayByKey(
        current.bookings,
        body.bookings,
        'AirGroupBookingID',
        deletedSet,
        false,
        true
      );
      const { bookings: finalBookings } = expireStaleSubAgentBookings(mergedBookingsRaw);

      const nextState = {
        airports: initialSeedData.airports,
        airlines: Array.isArray(body.airlines) ? body.airlines : current.airlines || initialSeedData.airlines,
        suppliers: Array.isArray(body.suppliers) ? body.suppliers : current.suppliers || initialSeedData.suppliers,
        segments: mergeArrayByKey(current.segments, body.segments, 'AirGroupSegmentID', deletedSet),
        flights: mergeArrayByKey(current.flights, body.flights, 'AirGroupID', deletedSet),
        subAgents: mergeArrayByKey(current.subAgents, body.subAgents, 'SubCompanyID', deletedSet),
        bookings: finalBookings,
        creditTransactions: mergeArrayByKey(
          current.creditTransactions,
          body.creditTransactions,
          'TransactionID',
          deletedSet,
          true
        ),
        adminUsers: mergeArrayByKey(current.adminUsers, body.adminUsers, 'AdminID', deletedSet),
        _deletedIds: combinedDeletedIds,
        updatedAt: new Date().toISOString()
      };

      await collection.updateOne(
        { _id: STATE_DOC_ID },
        { $set: nextState },
        { upsert: true }
      );

      // Mirror records into dedicated MongoDB collections & take periodic backup snapshot
      await Promise.all([
        syncNormalizedCollections(db, nextState, deletedSet),
        maybeSaveBackupSnapshot(db, nextState)
      ]);

      return res.status(200).json({
        ok: true,
        state: nextState
      });
    }

    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  } catch (err) {
    console.error('MongoDB API Error:', err);
    return res.status(500).json({
      ok: false,
      error: err.message || 'Database connection error'
    });
  }
}
