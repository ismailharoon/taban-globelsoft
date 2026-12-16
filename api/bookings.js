import { getDatabase, setApiHeaders, parseJsonBody, sendJson } from './_lib/mongo.js';
import { requireLiveAuth, requireLiveAdmin } from './_lib/jwtService.js';
import {
  listBookings,
  createBookingAtomic,
  issueTicketAtomic,
  updateBookingStatusAtomic,
  addPassengerAtomic,
  updatePassengerAtomic,
  deletePassengerAtomic,
  updateBookingDetailsAtomic,
  deleteBookingAtomic
} from './_services/bookingService.js';
import { emitBookingRealtime, emitWalletRealtime } from './_lib/realtimeService.js';

export default async function handler(req, res) {
  setApiHeaders(req, res);
  if (req.method === 'OPTIONS') return res.status(200).end();

  try {
    const db = await getDatabase();

    // GET /api/bookings -> list bookings (supports ?page=1&limit=30; Sub-Agents scoped to own SubCompanyID)
    if (req.method === 'GET') {
      const actor = await requireLiveAuth(db, req, res);
      if (!actor) return;
      const result = await listBookings(db, actor, req.query || {});
      if (result && result.paginated) {
        return sendJson(res, 200, {
          ok: true,
          page: result.page,
          limit: result.limit,
          total: result.total,
          totalPages: result.totalPages,
          counts: result.counts,
          count: result.bookings.length,
          bookings: result.bookings
        });
      }
      return sendJson(res, 200, { ok: true, count: result.length, bookings: result });
    }

    // POST /api/bookings -> create booking OR perform atomic booking/passenger action
    if (req.method === 'POST') {
      const body = parseJsonBody(req);
      const action = String(body.action || 'create').toLowerCase();

      if (action === 'create') {
        const actor = await requireLiveAuth(db, req, res);
        if (!actor) return;
        const booking = await createBookingAtomic(db, actor, body);
        await emitBookingRealtime(db, 'booking-created', booking);
        return sendJson(res, 201, { ok: true, booking });
      }

      if (action === 'issue') {
        const actor = await requireLiveAuth(db, req, res);
        if (!actor) return;
        if (actor.SubCompanyID === 'ADMIN' && !(await requireLiveAdmin(db, req, res, 'bookingActions'))) return;
        const result = await issueTicketAtomic(db, actor, body.bookingId);
        await emitBookingRealtime(db, 'booking-updated', result.booking);
        if (result.subAgent) {
          await emitWalletRealtime(result.subAgent.SubCompanyID, result.subAgent, result.transaction || null);
        }
        return sendJson(res, 200, { ok: true, ...result });
      }

      if (action === 'approve') {
        const actor = await requireLiveAdmin(db, req, res, 'bookingActions');
        if (!actor) return;
        const result = await updateBookingStatusAtomic(db, actor, body.bookingId, 'Approved');
        await emitBookingRealtime(db, 'booking-updated', result.booking);
        return sendJson(res, 200, { ok: true, ...result });
      }

      if (action === 'reject') {
        const actor = await requireLiveAdmin(db, req, res, 'bookingActions');
        if (!actor) return;
        const result = await updateBookingStatusAtomic(
          db,
          actor,
          body.bookingId,
          'Rejected',
          body.reason || ''
        );
        await emitBookingRealtime(db, 'booking-updated', result.booking);
        if (result.subAgent) {
          await emitWalletRealtime(result.subAgent.SubCompanyID, result.subAgent, result.transaction || null);
        }
        return sendJson(res, 200, { ok: true, ...result });
      }

      if (action === 'void') {
        const actor = await requireLiveAdmin(db, req, res, 'bookingActions');
        if (!actor) return;
        const result = await updateBookingStatusAtomic(
          db,
          actor,
          body.bookingId,
          'Ticket Void',
          body.reason || ''
        );
        await emitBookingRealtime(db, 'booking-updated', result.booking);
        if (result.subAgent) {
          await emitWalletRealtime(result.subAgent.SubCompanyID, result.subAgent, result.transaction || null);
        }
        return sendJson(res, 200, { ok: true, ...result });
      }

      if (action === 'cancel') {
        const actor = await requireLiveAuth(db, req, res);
        if (!actor) return;
        if (actor.SubCompanyID === 'ADMIN' && !(await requireLiveAdmin(db, req, res, 'bookingActions'))) return;
        const result = await updateBookingStatusAtomic(
          db,
          actor,
          body.bookingId,
          'Cancelled',
          body.reason || ''
        );
        await emitBookingRealtime(db, 'booking-updated', result.booking);
        if (result.subAgent) {
          await emitWalletRealtime(result.subAgent.SubCompanyID, result.subAgent, result.transaction || null);
        }
        return sendJson(res, 200, { ok: true, ...result });
      }

      if (action === 'add-passenger') {
        const actor = await requireLiveAdmin(db, req, res, 'bookingActions');
        if (!actor) return;
        const result = await addPassengerAtomic(db, actor, body.bookingId, body.passenger);
        await emitBookingRealtime(db, 'booking-updated', result.booking);
        if (result.subAgent) {
          await emitWalletRealtime(result.subAgent.SubCompanyID, result.subAgent, result.transaction || null);
        }
        return sendJson(res, 200, { ok: true, ...result });
      }

      if (action === 'update-passenger') {
        const actor = await requireLiveAdmin(db, req, res, 'bookingActions');
        if (!actor) return;
        const booking = await updatePassengerAtomic(
          db,
          actor,
          body.bookingId,
          body.passengerId,
          body.passenger
        );
        await emitBookingRealtime(db, 'booking-updated', booking);
        return sendJson(res, 200, { ok: true, booking });
      }

      if (action === 'delete-passenger') {
        const actor = await requireLiveAdmin(db, req, res, 'bookingActions');
        if (!actor) return;
        const result = await deletePassengerAtomic(db, actor, body.bookingId, body.passengerId);
        await emitBookingRealtime(db, 'booking-updated', result.booking);
        if (result.subAgent) {
          await emitWalletRealtime(result.subAgent.SubCompanyID, result.subAgent, result.transaction || null);
        }
        return sendJson(res, 200, { ok: true, ...result });
      }

      if (action === 'update-booking') {
        const actor = await requireLiveAdmin(db, req, res, 'bookingActions');
        if (!actor) return;
        const booking = await updateBookingDetailsAtomic(db, actor, body.bookingId, body.patch || {});
        await emitBookingRealtime(db, 'booking-updated', booking);
        return sendJson(res, 200, { ok: true, booking });
      }

      if (action === 'delete-booking') {
        const actor = await requireLiveAdmin(db, req, res, 'bookingActions');
        if (!actor) return;
        const existingBeforeDelete = await db.collection('bookings').findOne({
          AirGroupBookingID: body.bookingId
        });
        const result = await deleteBookingAtomic(db, actor, body.bookingId);
        if (existingBeforeDelete) {
          await emitBookingRealtime(db, 'booking-deleted', existingBeforeDelete);
        }
        return sendJson(res, 200, { ok: true, ...result });
      }

      return sendJson(res, 400, { ok: false, error: `Unknown booking action: ${action}` });
    }

    return sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
  } catch (err) {
    const code = err.statusCode || 500;
    return sendJson(res, code, { ok: false, error: err.message || 'Booking service error.' });
  }
}
