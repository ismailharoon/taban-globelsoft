import Pusher from 'pusher';
import { getSegmentTotalSeats } from './pricing.js';

let cachedPusher = null;

function getPusherClient() {
  const appId = process.env.PUSHER_APP_ID;
  const key = process.env.PUSHER_KEY;
  const secret = process.env.PUSHER_SECRET;
  const cluster = process.env.PUSHER_CLUSTER || 'ap2';
  if (!appId || !key || !secret) return null;
  if (!cachedPusher) {
    cachedPusher = new Pusher({
      appId: String(appId).trim(),
      key: String(key).trim(),
      secret: String(secret).trim(),
      cluster: String(cluster).trim(),
      useTLS: true
    });
  }
  return cachedPusher;
}

export function getPublicRealtimeConfig() {
  const key = String(process.env.PUSHER_KEY || '').trim();
  const cluster = String(process.env.PUSHER_CLUSTER || 'ap2').trim();
  const enabled = Boolean(process.env.PUSHER_APP_ID && key && process.env.PUSHER_SECRET);
  return { enabled, key: enabled ? key : '', cluster };
}

export function authorizePusherChannel(socketId, channelName, actor) {
  const pusher = getPusherClient();
  if (!pusher) {
    const err = new Error('Realtime service is not configured.');
    err.statusCode = 503;
    throw err;
  }
  if (!socketId || !channelName) {
    const err = new Error('Missing socket_id or channel_name.');
    err.statusCode = 400;
    throw err;
  }

  const isAdmin = Boolean(actor && (!actor.SubCompanyID || actor.SubCompanyID === 'ADMIN'));
  const ch = String(channelName).trim();

  let allowed = false;
  if (ch === 'private-inventory') {
    allowed = true;
  } else if (ch === 'private-admins') {
    allowed = isAdmin;
  } else if (ch.startsWith('private-agent-')) {
    const targetAgencyId = ch.slice('private-agent-'.length);
    allowed = Boolean(targetAgencyId && (isAdmin || actor.SubCompanyID === targetAgencyId));
  }

  if (!allowed) {
    const err = new Error('Forbidden realtime channel.');
    err.statusCode = 403;
    throw err;
  }

  return pusher.authorizeChannel(String(socketId), ch);
}

async function safeTriggerBatch(events = []) {
  const pusher = getPusherClient();
  if (!pusher || !Array.isArray(events) || events.length === 0) return;
  try {
    // Pusher triggerBatch accepts max 10 events per HTTP call
    for (let i = 0; i < events.length; i += 10) {
      await pusher.triggerBatch(events.slice(i, i + 10));
    }
  } catch (err) {
    // Never block or fail a booking/mutation if Pusher has a transient hiccup
    console.error('[Realtime] Pusher trigger failed:', err?.message || err);
  }
}

async function computeSegmentsInventorySnapshot(db, segmentIds = []) {
  const uniqueIds = [...new Set((segmentIds || []).filter(Boolean))];
  if (!db || uniqueIds.length === 0) return [];

  const [segs, activeBookings] = await Promise.all([
    db.collection('segments').find({ AirGroupSegmentID: { $in: uniqueIds } }).toArray(),
    db
      .collection('bookings')
      .find({
        $or: [
          { SegmentIDs: { $in: uniqueIds } },
          { AirGroupSegmentID: { $in: uniqueIds } }
        ],
        ApprovalStatus: { $nin: ['Cancelled', 'Rejected', 'Ticket Void'] }
      })
      .project({ SegmentIDs: 1, AirGroupSegmentID: 1, ApprovalStatus: 1, AdultCount: 1, ChildCount: 1 })
      .toArray()
  ]);

  return segs.map((s) => {
    const segId = s.AirGroupSegmentID;
    let issuedSeats = 0;
    let reservedSeats = 0;
    for (const b of activeBookings) {
      const ids = Array.isArray(b.SegmentIDs) ? b.SegmentIDs : [b.AirGroupSegmentID];
      if (!ids.includes(segId)) continue;
      const seated = (Number(b.AdultCount) || 0) + (Number(b.ChildCount) || 0);
      if (b.ApprovalStatus === 'Ticket Issued') issuedSeats += seated;
      else reservedSeats += seated;
    }
    const bookedSeats = issuedSeats + reservedSeats;
    const totalSeats = getSegmentTotalSeats(s);
    const seatsLeft = Math.max(0, totalSeats - bookedSeats);
    return {
      AirGroupSegmentID: segId,
      TotalSeats: totalSeats,
      BookedSeats: bookedSeats,
      IssuedSeats: issuedSeats,
      ReservedSeats: reservedSeats,
      SeatsLeft: seatsLeft
    };
  });
}

function stripBookingForWire(booking) {
  if (!booking) return null;
  // Keep payload compact (Pusher single-message limit is 10KB; omit redundant nested Segments array
  // since frontend computeEnriched() re-attaches Segments from dbState.segments automatically)
  const { Segments, ...compact } = booking;
  return compact;
}

export async function emitBookingRealtime(db, eventName, booking, affectedSegmentIds = []) {
  const pusher = getPusherClient();
  if (!pusher) return;

  const events = [];
  const compactBooking = stripBookingForWire(booking);
  const segIds =
    affectedSegmentIds.length > 0
      ? affectedSegmentIds
      : Array.isArray(booking?.SegmentIDs)
      ? booking.SegmentIDs
      : booking?.AirGroupSegmentID
      ? [booking.AirGroupSegmentID]
      : [];

  if (compactBooking) {
    const payload =
      eventName === 'booking-deleted'
        ? { bookingId: compactBooking.AirGroupBookingID, pnr: compactBooking.PNR }
        : { booking: compactBooking };

    // If booking has huge passenger list (>8KB), send lightweight refresh hint instead of exceeding Pusher 10KB cap
    const serializedLen = Buffer.byteLength(JSON.stringify(payload), 'utf8');
    const safeEventName = serializedLen > 9000 ? 'booking-sync-required' : eventName;
    const safePayload =
      serializedLen > 9000
        ? { bookingId: compactBooking.AirGroupBookingID, pnr: compactBooking.PNR }
        : payload;

    events.push({
      channel: 'private-admins',
      name: safeEventName,
      data: safePayload
    });

    if (compactBooking.SubCompanyID && compactBooking.SubCompanyID !== 'DIRECT' && compactBooking.SubCompanyID !== 'ADMIN') {
      events.push({
        channel: `private-agent-${compactBooking.SubCompanyID}`,
        name: safeEventName,
        data: safePayload
      });
    }
  }

  if (segIds.length > 0) {
    const snapshots = await computeSegmentsInventorySnapshot(db, segIds);
    if (snapshots.length > 0) {
      events.push({
        channel: 'private-inventory',
        name: 'inventory-updated',
        data: { segments: snapshots }
      });
    }
  }

  await safeTriggerBatch(events);
}

export async function emitSegmentRealtime(eventName, segment) {
  if (!segment) return;
  const data =
    eventName === 'segment-deleted'
      ? { segmentId: segment.AirGroupSegmentID || segment.deletedId }
      : { segment };
  await safeTriggerBatch([
    {
      channel: 'private-inventory',
      name: eventName,
      data
    }
  ]);
}

function stripAgentSecrets(agent) {
  if (!agent) return null;
  const { PassCode, TwoFactorSecret, ...safe } = agent;
  if (Array.isArray(safe.Users)) {
    safe.Users = safe.Users.map(({ PassCode: _p, TwoFactorSecret: _s, ...u }) => u);
  }
  return safe;
}

export async function emitWalletRealtime(subCompanyId, subAgent, transaction = null) {
  if (!subCompanyId) return;
  const data = {
    subCompanyId,
    subAgent: stripAgentSecrets(subAgent),
    transaction
  };
  const events = [
    { channel: 'private-admins', name: 'wallet-updated', data },
    { channel: `private-agent-${subCompanyId}`, name: 'wallet-updated', data }
  ];
  await safeTriggerBatch(events);
}
