// Shared server-side aviation pricing, seat availability, and cutoff rules
export function formatNowServer() {
  return new Date().toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true
  });
}

export function generatePnrServer(prefix = 'HH') {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = String(prefix || 'HH').slice(0, 2).toUpperCase();
  for (let i = 0; i < 4; i++) {
    out += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return out;
}

export function isSegmentOpenForBookingServer(seg, nowMs = Date.now()) {
  if (!seg || !seg.DepartureDate) return true;
  const datePart = String(seg.DepartureDate).slice(0, 10);
  const parts = datePart.split('-').map(Number);
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return true;
  const [year, month, day] = parts;
  // Cutoff: 1 day before flight date at 5:00 PM (17:00)
  const cutoffMs = new Date(year, month - 1, day - 1, 17, 0, 0, 0).getTime();
  return nowMs < cutoffMs;
}

export function calculateSegmentBookedSeats(segId, activeBookings = []) {
  return activeBookings.reduce((sum, b) => {
    if (
      !b ||
      b.ApprovalStatus === 'Cancelled' ||
      b.ApprovalStatus === 'Rejected' ||
      b.ApprovalStatus === 'Ticket Void'
    ) {
      return sum;
    }
    const segs = Array.isArray(b.SegmentIDs) ? b.SegmentIDs : [b.AirGroupSegmentID];
    if (!segs.includes(segId)) return sum;
    return sum + (Number(b.AdultCount) || 0) + (Number(b.ChildCount) || 0);
  }, 0);
}

export function getSegmentTotalSeats(seg) {
  const tierSeats = [1, 2, 3, 4, 5].map((k) => Number(seg?.[`Tier${k}Seats`]) || 0);
  const sumTiers = tierSeats.reduce((a, b) => a + b, 0);
  return Number(seg?.TotalSeats) > 0 ? Number(seg.TotalSeats) : sumTiers;
}

export function calculateSegmentPassengerTotalServer(
  seg,
  adults = 1,
  children = 0,
  infants = 0,
  isRoundTrip = false,
  bookedSeatsOverride = null
) {
  if (!seg) return { total: 0, adtTotal: 0, cnnTotal: 0, infTotal: 0 };

  const adtCount = Number(adults) || 0;
  const cnnCount = Number(children) || 0;
  const infCount = Number(infants) || 0;

  const tierSeats = [1, 2, 3, 4, 5].map((k) => Number(seg[`Tier${k}Seats`]) || 0);
  const hasTiers = tierSeats.reduce((a, b) => a + b, 0) > 0;

  const getTierFares = (tierNum) => {
    const pfx = `Tier${tierNum}`;
    const owAdt = Number(seg[`${pfx}AdultPrice`]) || Number(seg.AdultPrice) || 0;
    const owCnn = Number(seg[`${pfx}ChildPrice`]) || Number(seg.ChildPrice) || 0;
    const owInf = Number(seg[`${pfx}InfantPrice`]) || Number(seg.InfantPrice) || 0;
    if (!isRoundTrip) return { adt: owAdt, cnn: owCnn, inf: owInf };
    return {
      adt: Number(seg[`${pfx}ReturnAdultPrice`]) || Number(seg.ReturnAdultPrice) || owAdt,
      cnn: Number(seg[`${pfx}ReturnChildPrice`]) || Number(seg.ReturnChildPrice) || owCnn,
      inf: Number(seg[`${pfx}ReturnInfantPrice`]) || Number(seg.ReturnInfantPrice) || owInf
    };
  };

  if (!hasTiers) {
    const adtUnit = isRoundTrip
      ? Number(seg.ReturnAdultPrice) || Number(seg.AdultPrice) || 0
      : Number(seg.AdultPrice) || 0;
    const cnnUnit = isRoundTrip
      ? Number(seg.ReturnChildPrice) || Number(seg.ChildPrice) || 0
      : Number(seg.ChildPrice) || 0;
    const infUnit = isRoundTrip
      ? Number(seg.ReturnInfantPrice) || Number(seg.InfantPrice) || 0
      : Number(seg.InfantPrice) || 0;
    const adtTotal = adtCount * adtUnit;
    const cnnTotal = cnnCount * cnnUnit;
    const infTotal = infCount * infUnit;
    return { total: adtTotal + cnnTotal + infTotal, adtTotal, cnnTotal, infTotal };
  }

  let booked =
    bookedSeatsOverride !== null
      ? Number(bookedSeatsOverride) || 0
      : Number(seg.BookedSeats) || 0;
  const tierForSeatIndex = (idx) => {
    let cum = 0;
    for (let k = 0; k < 5; k++) {
      cum += tierSeats[k];
      if (tierSeats[k] > 0 && idx < cum) return k + 1;
    }
    for (let k = 4; k >= 0; k--) {
      if (tierSeats[k] > 0) return k + 1;
    }
    return 1;
  };

  let adtTotal = 0;
  let cnnTotal = 0;
  for (let i = 0; i < adtCount; i++) {
    adtTotal += getTierFares(tierForSeatIndex(booked)).adt;
    booked++;
  }
  for (let i = 0; i < cnnCount; i++) {
    cnnTotal += getTierFares(tierForSeatIndex(booked)).cnn;
    booked++;
  }
  const infTier = tierForSeatIndex(Math.max(0, booked - 1));
  const infTotal = infCount * getTierFares(infTier).inf;

  return { total: adtTotal + cnnTotal + infTotal, adtTotal, cnnTotal, infTotal };
}

export function expireSubAgentBookingsQuery() {
  return {
    SubCompanyID: { $exists: true, $nin: ['', 'DIRECT', null] },
    ApprovalStatus: { $nin: ['Ticket Issued', 'Cancelled', 'Rejected', 'Ticket Void'] },
    PnrExpiresAt: { $exists: true, $ne: '', $lte: new Date().toISOString() }
  };
}
