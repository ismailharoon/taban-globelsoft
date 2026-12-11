import { nextSequence } from '../_lib/mongo.js';
import { logAudit } from '../_lib/auditService.js';
import { formatNowServer, getSegmentTotalSeats } from '../_lib/pricing.js';

function httpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

export async function listSegmentsWithInventory(db) {
  const [segments, activeBookings] = await Promise.all([
    db.collection('segments').find({}).sort({ DepartureDate: 1 }).toArray(),
    db
      .collection('bookings')
      .find({ ApprovalStatus: { $nin: ['Cancelled', 'Rejected', 'Ticket Void'] } })
      .project({ SegmentIDs: 1, AirGroupSegmentID: 1, ApprovalStatus: 1, AdultCount: 1, ChildCount: 1 })
      .toArray()
  ]);

  return segments.map((s) => {
    const segId = s.AirGroupSegmentID;
    let issuedSeats = 0;
    let reservedSeats = 0;
    for (const b of activeBookings) {
      const segs = Array.isArray(b.SegmentIDs) ? b.SegmentIDs : [b.AirGroupSegmentID];
      if (!segs.includes(segId)) continue;
      const seated = (Number(b.AdultCount) || 0) + (Number(b.ChildCount) || 0);
      if (b.ApprovalStatus === 'Ticket Issued') issuedSeats += seated;
      else reservedSeats += seated;
    }
    const bookedSeats = issuedSeats + reservedSeats;
    const totalSeats = getSegmentTotalSeats(s);
    const seatsLeft = Math.max(0, totalSeats - bookedSeats);
    return {
      ...s,
      TotalSeats: totalSeats,
      BookedSeats: bookedSeats,
      IssuedSeats: issuedSeats,
      ReservedSeats: reservedSeats,
      SeatsLeft: seatsLeft,
      AvailableSeats: seatsLeft
    };
  });
}

export async function createSegmentAtomic(db, actor, payload) {
  if (!payload?.FlightNumber || !payload?.DepartureIata || !payload?.ArrivalIata) {
    throw httpError(400, 'FlightNumber, DepartureIata, and ArrivalIata are required.');
  }
  const seq = await nextSequence(db, 'segment_seq', 20001);
  const segId = payload.AirGroupSegmentID || `SEG-${seq}`;
  const nowMs = Date.now();

  const doc = {
    ...payload,
    _id: segId,
    AirGroupSegmentID: segId,
    FlightNumber: String(payload.FlightNumber).trim().toUpperCase(),
    DepartureIata: String(payload.DepartureIata).trim().toUpperCase(),
    ArrivalIata: String(payload.ArrivalIata).trim().toUpperCase(),
    TotalSeats: Number(payload.TotalSeats) || 160,
    CreatedAt: formatNowServer(),
    _updatedAtMs: nowMs
  };

  await db.collection('segments').insertOne(doc);
  await logAudit(db, {
    actor,
    action: 'SEGMENT_CREATE',
    resourceType: 'segment',
    resourceId: segId,
    summary: `Created segment ${doc.FlightNumber} (${doc.DepartureIata} -> ${doc.ArrivalIata}) on ${doc.DepartureDate || '-'}`
  });
  return doc;
}

export async function updateSegmentAtomic(db, actor, segmentId, patch) {
  const existing = await db.collection('segments').findOne({ AirGroupSegmentID: segmentId });
  if (!existing) throw httpError(404, 'Segment not found.');

  const cleanPatch = { ...patch };
  delete cleanPatch._id;
  delete cleanPatch.AirGroupSegmentID;
  cleanPatch._updatedAtMs = Date.now();

  await db.collection('segments').updateOne({ _id: existing._id }, { $set: cleanPatch });
  const updated = { ...existing, ...cleanPatch };
  await logAudit(db, {
    actor,
    action: 'SEGMENT_UPDATE',
    resourceType: 'segment',
    resourceId: segmentId,
    summary: `Updated segment ${updated.FlightNumber} (${updated.DepartureIata} -> ${updated.ArrivalIata})`
  });
  return updated;
}

export async function deleteSegmentAtomic(db, actor, segmentId) {
  const existing = await db.collection('segments').findOne({ AirGroupSegmentID: segmentId });
  if (!existing) throw httpError(404, 'Segment not found.');

  const activeCount = await db.collection('bookings').countDocuments({
    $or: [{ SegmentIDs: segmentId }, { AirGroupSegmentID: segmentId }],
    ApprovalStatus: { $nin: ['Cancelled', 'Rejected', 'Ticket Void'] }
  });
  if (activeCount > 0) {
    throw httpError(
      409,
      `Cannot delete segment ${existing.FlightNumber}: ${activeCount} active booking(s) exist on this flight.`
    );
  }

  await db.collection('segments').deleteOne({ _id: existing._id });
  await logAudit(db, {
    actor,
    action: 'SEGMENT_DELETE',
    resourceType: 'segment',
    resourceId: segmentId,
    summary: `Deleted segment ${existing.FlightNumber} (${existing.DepartureIata} -> ${existing.ArrivalIata})`,
    before: existing
  });
  return { deletedId: segmentId };
}
