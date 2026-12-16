import React, { createContext, useContext, useState, useCallback, useEffect, useRef } from 'react';
import Pusher from 'pusher-js';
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
import { apiCall } from '../utils/apiClient';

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

function getEmptyDbState() {
  return JSON.parse(JSON.stringify(initialSeedData));
}

function loadLocalDb() {
  // Clean up any legacy full-DB localStorage caches so shared PCs never leak previous user data
  try {
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem('ota_portal_token');
  } catch {}
  return getEmptyDbState();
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

    const externalBooked = Math.max(0, Number(s.ExternalBookedSeats) || 0);
    const bookedSeats = issuedSeats + reservedSeats + externalBooked;

    const t1Seats = Number(s.Tier1Seats) || 0;
    const t2Seats = Number(s.Tier2Seats) || 0;
    const t3Seats = Number(s.Tier3Seats) || 0;
    const t4Seats = Number(s.Tier4Seats) || 0;
    const t5Seats = Number(s.Tier5Seats) || 0;
    const tierSeatsArr = [t1Seats, t2Seats, t3Seats, t4Seats, t5Seats];
    const sumTierSeats = tierSeatsArr.reduce((a, b) => a + b, 0);
    const hasTiers = sumTierSeats > 0;

    const totalSeats = Number(s.TotalSeats) > 0 ? Number(s.TotalSeats) : sumTierSeats;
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
  const [isInitialLoading, setIsInitialLoading] = useState(() => Boolean(localStorage.getItem('ota_portal_user')));
  const [activeRequests, setActiveRequests] = useState(0);
  const [realtimeConfig, setRealtimeConfig] = useState({ enabled: false, key: '', cluster: 'ap2' });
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
    if (!localStorage.getItem('ota_portal_user')) return;
    try {
      const data = await apiCall('/api/db');
      if (data?.realtime) {
        setRealtimeConfig((prev) =>
          prev.key === data.realtime.key &&
          prev.cluster === data.realtime.cluster &&
          prev.enabled === data.realtime.enabled
            ? prev
            : data.realtime
        );
      }
      if (data?.ok && data.state && pendingSavesRef.current === 0) {
        setDbState(data.state);
      }
    } catch (err) {
      if (err?.statusCode === 401) {
        setUser(null);
        setDbState(getEmptyDbState());
        setShowTimeoutModal(false);
        localStorage.removeItem('ota_portal_user');
        localStorage.removeItem(LAST_ACTIVITY_KEY);
      }
    } finally {
      setIsInitialLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!user) {
      setIsInitialLoading(false);
      return;
    }
    setIsInitialLoading(true);
    fetchRemoteDb();
    // When Pusher real-time WebSocket is active, drop polling to a 3-min safety net;
    // otherwise keep 15s polling as automatic fallback.
    const pollMs = realtimeConfig.enabled ? 180000 : 15000;
    const interval = setInterval(fetchRemoteDb, pollMs);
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
  }, [user, fetchRemoteDb, realtimeConfig.enabled]);

  // Real-Time WebSocket Sync via Pusher Channels (Admin <-> Admin <-> Sub-Agents in < 200ms)
  useEffect(() => {
    if (!user || !realtimeConfig.enabled || !realtimeConfig.key) return;

    const userIsSubAgent = Boolean(user.SubCompanyID && user.SubCompanyID !== 'ADMIN');
    const pusher = new Pusher(realtimeConfig.key, {
      cluster: realtimeConfig.cluster || 'ap2',
      channelAuthorization: {
        endpoint: '/api/auth?action=pusher-auth',
        transport: 'ajax'
      }
    });

    const upsertBooking = (incoming) => {
      if (!incoming?.AirGroupBookingID) return;
      setDbState((prev) => {
        const list = prev.bookings || [];
        const idx = list.findIndex((b) => b.AirGroupBookingID === incoming.AirGroupBookingID);
        const nextBookings =
          idx >= 0
            ? list.map((b, i) => (i === idx ? incoming : b))
            : [incoming, ...list];
        return { ...prev, bookings: nextBookings };
      });
    };

    const removeBooking = (bookingId) => {
      if (!bookingId) return;
      setDbState((prev) => ({
        ...prev,
        bookings: (prev.bookings || []).filter((b) => b.AirGroupBookingID !== bookingId)
      }));
    };

    const primaryChannelName = userIsSubAgent
      ? `private-agent-${user.SubCompanyID}`
      : 'private-admins';
    const primaryChannel = pusher.subscribe(primaryChannelName);

    primaryChannel.bind('booking-created', (payload) => upsertBooking(payload?.booking));
    primaryChannel.bind('booking-updated', (payload) => upsertBooking(payload?.booking));
    primaryChannel.bind('booking-deleted', (payload) => removeBooking(payload?.bookingId));
    primaryChannel.bind('booking-sync-required', () => fetchRemoteDb());
    primaryChannel.bind('wallet-updated', (payload) => {
      if (!payload?.subAgent && !payload?.transaction) return;
      setDbState((prev) => {
        const nextAgents = payload.subAgent
          ? (prev.subAgents || []).some((a) => a.SubCompanyID === payload.subAgent.SubCompanyID)
            ? (prev.subAgents || []).map((a) =>
                a.SubCompanyID === payload.subAgent.SubCompanyID ? payload.subAgent : a
              )
            : [...(prev.subAgents || []), payload.subAgent]
          : prev.subAgents;

        const existingTxs = prev.creditTransactions || [];
        const nextTxs =
          payload.transaction &&
          !existingTxs.some((t) => t.TransactionID === payload.transaction.TransactionID)
            ? [payload.transaction, ...existingTxs]
            : existingTxs;

        return { ...prev, subAgents: nextAgents, creditTransactions: nextTxs };
      });
    });

    const inventoryChannel = pusher.subscribe('private-inventory');
    inventoryChannel.bind('inventory-updated', (payload) => {
      const updates = Array.isArray(payload?.segments) ? payload.segments : [];
      if (updates.length === 0) return;
      const byId = Object.fromEntries(updates.map((u) => [u.AirGroupSegmentID, u]));
      setDbState((prev) => {
        const myBookings = prev.bookings || [];
        const nextSegments = (prev.segments || []).map((seg) => {
          const snap = byId[seg.AirGroupSegmentID];
          if (!snap) return seg;
          if (!userIsSubAgent) {
            return { ...seg, TotalSeats: snap.TotalSeats ?? seg.TotalSeats, ExternalBookedSeats: 0 };
          }
          let myBooked = 0;
          for (const b of myBookings) {
            if (
              b.ApprovalStatus === 'Cancelled' ||
              b.ApprovalStatus === 'Rejected' ||
              b.ApprovalStatus === 'Ticket Void'
            ) {
              continue;
            }
            const segIds = Array.isArray(b.SegmentIDs) ? b.SegmentIDs : [b.AirGroupSegmentID];
            if (segIds.includes(seg.AirGroupSegmentID)) {
              myBooked += (Number(b.AdultCount) || 0) + (Number(b.ChildCount) || 0);
            }
          }
          return {
            ...seg,
            TotalSeats: snap.TotalSeats ?? seg.TotalSeats,
            ExternalBookedSeats: Math.max(0, (Number(snap.BookedSeats) || 0) - myBooked)
          };
        });
        return { ...prev, segments: nextSegments };
      });
    });

    inventoryChannel.bind('segment-updated', (payload) => {
      const incoming = payload?.segment;
      if (!incoming?.AirGroupSegmentID) return;
      setDbState((prev) => {
        const list = prev.segments || [];
        const exists = list.some((s) => s.AirGroupSegmentID === incoming.AirGroupSegmentID);
        const nextSegments = exists
          ? list.map((s) =>
              s.AirGroupSegmentID === incoming.AirGroupSegmentID
                ? { ...s, ...incoming }
                : s
            )
          : [...list, { ...incoming, ExternalBookedSeats: 0 }];
        return { ...prev, segments: nextSegments };
      });
    });

    inventoryChannel.bind('segment-deleted', (payload) => {
      const segId = payload?.segmentId;
      if (!segId) return;
      setDbState((prev) => ({
        ...prev,
        segments: (prev.segments || []).filter((s) => s.AirGroupSegmentID !== segId)
      }));
    });

    // If Wi-Fi drops and reconnects, catch up cleanly with a single sync
    let hasConnectedOnce = false;
    pusher.connection.bind('connected', () => {
      if (hasConnectedOnce) {
        fetchRemoteDb();
      }
      hasConnectedOnce = true;
    });

    return () => {
      try {
        pusher.unsubscribe(primaryChannelName);
        pusher.unsubscribe('private-inventory');
        pusher.disconnect();
      } catch {}
    };
  }, [user, realtimeConfig.enabled, realtimeConfig.key, realtimeConfig.cluster, fetchRemoteDb]);

  // Execute an atomic REST API mutation, await server confirmation, then refresh live state
  const runAtomicApi = useCallback(
    async (url, body) => {
      pendingSavesRef.current += 1;
      setActiveRequests((c) => c + 1);
      try {
        const res = await apiCall(url, { method: 'POST', body });
        return res;
      } finally {
        pendingSavesRef.current = Math.max(0, pendingSavesRef.current - 1);
        setActiveRequests((c) => Math.max(0, c - 1));
      }
    },
    []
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

    const res = await apiCall('/api/auth', {
      method: 'POST',
      body: { action: 'login', loginId, password, require2FA: Boolean(require2FA) }
    });

    if (res.status === '2fa_required') {
      return {
        status: '2fa_required',
        isEnrolled: Boolean(res.isEnrolled),
        manualKey: res.manualKey || '',
        otpAuthUri: res.otpAuthUri || '',
        secret: res.challengeToken,
        user: res.user
      };
    }

    setUser(res.user);
    localStorage.setItem('ota_portal_user', JSON.stringify(res.user));
    localStorage.setItem(LAST_ACTIVITY_KEY, String(Date.now()));
    addToast(`Welcome, ${res.user.FullName || res.user.LoginID}`, 'success');
    return { status: 'authenticated', user: res.user };
  };

  const verifyOtpAndFinishLogin = async (pendingUser, otp, challengeToken) => {
    const cleanOtp = String(otp || '').replace(/\s+/g, '');
    if (!/^\d{6}$/.test(cleanOtp)) {
      throw new Error('Please enter the 6-digit code from your Google Authenticator app.');
    }

    const res = await apiCall('/api/auth', {
      method: 'POST',
      body: { action: 'verify-2fa', challengeToken, otp: cleanOtp }
    });

    const authedUser = res.user || pendingUser;
    setUser(authedUser);
    localStorage.setItem('ota_portal_user', JSON.stringify(authedUser));
    localStorage.setItem(LAST_ACTIVITY_KEY, String(Date.now()));
    addToast(`Google Authenticator Verified. Welcome, ${authedUser.FullName}`, 'success');
    return { status: 'authenticated', user: authedUser };
  };

  const logout = useCallback(
    (reasonMessage = 'Signed out successfully.') => {
      apiCall('/api/auth', { method: 'POST', body: { action: 'logout' } }).catch(() => {});
      setUser(null);
      setDbState(getEmptyDbState());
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

  // In-memory delta updaters (zero redundant GET /api/db round-trips after atomic mutations)
  const upsertInMemory = (collectionKey, idKey, record) => {
    if (!record || !record[idKey]) return;
    setDbState((prev) => {
      const list = Array.isArray(prev[collectionKey]) ? prev[collectionKey] : [];
      const exists = list.some((it) => it[idKey] === record[idKey]);
      return {
        ...prev,
        [collectionKey]: exists
          ? list.map((it) => (it[idKey] === record[idKey] ? record : it))
          : [record, ...list]
      };
    });
  };

  const removeFromMemory = (collectionKey, idKey, id) => {
    setDbState((prev) => ({
      ...prev,
      [collectionKey]: (Array.isArray(prev[collectionKey]) ? prev[collectionKey] : []).filter(
        (it) => it[idKey] !== id
      )
    }));
  };

  const applyBookingApiResult = (res) => {
    if (res?.booking) upsertInMemory('bookings', 'AirGroupBookingID', res.booking);
    if (res?.updatedAgent) upsertInMemory('subAgents', 'SubCompanyID', res.updatedAgent);
    if (res?.transaction) upsertInMemory('creditTransactions', 'TransactionID', res.transaction);
  };

  // --- Booking mutations (Atomic /api/bookings, zero extra GET /api/db calls) ---
  const createBooking = async (bookingPayload) => {
    const res = await runAtomicApi('/api/bookings', {
      action: 'create',
      ...bookingPayload
    });
    applyBookingApiResult(res);
    addToast(`Booking Created Successfully. PNR : ${res.booking?.PNR || ''}`, 'success');
    return res.booking;
  };

  const updateBooking = async (id, payload) => {
    const res = await runAtomicApi('/api/bookings', {
      action: 'update-booking',
      bookingId: id,
      patch: payload
    });
    applyBookingApiResult(res);
    addToast('Booking Updated Successfully.', 'success');
  };

  const approveBooking = async (id) => {
    const res = await runAtomicApi('/api/bookings', { action: 'approve', bookingId: id });
    applyBookingApiResult(res);
    addToast(`Booking ${id} approved successfully.`, 'success');
  };

  const rejectBooking = async (id, reason = '') => {
    const res = await runAtomicApi('/api/bookings', { action: 'reject', bookingId: id, reason });
    applyBookingApiResult(res);
    addToast(`Booking ${id} rejected successfully.`, 'warning');
  };

  const issueTicket = async (id) => {
    const res = await runAtomicApi('/api/bookings', { action: 'issue', bookingId: id });
    applyBookingApiResult(res);
    addToast(`E-Ticket issued successfully for booking ${id}.`, 'success');
  };

  const voidBooking = async (id, reason) => {
    if (!String(reason || '').trim()) {
      throw new Error('Void Remarks are required to void a booking.');
    }
    const res = await runAtomicApi('/api/bookings', { action: 'void', bookingId: id, reason });
    applyBookingApiResult(res);
    addToast('Booking Void Successfully.', 'warning');
  };

  const cancelBooking = async (id, reason = '') => {
    const res = await runAtomicApi('/api/bookings', { action: 'cancel', bookingId: id, reason });
    applyBookingApiResult(res);
    addToast(`Booking ${id} cancelled successfully.`, 'warning');
  };

  const deleteBooking = async (id) => {
    await runAtomicApi('/api/bookings', { action: 'delete-booking', bookingId: id });
    removeFromMemory('bookings', 'AirGroupBookingID', id);
    addToast('Booking Deleted Successfully.', 'info');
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
        : [];
    const departureDate = bookingSegmentIds
      .map((id) => (dbState.segments || []).find((segment) => segment.AirGroupSegmentID === id))
      .filter(Boolean)
      .map((segment) => segment.DepartureDate)
      .filter(Boolean)
      .sort()[0];
    const ageError = getPassengerAgeError(updatedPassenger, departureDate);
    if (ageError) throw new Error(ageError);

    const res = await runAtomicApi('/api/bookings', {
      action: 'update-passenger',
      bookingId,
      passengerId,
      passenger: paxData
    });
    applyBookingApiResult(res);
    addToast('Passenger Updated Successfully.', 'success');
  };

  const addBookingPassenger = async (bookingId, paxData) => {
    const res = await runAtomicApi('/api/bookings', {
      action: 'add-passenger',
      bookingId,
      passenger: paxData
    });
    applyBookingApiResult(res);
    addToast(
      `Passenger ${String(paxData?.FirstName || '').toUpperCase()} ${String(paxData?.LastName || '').toUpperCase()} added and booking total updated.`,
      'success'
    );
  };

  const deletePassenger = async (bookingId, passengerId) => {
    const res = await runAtomicApi('/api/bookings', {
      action: 'delete-passenger',
      bookingId,
      passengerId
    });
    applyBookingApiResult(res);
    addToast('Passenger removed and booking total fare updated.', 'info');
  };

  // --- Flight Group placeholders (segments are primary inventory) ---
  const createFlight = async () => {
    addToast('Please manage flights via Flight Segments.', 'info');
  };
  const updateFlight = async () => {
    addToast('Please manage flights via Flight Segments.', 'info');
  };
  const deleteFlight = async () => {
    addToast('Please manage flights via Flight Segments.', 'info');
  };

  // --- Segment mutations (Atomic /api/segments) ---
  const createSegment = async (p) => {
    const res = await runAtomicApi('/api/segments', { action: 'create', segment: p });
    upsertInMemory('segments', 'AirGroupSegmentID', res.segment);
    addToast('Segment saved successfully.', 'success');
  };

  const updateSegment = async (id, payload) => {
    const res = await runAtomicApi('/api/segments', { action: 'update', segmentId: id, patch: payload });
    upsertInMemory('segments', 'AirGroupSegmentID', res.segment);
    addToast('Segment saved successfully.', 'success');
  };

  const deleteSegment = async (id) => {
    await runAtomicApi('/api/segments', { action: 'delete', segmentId: id });
    removeFromMemory('segments', 'AirGroupSegmentID', id);
    addToast('Segment Deleted Successfully.', 'info');
  };

  // --- SubAgent & User mutations (Atomic /api/sub-agents) ---
  const createSubAgent = async (p) => {
    const res = await runAtomicApi('/api/sub-agents', { action: 'create', subAgent: p });
    upsertInMemory('subAgents', 'SubCompanyID', res.subAgent);
    addToast('SubAgent created successfully.', 'success');
  };

  const updateSubAgent = async (id, payload) => {
    const res = await runAtomicApi('/api/sub-agents', { action: 'update', subCompanyId: id, patch: payload });
    upsertInMemory('subAgents', 'SubCompanyID', res.subAgent);
    addToast('SubAgent updated successfully.', 'success');
  };

  const topUpSubAgentCredit = async (id, addAmount, type = 'CREDIT', description = '') => {
    const amount = Number(addAmount) || 0;
    if (amount <= 0) {
      throw new Error('Please enter a valid credit amount greater than 0.');
    }
    const res = await runAtomicApi('/api/sub-agents', {
      action: 'topup',
      subCompanyId: id,
      amount,
      type,
      description
    });
    if (res.agent) upsertInMemory('subAgents', 'SubCompanyID', res.agent);
    if (res.transaction) upsertInMemory('creditTransactions', 'TransactionID', res.transaction);
    addToast(`Added PKR ${amount.toLocaleString('en-US')} credit successfully.`, 'success');
  };

  const deleteSubAgent = async (id) => {
    await runAtomicApi('/api/sub-agents', { action: 'delete', subCompanyId: id });
    removeFromMemory('subAgents', 'SubCompanyID', id);
    addToast('SubAgent Deleted Successfully.', 'info');
  };

  const createSubAgentUser = async (subCompanyId, u) => {
    const res = await runAtomicApi('/api/sub-agents', {
      action: 'create-user',
      subCompanyId,
      user: u
    });
    upsertInMemory('subAgents', 'SubCompanyID', res.subAgent);
    addToast('User created successfully.', 'success');
  };

  const updateSubAgentUser = async (subCompanyId, userId, payload) => {
    const res = await runAtomicApi('/api/sub-agents', {
      action: 'update-user',
      subCompanyId,
      userId,
      user: payload
    });
    upsertInMemory('subAgents', 'SubCompanyID', res.subAgent);
    addToast('User updated successfully.', 'success');
  };

  const deleteSubAgentUser = async (subCompanyId, userId) => {
    const res = await runAtomicApi('/api/sub-agents', {
      action: 'delete-user',
      subCompanyId,
      userId
    });
    upsertInMemory('subAgents', 'SubCompanyID', res.subAgent);
    addToast('User Deleted Successfully.', 'info');
  };

  // --- Master Admin -> Admin User Management (Atomic /api/admins) ---
  const createAdminUser = async (payload) => {
    const res = await runAtomicApi('/api/admins', { action: 'create', admin: payload });
    upsertInMemory('adminUsers', 'AdminID', res.admin);
    addToast(`Admin "${res.admin?.FullName || payload.FullName}" created successfully.`, 'success');
  };

  const updateAdminUser = async (adminId, payload) => {
    const res = await runAtomicApi('/api/admins', { action: 'update', adminId, patch: payload });
    upsertInMemory('adminUsers', 'AdminID', res.admin);
    addToast('Admin account updated successfully.', 'success');
  };

  const changeOwnPassword = async (currentPassword, newPassword) => {
    await runAtomicApi('/api/admins', {
      action: 'change-own-password',
      currentPassword,
      newPassword
    });
    addToast('Password updated successfully.', 'success');
  };

  const resetAdmin2FA = async (adminId) => {
    await runAtomicApi('/api/admins', { action: 'reset-2fa', adminId });
    addToast('2FA has been reset. Admin will scan a new QR code on next login.', 'info');
  };

  const deleteAdminUser = async (adminId) => {
    await runAtomicApi('/api/admins', { action: 'delete', adminId });
    removeFromMemory('adminUsers', 'AdminID', adminId);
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
        isInitialLoading,
        isMutating: activeRequests > 0,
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
