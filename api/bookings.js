import { getDatabase, setApiHeaders, parseJsonBody, sendJson } from './_lib/mongo.js';
import { requireAuth, requireAdmin } from './_lib/jwtService.js';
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

export default async function handler(req, res) {
  setApiHeaders(req, res);
  if (req.method === 'OPTIONS') return res.status(200).end();

  try {
    const db = await getDatabase();

    // GET /api/bookings -> list bookings (Sub-Agents strictly scoped to own SubCompanyID)
    if (req.method === 'GET') {
      const actor = requireAuth(req, res);
      if (!actor) return;
      const bookings = await listBookings(db, actor, req.query || {});
      return sendJson(res, 200, { ok: true, count: bookings.length, bookings });
    }

    // POST /api/bookings -> create booking OR perform atomic booking/passenger action
    if (req.method === 'POST') {
      const body = parseJsonBody(req);
      const action = String(body.action || 'create').toLowerCase();

      if (action === 'create') {
        const actor = requireAuth(req, res);
        if (!actor) return;
        const booking = await createBookingAtomic(db, actor, body);
        return sendJson(res, 201, { ok: true, booking });
      }

      if (action === 'issue') {
        const actor = requireAuth(req, res);
        if (!actor) return;
        if (actor.SubCompanyID === 'ADMIN' && !requireAdmin(req, res, 'bookingActions')) return;
        const booking = await issueTicketAtomic(db, actor, body.bookingId);
        return sendJson(res, 200, { ok: true, booking });
      }

      if (action === 'approve') {
        const actor = requireAdmin(req, res, 'bookingActions');
        if (!actor) return;
        const booking = await updateBookingStatusAtomic(db, actor, body.bookingId, 'Approved');
        return sendJson(res, 200, { ok: true, booking });
      }

      if (action === 'reject') {
        const actor = requireAdmin(req, res, 'bookingActions');
        if (!actor) return;
        const booking = await updateBookingStatusAtomic(
          db,
          actor,
          body.bookingId,
          'Rejected',
          body.reason || ''
        );
        return sendJson(res, 200, { ok: true, booking });
      }

      if (action === 'void') {
        const actor = requireAdmin(req, res, 'bookingActions');
        if (!actor) return;
        const booking = await updateBookingStatusAtomic(
          db,
          actor,
          body.bookingId,
          'Ticket Void',
          body.reason || ''
        );
        return sendJson(res, 200, { ok: true, booking });
      }

      if (action === 'cancel') {
        const actor = requireAuth(req, res);
        if (!actor) return;
        if (actor.SubCompanyID === 'ADMIN' && !requireAdmin(req, res, 'bookingActions')) return;
        const booking = await updateBookingStatusAtomic(
          db,
          actor,
          body.bookingId,
          'Cancelled',
          body.reason || ''
        );
        return sendJson(res, 200, { ok: true, booking });
      }

      if (action === 'add-passenger') {
        const actor = requireAdmin(req, res, 'bookingActions');
        if (!actor) return;
        const booking = await addPassengerAtomic(db, actor, body.bookingId, body.passenger);
        return sendJson(res, 200, { ok: true, booking });
      }

      if (action === 'update-passenger') {
        const actor = requireAdmin(req, res, 'bookingActions');
        if (!actor) return;
        const booking = await updatePassengerAtomic(
          db,
          actor,
          body.bookingId,
          body.passengerId,
          body.passenger
        );
        return sendJson(res, 200, { ok: true, booking });
      }

      if (action === 'delete-passenger') {
        const actor = requireAdmin(req, res, 'bookingActions');
        if (!actor) return;
        const booking = await deletePassengerAtomic(db, actor, body.bookingId, body.passengerId);
        return sendJson(res, 200, { ok: true, booking });
      }

      if (action === 'update-booking') {
        const actor = requireAdmin(req, res, 'bookingActions');
        if (!actor) return;
        const booking = await updateBookingDetailsAtomic(db, actor, body.bookingId, body.patch || {});
        return sendJson(res, 200, { ok: true, booking });
      }

      if (action === 'delete-booking') {
        const actor = requireAdmin(req, res, 'bookingActions');
        if (!actor) return;
        const result = await deleteBookingAtomic(db, actor, body.bookingId);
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
