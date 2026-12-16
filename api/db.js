import { initialSeedData } from '../src/data/seedData.js';
import { getDatabase, ensureAdminBootstrap, setApiHeaders, sendJson } from './_lib/mongo.js';
import { requireLiveAuth } from './_lib/jwtService.js';
import { runServerPnrExpiry } from './_services/bookingService.js';
import { listSegmentsWithInventory } from './_services/segmentService.js';
import { getPublicRealtimeConfig } from './_lib/realtimeService.js';

function stripSecrets(item) {
  if (!item) return item;
  const { PassCode, TwoFactorSecret, ...safe } = item;
  if (Array.isArray(safe.Users)) {
    safe.Users = safe.Users.map(({ PassCode: _p, TwoFactorSecret: _s, ...u }) => u);
  }
  return safe;
}

// One-time safe migration helper: if normalized collections are empty on an existing DB,
// hydrate them cleanly from portal_state without touching existing normalized records.
async function ensureNormalizedCollections(db) {
  await ensureAdminBootstrap(db);
  const segCount = await db.collection('segments').countDocuments();
  const bkgCount = await db.collection('bookings').countDocuments();
  if (segCount > 0 || bkgCount > 0) return;

  const legacy = await db.collection('portal_state').findOne({ _id: 'bookly_live_state_v2' });
  if (!legacy) return;

  const seedCol = async (colName, arr, idKey) => {
    if (!Array.isArray(arr) || arr.length === 0) return;
    const ops = arr
      .filter((x) => x && x[idKey])
      .map((x) => ({
        updateOne: {
          filter: { _id: x[idKey] },
          update: { $setOnInsert: { ...x, _id: x[idKey] } },
          upsert: true
        }
      }));
    if (ops.length > 0) await db.collection(colName).bulkWrite(ops, { ordered: false });
  };

  await Promise.all([
    seedCol('segments', legacy.segments, 'AirGroupSegmentID'),
    seedCol('flights', legacy.flights, 'AirGroupID'),
    seedCol('sub_agents', legacy.subAgents, 'SubCompanyID'),
    seedCol('bookings', legacy.bookings, 'AirGroupBookingID'),
    seedCol('credit_transactions', legacy.creditTransactions, 'TransactionID')
  ]);
}

export default async function handler(req, res) {
  setApiHeaders(req, res);
  if (req.method === 'OPTIONS') return res.status(200).end();

  try {
    const db = await getDatabase();
    await ensureNormalizedCollections(db);

    // Strictly require valid JWT + live active account status
    const actor = await requireLiveAuth(db, req, res);
    if (!actor) return;

    if (req.method === 'GET') {
      await runServerPnrExpiry(db);

      const isSubAgent = Boolean(actor.SubCompanyID && actor.SubCompanyID !== 'ADMIN');
      const isMaster = actor.Role === 'Master Admin' || actor.AccountType === 'Master Admin';

      const [segmentsWithInv, flights, subAgents, bookings, creditTransactions, adminUsers] =
        await Promise.all([
          listSegmentsWithInventory(db),
          db.collection('flights').find({}).toArray(),
          db
            .collection('sub_agents')
            .find(isSubAgent ? { SubCompanyID: actor.SubCompanyID } : {})
            .toArray(),
          db
            .collection('bookings')
            .find(isSubAgent ? { SubCompanyID: actor.SubCompanyID } : {})
            .sort({ CreatedAtIso: -1, _updatedAtMs: -1 })
            .toArray(),
          db
            .collection('credit_transactions')
            .find(isSubAgent ? { SubCompanyID: actor.SubCompanyID } : {})
            .sort({ createdAtMs: -1 })
            .toArray(),
          isMaster
            ? db.collection('admin_users').find({}).toArray()
            : isSubAgent
            ? Promise.resolve([])
            : db.collection('admin_users').find({ LoginID: actor.LoginID }).toArray()
        ]);

      // For Sub-Agents, bookings[] only contains their own agency's PNRs.
      // Attach ExternalBookedSeats (other agencies' + admin's active seats) so client-side
      // seat availability and dynamic slab pricing always match true global inventory without leaking other PNRs.
      const segments = segmentsWithInv.map((s) => {
        if (!isSubAgent) {
          return { ...s, ExternalBookedSeats: 0 };
        }
        const segId = s.AirGroupSegmentID;
        let myBooked = 0;
        for (const b of bookings) {
          if (
            b.ApprovalStatus === 'Cancelled' ||
            b.ApprovalStatus === 'Rejected' ||
            b.ApprovalStatus === 'Ticket Void'
          ) {
            continue;
          }
          const segIds = Array.isArray(b.SegmentIDs) ? b.SegmentIDs : [b.AirGroupSegmentID];
          if (segIds.includes(segId)) {
            myBooked += (Number(b.AdultCount) || 0) + (Number(b.ChildCount) || 0);
          }
        }
        return {
          ...s,
          ExternalBookedSeats: Math.max(0, (Number(s.BookedSeats) || 0) - myBooked)
        };
      });

      return sendJson(res, 200, {
        ok: true,
        realtime: getPublicRealtimeConfig(),
        state: {
          airports: initialSeedData.airports,
          airlines: initialSeedData.airlines || [],
          suppliers: initialSeedData.suppliers || [],
          segments,
          flights,
          subAgents: subAgents.map(stripSecrets),
          bookings,
          creditTransactions,
          adminUsers: adminUsers.map(stripSecrets),
          updatedAt: new Date().toISOString()
        }
      });
    }

    // Legacy full-blob PUT /api/db is permanently retired to prevent stale-tab overwrites
    return sendJson(res, 410, {
      ok: false,
      error:
        'Full-database PUT /api/db is retired. Use atomic domain endpoints (/api/bookings, /api/segments, /api/sub-agents, /api/admins).'
    });
  } catch (err) {
    console.error('API /api/db Error:', err);
    return sendJson(res, 500, { ok: false, error: err.message || 'Database error.' });
  }
}
