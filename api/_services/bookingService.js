import { nextSequence } from '../_lib/mongo.js';
import { logAudit } from '../_lib/auditService.js';
import {
  formatNowServer,
  generatePnrServer,
  isSegmentOpenForBookingServer,
  calculateSegmentBookedSeats,
  getSegmentTotalSeats,
  calculateSegmentPassengerTotalServer,
  expireSubAgentBookingsQuery
} from '../_lib/pricing.js';

function httpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

// Auto-expire any overdue Sub-Agent unissued bookings directly in MongoDB
export async function runServerPnrExpiry(db) {
  const nowMs = Date.now();
  const expired = await db
    .collection('bookings')
    .find(expireSubAgentBookingsQuery())
    .toArray();
  if (expired.length === 0) return 0;

  const ids = expired.map((b) => b._id);
  await db.collection('bookings').updateMany(
    { _id: { $in: ids } },
    {
      $set: {
        ApprovalStatus: 'Cancelled',
        VoidLoginID: 'SYSTEM (PNR EXPIRED)',
        VoidDateTime: formatNowServer(),
        VoidReason: 'Auto-cancelled: PNR expiry time elapsed before ticket issuance',
        _updatedAtMs: nowMs
      }
    }
  );
  return expired.length;
}

export async function listBookings(db, actor, query = {}) {
  await runServerPnrExpiry(db);
  const filter = {};
  const isSubAgent = actor.SubCompanyID && actor.SubCompanyID !== 'ADMIN';

  if (isSubAgent) {
    filter.SubCompanyID = actor.SubCompanyID;
  } else if (query.subCompanyId && query.subCompanyId !== 'ALL') {
    filter.SubCompanyID = query.subCompanyId;
  }

  if (query.status && query.status !== 'All') {
    filter.ApprovalStatus = query.status;
  }
  if (query.segmentId) {
    filter.$or = [{ SegmentIDs: query.segmentId }, { AirGroupSegmentID: query.segmentId }];
  }
  if (query.pnr) {
    filter.PNR = String(query.pnr).trim().toUpperCase();
  }

  return db
    .collection('bookings')
    .find(filter)
    .sort({ CreatedAtIso: -1, _updatedAtMs: -1 })
    .toArray();
}

export async function createBookingAtomic(db, actor, payload) {
  await runServerPnrExpiry(db);
  const isSubAgent = actor.SubCompanyID && actor.SubCompanyID !== 'ADMIN';

  const {
    SegmentIDs = [],
    TripType = 'One Way',
    EmailAddress,
    MobileNumber,
    Remarks,
    Passengers = [],
    ExpectedTotalPrice,
    BookingChannelName = 'Bookly POS Search'
  } = payload || {};

  if (!Array.isArray(SegmentIDs) || SegmentIDs.length === 0) {
    throw httpError(400, 'Please select at least one Flight Segment to book.');
  }
  if (!Array.isArray(Passengers) || Passengers.length === 0) {
    throw httpError(400, 'Please add at least one passenger.');
  }

  const segments = await db
    .collection('segments')
    .find({ AirGroupSegmentID: { $in: SegmentIDs } })
    .toArray();

  // Preserve requested leg order
  const selectedSegments = SegmentIDs.map((id) =>
    segments.find((s) => s.AirGroupSegmentID === id)
  ).filter(Boolean);

  if (selectedSegments.length !== SegmentIDs.length) {
    throw httpError(404, 'One or more selected flight segments were not found.');
  }

  const adults = Passengers.filter((p) => (p.PassengerType || 'Adult') === 'Adult').length;
  const children = Passengers.filter((p) => p.PassengerType === 'Child').length;
  const infants = Passengers.filter((p) => p.PassengerType === 'Infant').length;
  const seatedNeeded = adults + children;

  if (isSubAgent && seatedNeeded > 10) {
    throw httpError(
      400,
      'Sub-Agents can book a maximum of 10 passengers (Adults + Children) per booking.'
    );
  }

  // Live seat count & 5:00 PM day-before cutoff check directly against MongoDB
  const activeBookings = await db
    .collection('bookings')
    .find({
      $or: [{ SegmentIDs: { $in: SegmentIDs } }, { AirGroupSegmentID: { $in: SegmentIDs } }],
      ApprovalStatus: { $nin: ['Cancelled', 'Rejected', 'Ticket Void'] }
    })
    .toArray();

  const isRoundTrip = TripType === 'Round Trip';
  let totalPrice = 0;

  for (const seg of selectedSegments) {
    if (isSubAgent && !isSegmentOpenForBookingServer(seg)) {
      throw httpError(
        400,
        `Booking closed for ${seg.FlightNumber} (${seg.DepartureIata} -> ${seg.ArrivalIata}). Bookings close at 5:00 PM the day before departure.`
      );
    }
    const bookedSeats = calculateSegmentBookedSeats(seg.AirGroupSegmentID, activeBookings);
    const totalSeats = getSegmentTotalSeats(seg);
    const seatsLeft = Math.max(0, totalSeats - bookedSeats);
    if (seatsLeft < seatedNeeded) {
      throw httpError(
        409,
        `Only ${seatsLeft} seat(s) left on ${seg.FlightNumber} (${seg.DepartureIata} -> ${seg.ArrivalIata}). Cannot book ${seatedNeeded} seats.`
      );
    }
    totalPrice += calculateSegmentPassengerTotalServer(
      seg,
      adults,
      children,
      infants,
      isRoundTrip,
      bookedSeats
    ).total;
  }

  if (
    ExpectedTotalPrice !== undefined &&
    Number(ExpectedTotalPrice) > 0 &&
    Number(ExpectedTotalPrice) !== totalPrice
  ) {
    throw httpError(
      409,
      `Fare updated to PKR ${totalPrice.toLocaleString('en-US')} based on live seat availability. Please review and confirm again.`
    );
  }

  const agent = isSubAgent
    ? await db.collection('sub_agents').findOne({ SubCompanyID: actor.SubCompanyID })
    : null;

  const resolvedCompanyId = isSubAgent ? actor.SubCompanyID : 'DIRECT';
  const resolvedCompanyName = isSubAgent
    ? agent?.CompanyName || actor.SubCompanyName || 'Partner Agency'
    : 'MAIN OFFICE';

  const firstSeg = selectedSegments[0];
  const lastSeg = selectedSegments[selectedSegments.length - 1];
  const airlineCode = firstSeg.OperatingAirline || firstSeg.MarketingAirline || 'HH';

  // Collision-free sequential BookingID + unique PNR
  const seqNum = await nextSequence(db, 'booking_seq', 200001);
  const bookingId = `BK-${seqNum}`;

  let pnr = generatePnrServer(airlineCode);
  for (let tries = 0; tries < 8; tries++) {
    const exists = await db.collection('bookings').findOne({ PNR: pnr }, { projection: { _id: 1 } });
    if (!exists) break;
    pnr = generatePnrServer(airlineCode);
  }

  const nowDate = new Date();
  const nowMs = nowDate.getTime();
  const pnrExpiryHours = Math.max(1, Number(firstSeg.PnrExpiryHours) || 2);
  const pnrExpiresDate = isSubAgent ? new Date(nowMs + pnrExpiryHours * 3600000) : null;
  const pnrExpiresAt = pnrExpiresDate ? pnrExpiresDate.toISOString() : '';

  const formattedPassengers = Passengers.map((p, idx) => {
    const paxType = p.PassengerType || 'Adult';
    const rawTitle = String(p.Title || (paxType === 'Infant' ? 'INF' : paxType === 'Child' ? 'MSTR' : 'MR')).trim().toUpperCase();
    const title = paxType === 'Adult' && rawTitle === 'MISS' ? 'MS' : rawTitle;
    return {
      PassengerID: p.PassengerID || `PAX-${nowMs}-${idx + 1}`,
      PassengerType: paxType,
      Title: title,
      FirstName: String(p.FirstName || 'NTBA').trim().toUpperCase(),
      LastName: String(p.LastName || 'NTBA').trim().toUpperCase(),
      PersianFirstName: String(p.PersianFirstName || p.FirstName || '').trim(),
      PersianLastName: String(p.PersianLastName || p.LastName || '').trim(),
      Gender:
        p.Gender ||
        (title === 'MRS' || title === 'MS' || title === 'MISS' ? 'Female' : 'Male'),
      DOB: p.DOB || (paxType === 'Infant' ? '2025-01-01' : paxType === 'Child' ? '2018-01-01' : '1990-01-01'),
      Nationality: String(p.Nationality || 'PAK').trim().toUpperCase(),
      PassportNumber: String(p.PassportNumber || '').trim().toUpperCase(),
      PassportIssueDate: p.PassportIssueDate || '2024-01-01',
      PassportExpiryDate: p.PassportExpiryDate || '2030-01-01',
      TicketNumber: ''
    };
  });

  const flightTitle =
    selectedSegments.length > 1
      ? `${firstSeg.FlightNumber} • ${firstSeg.DepartureIata} ⇄ ${lastSeg.ArrivalIata} (${TripType})`
      : `${firstSeg.FlightNumber} • ${firstSeg.DepartureIata} → ${firstSeg.ArrivalIata}`;

  const newBooking = {
    _id: bookingId,
    AirGroupBookingID: bookingId,
    AirGroupID: `POS-${bookingId}`,
    SegmentIDs: selectedSegments.map((s) => s.AirGroupSegmentID),
    AirGroupSegmentID: firstSeg.AirGroupSegmentID,
    FlightTitle: flightTitle,
    FlightCategory: firstSeg.FlightClass || 'Economy',
    TripType,
    SubCompanyID: resolvedCompanyId,
    SubCompanyName: resolvedCompanyName,
    BookedByLoginID: actor.LoginID,
    BookingChannelName,
    PNR: pnr,
    PNR_AIRLINE: firstSeg.FlightNumber || pnr,
    ValidatingCarrierName: firstSeg.OperatingAirlineName || 'Taban Airlines',
    ApprovalStatus: 'Pending',
    AdultCount: adults,
    ChildCount: children,
    InfantCount: infants,
    TotalPrice: totalPrice,
    PnrExpiryHours: isSubAgent ? pnrExpiryHours : 0,
    PnrExpiresAt: pnrExpiresAt,
    CreatedAtIso: nowDate.toISOString(),
    BookingTimeLimit: pnrExpiresDate
      ? pnrExpiresDate.toLocaleString('en-GB', {
          day: '2-digit',
          month: 'short',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          hour12: true
        })
      : firstSeg.DepartureDate
      ? String(firstSeg.DepartureDate).replace('T', ' ')
      : '-',
    ApprovalLoginID: '',
    ApprovalDateTime: '',
    VoidLoginID: '',
    VoidDateTime: '',
    VoidReason: '',
    EmailAddress: EmailAddress || agent?.Email || actor.Email || 'bookings@bookly.com',
    MobileNumber: MobileNumber || agent?.MobileNumber || actor.Phone || '',
    Remarks: Remarks || '',
    TimeStamp: formatNowServer(),
    Passengers: formattedPassengers,
    _updatedAtMs: nowMs
  };

  await db.collection('bookings').insertOne(newBooking);

  await logAudit(db, {
    actor,
    action: 'BOOKING_CREATE',
    resourceType: 'booking',
    resourceId: bookingId,
    summary: `Created PNR ${pnr} (${flightTitle}, ${adults}A/${children}C/${infants}I, PKR ${totalPrice})`,
    after: { PNR: pnr, ApprovalStatus: 'Pending', TotalPrice: totalPrice, paxCount: formattedPassengers.length }
  });

  return newBooking;
}

export async function issueTicketAtomic(db, actor, bookingId) {
  const booking = await db.collection('bookings').findOne({ AirGroupBookingID: bookingId });
  if (!booking) throw httpError(404, 'Booking not found.');

  const isSubAgent = actor.SubCompanyID && actor.SubCompanyID !== 'ADMIN';
  if (isSubAgent && booking.SubCompanyID !== actor.SubCompanyID) {
    throw httpError(403, 'Forbidden. You can only issue your own agency bookings.');
  }
  if (booking.ApprovalStatus === 'Ticket Issued') {
    throw httpError(400, 'Ticket is already issued.');
  }
  if (['Cancelled', 'Rejected', 'Ticket Void'].includes(booking.ApprovalStatus)) {
    throw httpError(400, 'Cannot issue a cancelled, rejected, or voided booking.');
  }

  const nowMs = Date.now();
  const isAgentBooking = Boolean(booking.SubCompanyID && booking.SubCompanyID !== 'DIRECT');

  if (isAgentBooking) {
    if (booking.PnrExpiresAt) {
      const expMs = new Date(booking.PnrExpiresAt).getTime();
      if (!isNaN(expMs) && nowMs >= expMs) {
        await runServerPnrExpiry(db);
        throw httpError(400, 'PNR has expired and cannot be issued.');
      }
    }
    const fare = Number(booking.TotalPrice) || 0;
    // Atomic conditional wallet deduction: only succeeds if CreditLimitBalance >= fare
    const agUpdate = await db.collection('sub_agents').findOneAndUpdate(
      { SubCompanyID: booking.SubCompanyID, CreditLimitBalance: { $gte: fare } },
      { $inc: { CreditLimitBalance: -fare }, $set: { _updatedAtMs: nowMs } },
      { returnDocument: 'after' }
    );
    const updatedAgent = agUpdate?.value !== undefined ? agUpdate.value : agUpdate;
    if (!updatedAgent) {
      const agCheck = await db.collection('sub_agents').findOne({ SubCompanyID: booking.SubCompanyID });
      const curBal = Number(agCheck?.CreditLimitBalance) || 0;
      throw httpError(
        400,
        `Insufficient credit balance. Required PKR ${fare.toLocaleString('en-US')}, available PKR ${curBal.toLocaleString('en-US')}.`
      );
    }

    const txnSeq = await nextSequence(db, 'txn_seq', 100001);
    const newBal = Number(updatedAgent.CreditLimitBalance) || 0;
    await db.collection('credit_transactions').insertOne({
      _id: `TXN-${txnSeq}`,
      TransactionID: `TXN-${txnSeq}`,
      SubCompanyID: booking.SubCompanyID,
      SubCompanyName: updatedAgent.CompanyName || booking.SubCompanyName,
      Type: 'DEBIT',
      Amount: fare,
      PreviousBalance: newBal + fare,
      CurrentBalance: newBal,
      ReferencePNR: booking.PNR,
      Description: `SALE - PNR ${booking.PNR} (${booking.FlightTitle})`,
      CreatedBy: actor.LoginID,
      Date: formatNowServer(),
      createdAtMs: nowMs
    });
  }

  // Assign collision-free sequential 13-digit Ticket Numbers
  const updatedPassengers = [];
  for (const p of booking.Passengers || []) {
    const tkt = p.TicketNumber
      ? p.TicketNumber
      : String(await nextSequence(db, 'ticket_seq', 7400000100001));
    updatedPassengers.push({ ...p, TicketNumber: tkt });
  }

  const approvalDt = formatNowServer();
  const updated = {
    ...booking,
    ApprovalStatus: 'Ticket Issued',
    ApprovalLoginID: actor.LoginID,
    ApprovalDateTime: approvalDt,
    Passengers: updatedPassengers,
    _updatedAtMs: nowMs
  };

  await db.collection('bookings').updateOne(
    { _id: booking._id },
    {
      $set: {
        ApprovalStatus: 'Ticket Issued',
        ApprovalLoginID: actor.LoginID,
        ApprovalDateTime: approvalDt,
        Passengers: updatedPassengers,
        _updatedAtMs: nowMs
      }
    }
  );

  await logAudit(db, {
    actor,
    action: 'BOOKING_ISSUE',
    resourceType: 'booking',
    resourceId: bookingId,
    summary: `Issued PNR ${booking.PNR} (${updatedPassengers.length} pax, PKR ${booking.TotalPrice})`,
    before: { ApprovalStatus: booking.ApprovalStatus },
    after: { ApprovalStatus: 'Ticket Issued', paxCount: updatedPassengers.length }
  });

  return updated;
}

export async function updateBookingStatusAtomic(db, actor, bookingId, nextStatus, reason = '') {
  const booking = await db.collection('bookings').findOne({ AirGroupBookingID: bookingId });
  if (!booking) throw httpError(404, 'Booking not found.');

  const isSubAgent = actor.SubCompanyID && actor.SubCompanyID !== 'ADMIN';
  if (isSubAgent) {
    if (nextStatus !== 'Cancelled' || booking.SubCompanyID !== actor.SubCompanyID) {
      throw httpError(403, 'Forbidden.');
    }
    if (booking.ApprovalStatus === 'Ticket Issued') {
      throw httpError(400, 'Issued tickets cannot be cancelled by Sub-Agent. Contact Admin to Void.');
    }
  }

  const nowMs = Date.now();
  const setPatch = { ApprovalStatus: nextStatus, _updatedAtMs: nowMs };

  if (nextStatus === 'Approved') {
    setPatch.ApprovalLoginID = actor.LoginID;
    setPatch.ApprovalDateTime = formatNowServer();
  } else if (nextStatus === 'Ticket Void' || nextStatus === 'Cancelled' || nextStatus === 'Rejected') {
    setPatch.VoidLoginID = actor.LoginID;
    setPatch.VoidDateTime = formatNowServer();
    setPatch.VoidReason = reason || `${nextStatus} by ${actor.LoginID}`;

    // Refund wallet if voiding an already Issued Sub-Agent booking
    if (
      nextStatus === 'Ticket Void' &&
      booking.ApprovalStatus === 'Ticket Issued' &&
      booking.SubCompanyID &&
      booking.SubCompanyID !== 'DIRECT'
    ) {
      const fare = Number(booking.TotalPrice) || 0;
      const agUpdate = await db.collection('sub_agents').findOneAndUpdate(
        { SubCompanyID: booking.SubCompanyID },
        { $inc: { CreditLimitBalance: fare }, $set: { _updatedAtMs: nowMs } },
        { returnDocument: 'after' }
      );
      const updatedAgent = agUpdate?.value !== undefined ? agUpdate.value : agUpdate;
      const newBal = Number(updatedAgent?.CreditLimitBalance) || 0;
      const txnSeq = await nextSequence(db, 'txn_seq', 100001);
      await db.collection('credit_transactions').insertOne({
        _id: `TXN-${txnSeq}`,
        TransactionID: `TXN-${txnSeq}`,
        SubCompanyID: booking.SubCompanyID,
        SubCompanyName: updatedAgent?.CompanyName || booking.SubCompanyName,
        Type: 'CREDIT',
        Amount: fare,
        PreviousBalance: newBal - fare,
        CurrentBalance: newBal,
        ReferencePNR: booking.PNR,
        Description: `REFUND (VOID) - PNR ${booking.PNR}`,
        CreatedBy: actor.LoginID,
        Date: formatNowServer(),
        createdAtMs: nowMs
      });
    }
  }

  await db.collection('bookings').updateOne({ _id: booking._id }, { $set: setPatch });

  await logAudit(db, {
    actor,
    action: `BOOKING_${nextStatus.toUpperCase().replace(/\s+/g, '_')}`,
    resourceType: 'booking',
    resourceId: bookingId,
    summary: `Changed PNR ${booking.PNR} from ${booking.ApprovalStatus} to ${nextStatus}`,
    before: { ApprovalStatus: booking.ApprovalStatus },
    after: { ApprovalStatus: nextStatus, reason }
  });

  return { ...booking, ...setPatch };
}

export async function addPassengerAtomic(db, actor, bookingId, paxData) {
  const booking = await db.collection('bookings').findOne({ AirGroupBookingID: bookingId });
  if (!booking) throw httpError(404, 'Booking not found.');
  if (['Cancelled', 'Rejected', 'Ticket Void'].includes(booking.ApprovalStatus)) {
    throw httpError(400, 'Cannot add passengers to a cancelled, rejected, or voided PNR.');
  }

  const firstName = String(paxData?.FirstName || '').trim().toUpperCase();
  const lastName = String(paxData?.LastName || '').trim().toUpperCase();
  const passportNo = String(paxData?.PassportNumber || '').trim().toUpperCase();
  if (!firstName || !lastName) throw httpError(400, 'First Name and Last Name are required.');
  if (!passportNo) throw httpError(400, 'Passport Number is required.');

  const paxType = paxData?.PassengerType || 'Adult';
  const rawTitle = String(paxData?.Title || (paxType === 'Infant' ? 'INF' : paxType === 'Child' ? 'MSTR' : 'MR')).trim().toUpperCase();
  const title = paxType === 'Adult' && rawTitle === 'MISS' ? 'MS' : rawTitle;

  const segIds =
    Array.isArray(booking.SegmentIDs) && booking.SegmentIDs.length > 0
      ? booking.SegmentIDs
      : [booking.AirGroupSegmentID].filter(Boolean);

  if (paxType !== 'Infant' && segIds.length > 0) {
    const segs = await db.collection('segments').find({ AirGroupSegmentID: { $in: segIds } }).toArray();
    const activeBookings = await db
      .collection('bookings')
      .find({
        $or: [{ SegmentIDs: { $in: segIds } }, { AirGroupSegmentID: { $in: segIds } }],
        ApprovalStatus: { $nin: ['Cancelled', 'Rejected', 'Ticket Void'] }
      })
      .toArray();
    for (const seg of segs) {
      const booked = calculateSegmentBookedSeats(seg.AirGroupSegmentID, activeBookings);
      const left = Math.max(0, getSegmentTotalSeats(seg) - booked);
      if (left < 1) {
        throw httpError(
          409,
          `No seats left on ${seg.FlightNumber} (${seg.DepartureIata} -> ${seg.ArrivalIata}).`
        );
      }
    }
  }

  const nowMs = Date.now();
  const ticketNo =
    String(paxData?.TicketNumber || '').trim() ||
    (booking.ApprovalStatus === 'Ticket Issued'
      ? String(await nextSequence(db, 'ticket_seq', 7400000100001))
      : '');

  const newPax = {
    PassengerID: `PAX-${nowMs}-${Math.floor(10 + Math.random() * 89)}`,
    PassengerType: paxType,
    Title: title,
    FirstName: firstName,
    LastName: lastName,
    PersianFirstName: firstName,
    PersianLastName: lastName,
    Gender: paxData?.Gender || 'Male',
    DOB: paxData?.DOB || (paxType === 'Infant' ? '2025-01-01' : paxType === 'Child' ? '2018-01-01' : '1990-01-01'),
    Nationality: String(paxData?.Nationality || 'PAK').trim().toUpperCase(),
    PassportNumber: passportNo,
    PassportIssueDate: paxData?.PassportIssueDate || '2024-01-01',
    PassportExpiryDate: paxData?.PassportExpiryDate || '2030-01-01',
    TicketNumber: ticketNo
  };

  const nextPassengers = [...(booking.Passengers || []), newPax];
  const adt = nextPassengers.filter((p) => p.PassengerType === 'Adult').length;
  const cnn = nextPassengers.filter((p) => p.PassengerType === 'Child').length;
  const inf = nextPassengers.filter((p) => p.PassengerType === 'Infant').length;

  const oldSeated = (Number(booking.AdultCount) || 0) + (Number(booking.ChildCount) || 0);
  const newSeated = adt + cnn;
  let nextTotal = Number(booking.TotalPrice) || 0;
  if (oldSeated > 0 && newSeated !== oldSeated && nextTotal > 0) {
    nextTotal = Math.round((nextTotal / oldSeated) * newSeated);
  }

  const patch = {
    Passengers: nextPassengers,
    AdultCount: adt,
    ChildCount: cnn,
    InfantCount: inf,
    TotalPrice: nextTotal,
    _updatedAtMs: nowMs
  };
  await db.collection('bookings').updateOne({ _id: booking._id }, { $set: patch });

  await logAudit(db, {
    actor,
    action: 'PAX_ADD',
    resourceType: 'booking',
    resourceId: bookingId,
    summary: `Added ${firstName} ${lastName} (${paxType}) to PNR ${booking.PNR}`,
    after: { PassengerID: newPax.PassengerID, PassportNumber: passportNo, TicketNumber: ticketNo }
  });

  return { ...booking, ...patch };
}

export async function updatePassengerAtomic(db, actor, bookingId, passengerId, paxData) {
  const booking = await db.collection('bookings').findOne({ AirGroupBookingID: bookingId });
  if (!booking) throw httpError(404, 'Booking not found.');

  const idx = (booking.Passengers || []).findIndex((p) => p.PassengerID === passengerId);
  if (idx === -1) throw httpError(404, 'Passenger not found in this PNR.');

  const prevPax = booking.Passengers[idx];
  const nextPax = { ...prevPax, ...paxData, PassengerID: passengerId };
  if (nextPax.PassengerType === 'Adult' && nextPax.Title === 'MISS') {
    nextPax.Title = 'MS';
  }

  const nextPassengers = [...booking.Passengers];
  nextPassengers[idx] = nextPax;
  const nowMs = Date.now();
  const patch = {
    Passengers: nextPassengers,
    AdultCount: nextPassengers.filter((p) => p.PassengerType === 'Adult').length,
    ChildCount: nextPassengers.filter((p) => p.PassengerType === 'Child').length,
    InfantCount: nextPassengers.filter((p) => p.PassengerType === 'Infant').length,
    _updatedAtMs: nowMs
  };

  await db.collection('bookings').updateOne({ _id: booking._id }, { $set: patch });

  await logAudit(db, {
    actor,
    action: 'PAX_UPDATE',
    resourceType: 'booking',
    resourceId: bookingId,
    summary: `Updated passenger ${nextPax.FirstName} ${nextPax.LastName} on PNR ${booking.PNR}`,
    before: prevPax,
    after: nextPax
  });

  return { ...booking, ...patch };
}

export async function deletePassengerAtomic(db, actor, bookingId, passengerId) {
  const booking = await db.collection('bookings').findOne({ AirGroupBookingID: bookingId });
  if (!booking) throw httpError(404, 'Booking not found.');
  if ((booking.Passengers || []).length <= 1) {
    throw httpError(
      400,
      'Cannot remove the only passenger in a booking. Cancel or Void the booking instead.'
    );
  }

  const removed = (booking.Passengers || []).find((p) => p.PassengerID === passengerId);
  if (!removed) throw httpError(404, 'Passenger not found in this PNR.');

  const nextPassengers = (booking.Passengers || []).filter((p) => p.PassengerID !== passengerId);
  const adt = nextPassengers.filter((p) => p.PassengerType === 'Adult').length;
  const cnn = nextPassengers.filter((p) => p.PassengerType === 'Child').length;
  const inf = nextPassengers.filter((p) => p.PassengerType === 'Infant').length;

  const oldSeated = (Number(booking.AdultCount) || 0) + (Number(booking.ChildCount) || 0);
  const newSeated = adt + cnn;
  const oldTotal = Number(booking.TotalPrice) || 0;
  let nextTotal = oldTotal;
  if (oldSeated > 0 && newSeated !== oldSeated && oldTotal > 0) {
    nextTotal = Math.round((oldTotal / oldSeated) * newSeated);
  }

  const nowMs = Date.now();
  const patch = {
    Passengers: nextPassengers,
    AdultCount: adt,
    ChildCount: cnn,
    InfantCount: inf,
    TotalPrice: nextTotal,
    _updatedAtMs: nowMs
  };
  await db.collection('bookings').updateOne({ _id: booking._id }, { $set: patch });

  // Refund wallet delta if already Issued for a Sub-Agent
  if (
    booking.ApprovalStatus === 'Ticket Issued' &&
    booking.SubCompanyID &&
    booking.SubCompanyID !== 'DIRECT' &&
    oldTotal > nextTotal
  ) {
    const diff = oldTotal - nextTotal;
    await db.collection('sub_agents').updateOne(
      { SubCompanyID: booking.SubCompanyID },
      { $inc: { CreditLimitBalance: diff }, $set: { _updatedAtMs: nowMs } }
    );
  }

  await logAudit(db, {
    actor,
    action: 'PAX_DELETE',
    resourceType: 'booking',
    resourceId: bookingId,
    summary: `Removed ${removed.FirstName} ${removed.LastName} from PNR ${booking.PNR}`,
    before: removed
  });

  return { ...booking, ...patch };
}

export async function updateBookingDetailsAtomic(db, actor, bookingId, patch) {
  const booking = await db.collection('bookings').findOne({ AirGroupBookingID: bookingId });
  if (!booking) throw httpError(404, 'Booking not found.');

  const allowed = {};
  for (const key of ['PNR', 'PNR_AIRLINE', 'EmailAddress', 'MobileNumber', 'Remarks', 'BookingTimeLimit', 'TotalPrice']) {
    if (patch && patch[key] !== undefined) allowed[key] = patch[key];
  }
  allowed._updatedAtMs = Date.now();

  await db.collection('bookings').updateOne({ _id: booking._id }, { $set: allowed });
  await logAudit(db, {
    actor,
    action: 'BOOKING_UPDATE',
    resourceType: 'booking',
    resourceId: bookingId,
    summary: `Updated booking details on PNR ${booking.PNR}`,
    after: allowed
  });
  return { ...booking, ...allowed };
}

export async function deleteBookingAtomic(db, actor, bookingId) {
  const booking = await db.collection('bookings').findOne({ AirGroupBookingID: bookingId });
  if (!booking) throw httpError(404, 'Booking not found.');

  await db.collection('bookings').deleteOne({ _id: booking._id });
  await logAudit(db, {
    actor,
    action: 'BOOKING_DELETE',
    resourceType: 'booking',
    resourceId: bookingId,
    summary: `Deleted PNR ${booking.PNR} (${booking.ApprovalStatus})`,
    before: { PNR: booking.PNR, ApprovalStatus: booking.ApprovalStatus, TotalPrice: booking.TotalPrice }
  });
  return { deletedId: bookingId };
}
