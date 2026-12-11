import React, { createContext, useContext, useState, useCallback, useEffect, useRef } from 'react';
import { initialSeedData } from '../data/seedData';
import {
  hashPassword,
  verifyPassword,
  isPasswordHashed,
  validateStrongPassword,
  generateTotpSecret,
  deriveDefaultTotpSecret,
  verifyTotpToken,
  buildOtpAuthUri
} from '../utils/security';
import { getPassengerAgeError } from '../utils/passengerAge';

const PortalContext = createContext(null);
const STORAGE_KEY = 'bookly_live_db_v2';

export const ALL_ADMIN_PERMISSIONS = {
  dashboard: true,
  searchFlight: true,
  bookings: true,
  bookingActions: true,
  segments: true,
  flights: true,
  subAgents: true
};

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
  Permissions: { ...ALL_ADMIN_PERMISSIONS },
  Created: 'System Default'
};

// Purge any old demo/testing storage keys so existing browsers immediately see a fresh state
try {
  localStorage.removeItem('taban_executive_db_v1');
  localStorage.removeItem('taban_executive_db_v2');
  localStorage.removeItem('ota_portal_clean_v1');
  localStorage.removeItem('bookly_prod_db_v1');
} catch {}

function formatNow() {
  const d = new Date();
  return d.toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true
  });
}

function generatePNR(prefix = 'PN') {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = (prefix || 'PN').slice(0, 2).toUpperCase();
  for (let i = 0; i < 4; i++) {
    out += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return out;
}

function loadLocalDb() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.bookings)) return parsed;
    }
  } catch (e) {
    console.warn('Failed to parse local DB, seeding fresh state:', e);
  }
  const fresh = JSON.parse(JSON.stringify(initialSeedData));
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(fresh));
  } catch {}
  return fresh;
}

export function getLocalTodayYmd(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getSegmentDepartureYmd(seg) {
  const rawDate = String(seg?.DepartureDate || '').trim();
  const isoMatch = rawDate.match(/^(\d{4})-(\d{2})-(\d{2})(?:$|[T\s])/);
  const displayMatch = rawDate.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:$|\s)/);
  const year = Number(isoMatch?.[1] || displayMatch?.[3]);
  const month = Number(isoMatch?.[2] || displayMatch?.[2]);
  const day = Number(isoMatch?.[3] || displayMatch?.[1]);
  if (!year || !month || !day) return null;

  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) {
    return null;
  }
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function isSegmentFlown(seg, now = new Date()) {
  const departureYmd = getSegmentDepartureYmd(seg);
  return Boolean(departureYmd && departureYmd < getLocalTodayYmd(now));
}

export function sortSegmentsChronological(list = []) {
  const pkAirports = ['KHI', 'LHE', 'ISB', 'PEW', 'MUX', 'SKT', 'UET'];
  return [...list].sort((a, b) => {
    const da = getSegmentDepartureYmd(a) || '9999-99-99';
    const db = getSegmentDepartureYmd(b) || '9999-99-99';
    if (da !== db) return da.localeCompare(db);
    const aFromPk = pkAirports.includes(String(a?.DepartureIata || '').toUpperCase()) ? 0 : 1;
    const bFromPk = pkAirports.includes(String(b?.DepartureIata || '').toUpperCase()) ? 0 : 1;
    if (aFromPk !== bFromPk) return aFromPk - bFromPk;
    return String(a?.DepartureDate || '').localeCompare(String(b?.DepartureDate || ''));
  });
}

export function isSegmentOpenForBooking(seg, nowMs = Date.now()) {
  if (!seg || !seg.DepartureDate) return true;
  const datePart = String(seg.DepartureDate).slice(0, 10);
  const parts = datePart.split('-').map(Number);
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return true;
  const [year, month, day] = parts;
  // Cutoff: 1 day before flight date at 5:00 PM (17:00 local time)
  const cutoffMs = new Date(year, month - 1, day - 1, 17, 0, 0, 0).getTime();
  return nowMs < cutoffMs;
}

export function calculateSegmentPassengerTotal(
  seg,
  adults = 1,
  children = 0,
  infants = 0,
  isRoundTrip = false
) {
  if (!seg) return { adtTotal: 0, cnnTotal: 0, infTotal: 0, total: 0, adtUnit: 0, cnnUnit: 0, infUnit: 0 };

  const adtCount = Number(adults) || 0;
  const cnnCount = Number(children) || 0;
  const infCount = Number(infants) || 0;

  const t1 = Number(seg.Tier1Seats) || 0;
  const t2 = Number(seg.Tier2Seats) || 0;
  const t3 = Number(seg.Tier3Seats) || 0;
  const t4 = Number(seg.Tier4Seats) || 0;
  const t5 = Number(seg.Tier5Seats) || 0;
  const tierSeats = [t1, t2, t3, t4, t5];
  const hasTiers = tierSeats.reduce((a, b) => a + b, 0) > 0;

  const getTierFares = (tierNum) => {
    if (!hasTiers) {
      const adt =
        isRoundTrip && Number(seg.ReturnAdultPrice) > 0
          ? Number(seg.ReturnAdultPrice)
          : Number(seg.AdultPrice) || 0;
      const cnn =
        isRoundTrip && Number(seg.ReturnChildPrice) > 0
          ? Number(seg.ReturnChildPrice)
          : Number(seg.ChildPrice) || 0;
      const inf =
        isRoundTrip && Number(seg.ReturnInfantPrice) > 0
          ? Number(seg.ReturnInfantPrice)
          : Number(seg.InfantPrice) || 0;
      return { adt, cnn, inf };
    }
    const prefix = `Tier${tierNum}`;
    const oneWayAdt = Number(seg[`${prefix}AdultPrice`] ?? seg.AdultPrice) || 0;
    const oneWayCnn = Number(seg[`${prefix}ChildPrice`] ?? seg.ChildPrice) || 0;
    const oneWayInf = Number(seg[`${prefix}InfantPrice`] ?? seg.InfantPrice) || 0;

    const retAdt = Number(seg[`${prefix}ReturnAdultPrice`] ?? seg.ReturnAdultPrice) || 0;
    const retCnn = Number(seg[`${prefix}ReturnChildPrice`] ?? seg.ReturnChildPrice) || 0;
    const retInf = Number(seg[`${prefix}ReturnInfantPrice`] ?? seg.ReturnInfantPrice) || 0;

    return {
      adt: isRoundTrip && retAdt > 0 ? retAdt : oneWayAdt,
      cnn: isRoundTrip && retCnn > 0 ? retCnn : oneWayCnn,
      inf: isRoundTrip && retInf > 0 ? retInf : oneWayInf
    };
  };

  const getTierForSeatIndex = (seatIdx) => {
    if (!hasTiers) return 1;
    let cum = 0;
    for (let k = 0; k < 5; k++) {
      cum += tierSeats[k];
      if (tierSeats[k] > 0 && seatIdx < cum) {
        return k + 1;
      }
    }
    for (let k = 4; k >= 0; k--) {
      if (tierSeats[k] > 0) return k + 1;
    }
    return 1;
  };

  const startBooked = Number(seg.BookedSeats) || 0;
  let seatCursor = startBooked;

  let adtTotal = 0;
  for (let i = 0; i < adtCount; i++) {
    const tier = getTierForSeatIndex(seatCursor);
    adtTotal += getTierFares(tier).adt;
    seatCursor++;
  }

  let cnnTotal = 0;
  for (let i = 0; i < cnnCount; i++) {
    const tier = getTierForSeatIndex(seatCursor);
    cnnTotal += getTierFares(tier).cnn;
    seatCursor++;
  }

  const activeTier = getTierForSeatIndex(startBooked);
  const activeFares = getTierFares(activeTier);
  const infTotal = infCount * activeFares.inf;

  return {
    adtTotal,
    cnnTotal,
    infTotal,
    total: adtTotal + cnnTotal + infTotal,
    adtUnit: adtCount > 0 ? Math.round(adtTotal / adtCount) : activeFares.adt,
    cnnUnit: cnnCount > 0 ? Math.round(cnnTotal / cnnCount) : activeFares.cnn,
    infUnit: activeFares.inf
  };
}

function formatSaleTransactionDescription(booking) {
  if (!booking) return '';
  const segs = Array.isArray(booking.Segments) ? booking.Segments : [];
  const firstSeg = segs[0];
  let datePart = '';
  if (firstSeg?.DepartureDate) {
    const d = new Date(firstSeg.DepartureDate);
    if (!isNaN(d.getTime())) {
      const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
      datePart = `${String(d.getDate()).padStart(2, '0')}-${MONTHS[d.getMonth()]}`;
    }
  }
  let routePart = '';
  if (segs.length === 1) {
    routePart = `${segs[0].DepartureIata}-${segs[0].ArrivalIata}`;
  } else if (segs.length > 1) {
    routePart = `${segs[0].DepartureIata}-${segs.map((s) => s.ArrivalIata).join('-')}`;
  } else if (booking.FlightTitle) {
    const m = String(booking.FlightTitle).match(/([A-Z]{3})\s*(?:→|⇄|->|-)\s*([A-Z]{3})/i);
    if (m) routePart = `${m[1].toUpperCase()}-${m[2].toUpperCase()}`;
  }
  const tripPart = String(booking.TripType || 'ONEWAY')
    .toUpperCase()
    .replace(/\s+/g, '');
  const adtCnn = (Number(booking.AdultCount) || 0) + (Number(booking.ChildCount) || 0) || 1;
  const inf = Number(booking.InfantCount) || 0;
  const paxPart = inf > 0 ? `${adtCnn} PAX + ${inf}` : `${adtCnn} PAX`;
  return [datePart, routePart, tripPart, paxPart].filter(Boolean).join(' ');
}

function computeEnriched(db) {
  const rawSegments = db.segments || [];
  const rawFlights = db.flights || [];
  const rawBookings = db.bookings || [];
  const rawSubAgents = db.subAgents || [];

  const flightsById = Object.fromEntries(rawFlights.map((f) => [f.AirGroupID, f]));
  const agentsById = Object.fromEntries(rawSubAgents.map((a) => [a.SubCompanyID, a]));

  // Calculate booked seats per segment across both direct segment bookings and group flight bookings
  const segments = rawSegments.map((s) => {
    const segBookings = rawBookings.filter((b) => {
      if (
        b.ApprovalStatus === 'Rejected' ||
        b.ApprovalStatus === 'Ticket Void' ||
        b.ApprovalStatus === 'Cancelled'
      ) {
        return false;
      }
      if (Array.isArray(b.SegmentIDs) && b.SegmentIDs.includes(s.AirGroupSegmentID)) return true;
      if (b.AirGroupSegmentID === s.AirGroupSegmentID) return true;
      const fl = flightsById[b.AirGroupID];
      if (fl && Array.isArray(fl.SegmentIDs) && fl.SegmentIDs.includes(s.AirGroupSegmentID)) {
        return true;
      }
      return false;
    });

    const issuedSeats = segBookings
      .filter((b) => b.ApprovalStatus === 'Ticket Issued')
      .reduce((sum, b) => sum + (Number(b.AdultCount) || 0) + (Number(b.ChildCount) || 0), 0);

    const reservedSeats = segBookings
      .filter((b) => b.ApprovalStatus !== 'Ticket Issued')
      .reduce((sum, b) => sum + (Number(b.AdultCount) || 0) + (Number(b.ChildCount) || 0), 0);

    const bookedSeats = issuedSeats + reservedSeats;

    const t1Seats = Number(s.Tier1Seats) || 0;
    const t2Seats = Number(s.Tier2Seats) || 0;
    const t3Seats = Number(s.Tier3Seats) || 0;
    const t4Seats = Number(s.Tier4Seats) || 0;
    const t5Seats = Number(s.Tier5Seats) || 0;
    const tierSeatsArr = [t1Seats, t2Seats, t3Seats, t4Seats, t5Seats];
    const sumTierSeats = tierSeatsArr.reduce((a, b) => a + b, 0);
    const hasTiers = sumTierSeats > 0;

    const totalSeats = hasTiers ? sumTierSeats : Number(s.TotalSeats) || 0;
    const seatsLeft = Math.max(0, totalSeats - bookedSeats);

    const tierLeftArr = [];
    let cumSeats = 0;
    for (let k = 0; k < 5; k++) {
      const cap = tierSeatsArr[k];
      cumSeats += cap;
      const leftInTier = Math.max(0, Math.min(cap, cumSeats - bookedSeats));
      tierLeftArr.push(leftInTier);
    }

    let activeTier = 1;
    let activeTierSeatsLeft = seatsLeft;
    let adultPrice = Number(s.AdultPrice) || 0;
    let childPrice = Number(s.ChildPrice) || 0;
    let infantPrice = Number(s.InfantPrice) || 0;
    let returnAdultPrice = Number(s.ReturnAdultPrice) || 0;
    let returnChildPrice = Number(s.ReturnChildPrice) || 0;
    let returnInfantPrice = Number(s.ReturnInfantPrice) || 0;

    if (hasTiers) {
      let chosenTier = 1;
      let runCap = 0;
      let foundOpen = false;
      for (let k = 0; k < 5; k++) {
        runCap += tierSeatsArr[k];
        if (tierSeatsArr[k] > 0 && bookedSeats < runCap) {
          chosenTier = k + 1;
          foundOpen = true;
          break;
        }
      }
      if (!foundOpen) {
        for (let k = 4; k >= 0; k--) {
          if (tierSeatsArr[k] > 0) {
            chosenTier = k + 1;
            break;
          }
        }
      }
      activeTier = chosenTier;
      activeTierSeatsLeft = tierLeftArr[chosenTier - 1] ?? 0;
      const pfx = `Tier${chosenTier}`;
      adultPrice = Number(s[`${pfx}AdultPrice`]) || Number(s.AdultPrice) || 0;
      childPrice = Number(s[`${pfx}ChildPrice`]) || Number(s.ChildPrice) || 0;
      infantPrice = Number(s[`${pfx}InfantPrice`]) || Number(s.InfantPrice) || 0;
      returnAdultPrice = Number(s[`${pfx}ReturnAdultPrice`]) || Number(s.ReturnAdultPrice) || 0;
      returnChildPrice = Number(s[`${pfx}ReturnChildPrice`]) || Number(s.ReturnChildPrice) || 0;
      returnInfantPrice = Number(s[`${pfx}ReturnInfantPrice`]) || Number(s.ReturnInfantPrice) || 0;
    }

    return {
      ...s,
      TotalSeats: totalSeats,
      BookedSeats: bookedSeats,
      IssuedSeats: issuedSeats,
      ReservedSeats: reservedSeats,
      SeatsLeft: seatsLeft,
      AvailableSeats: seatsLeft,
      HasTiers: hasTiers,
      ActiveTier: activeTier,
      ActiveTierSeatsLeft: activeTierSeatsLeft,
      Tier1Left: tierLeftArr[0],
      Tier2Left: tierLeftArr[1],
      Tier3Left: tierLeftArr[2],
      Tier4Left: tierLeftArr[3],
      Tier5Left: tierLeftArr[4],
      AdultPrice: adultPrice,
      ChildPrice: childPrice,
      InfantPrice: infantPrice,
      ReturnAdultPrice: returnAdultPrice,
      ReturnChildPrice: returnChildPrice,
      ReturnInfantPrice: returnInfantPrice
    };
  });

  const segmentsById = Object.fromEntries(segments.map((s) => [s.AirGroupSegmentID, s]));

  const flights = rawFlights.map((f) => {
    const groupBookings = rawBookings.filter((b) => b.AirGroupID === f.AirGroupID);
    const activeBookings = groupBookings.filter(
      (b) =>
        b.ApprovalStatus !== 'Rejected' &&
        b.ApprovalStatus !== 'Ticket Void' &&
        b.ApprovalStatus !== 'Cancelled'
    );
    const bookedSeats = activeBookings.reduce(
      (sum, b) => sum + (Number(b.AdultCount) || 0) + (Number(b.ChildCount) || 0),
      0
    );
    const pendingCount = groupBookings.filter((b) => b.ApprovalStatus === 'Pending').length;
    const attachedSegments = (f.SegmentIDs || [])
      .map((id) => segmentsById[id])
      .filter(Boolean);
    const firstSeg = attachedSegments[0];
    return {
      ...f,
      GroupDepartureDate: firstSeg ? firstSeg.DepartureDate : f.GroupDepartureDate,
      GroupDepartureIata: firstSeg ? firstSeg.DepartureIata : f.GroupDepartureIata,
      TotalSeatsSegment: f.TotalSeats,
      SeatsLeft: Math.max(0, (Number(f.TotalSeats) || 0) - bookedSeats),
      TotalBookings: groupBookings.length,
      ApprovalPending: pendingCount,
      Segments: attachedSegments
    };
  });

  const enrichedFlightsById = Object.fromEntries(flights.map((f) => [f.AirGroupID, f]));

  const bookings = rawBookings.map((b) => {
    const flight = enrichedFlightsById[b.AirGroupID];
    const directSegments = Array.isArray(b.SegmentIDs)
      ? b.SegmentIDs.map((id) => segmentsById[id]).filter(Boolean)
      : b.AirGroupSegmentID && segmentsById[b.AirGroupSegmentID]
      ? [segmentsById[b.AirGroupSegmentID]]
      : [];

    const resolvedSegments =
      directSegments.length > 0
        ? directSegments
        : flight
        ? flight.Segments
        : Array.isArray(b.Segments)
        ? b.Segments
        : [];

    const firstSeg = resolvedSegments[0];
    const lastSeg = resolvedSegments[resolvedSegments.length - 1];
    const autoTitle =
      firstSeg && lastSeg
        ? resolvedSegments.length > 1
          ? `${firstSeg.FlightNumber} • ${firstSeg.DepartureIata} → ${lastSeg.ArrivalIata} (${resolvedSegments.length} Legs)`
          : `${firstSeg.FlightNumber} • ${firstSeg.DepartureIata} → ${firstSeg.ArrivalIata}`
        : 'Flight Booking';

    const agentObj = b.SubCompanyID ? agentsById[b.SubCompanyID] : null;
    const matchedAgentUser = agentObj?.Users?.find(
      (u) => u.LoginID && b.BookedByLoginID && u.LoginID.toLowerCase() === b.BookedByLoginID.toLowerCase()
    );

    const agentDetails = agentObj
      ? {
          ContactPerson:
            matchedAgentUser?.Designation ||
            matchedAgentUser?.FullName ||
            agentObj.Users?.[0]?.Designation ||
            agentObj.Users?.[0]?.FullName ||
            'MAIN CONTROLLER',
          CompanyName: agentObj.CompanyName || b.SubCompanyName || '',
          Address: agentObj.Address || '',
          City: agentObj.City || '',
          Phone: agentObj.MobileNumber || b.MobileNumber || '',
          Email: agentObj.Email || b.EmailAddress || ''
        }
      : b.AgentDetails || null;

    return {
      ...b,
      FlightTitle: b.FlightTitle || (flight ? flight.Title : autoTitle),
      FlightCategory: b.FlightCategory || (flight ? flight.Category : firstSeg?.FlightClass || 'Economy'),
      TripType: b.TripType || (flight ? flight.TripType : resolvedSegments.length > 1 ? 'Round Trip' : 'One Way'),
      Segments: resolvedSegments,
      AgentDetails: agentDetails
    };
  });

  const totalUsers = (db.subAgents || []).reduce(
    (acc, sa) => acc + (sa.Users ? sa.Users.length : 0),
    0
  );
  const validSalesBookings = bookings.filter(
    (b) =>
      b.ApprovalStatus !== 'Rejected' &&
      b.ApprovalStatus !== 'Ticket Void' &&
      b.ApprovalStatus !== 'Cancelled'
  );
  const totalSales = validSalesBookings.reduce((acc, b) => acc + (Number(b.TotalPrice) || 0), 0);

  const bookingsByPnr = Object.fromEntries(bookings.map((b) => [b.PNR, b]));
  const enrichedTransactions = (db.creditTransactions || []).map((tx) => {
    if (tx.Type === 'DEBIT' && tx.ReferencePNR && bookingsByPnr[tx.ReferencePNR]) {
      const formatted = formatSaleTransactionDescription(bookingsByPnr[tx.ReferencePNR]);
      if (formatted) {
        return { ...tx, Description: formatted };
      }
    }
    return tx;
  });

  const rawAdmins = Array.isArray(db.adminUsers) ? db.adminUsers : [];
  const hasMasterInDb = rawAdmins.some(
    (a) =>
      a.Role === 'Master Admin' ||
      (a.LoginID && a.LoginID.toLowerCase() === DEFAULT_MASTER_ADMIN.LoginID.toLowerCase())
  );
  const adminUsers = hasMasterInDb ? rawAdmins : [DEFAULT_MASTER_ADMIN, ...rawAdmins];

  const sortedSegments = sortSegmentsChronological(segments);
  const activeSegments = sortedSegments.filter((s) => !isSegmentFlown(s));
  const flownSegments = [...sortedSegments.filter((s) => isSegmentFlown(s))].sort((a, b) =>
    String(b?.DepartureDate || '').localeCompare(String(a?.DepartureDate || ''))
  );

  return {
    stats: {
      TotalSubAgents: (db.subAgents || []).length,
      TotalBookings: bookings.length,
      TotalUsers: totalUsers,
      TotalBookingPrice: totalSales
    },
    airports: initialSeedData.airports,
    airlines: db.airlines || initialSeedData.airlines || [],
    suppliers: db.suppliers || initialSeedData.suppliers || [],
    segments: sortedSegments,
    activeSegments,
    flownSegments,
    flights,
    bookings,
    subAgents: db.subAgents || [],
    creditTransactions: enrichedTransactions,
    adminUsers
  };
}

const IDLE_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes
const IDLE_WARNING_MS = 28 * 60 * 1000; // Warn 2 minutes before auto-logout
const LAST_ACTIVITY_KEY = 'ota_portal_last_activity';

export function PortalProvider({ children }) {
  const [user, setUser] = useState(() => {
    try {
      const saved = localStorage.getItem('ota_portal_user');
      if (!saved) return null;
      const lastAct = Number(localStorage.getItem(LAST_ACTIVITY_KEY) || 0);
      if (lastAct > 0 && Date.now() - lastAct >= IDLE_TIMEOUT_MS) {
        localStorage.removeItem('ota_portal_user');
        localStorage.removeItem(LAST_ACTIVITY_KEY);
        return null;
      }
      const parsed = JSON.parse(saved);
      if (
        parsed?.LoginID?.toLowerCase() === 'atta' ||
        parsed?.LoginID?.toLowerCase() === 'test' ||
        parsed?.LoginID?.toLowerCase() === 'attaullah'
      ) {
        localStorage.removeItem('ota_portal_user');
        localStorage.removeItem(LAST_ACTIVITY_KEY);
        return null;
      }
      if (!lastAct) {
        localStorage.setItem(LAST_ACTIVITY_KEY, String(Date.now()));
      }
      return parsed;
    } catch {
      return null;
    }
  });

  const [dbState, setDbState] = useState(() => loadLocalDb());
  const [loading, setLoading] = useState(false);
  const [language, setLanguage] = useState('English');
  const [showTimeoutModal, setShowTimeoutModal] = useState(false);
  const [toasts, setToasts] = useState([]);
  const pendingSavesRef = useRef(0);
  const saveQueueRef = useRef(Promise.resolve());

  const addToast = useCallback((message, type = 'success') => {
    const id = `${Date.now()}-${Math.random()}`;
    setToasts((prev) => [...prev, { id, message, type }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4200);
  }, []);

  const fetchRemoteDb = useCallback(async () => {
    if (pendingSavesRef.current > 0) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    try {
      const res = await fetch('/api/db', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      if (data?.ok && data.state && pendingSavesRef.current === 0) {
        setDbState(data.state);
        try {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(data.state));
        } catch {}
      }
    } catch {
      // Fallback to local state when running offline
    }
  }, []);

  useEffect(() => {
    fetchRemoteDb();
    const interval = setInterval(fetchRemoteDb, 15000);
    const handleFocus = () => fetchRemoteDb();
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') fetchRemoteDb();
    };
    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      clearInterval(interval);
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [fetchRemoteDb]);

  const saveRemoteDb = useCallback(
    (nextState) => {
      pendingSavesRef.current += 1;
      const runSave = async () => {
        try {
          const res = await fetch('/api/db', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(nextState)
          });
          if (!res.ok) {
            addToast(
              `Cloud save failed (HTTP ${res.status}). Please refresh and verify your last action.`,
              'error'
            );
            return;
          }
          const data = await res.json();
          if (data?.ok && data.state) {
            if (pendingSavesRef.current <= 1) {
              setDbState(data.state);
              try {
                localStorage.setItem(STORAGE_KEY, JSON.stringify(data.state));
              } catch {}
            }
          } else {
            addToast(
              'Cloud sync warning: server did not confirm save. Please check your connection.',
              'error'
            );
          }
        } catch (err) {
          console.warn('Cloud DB sync warning:', err);
          addToast(
            'Internet/Cloud sync failed! Your last change may not be saved to server.',
            'error'
          );
        } finally {
          pendingSavesRef.current = Math.max(0, pendingSavesRef.current - 1);
        }
      };

      saveQueueRef.current = saveQueueRef.current.then(runSave, runSave);
      return saveQueueRef.current;
    },
    [addToast]
  );

  // Stamp _updatedAtMs ONLY on records actually added or modified in this action
  // so stale browser tabs can never overwrite newer server records.
  const stampChangedRecords = (prevState, nextState) => {
    const nowMs = Date.now();
    const collections = [
      ['bookings', 'AirGroupBookingID'],
      ['segments', 'AirGroupSegmentID'],
      ['flights', 'AirGroupID'],
      ['subAgents', 'SubCompanyID'],
      ['adminUsers', 'AdminID']
    ];
    for (const [key, idKey] of collections) {
      const nextArr = nextState[key];
      if (!Array.isArray(nextArr)) continue;
      const prevMap = new Map(
        (Array.isArray(prevState?.[key]) ? prevState[key] : [])
          .filter((it) => it && it[idKey])
          .map((it) => [it[idKey], it])
      );
      nextState[key] = nextArr.map((item) => {
        if (!item || !item[idKey]) return item;
        const oldItem = prevMap.get(item[idKey]);
        if (!oldItem || JSON.stringify(oldItem) !== JSON.stringify(item)) {
          return { ...item, _updatedAtMs: nowMs };
        }
        return item;
      });
    }
    return nextState;
  };

  const updateLocalDb = useCallback(
    (updater) => {
      setDbState((prev) => {
        const rawNext =
          typeof updater === 'function' ? updater(JSON.parse(JSON.stringify(prev))) : updater;
        const next = stampChangedRecords(prev, rawNext);
        try {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
        } catch {}
        saveRemoteDb(next);
        return next;
      });
    },
    [saveRemoteDb]
  );

  // Sub-Agent PNR auto-expiry is now handled safely server-side in /api/db so idle tabs never push stale writes.

  const enriched = React.useMemo(() => computeEnriched(dbState), [dbState]);

  const isAdmin = !user || user.SubCompanyID === 'ADMIN';
  const isSubAgent = Boolean(user && user.SubCompanyID && user.SubCompanyID !== 'ADMIN');

  const liveAdminRecord = React.useMemo(() => {
    if (!isAdmin || !user?.LoginID) return null;
    return (
      (enriched.adminUsers || []).find(
        (a) => a.LoginID && a.LoginID.toLowerCase() === user.LoginID.toLowerCase()
      ) || null
    );
  }, [isAdmin, user, enriched.adminUsers]);

  const effectiveUser = React.useMemo(() => {
    if (!user) return null;
    if (isAdmin && liveAdminRecord) {
      return {
        ...user,
        FullName: liveAdminRecord.FullName || user.FullName,
        Email: liveAdminRecord.Email ?? user.Email ?? '',
        Phone: liveAdminRecord.Phone || liveAdminRecord.MobileNumber || user.Phone || ''
      };
    }
    return user;
  }, [user, isAdmin, liveAdminRecord]);

  const isMasterAdmin = Boolean(
    isAdmin &&
      user &&
      (liveAdminRecord?.Role === 'Master Admin' ||
        user.Role === 'Master Admin' ||
        user.AccountType === 'Master Admin' ||
        user.AccountType === 'Administrator')
  );

  const hasPermission = useCallback(
    (permKey) => {
      if (isSubAgent) return false;
      if (isMasterAdmin) return true;
      const perms = liveAdminRecord?.Permissions || user?.Permissions || {};
      return Boolean(perms[permKey]);
    },
    [isSubAgent, isMasterAdmin, liveAdminRecord, user]
  );

  const login = async (loginId, password, require2FA = false) => {
    if (!loginId || !password) {
      throw new Error('Please enter both Login ID and Password.');
    }

    const cleanLogin = String(loginId).trim().toLowerCase();
    let matchedUser = null;
    let matchedAgent = null;

    // 1. Check Admin / Master Admin accounts first
    for (const adm of enriched.adminUsers || []) {
      if (
        adm.LoginID &&
        adm.LoginID.trim().toLowerCase() === cleanLogin &&
        (await verifyPassword(password, adm.PassCode))
      ) {
        matchedUser = {
          UserID: adm.AdminID || `ADM-${adm.LoginID}`,
          LoginID: adm.LoginID,
          FullName: adm.FullName || adm.LoginID,
          Email: adm.Email || 'admin@bookly.com',
          Phone: adm.Phone || adm.MobileNumber || '',
          Designation: adm.Designation || adm.Role || 'Admin',
          Role: adm.Role || 'Admin',
          AccountType: adm.Role === 'Master Admin' ? 'Master Admin' : 'Admin',
          AccountStatus: adm.AccountStatus || 'Enable',
          TwoFactorSecret: adm.TwoFactorSecret || '',
          TwoFactorEnrolled: Boolean(adm.TwoFactorEnrolled && !adm.Reset2FA),
          Reset2FA: Boolean(adm.Reset2FA),
          Permissions:
            adm.Role === 'Master Admin'
              ? { ...ALL_ADMIN_PERMISSIONS }
              : { ...(adm.Permissions || {}) }
        };
        break;
      }
    }

    // 2. Check Sub-Agent accounts
    if (!matchedUser) {
      for (const agent of dbState.subAgents || []) {
        for (const u of agent.Users || []) {
          if (
            u.LoginID &&
            u.LoginID.trim().toLowerCase() === cleanLogin &&
            (await verifyPassword(password, u.PassCode))
          ) {
            matchedUser = u;
            matchedAgent = agent;
            break;
          }
        }
        if (
          !matchedUser &&
          agent.LoginID &&
          agent.LoginID.trim().toLowerCase() === cleanLogin &&
          (await verifyPassword(password, agent.PassCode))
        ) {
          matchedUser = {
            UserID: `USR-${agent.SubCompanyID}`,
            LoginID: agent.LoginID,
            FullName: agent.CompanyName,
            Email: agent.Email || '',
            Designation: 'Sub Agent',
            AccountType: 'Sub Agent',
            AccountStatus: agent.AccountStatus || 'Enable',
            TwoFactorSecret: agent.TwoFactorSecret || '',
            TwoFactorEnrolled: Boolean(agent.TwoFactorEnrolled && !agent.Reset2FA),
            Reset2FA: Boolean(agent.Reset2FA)
          };
          matchedAgent = agent;
        }
        if (matchedUser) break;
      }
    }

    if (!matchedUser) {
      throw new Error('Invalid Login ID or Password.');
    }

    if (matchedUser.AccountStatus === 'Disable' || matchedAgent?.AccountStatus === 'Disable') {
      throw new Error('Your user or agency account is currently disabled.');
    }

    const userObj = {
      LoginID: matchedUser.LoginID,
      FullName: matchedUser.FullName,
      Email: matchedUser.Email,
      Designation: matchedUser.Designation,
      Role: matchedAgent ? 'Sub Agent' : matchedUser.Role || matchedUser.AccountType,
      AccountType: matchedAgent ? 'Sub Agent' : matchedUser.AccountType,
      Permissions: matchedAgent ? null : matchedUser.Permissions || {},
      SubCompanyID: matchedAgent?.SubCompanyID || 'ADMIN',
      SubCompanyName: matchedAgent?.CompanyName || 'Bookly'
    };

    const isEnrolled = Boolean(matchedUser.TwoFactorEnrolled && !matchedUser.Reset2FA);
    const activeSecret =
      matchedUser.TwoFactorSecret || deriveDefaultTotpSecret(matchedUser.LoginID);

    if (require2FA || isEnrolled) {
      return {
        status: '2fa_required',
        isEnrolled,
        manualKey: isEnrolled ? '' : activeSecret,
        otpAuthUri: isEnrolled
          ? ''
          : buildOtpAuthUri(matchedUser.LoginID, activeSecret, 'Bookly'),
        secret: activeSecret,
        user: userObj
      };
    }

    setUser(userObj);
    localStorage.setItem('ota_portal_user', JSON.stringify(userObj));
    localStorage.setItem(LAST_ACTIVITY_KEY, String(Date.now()));
    addToast(`Welcome, ${userObj.FullName || userObj.LoginID}`, 'success');
    return { status: 'authenticated', user: userObj };
  };

  const verifyOtpAndFinishLogin = async (pendingUser, otp, secretFromLogin) => {
    const cleanOtp = String(otp || '').replace(/\s+/g, '');
    if (!/^\d{6}$/.test(cleanOtp)) {
      throw new Error('Please enter the 6-digit code from your Google Authenticator app.');
    }

    const secretToVerify =
      secretFromLogin || deriveDefaultTotpSecret(pendingUser?.LoginID || 'user');
    const isValid = await verifyTotpToken(secretToVerify, cleanOtp, 1);
    if (!isValid) {
      throw new Error(
        'Invalid 6-digit Google Authenticator code. Please check your app and try again.'
      );
    }

    // Persist TwoFactorEnrolled = true and TwoFactorSecret so future logins only ask for the 6-digit code
    const cleanLogin = String(pendingUser?.LoginID || '').toLowerCase();
    updateLocalDb((draft) => {
      if (pendingUser?.SubCompanyID === 'ADMIN') {
        const currentList = Array.isArray(draft.adminUsers) ? draft.adminUsers : [];
        const hasMaster = currentList.some(
          (a) =>
            a.Role === 'Master Admin' ||
            (a.LoginID && a.LoginID.toLowerCase() === DEFAULT_MASTER_ADMIN.LoginID.toLowerCase())
        );
        const list = hasMaster ? [...currentList] : [{ ...DEFAULT_MASTER_ADMIN }, ...currentList];
        const idx = list.findIndex(
          (a) => a.LoginID && a.LoginID.toLowerCase() === cleanLogin
        );
        if (idx !== -1) {
          list[idx] = {
            ...list[idx],
            TwoFactorSecret: secretToVerify,
            TwoFactorEnrolled: true,
            Reset2FA: false
          };
        }
        draft.adminUsers = list;
      } else {
        for (const ag of draft.subAgents || []) {
          if (ag.LoginID && ag.LoginID.toLowerCase() === cleanLogin) {
            ag.TwoFactorSecret = secretToVerify;
            ag.TwoFactorEnrolled = true;
            ag.Reset2FA = false;
          }
          if (Array.isArray(ag.Users)) {
            ag.Users = ag.Users.map((u) =>
              u.LoginID && u.LoginID.toLowerCase() === cleanLogin
                ? {
                    ...u,
                    TwoFactorSecret: secretToVerify,
                    TwoFactorEnrolled: true,
                    Reset2FA: false
                  }
                : u
            );
          }
        }
      }
      return draft;
    });

    setUser(pendingUser);
    localStorage.setItem('ota_portal_user', JSON.stringify(pendingUser));
    localStorage.setItem(LAST_ACTIVITY_KEY, String(Date.now()));
    addToast(`Google Authenticator Verified. Welcome, ${pendingUser.FullName}`, 'success');
    return { status: 'authenticated' };
  };

  const logout = useCallback(
    (reasonMessage = 'Signed out successfully.') => {
      setUser(null);
      setShowTimeoutModal(false);
      localStorage.removeItem('ota_portal_user');
      localStorage.removeItem(LAST_ACTIVITY_KEY);
      addToast(reasonMessage, 'info');
    },
    [addToast]
  );

  const extendSession = useCallback(() => {
    try {
      localStorage.setItem(LAST_ACTIVITY_KEY, String(Date.now()));
    } catch {}
    setShowTimeoutModal(false);
  }, []);

  // 30-minute inactivity auto-logout (checks continuously + immediately on tab return / focus)
  const showTimeoutModalRef = useRef(false);
  useEffect(() => {
    showTimeoutModalRef.current = showTimeoutModal;
  }, [showTimeoutModal]);

  useEffect(() => {
    if (!user) return;

    let lastWriteMs = 0;
    const ensureTimestamp = () => {
      const existing = Number(localStorage.getItem(LAST_ACTIVITY_KEY) || 0);
      if (!existing) {
        const now = Date.now();
        localStorage.setItem(LAST_ACTIVITY_KEY, String(now));
        return now;
      }
      return existing;
    };

    const checkIdle = () => {
      const savedUser = localStorage.getItem('ota_portal_user');
      if (!savedUser) {
        setUser(null);
        setShowTimeoutModal(false);
        return;
      }
      const lastAct = ensureTimestamp();
      const elapsed = Date.now() - lastAct;
      if (elapsed >= IDLE_TIMEOUT_MS) {
        logout('Session expired after 30 minutes of inactivity. Please sign in again.');
      } else if (elapsed >= IDLE_WARNING_MS) {
        setShowTimeoutModal(true);
      } else if (showTimeoutModalRef.current) {
        setShowTimeoutModal(false);
      }
    };

    const recordActivity = () => {
      if (showTimeoutModalRef.current) return;
      const now = Date.now();
      if (now - lastWriteMs < 5000) return;
      lastWriteMs = now;
      try {
        localStorage.setItem(LAST_ACTIVITY_KEY, String(now));
      } catch {}
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        checkIdle();
      }
    };

    const handleStorage = (e) => {
      if (e.key === 'ota_portal_user' && !e.newValue) {
        setUser(null);
        setShowTimeoutModal(false);
      } else if (e.key === LAST_ACTIVITY_KEY) {
        checkIdle();
      }
    };

    checkIdle();
    const events = ['mousemove', 'mousedown', 'keydown', 'scroll', 'touchstart', 'click'];
    events.forEach((evt) => window.addEventListener(evt, recordActivity, { passive: true }));
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', checkIdle);
    window.addEventListener('storage', handleStorage);
    const timer = setInterval(checkIdle, 10000);

    return () => {
      events.forEach((evt) => window.removeEventListener(evt, recordActivity));
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', checkIdle);
      window.removeEventListener('storage', handleStorage);
      clearInterval(timer);
    };
  }, [user, logout]);

  // --- Booking mutations ---
  const createBooking = async (bookingPayload) => {
    const {
      AirGroupID,
      SegmentIDs = [],
      TripType = 'One Way',
      SubCompanyID,
      EmailAddress,
      MobileNumber,
      Remarks,
      Passengers = [],
      ExpectedTotalPrice,
      BookingChannelName = 'Flight POS Desk'
    } = bookingPayload;

    // Fetch latest state from server right before booking so concurrent bookings within 1-2s use live seat counts & rates
    let latestDb = dbState;
    try {
      const res = await fetch('/api/db', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        if (data?.ok && data.state) {
          latestDb = data.state;
        }
      }
    } catch {
      // Fallback to local state if offline
    }
    const liveEnriched = computeEnriched(latestDb);

    const selectedSegments = (SegmentIDs || [])
      .map((id) => (liveEnriched.segments || []).find((s) => s.AirGroupSegmentID === id))
      .filter(Boolean);

    const flight = AirGroupID
      ? (latestDb.flights || []).find((f) => f.AirGroupID === AirGroupID)
      : null;

    if (selectedSegments.length === 0 && !flight) {
      throw new Error('Please select at least one Flight Segment to book.');
    }

    const effectiveSubCompanyID = isSubAgent ? user.SubCompanyID : 'DIRECT';

    const agent =
      isSubAgent && effectiveSubCompanyID && effectiveSubCompanyID !== 'DIRECT'
        ? (latestDb.subAgents || []).find((a) => a.SubCompanyID === effectiveSubCompanyID)
        : null;

    const resolvedCompanyId = agent ? agent.SubCompanyID : isSubAgent ? user.SubCompanyID : 'DIRECT';
    const resolvedCompanyName = agent
      ? agent.CompanyName
      : isSubAgent
      ? user.SubCompanyName
      : 'MAIN OFFICE';

    if (!Passengers.length) throw new Error('Please add at least one passenger.');

    const passengerTravelDate = selectedSegments
      .map((segment) => segment.DepartureDate)
      .filter(Boolean)
      .sort()[0];
    for (let index = 0; index < Passengers.length; index++) {
      const ageError = getPassengerAgeError(Passengers[index], passengerTravelDate);
      if (ageError) {
        throw new Error(`Passenger #${index + 1}: ${ageError}`);
      }
    }

    const adults = Passengers.filter((p) => p.PassengerType === 'Adult').length;
    const children = Passengers.filter((p) => p.PassengerType === 'Child').length;
    const infants = Passengers.filter((p) => p.PassengerType === 'Infant').length;
    const seatedNeeded = adults + children;

    if (isSubAgent && seatedNeeded > 10) {
      throw new Error(
        'Sub-Agents can book a maximum of 10 passengers (Adults + Children) per booking.'
      );
    }

    // Check live seat availability and cutoff on each selected segment
    for (const seg of selectedSegments) {
      if (isSubAgent && !isSegmentOpenForBooking(seg)) {
        throw new Error(
          `Booking closed for ${seg.FlightNumber} (${seg.DepartureIata} → ${seg.ArrivalIata}). Bookings close at 5:00 PM the day before departure.`
        );
      }
      const left = Number(seg.SeatsLeft) || 0;
      if (left < seatedNeeded) {
        setDbState(latestDb);
        throw new Error(
          `Only ${left} seat(s) left on ${seg.FlightNumber} (${seg.DepartureIata} → ${seg.ArrivalIata}). Cannot book ${seatedNeeded} seats.`
        );
      }
    }

    let totalPrice = 0;
    const isRoundTrip = TripType === 'Round Trip';
    if (selectedSegments.length > 0) {
      selectedSegments.forEach((seg) => {
        const segFare = calculateSegmentPassengerTotal(
          seg,
          adults,
          children,
          infants,
          isRoundTrip
        );
        totalPrice += segFare.total;
      });
    } else if (flight) {
      totalPrice =
        adults * (Number(flight.AdultPrice) || 0) +
        children * (Number(flight.ChildPrice) || 0) +
        infants * (Number(flight.InfantPrice) || 0);
    }

    // If fare changed due to another concurrent booking, update UI and ask user to confirm the new fare
    if (
      ExpectedTotalPrice !== undefined &&
      Number(ExpectedTotalPrice) > 0 &&
      Number(ExpectedTotalPrice) !== totalPrice
    ) {
      setDbState(latestDb);
      throw new Error(
        `Fare updated to PKR ${totalPrice.toLocaleString('en-US')} based on current seat availability. Please review the updated fare and confirm again.`
      );
    }

    const firstSeg = selectedSegments[0];
    const lastSeg = selectedSegments[selectedSegments.length - 1];
    const airlineCode =
      firstSeg?.OperatingAirline || firstSeg?.MarketingAirline || flight?.Airline || 'HH';
    const pnr = generatePNR(airlineCode);
    const bookingId = `BK-${Math.floor(10000 + Math.random() * 90000)}`;

    const formattedPassengers = Passengers.map((p, idx) => ({
      PassengerID: p.PassengerID || `PAX-${Date.now()}-${idx + 1}`,
      PassengerType: p.PassengerType || 'Adult',
      Title: p.Title || 'MR',
      FirstName: (p.FirstName || 'NTBA').toUpperCase(),
      LastName: (p.LastName || 'NTBA').toUpperCase(),
      PersianFirstName: p.PersianFirstName || '',
      PersianLastName: p.PersianLastName || '',
      Gender:
        p.Gender ||
        (p.Title === 'MRS' || p.Title === 'MS' || p.Title === 'MISS' ? 'Female' : 'Male'),
      DOB: p.DOB || '1990-01-01',
      Nationality: (p.Nationality || 'PAK').toUpperCase(),
      NationalId: p.NationalId || '',
      PassportNumber: (p.PassportNumber || 'NTBA').toUpperCase(),
      PassportIssueDate: p.PassportIssueDate || '2024-01-01',
      PassportExpiryDate: p.PassportExpiryDate || '2029-01-01',
      TicketNumber: p.TicketNumber || '',
      WithAdult: p.WithAdult || '',
      SSRCode:
        p.SSRCode ||
        (p.PassengerType === 'Infant' ? 'INFT' : p.PassengerType === 'Child' ? 'CHLD' : 'TKNE'),
      PassportImageName: p.PassportImageName || '',
      PassportFileData: p.PassportFileData || ''
    }));

    const flightTitle =
      selectedSegments.length > 0
        ? selectedSegments.length > 1
          ? `${firstSeg.FlightNumber} • ${firstSeg.DepartureIata} ⇄ ${lastSeg.ArrivalIata} (${TripType})`
          : `${firstSeg.FlightNumber} • ${firstSeg.DepartureIata} → ${firstSeg.ArrivalIata}`
        : flight?.Title || 'Flight Booking';

    const expiryHoursList = selectedSegments
      .map((s) => Number(s.PnrExpiryHours) || 0)
      .filter((h) => h > 0);
    const pnrExpiryHours = expiryHoursList.length > 0 ? Math.min(...expiryHoursList) : 0;
    const isAgentBooking = Boolean(resolvedCompanyId && resolvedCompanyId !== 'DIRECT');
    const nowDate = new Date();
    const pnrExpiresDate =
      isAgentBooking && pnrExpiryHours > 0
        ? new Date(nowDate.getTime() + pnrExpiryHours * 3600 * 1000)
        : null;
    const pnrExpiresAt = pnrExpiresDate ? pnrExpiresDate.toISOString() : '';
    const computedTimeLimit = pnrExpiresDate
      ? pnrExpiresDate.toLocaleString('en-GB', {
          day: '2-digit',
          month: 'short',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          hour12: true
        })
      : firstSeg?.DepartureDate
      ? firstSeg.DepartureDate.replace('T', ' ')
      : flight?.TimeLimit
      ? flight.TimeLimit.replace('T', ' ')
      : '-';

    const newBooking = {
      AirGroupBookingID: bookingId,
      AirGroupID: flight ? flight.AirGroupID : `POS-${bookingId}`,
      SegmentIDs: selectedSegments.map((s) => s.AirGroupSegmentID),
      AirGroupSegmentID: firstSeg ? firstSeg.AirGroupSegmentID : '',
      FlightTitle: flightTitle,
      FlightCategory: firstSeg?.FlightClass || flight?.Category || 'Economy',
      TripType: TripType || (selectedSegments.length > 1 ? 'Round Trip' : 'One Way'),
      SubCompanyID: resolvedCompanyId,
      SubCompanyName: resolvedCompanyName,
      BookedByLoginID: user?.LoginID || 'shamil_zafar',
      BookingChannelName,
      PNR: pnr,
      PNR_AIRLINE: flight?.PNR_AIRLINE || firstSeg?.FlightNumber || pnr,
      ValidatingCarrierName:
        firstSeg?.OperatingAirlineName ||
        flight?.ValidatingCarrierName ||
        'Taban Airlines',
      ApprovalStatus: 'Pending',
      AdultCount: adults,
      ChildCount: children,
      InfantCount: infants,
      TotalPrice: totalPrice,
      PnrExpiryHours: isAgentBooking ? pnrExpiryHours : 0,
      PnrExpiresAt: pnrExpiresAt,
      CreatedAtIso: nowDate.toISOString(),
      BookingTimeLimit: computedTimeLimit,
      ApprovalLoginID: '',
      ApprovalDateTime: '',
      VoidLoginID: '',
      VoidDateTime: '',
      VoidReason: '',
      EmailAddress: EmailAddress || agent?.Email || 'bookings@bookly.com',
      MobileNumber: MobileNumber || agent?.MobileNumber || '',
      Remarks: Remarks || '',
      TimeStamp: formatNow(),
      Passengers: formattedPassengers
    };

    // Booking does NOT deduct agent credit balance; deduction happens only on Ticket Issue
    // Merge onto latestDb so concurrent bookings from other agents are preserved
    updateLocalDb(() => {
      const merged = JSON.parse(JSON.stringify(latestDb));
      merged.bookings = [newBooking, ...(merged.bookings || [])];
      return merged;
    });

    addToast(`Booking Created Successfully. PNR : ${pnr}`, 'success');
    return newBooking;
  };

  const updateBooking = async (id, payload) => {
    updateLocalDb((draft) => {
      const booking = draft.bookings.find((b) => b.AirGroupBookingID === id);
      if (booking) {
        if (payload.SubCompanyID) {
          const agent = draft.subAgents.find((a) => a.SubCompanyID === payload.SubCompanyID);
          if (agent) {
            booking.SubCompanyID = agent.SubCompanyID;
            booking.SubCompanyName = agent.CompanyName;
          }
        }
        if (payload.BookingTimeLimit !== undefined) booking.BookingTimeLimit = payload.BookingTimeLimit;
        if (payload.EmailAddress !== undefined) booking.EmailAddress = payload.EmailAddress;
        if (payload.MobileNumber !== undefined) booking.MobileNumber = payload.MobileNumber;
        if (payload.Remarks !== undefined) booking.Remarks = payload.Remarks;
        if (payload.PNR !== undefined) booking.PNR = payload.PNR;
      }
      return draft;
    });
    addToast('Booking Updated Successfully.', 'success');
  };

  const approveBooking = async (id) => {
    const loginId = user?.LoginID || 'shamil_zafar';
    updateLocalDb((draft) => {
      const booking = draft.bookings.find((b) => b.AirGroupBookingID === id);
      if (booking) {
        booking.ApprovalStatus = 'Approved';
        booking.ApprovalLoginID = loginId;
        booking.ApprovalDateTime = formatNow();
      }
      return draft;
    });
    addToast(`Booking ${id} approved successfully.`, 'success');
  };

  const rejectBooking = async (id) => {
    const loginId = user?.LoginID || 'shamil_zafar';
    updateLocalDb((draft) => {
      const booking = draft.bookings.find((b) => b.AirGroupBookingID === id);
      if (booking) {
        booking.ApprovalStatus = 'Rejected';
        booking.ApprovalLoginID = loginId;
        booking.ApprovalDateTime = formatNow();
      }
      return draft;
    });
    addToast(`Booking ${id} rejected successfully.`, 'warning');
  };

  const issueTicket = async (id) => {
    const loginId = user?.LoginID || 'shamil_zafar';
    const existingBooking = (dbState.bookings || []).find((b) => b.AirGroupBookingID === id);
    const enrichedBooking = (enriched.bookings || []).find((b) => b.AirGroupBookingID === id);
    if (!existingBooking) throw new Error('Booking not found.');
    if (existingBooking.ApprovalStatus === 'Ticket Issued') {
      throw new Error('Ticket is already issued.');
    }
    if (
      existingBooking.ApprovalStatus === 'Cancelled' ||
      existingBooking.ApprovalStatus === 'Rejected' ||
      existingBooking.ApprovalStatus === 'Ticket Void'
    ) {
      throw new Error('Cannot issue a cancelled, rejected, or voided booking.');
    }

    if (existingBooking.SubCompanyID && existingBooking.SubCompanyID !== 'DIRECT') {
      if (existingBooking.PnrExpiresAt) {
        const expMs = new Date(existingBooking.PnrExpiresAt).getTime();
        if (!isNaN(expMs) && Date.now() >= expMs) {
          throw new Error('PNR has expired and cannot be issued.');
        }
      }
      const agCheck = (dbState.subAgents || []).find(
        (a) => a.SubCompanyID === existingBooking.SubCompanyID
      );
      const fare = Number(existingBooking.TotalPrice) || 0;
      const curBal = Number(agCheck?.CreditLimitBalance) || 0;
      if (agCheck && curBal < fare) {
        throw new Error(
          `Insufficient credit balance. Required PKR ${fare.toLocaleString('en-US')}, available PKR ${curBal.toLocaleString('en-US')}.`
        );
      }
    }

    updateLocalDb((draft) => {
      const booking = draft.bookings.find((b) => b.AirGroupBookingID === id);
      if (booking && booking.ApprovalStatus !== 'Ticket Issued') {
        if (booking.SubCompanyID && booking.SubCompanyID !== 'DIRECT') {
          const ag = draft.subAgents.find((a) => a.SubCompanyID === booking.SubCompanyID);
          if (ag) {
            const fare = Number(booking.TotalPrice) || 0;
            const prevBal = Number(ag.CreditLimitBalance) || 0;
            if (prevBal < fare) {
              return draft;
            }
            const nextBal = prevBal - fare;
            ag.CreditLimitBalance = nextBal;
            const segList =
              enrichedBooking?.Segments && enrichedBooking.Segments.length > 0
                ? enrichedBooking.Segments
                : Array.isArray(booking.SegmentIDs) && booking.SegmentIDs.length > 0
                ? booking.SegmentIDs.map((sid) =>
                    (draft.segments || []).find((s) => s.AirGroupSegmentID === sid)
                  ).filter(Boolean)
                : booking.AirGroupSegmentID
                ? (draft.segments || []).filter(
                    (s) => s.AirGroupSegmentID === booking.AirGroupSegmentID
                  )
                : [];
            const saleDesc = formatSaleTransactionDescription({
              ...booking,
              Segments: segList
            });
            draft.creditTransactions = draft.creditTransactions || [];
            draft.creditTransactions.push({
              TransactionID: `TXN-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
              SubCompanyID: ag.SubCompanyID,
              CompanyName: ag.CompanyName,
              DateTime: formatNow(),
              IsoTimestamp: new Date().toISOString(),
              Voucher: 'SALE',
              Type: 'DEBIT',
              Description: saleDesc || `PNR ${booking.PNR} ISSUED`,
              ReferencePNR: booking.PNR,
              PreviousBalance: prevBal,
              Amount: fare,
              CurrentBalance: nextBal,
              PerformedBy: loginId
            });
          }
        }

        booking.ApprovalStatus = 'Ticket Issued';
        if (!booking.ApprovalLoginID) booking.ApprovalLoginID = loginId;
        booking.ApprovalDateTime = formatNow();
        booking.BookingTimeLimit = '';
        const baseSeq = Math.floor(1000 + Math.random() * 8999);
        booking.Passengers = (booking.Passengers || []).map((pax, i) => ({
          ...pax,
          TicketNumber:
            pax.TicketNumber && pax.TicketNumber.trim()
              ? pax.TicketNumber
              : `740000000${baseSeq + i}`
        }));
      }
      return draft;
    });
    addToast('Booking Issued Successfully.', 'success');
  };

  const voidBooking = async (id, reason) => {
    if (!String(reason).trim()) {
      throw new Error('Void Remarks are required to void a booking.');
    }
    const loginId = user?.LoginID || 'shamil_zafar';
    updateLocalDb((draft) => {
      const booking = draft.bookings.find((b) => b.AirGroupBookingID === id);
      if (booking) {
        booking.ApprovalStatus = 'Ticket Void';
        booking.VoidLoginID = loginId;
        booking.VoidDateTime = formatNow();
        booking.VoidReason = reason;
      }
      return draft;
    });
    addToast('Booking Void Successfully.', 'warning');
  };

  const cancelBooking = async (id) => {
    const loginId = user?.LoginID || 'agent';
    updateLocalDb((draft) => {
      const booking = draft.bookings.find((b) => b.AirGroupBookingID === id);
      if (booking && booking.ApprovalStatus !== 'Ticket Issued' && booking.ApprovalStatus !== 'Cancelled') {
        booking.ApprovalStatus = 'Cancelled';
        booking.VoidLoginID = loginId;
        booking.VoidDateTime = formatNow();
        booking.VoidReason = 'Cancelled by Agent before Ticket Issuance';
      }
      return draft;
    });
    addToast(`Booking ${id} cancelled successfully.`, 'warning');
  };

  const deleteBooking = async (id) => {
    updateLocalDb((draft) => {
      draft._deletedIds = Array.from(new Set([...(draft._deletedIds || []), id]));
      draft.bookings = draft.bookings.filter((b) => b.AirGroupBookingID !== id);
      return draft;
    });
    addToast('Booking Deleted Successfully.', 'info');
  };

  const recalculateBookingFareAndWallet = (draft, booking, oldCounts) => {
    const bookingIdx = (draft.bookings || []).findIndex(
      (b) => b.AirGroupBookingID === booking.AirGroupBookingID
    );
    const fl = (draft.flights || []).find((f) => f.AirGroupID === booking.AirGroupID);
    const segIds =
      Array.isArray(booking.SegmentIDs) && booking.SegmentIDs.length > 0
        ? booking.SegmentIDs
        : booking.AirGroupSegmentID
        ? [booking.AirGroupSegmentID]
        : fl && Array.isArray(fl.SegmentIDs)
        ? fl.SegmentIDs
        : [];
    const bookingSegments = segIds
      .map((sid) => (draft.segments || []).find((s) => s.AirGroupSegmentID === sid))
      .filter(Boolean);

    const isRoundTrip = booking.TripType === 'Round Trip';
    let oldCalcTotal = 0;
    let newCalcTotal = 0;

    bookingSegments.forEach((seg) => {
      const priorBookings = (draft.bookings || []).filter((other, idx) => {
        if (other.AirGroupBookingID === booking.AirGroupBookingID) return false;
        if (bookingIdx !== -1 && idx < bookingIdx) return false;
        if (
          other.ApprovalStatus === 'Rejected' ||
          other.ApprovalStatus === 'Ticket Void' ||
          other.ApprovalStatus === 'Cancelled'
        ) {
          return false;
        }
        if (Array.isArray(other.SegmentIDs) && other.SegmentIDs.includes(seg.AirGroupSegmentID)) {
          return true;
        }
        if (other.AirGroupSegmentID === seg.AirGroupSegmentID) return true;
        const otherFl = (draft.flights || []).find((f) => f.AirGroupID === other.AirGroupID);
        if (
          otherFl &&
          Array.isArray(otherFl.SegmentIDs) &&
          otherFl.SegmentIDs.includes(seg.AirGroupSegmentID)
        ) {
          return true;
        }
        return false;
      });

      const priorBookedSeats = priorBookings.reduce(
        (sum, b) => sum + (Number(b.AdultCount) || 0) + (Number(b.ChildCount) || 0),
        0
      );

      const segWithPrior = { ...seg, BookedSeats: priorBookedSeats };
      oldCalcTotal += calculateSegmentPassengerTotal(
        segWithPrior,
        oldCounts.adt,
        oldCounts.cnn,
        oldCounts.inf,
        isRoundTrip
      ).total;
      newCalcTotal += calculateSegmentPassengerTotal(
        segWithPrior,
        booking.AdultCount,
        booking.ChildCount,
        booking.InfantCount,
        isRoundTrip
      ).total;
    });

    const oldTotalPrice = Number(booking.TotalPrice) || 0;
    let newTotalPrice = oldTotalPrice;

    if (oldCalcTotal > 0) {
      if (oldTotalPrice === oldCalcTotal) {
        newTotalPrice = newCalcTotal;
      } else {
        const delta = oldCalcTotal - newCalcTotal;
        newTotalPrice = Math.max(0, oldTotalPrice - delta);
      }
    } else {
      const oldSeated = oldCounts.adt + oldCounts.cnn;
      const newSeated = booking.AdultCount + booking.ChildCount;
      if (oldSeated > 0 && newSeated !== oldSeated) {
        newTotalPrice = Math.max(0, Math.round((oldTotalPrice / oldSeated) * newSeated));
      }
    }

    booking.TotalPrice = newTotalPrice;

    // If ticket was already issued for a Sub-Agent, adjust agent wallet balance & SALE statement entry
    if (
      booking.ApprovalStatus === 'Ticket Issued' &&
      booking.SubCompanyID &&
      booking.SubCompanyID !== 'DIRECT' &&
      newTotalPrice !== oldTotalPrice
    ) {
      const priceDiff = oldTotalPrice - newTotalPrice;
      const ag = (draft.subAgents || []).find((a) => a.SubCompanyID === booking.SubCompanyID);
      if (ag) {
        ag.CreditLimitBalance = Math.max(0, (Number(ag.CreditLimitBalance) || 0) + priceDiff);
      }
      if (Array.isArray(draft.creditTransactions)) {
        const saleTxIdx = draft.creditTransactions.findIndex(
          (tx) =>
            tx.SubCompanyID === booking.SubCompanyID &&
            tx.ReferencePNR === booking.PNR &&
            tx.Type === 'DEBIT'
        );
        if (saleTxIdx !== -1) {
          draft.creditTransactions[saleTxIdx].Amount = newTotalPrice;
          draft.creditTransactions[saleTxIdx].Description =
            formatSaleTransactionDescription({
              ...booking,
              Segments: bookingSegments
            }) || `PNR ${booking.PNR} ISSUED`;

          // Recompute running balances for this agent's transactions in chronological order
          let runningBal = null;
          for (let i = 0; i < draft.creditTransactions.length; i++) {
            const tx = draft.creditTransactions[i];
            if (tx.SubCompanyID !== booking.SubCompanyID) continue;
            if (runningBal === null) {
              runningBal = Number(tx.PreviousBalance) || 0;
            } else {
              tx.PreviousBalance = runningBal;
            }
            const amt = Number(tx.Amount) || 0;
            runningBal = tx.Type === 'CREDIT' ? runningBal + amt : runningBal - amt;
            tx.CurrentBalance = runningBal;
          }
        }
      }
    }
  };

  const updatePassenger = async (bookingId, passengerId, paxData) => {
    const targetBooking = (dbState.bookings || []).find(
      (booking) => booking.AirGroupBookingID === bookingId
    );
    const targetPassenger = (targetBooking?.Passengers || []).find(
      (passenger) => passenger.PassengerID === passengerId
    );
    const updatedPassenger = { ...targetPassenger, ...paxData };
    const bookingSegmentIds =
      targetBooking?.SegmentIDs?.length > 0
        ? targetBooking.SegmentIDs
        : targetBooking?.AirGroupSegmentID
        ? [targetBooking.AirGroupSegmentID]
        : (dbState.flights || []).find((flight) => flight.AirGroupID === targetBooking?.AirGroupID)
            ?.SegmentIDs || [];
    const departureDate = bookingSegmentIds
      .map((id) => (dbState.segments || []).find((segment) => segment.AirGroupSegmentID === id))
      .filter(Boolean)
      .map((segment) => segment.DepartureDate)
      .filter(Boolean)
      .sort()[0];
    const ageError = getPassengerAgeError(updatedPassenger, departureDate);
    if (ageError) throw new Error(ageError);

    updateLocalDb((draft) => {
      const booking = draft.bookings.find((b) => b.AirGroupBookingID === bookingId);
      if (booking) {
        const oldCounts = {
          adt:
            Number(booking.AdultCount) ||
            (booking.Passengers || []).filter((p) => p.PassengerType === 'Adult').length,
          cnn:
            Number(booking.ChildCount) ||
            (booking.Passengers || []).filter((p) => p.PassengerType === 'Child').length,
          inf:
            Number(booking.InfantCount) ||
            (booking.Passengers || []).filter((p) => p.PassengerType === 'Infant').length
        };
        const idx = (booking.Passengers || []).findIndex((p) => p.PassengerID === passengerId);
        if (idx !== -1) {
          booking.Passengers[idx] = { ...booking.Passengers[idx], ...paxData };
        }
        booking.AdultCount = (booking.Passengers || []).filter(
          (p) => p.PassengerType === 'Adult'
        ).length;
        booking.ChildCount = (booking.Passengers || []).filter(
          (p) => p.PassengerType === 'Child'
        ).length;
        booking.InfantCount = (booking.Passengers || []).filter(
          (p) => p.PassengerType === 'Infant'
        ).length;
        if (
          booking.AdultCount !== oldCounts.adt ||
          booking.ChildCount !== oldCounts.cnn ||
          booking.InfantCount !== oldCounts.inf
        ) {
          recalculateBookingFareAndWallet(draft, booking, oldCounts);
        }
      }
      return draft;
    });
    addToast('Passenger Updated Successfully.', 'success');
  };

  const addBookingPassenger = async (bookingId, paxData) => {
    if (isSubAgent) {
      throw new Error('Only Admin users can add passengers to an existing PNR.');
    }
    const targetBooking = (dbState.bookings || []).find(
      (booking) => booking.AirGroupBookingID === bookingId
    );
    if (!targetBooking) {
      throw new Error('Booking not found.');
    }
    if (
      targetBooking.ApprovalStatus === 'Cancelled' ||
      targetBooking.ApprovalStatus === 'Rejected' ||
      targetBooking.ApprovalStatus === 'Ticket Void'
    ) {
      throw new Error('Cannot add passengers to a cancelled, rejected, or voided PNR.');
    }
    const firstName = String(paxData?.FirstName || '').trim().toUpperCase();
    const lastName = String(paxData?.LastName || '').trim().toUpperCase();
    const passportNo = String(paxData?.PassportNumber || '').trim().toUpperCase();
    if (!firstName || !lastName) {
      throw new Error('First Name and Last Name are required.');
    }
    if (!passportNo) {
      throw new Error('Passport Number is required.');
    }

    const paxType = paxData?.PassengerType || 'Adult';
    const rawTitle = String(paxData?.Title || (paxType === 'Infant' ? 'INF' : paxType === 'Child' ? 'MSTR' : 'MR')).trim().toUpperCase();
    const normalizedTitle = paxType === 'Adult' && rawTitle === 'MISS' ? 'MS' : rawTitle;

    const bookingSegmentIds =
      targetBooking.SegmentIDs?.length > 0
        ? targetBooking.SegmentIDs
        : targetBooking.AirGroupSegmentID
        ? [targetBooking.AirGroupSegmentID]
        : (dbState.flights || []).find((flight) => flight.AirGroupID === targetBooking.AirGroupID)
            ?.SegmentIDs || [];

    const bookingSegments = bookingSegmentIds
      .map((id) => (enriched.segments || []).find((segment) => segment.AirGroupSegmentID === id))
      .filter(Boolean);

    const departureDate = bookingSegments
      .map((segment) => segment.DepartureDate)
      .filter(Boolean)
      .sort()[0];

    const candidatePax = {
      PassengerID: `PAX-${Date.now()}-${Math.floor(10 + Math.random() * 89)}`,
      PassengerType: paxType,
      Title: normalizedTitle,
      FirstName: firstName,
      LastName: lastName,
      Gender: paxData?.Gender || 'Male',
      DOB: paxData?.DOB || (paxType === 'Infant' ? '2025-01-01' : paxType === 'Child' ? '2018-01-01' : '1990-01-01'),
      Nationality: String(paxData?.Nationality || 'PAK').trim().toUpperCase(),
      PassportNumber: passportNo,
      PassportIssueDate: paxData?.PassportIssueDate || '2024-01-01',
      PassportExpiryDate: paxData?.PassportExpiryDate || '2030-01-01',
      TicketNumber:
        String(paxData?.TicketNumber || '').trim() ||
        (targetBooking.ApprovalStatus === 'Ticket Issued'
          ? `TKT-${Date.now().toString().slice(-6)}-${Math.floor(100 + Math.random() * 900)}`
          : '')
    };

    const ageError = getPassengerAgeError(candidatePax, departureDate);
    if (ageError) throw new Error(ageError);

    if (paxType !== 'Infant') {
      for (const seg of bookingSegments) {
        const left = Number(seg.SeatsLeft) || 0;
        if (left < 1) {
          throw new Error(
            `No seats left on ${seg.FlightNumber} (${seg.DepartureIata} -> ${seg.ArrivalIata}). Cannot add passenger.`
          );
        }
      }
    }

    updateLocalDb((draft) => {
      const booking = draft.bookings.find((b) => b.AirGroupBookingID === bookingId);
      if (booking) {
        const oldCounts = {
          adt:
            Number(booking.AdultCount) ||
            (booking.Passengers || []).filter((p) => p.PassengerType === 'Adult').length,
          cnn:
            Number(booking.ChildCount) ||
            (booking.Passengers || []).filter((p) => p.PassengerType === 'Child').length,
          inf:
            Number(booking.InfantCount) ||
            (booking.Passengers || []).filter((p) => p.PassengerType === 'Infant').length
        };
        booking.Passengers = [...(booking.Passengers || []), candidatePax];
        booking.AdultCount = booking.Passengers.filter((p) => p.PassengerType === 'Adult').length;
        booking.ChildCount = booking.Passengers.filter((p) => p.PassengerType === 'Child').length;
        booking.InfantCount = booking.Passengers.filter((p) => p.PassengerType === 'Infant').length;
        recalculateBookingFareAndWallet(draft, booking, oldCounts);
      }
      return draft;
    });
    addToast(`Passenger ${firstName} ${lastName} added and booking total updated.`, 'success');
  };

  const deletePassenger = async (bookingId, passengerId) => {
    const targetBooking = (dbState.bookings || []).find((b) => b.AirGroupBookingID === bookingId);
    if (targetBooking && (targetBooking.Passengers || []).length <= 1) {
      addToast(
        'Cannot remove the only passenger in a booking. Cancel or Void the booking instead.',
        'error'
      );
      return;
    }
    updateLocalDb((draft) => {
      const booking = draft.bookings.find((b) => b.AirGroupBookingID === bookingId);
      if (booking && (booking.Passengers || []).length > 1) {
        const oldCounts = {
          adt:
            Number(booking.AdultCount) ||
            (booking.Passengers || []).filter((p) => p.PassengerType === 'Adult').length,
          cnn:
            Number(booking.ChildCount) ||
            (booking.Passengers || []).filter((p) => p.PassengerType === 'Child').length,
          inf:
            Number(booking.InfantCount) ||
            (booking.Passengers || []).filter((p) => p.PassengerType === 'Infant').length
        };
        booking.Passengers = (booking.Passengers || []).filter(
          (p) => p.PassengerID !== passengerId
        );
        booking.AdultCount = booking.Passengers.filter((p) => p.PassengerType === 'Adult').length;
        booking.ChildCount = booking.Passengers.filter((p) => p.PassengerType === 'Child').length;
        booking.InfantCount = booking.Passengers.filter((p) => p.PassengerType === 'Infant').length;
        recalculateBookingFareAndWallet(draft, booking, oldCounts);
      }
      return draft;
    });
    addToast('Passenger removed and booking total fare updated.', 'info');
  };

  // --- Flight Group mutations ---
  const createFlight = async (payload) => {
    const newFlight = {
      AirGroupID: payload.AirGroupID || `AG-${Math.floor(500 + Math.random() * 9000)}`,
      Title: payload.Title || 'Group Flight',
      Category: payload.Category || 'Tourism',
      TripType: payload.TripType || 'Round',
      Airline: payload.Airline || payload.ValidatingCarrier || 'HH',
      ValidatingCarrier: payload.ValidatingCarrier || 'HH',
      ValidatingCarrierName: payload.ValidatingCarrierName || payload.ValidatingCarrier || 'Taban Airlines',
      SupplierName: payload.SupplierName || 'Direct Airline Inventory',
      isDomestic: Boolean(payload.isDomestic),
      isSOTO: Boolean(payload.isSOTO),
      isEnabled: payload.isEnabled !== undefined ? Boolean(payload.isEnabled) : true,
      PNR_GDS: payload.PNR_GDS || generatePNR('GD'),
      PNR_AIRLINE: payload.PNR_AIRLINE || generatePNR('AR'),
      TimeLimit: payload.TimeLimit || '',
      GroupDepartureDate: payload.GroupDepartureDate || '',
      GroupDepartureIata: payload.GroupDepartureIata || 'KHI',
      TotalSeats: Number(payload.TotalSeats) || 160,
      SeatsLeft: Number(payload.TotalSeats) || 160,
      AdultPrice: Number(payload.AdultPrice) || 0,
      AdultBasicFare: Number(payload.AdultBasicFare) || 0,
      AdultTax: Number(payload.AdultTax) || 0,
      ChildPrice: Number(payload.ChildPrice) || 0,
      ChildBasicFare: Number(payload.ChildBasicFare) || 0,
      ChildTax: Number(payload.ChildTax) || 0,
      InfantPrice: Number(payload.InfantPrice) || 0,
      InfantBasicFare: Number(payload.InfantBasicFare) || 0,
      InfantTax: Number(payload.InfantTax) || 0,
      SegmentIDs: Array.isArray(payload.SegmentIDs) ? payload.SegmentIDs : [],
      Timestamp: formatNow()
    };
    updateLocalDb((draft) => {
      draft.flights.unshift(newFlight);
      return draft;
    });
    addToast('Flight Saved Successfully.', 'success');
  };

  const updateFlight = async (id, payload) => {
    updateLocalDb((draft) => {
      const idx = draft.flights.findIndex((f) => f.AirGroupID === id);
      if (idx !== -1) {
        draft.flights[idx] = { ...draft.flights[idx], ...payload };
      }
      return draft;
    });
    addToast('Flight Updated Successfully.', 'success');
  };

  const deleteFlight = async (id) => {
    updateLocalDb((draft) => {
      draft._deletedIds = Array.from(new Set([...(draft._deletedIds || []), id]));
      draft.flights = draft.flights.filter((f) => f.AirGroupID !== id);
      return draft;
    });
    addToast('Flight Deleted Successfully.', 'info');
  };

  // --- Segment mutations ---
  const createSegment = async (p) => {
    const newSeg = {
      ...p,
      AirGroupSegmentID: p.AirGroupSegmentID || `SEG-${Math.floor(1000 + Math.random() * 9000)}`,
      TotalSeats: Number(p.TotalSeats) || 160,
      AvailableSeats: Number(p.TotalSeats) || 160
    };
    updateLocalDb((draft) => {
      draft.segments.unshift(newSeg);
      return draft;
    });
    addToast('Segment saved successfully.', 'success');
  };

  const updateSegment = async (id, payload) => {
    updateLocalDb((draft) => {
      const idx = draft.segments.findIndex((s) => s.AirGroupSegmentID === id);
      if (idx !== -1) {
        draft.segments[idx] = { ...draft.segments[idx], ...payload };
      }
      return draft;
    });
    addToast('Segment saved successfully.', 'success');
  };

  const deleteSegment = async (id) => {
    updateLocalDb((draft) => {
      draft._deletedIds = Array.from(new Set([...(draft._deletedIds || []), id]));
      draft.segments = draft.segments.filter((s) => s.AirGroupSegmentID !== id);
      return draft;
    });
    addToast('Segment Deleted Successfully.', 'info');
  };

  // --- SubAgent & User mutations ---
  const createSubAgent = async (p) => {
    if (!p.CompanyName) throw new Error('Company Name is required.');
    const rawPass = p.PassCode ? String(p.PassCode).trim() : 'Pass@1234';
    if (!isPasswordHashed(rawPass)) {
      const check = validateStrongPassword(rawPass);
      if (!check.valid) throw new Error(check.error);
    }
    const subCompanyId = `SUB-${Math.floor(205 + Math.random() * 800)}`;
    const hashedPass = await hashPassword(rawPass);
    const initialUsers = [];
    if (p.LoginID && String(p.LoginID).trim()) {
      initialUsers.push({
        UserID: `USR-${Math.floor(100 + Math.random() * 9000)}`,
        SubCompanyID: subCompanyId,
        LoginID: String(p.LoginID).trim(),
        PassCode: hashedPass,
        FullName: p.FullName || p.CompanyName,
        Email: p.Email || '',
        Designation: 'Sub Agent',
        WhatsAppNumber: p.MobileNumber || '',
        AccountType: 'Sub Agent',
        AccountStatus: p.AccountStatus || 'Enable',
        Reset2FA: false
      });
    }
    const initialCredit = Number(p.CreditLimitBalance ?? p.CreditLimit) || 0;
    const newAgent = {
      ...p,
      PassCode: hashedPass,
      SubCompanyID: subCompanyId,
      CreditLimit: Number(p.CreditLimit) || 0,
      CreditLimitBalance: initialCredit,
      OpeningBalance: initialCredit,
      Created: new Date().toLocaleDateString('en-GB', {
        day: '2-digit',
        month: 'short',
        year: 'numeric'
      }),
      Users: initialUsers
    };
    updateLocalDb((draft) => {
      draft.subAgents.unshift(newAgent);
      return draft;
    });
    addToast('SubAgent created successfully.', 'success');
  };

  const updateSubAgent = async (id, payload) => {
    const nextPayload = { ...payload };
    if (nextPayload.PassCode && String(nextPayload.PassCode).trim() && !isPasswordHashed(nextPayload.PassCode)) {
      const check = validateStrongPassword(nextPayload.PassCode);
      if (!check.valid) throw new Error(check.error);
      nextPayload.PassCode = await hashPassword(String(nextPayload.PassCode).trim());
    }
    updateLocalDb((draft) => {
      const idx = draft.subAgents.findIndex((a) => a.SubCompanyID === id);
      if (idx !== -1) {
        const existing = draft.subAgents[idx];
        const nextLimit =
          nextPayload.CreditLimit !== undefined
            ? Number(nextPayload.CreditLimit) || 0
            : Number(existing.CreditLimit) || 0;
        let nextBalance =
          nextPayload.CreditLimitBalance !== undefined
            ? Number(nextPayload.CreditLimitBalance) || 0
            : Number(existing.CreditLimitBalance) || 0;

        // If CreditLimit was changed without an explicit CreditLimitBalance override, adjust balance by delta
        if (
          nextPayload.CreditLimit !== undefined &&
          nextPayload.CreditLimitBalance === undefined &&
          nextLimit !== Number(existing.CreditLimit)
        ) {
          const delta = nextLimit - (Number(existing.CreditLimit) || 0);
          nextBalance = Math.max(0, (Number(existing.CreditLimitBalance) || 0) + delta);
        }

        const prevBal = Number(existing.CreditLimitBalance) || 0;
        draft.subAgents[idx] = {
          ...existing,
          ...nextPayload,
          CreditLimit: nextLimit,
          CreditLimitBalance: nextBalance
        };
        if (nextBalance !== prevBal) {
          const diff = nextBalance - prevBal;
          draft.creditTransactions = draft.creditTransactions || [];
          draft.creditTransactions.push({
            TransactionID: `TXN-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
            SubCompanyID: existing.SubCompanyID,
            CompanyName: payload.CompanyName || existing.CompanyName,
            DateTime: formatNow(),
            IsoTimestamp: new Date().toISOString(),
            Voucher: diff > 0 ? 'RV' : 'ADJ',
            Type: diff > 0 ? 'CREDIT' : 'DEBIT',
            Description:
              diff > 0
                ? `${Math.abs(diff)} CREDIT TO ACCOUNT (ADMIN ADJUST)`
                : `${Math.abs(diff)} DEBIT ADJUSTMENT BY ADMIN`,
            ReferencePNR: '',
            PreviousBalance: prevBal,
            Amount: Math.abs(diff),
            CurrentBalance: nextBalance,
            PerformedBy: user?.LoginID || 'admin'
          });
        }
      }
      return draft;
    });
    addToast('SubAgent updated successfully.', 'success');
  };

  const topUpSubAgentCredit = async (id, addAmount) => {
    const amount = Number(addAmount) || 0;
    if (amount <= 0) {
      throw new Error('Please enter a valid credit amount greater than 0.');
    }
    updateLocalDb((draft) => {
      const ag = draft.subAgents.find((a) => a.SubCompanyID === id);
      if (ag) {
        const prevBal = Number(ag.CreditLimitBalance) || 0;
        const nextBal = prevBal + amount;
        ag.CreditLimit = (Number(ag.CreditLimit) || 0) + amount;
        ag.CreditLimitBalance = nextBal;
        draft.creditTransactions = draft.creditTransactions || [];
        draft.creditTransactions.push({
          TransactionID: `TXN-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
          SubCompanyID: ag.SubCompanyID,
          CompanyName: ag.CompanyName,
          DateTime: formatNow(),
          IsoTimestamp: new Date().toISOString(),
          Voucher: 'RV',
          Type: 'CREDIT',
          Description: `${amount} CREDIT TO ACCOUNT`,
          ReferencePNR: '',
          PreviousBalance: prevBal,
          Amount: amount,
          CurrentBalance: nextBal,
          PerformedBy: user?.LoginID || 'admin'
        });
      }
      return draft;
    });
    addToast(`Added PKR ${amount.toLocaleString('en-US')} credit successfully.`, 'success');
  };

  const deleteSubAgent = async (id) => {
    updateLocalDb((draft) => {
      draft._deletedIds = Array.from(new Set([...(draft._deletedIds || []), id]));
      draft.subAgents = draft.subAgents.filter((a) => a.SubCompanyID !== id);
      return draft;
    });
    addToast('SubAgent Deleted Successfully.', 'info');
  };

  const createSubAgentUser = async (subCompanyId, u) => {
    if (!u.LoginID || !u.FullName || !u.Email) {
      throw new Error('Login ID, Full Name, and Email are required.');
    }
    const rawPass = u.PassCode ? String(u.PassCode).trim() : 'Pass@1234';
    if (!isPasswordHashed(rawPass)) {
      const check = validateStrongPassword(rawPass);
      if (!check.valid) throw new Error(check.error);
    }
    const hashedPass = await hashPassword(rawPass);
    const newUser = {
      UserID: `USR-${Math.floor(100 + Math.random() * 9000)}`,
      SubCompanyID: subCompanyId,
      LoginID: u.LoginID,
      PassCode: hashedPass,
      FullName: u.FullName,
      Email: u.Email,
      Designation: u.Designation || 'Ticketing Executive',
      WhatsAppNumber: u.WhatsAppNumber || '',
      AccountType: u.AccountType || 'Operator',
      AccountStatus: u.AccountType ? u.AccountStatus || 'Enable' : 'Enable',
      Reset2FA: Boolean(u.Reset2FA)
    };
    updateLocalDb((draft) => {
      const ag = draft.subAgents.find((a) => a.SubCompanyID === subCompanyId);
      if (ag) {
        ag.Users = ag.Users || [];
        ag.Users.push(newUser);
      }
      return draft;
    });
    addToast('User created successfully.', 'success');
  };

  const updateSubAgentUser = async (subCompanyId, userId, payload) => {
    const nextPayload = { ...payload };
    if (nextPayload.PassCode && !isPasswordHashed(nextPayload.PassCode)) {
      const check = validateStrongPassword(nextPayload.PassCode);
      if (!check.valid) throw new Error(check.error);
      nextPayload.PassCode = await hashPassword(nextPayload.PassCode);
    }
    if (nextPayload.Reset2FA) {
      nextPayload.TwoFactorSecret = generateTotpSecret(16);
      nextPayload.TwoFactorEnrolled = false;
      nextPayload.Reset2FA = false;
    }
    updateLocalDb((draft) => {
      const ag = draft.subAgents.find((a) => a.SubCompanyID === subCompanyId);
      if (ag) {
        const idx = (ag.Users || []).findIndex((u) => u.UserID === userId);
        if (idx !== -1) {
          ag.Users[idx] = { ...ag.Users[idx], ...nextPayload };
        }
      }
      return draft;
    });
    addToast('User updated successfully.', 'success');
  };

  const deleteSubAgentUser = async (subCompanyId, userId) => {
    updateLocalDb((draft) => {
      const ag = draft.subAgents.find((a) => a.SubCompanyID === subCompanyId);
      if (ag) {
        ag.Users = (ag.Users || []).filter((u) => u.UserID !== userId);
      }
      return draft;
    });
    addToast('User Deleted Successfully.', 'info');
  };

  // --- Master Admin -> Admin User Management ---
  const createAdminUser = async (payload) => {
    const cleanLogin = String(payload.LoginID || '').trim();
    if (!cleanLogin || !payload.PassCode || !payload.FullName) {
      throw new Error('Login ID, Password, and Full Name are required.');
    }
    const existsInAdmins = (enriched.adminUsers || []).some(
      (a) => a.LoginID && a.LoginID.toLowerCase() === cleanLogin.toLowerCase()
    );
    const existsInAgents = (dbState.subAgents || []).some(
      (ag) =>
        (ag.LoginID && ag.LoginID.toLowerCase() === cleanLogin.toLowerCase()) ||
        (ag.Users || []).some((u) => u.LoginID && u.LoginID.toLowerCase() === cleanLogin.toLowerCase())
    );
    if (existsInAdmins || existsInAgents) {
      throw new Error(`Login ID "${cleanLogin}" is already in use.`);
    }

    const passCheck = validateStrongPassword(payload.PassCode);
    if (!passCheck.valid) {
      throw new Error(passCheck.error);
    }
    const hashedPass = await hashPassword(payload.PassCode);
    const newAdmin = {
      AdminID: `ADM-${Math.floor(1000 + Math.random() * 9000)}`,
      LoginID: cleanLogin,
      PassCode: hashedPass,
      FullName: payload.FullName.trim(),
      Email: payload.Email || '',
      Phone: payload.Phone || '',
      Designation: payload.Designation || 'Operations Admin',
      Role: payload.Role === 'Master Admin' ? 'Master Admin' : 'Admin',
      AccountStatus: payload.AccountStatus || 'Enable',
      Permissions:
        payload.Role === 'Master Admin'
          ? { ...ALL_ADMIN_PERMISSIONS }
          : { ...(payload.Permissions || {}) },
      Created: new Date().toLocaleDateString('en-GB', {
        day: '2-digit',
        month: 'short',
        year: 'numeric'
      })
    };

    updateLocalDb((draft) => {
      const currentList = Array.isArray(draft.adminUsers) ? draft.adminUsers : [];
      const hasMaster = currentList.some(
        (a) =>
          a.Role === 'Master Admin' ||
          (a.LoginID && a.LoginID.toLowerCase() === DEFAULT_MASTER_ADMIN.LoginID.toLowerCase())
      );
      draft.adminUsers = hasMaster
        ? [...currentList, newAdmin]
        : [DEFAULT_MASTER_ADMIN, ...currentList, newAdmin];
      return draft;
    });
    addToast(`Admin "${newAdmin.FullName}" created successfully.`, 'success');
  };

  const updateAdminUser = async (adminId, payload) => {
    const nextPayload = { ...payload };
    if (nextPayload.PassCode && String(nextPayload.PassCode).trim()) {
      const passCheck = validateStrongPassword(nextPayload.PassCode);
      if (!passCheck.valid) {
        throw new Error(passCheck.error);
      }
      nextPayload.PassCode = await hashPassword(String(nextPayload.PassCode).trim());
    } else {
      delete nextPayload.PassCode;
    }

    updateLocalDb((draft) => {
      const currentList = Array.isArray(draft.adminUsers) ? draft.adminUsers : [];
      const hasMaster = currentList.some(
        (a) =>
          a.Role === 'Master Admin' ||
          (a.LoginID && a.LoginID.toLowerCase() === DEFAULT_MASTER_ADMIN.LoginID.toLowerCase())
      );
      const list = hasMaster ? [...currentList] : [DEFAULT_MASTER_ADMIN, ...currentList];
      const idx = list.findIndex((a) => a.AdminID === adminId);
      if (idx !== -1) {
        const existing = list[idx];
        const isMaster = existing.Role === 'Master Admin';
        list[idx] = {
          ...existing,
          ...nextPayload,
          PassCode: nextPayload.PassCode || existing.PassCode,
          Role: isMaster ? 'Master Admin' : nextPayload.Role || existing.Role || 'Admin',
          AccountStatus: isMaster ? 'Enable' : nextPayload.AccountStatus || existing.AccountStatus,
          Permissions: isMaster
            ? { ...ALL_ADMIN_PERMISSIONS }
            : { ...(nextPayload.Permissions || existing.Permissions || {}) }
        };
      }
      draft.adminUsers = list;
      return draft;
    });
    addToast('Admin account updated successfully.', 'success');
  };

  const changeOwnPassword = async (currentPassword, newPassword) => {
    if (!user?.LoginID) throw new Error('You must be signed in to change your password.');
    if (!currentPassword || !newPassword) {
      throw new Error('Please enter both current and new password.');
    }
    const cleanNew = String(newPassword).trim();
    const passCheck = validateStrongPassword(cleanNew);
    if (!passCheck.valid) {
      throw new Error(passCheck.error);
    }

    const cleanLogin = user.LoginID.toLowerCase();

    if (isAdmin) {
      const admRecord = (enriched.adminUsers || []).find(
        (a) => a.LoginID && a.LoginID.toLowerCase() === cleanLogin
      );
      if (!admRecord) throw new Error('Admin account record not found.');
      const valid = await verifyPassword(currentPassword, admRecord.PassCode);
      if (!valid) throw new Error('Current password is incorrect.');
      const newHashed = await hashPassword(cleanNew);

      updateLocalDb((draft) => {
        const currentList = Array.isArray(draft.adminUsers) ? draft.adminUsers : [];
        const hasMaster = currentList.some(
          (a) =>
            a.Role === 'Master Admin' ||
            (a.LoginID && a.LoginID.toLowerCase() === DEFAULT_MASTER_ADMIN.LoginID.toLowerCase())
        );
        const list = hasMaster ? [...currentList] : [{ ...DEFAULT_MASTER_ADMIN }, ...currentList];
        const idx = list.findIndex(
          (a) => a.LoginID && a.LoginID.toLowerCase() === cleanLogin
        );
        if (idx !== -1) {
          list[idx] = { ...list[idx], PassCode: newHashed };
        }
        draft.adminUsers = list;
        return draft;
      });
      addToast('Password updated successfully.', 'success');
      return;
    }

    // Sub-Agent password change
    let foundSubAgent = null;
    let foundSubUser = null;
    for (const ag of dbState.subAgents || []) {
      for (const u of ag.Users || []) {
        if (u.LoginID && u.LoginID.toLowerCase() === cleanLogin) {
          foundSubAgent = ag;
          foundSubUser = u;
          break;
        }
      }
      if (!foundSubUser && ag.LoginID && ag.LoginID.toLowerCase() === cleanLogin) {
        foundSubAgent = ag;
      }
      if (foundSubAgent) break;
    }

    if (!foundSubAgent) throw new Error('User account record not found.');
    const storedHash = foundSubUser ? foundSubUser.PassCode : foundSubAgent.PassCode;
    const valid = await verifyPassword(currentPassword, storedHash);
    if (!valid) throw new Error('Current password is incorrect.');
    const newHashed = await hashPassword(cleanNew);

    updateLocalDb((draft) => {
      const ag = draft.subAgents.find((a) => a.SubCompanyID === foundSubAgent.SubCompanyID);
      if (ag) {
        if (ag.LoginID && ag.LoginID.toLowerCase() === cleanLogin) {
          ag.PassCode = newHashed;
        }
        if (Array.isArray(ag.Users)) {
          ag.Users = ag.Users.map((u) =>
            u.LoginID && u.LoginID.toLowerCase() === cleanLogin
              ? { ...u, PassCode: newHashed }
              : u
          );
        }
      }
      return draft;
    });
    addToast('Password updated successfully.', 'success');
  };

  const resetAdmin2FA = async (adminId) => {
    const freshSecret = generateTotpSecret(16);
    updateLocalDb((draft) => {
      const currentList = Array.isArray(draft.adminUsers) ? draft.adminUsers : [];
      const hasMaster = currentList.some(
        (a) =>
          a.Role === 'Master Admin' ||
          (a.LoginID && a.LoginID.toLowerCase() === DEFAULT_MASTER_ADMIN.LoginID.toLowerCase())
      );
      const list = hasMaster ? [...currentList] : [{ ...DEFAULT_MASTER_ADMIN }, ...currentList];
      const idx = list.findIndex((a) => a.AdminID === adminId);
      if (idx !== -1) {
        list[idx] = {
          ...list[idx],
          TwoFactorSecret: freshSecret,
          TwoFactorEnrolled: false,
          Reset2FA: false
        };
      }
      draft.adminUsers = list;
      return draft;
    });
    addToast('2FA has been reset. Admin will scan a new QR code on next login.', 'info');
  };

  const deleteAdminUser = async (adminId) => {
    const target = (enriched.adminUsers || []).find((a) => a.AdminID === adminId);
    if (target?.Role === 'Master Admin') {
      throw new Error('Master Admin account cannot be deleted.');
    }
    updateLocalDb((draft) => {
      draft._deletedIds = Array.from(new Set([...(draft._deletedIds || []), adminId]));
      draft.adminUsers = (draft.adminUsers || []).filter((a) => a.AdminID !== adminId);
      return draft;
    });
    addToast('Admin account deleted successfully.', 'info');
  };

  // Role-based filtering: Sub Agents ONLY see their own bookings & agency
  const visibleBookings = React.useMemo(() => {
    if (!isSubAgent) return enriched.bookings;
    return enriched.bookings.filter((b) => b.SubCompanyID === user.SubCompanyID);
  }, [enriched.bookings, isSubAgent, user]);

  const visibleSubAgents = React.useMemo(() => {
    if (!isSubAgent) return enriched.subAgents;
    return enriched.subAgents.filter((a) => a.SubCompanyID === user.SubCompanyID);
  }, [enriched.subAgents, isSubAgent, user]);

  const visibleCreditTransactions = React.useMemo(() => {
    const list = enriched.creditTransactions || [];
    if (!isSubAgent) return list;
    return list.filter((t) => t.SubCompanyID === user.SubCompanyID);
  }, [enriched.creditTransactions, isSubAgent, user]);

  const visibleStats = React.useMemo(() => {
    if (!isSubAgent) return enriched.stats;
    const validOwnBookings = visibleBookings.filter(
      (b) =>
        b.ApprovalStatus !== 'Rejected' &&
        b.ApprovalStatus !== 'Ticket Void' &&
        b.ApprovalStatus !== 'Cancelled'
    );
    const ownSales = validOwnBookings.reduce((acc, b) => acc + (Number(b.TotalPrice) || 0), 0);
    return {
      TotalSubAgents: 1,
      TotalBookings: visibleBookings.length,
      TotalUsers: (visibleSubAgents[0]?.Users || []).length || 1,
      TotalBookingPrice: ownSales
    };
  }, [enriched.stats, isSubAgent, visibleBookings, visibleSubAgents]);

  return (
    <PortalContext.Provider
      value={{
        user: effectiveUser,
        isAdmin,
        isMasterAdmin,
        isSubAgent,
        hasPermission,
        adminUsers: enriched.adminUsers,
        loading,
        language,
        setLanguage,
        showTimeoutModal,
        setShowTimeoutModal,
        extendSession,
        toasts,
        addToast,
        stats: visibleStats,
        airports: enriched.airports,
        airlines: enriched.airlines,
        suppliers: enriched.suppliers,
        segments: enriched.segments,
        activeSegments: enriched.activeSegments,
        flownSegments: enriched.flownSegments,
        flights: enriched.flights,
        bookings: visibleBookings,
        subAgents: visibleSubAgents,
        creditTransactions: visibleCreditTransactions,
        login,
        verifyOtpAndFinishLogin,
        logout,
        createBooking,
        updateBooking,
        approveBooking,
        rejectBooking,
        issueTicket,
        voidBooking,
        cancelBooking,
        deleteBooking,
        updatePassenger,
        addBookingPassenger,
        deletePassenger,
        createFlight,
        updateFlight,
        deleteFlight,
        createSegment,
        updateSegment,
        deleteSegment,
        createSubAgent,
        updateSubAgent,
        topUpSubAgentCredit,
        deleteSubAgent,
        createSubAgentUser,
        updateSubAgentUser,
        deleteSubAgentUser,
        createAdminUser,
        updateAdminUser,
        resetAdmin2FA,
        deleteAdminUser,
        changeOwnPassword
      }}
    >
      {children}
    </PortalContext.Provider>
  );
}

export function usePortal() {
  const ctx = useContext(PortalContext);
  if (!ctx) throw new Error('usePortal must be used within a PortalProvider');
  return ctx;
}
