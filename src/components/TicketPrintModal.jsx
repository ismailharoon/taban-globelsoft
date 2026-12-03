import React, { useRef } from 'react';
import { Printer, X } from 'lucide-react';

function extractTime(dtStr) {
  if (!dtStr) return '-';
  const d = new Date(dtStr);
  if (isNaN(d.getTime())) {
    const parts = String(dtStr).split('T');
    return parts[1] ? parts[1].slice(0, 5) : dtStr;
  }
  return d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });
}

function extractShortDate(dtStr) {
  if (!dtStr) return '-';
  const d = new Date(dtStr);
  if (isNaN(d.getTime())) return dtStr;
  return d.toLocaleDateString('en-GB', {
    weekday: 'short',
    day: '2-digit',
    month: 'short',
    year: 'numeric'
  });
}

function formatDobShort(dtStr) {
  if (!dtStr) return '-';
  const d = new Date(dtStr);
  if (isNaN(d.getTime())) return dtStr;
  return d.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric'
  });
}

// Official ISO/IEC 16388 Code-39 Barcode lookup table (scannable by any 1D barcode scanner)
const CODE39_MAP = {
  '0': 'nnnwwnwnn',
  '1': 'wnnwnnnnw',
  '2': 'nnwwnnnnw',
  '3': 'wnwwnnnnn',
  '4': 'nnnwwnnnw',
  '5': 'wnnwwnnnn',
  '6': 'nnwwwnnnn',
  '7': 'nnnwnnwnw',
  '8': 'wnnwnnwnn',
  '9': 'nnwwnnwnn',
  A: 'wnnnnwnnw',
  B: 'nnwnnwnnw',
  C: 'wnwnnwnnn',
  D: 'nnnnwwnnw',
  E: 'wnnnwwnnn',
  F: 'nnwnwwnnn',
  G: 'nnnnnwwnw',
  H: 'wnnnnwwnn',
  I: 'nnwnnwwnn',
  J: 'nnnnwwwnn',
  K: 'wnnnnnnww',
  L: 'nnwnnnnww',
  M: 'wnwnnnnwn',
  N: 'nnnnwnnww',
  O: 'wnnnwnnwn',
  P: 'nnwnwnnwn',
  Q: 'nnnnnnwww',
  R: 'wnnnnnwwn',
  S: 'nnwnnnwwn',
  T: 'nnnnwnwwn',
  U: 'wwnnnnnnw',
  V: 'nwwnnnnnw',
  W: 'wwwnnnnnn',
  X: 'nwnnwnnnw',
  Y: 'wwnnwnnnn',
  Z: 'nwwnwnnnn',
  '-': 'nwnnnnwnw',
  '*': 'nwnnwnwnn'
};

function buildCode39Bars(rawText) {
  const clean = String(rawText || 'PNR')
    .toUpperCase()
    .replace(/[^0-9A-Z-]/g, '');
  const encoded = `*${clean || 'PNR'}*`;
  const narrow = 1.25;
  const wide = 3.0;
  const quietZone = 8;

  const rects = [];
  let x = quietZone;

  for (let cIdx = 0; cIdx < encoded.length; cIdx++) {
    const ch = encoded[cIdx];
    const pattern = CODE39_MAP[ch] || CODE39_MAP['0'];
    for (let i = 0; i < 9; i++) {
      const isBar = i % 2 === 0;
      const w = pattern[i] === 'w' ? wide : narrow;
      if (isBar) {
        rects.push({ x, width: w });
      }
      x += w;
    }
    // Inter-character narrow space
    x += narrow;
  }

  return { rects, totalWidth: x + quietZone - narrow };
}

export default function TicketPrintModal({ booking, onClose }) {
  const printRef = useRef(null);

  if (!booking) return null;

  const isIssued = booking.ApprovalStatus === 'Ticket Issued';
  const statusLabel = isIssued
    ? 'CONFIRMED • E-TICKET ISSUED'
    : `RESERVATION ${(booking.ApprovalStatus || 'BOOKED').toUpperCase()}`;

  const barcodeData = buildCode39Bars(booking.PNR);

  const handlePrint = () => {
    const content = printRef.current ? printRef.current.innerHTML : '';
    const win = window.open('', '_blank', 'width=920,height=980');
    if (!win) {
      window.print();
      return;
    }
    win.document.write(`
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="utf-8" />
        <title>Electronic Ticket Receipt - ${booking.PNR}</title>
        <style>
          * { box-sizing: border-box; }
          body {
            font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif;
            background: #FFFFFF;
            color: #0f172a;
            margin: 0;
            padding: 14px;
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }
          @media print {
            body { padding: 0; }
            .no-print { display: none !important; }
          }
        </style>
      </head>
      <body>
        ${content}
        <script>
          window.onload = function() {
            setTimeout(function() {
              window.print();
            }, 300);
          };
        </script>
      </body>
      </html>
    `);
    win.document.close();
  };

  const segments = booking.Segments || [];
  const passengers = booking.Passengers || [];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/65 backdrop-blur-xs p-4 overflow-y-auto">
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-4xl max-h-[93vh] flex flex-col overflow-hidden">
        {/* Top Modal Action Bar */}
        <div className="bg-[#0F172A] text-white px-5 py-3 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3">
            <div>
              <h3 className="font-semibold text-sm tracking-wide">
                International E-Ticket &amp; Boarding Itinerary - {booking.PNR}
              </h3>
              <p className="text-[11px] text-slate-400">
                Booking Ref: {booking.AirGroupBookingID} • Status: {booking.ApprovalStatus}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={handlePrint}
              className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-white text-slate-900 hover:bg-slate-100 font-semibold text-xs transition cursor-pointer shadow-xs"
            >
              <Printer className="w-3.5 h-3.5" />
              Print / Save PDF
            </button>
            <button
              onClick={onClose}
              className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white transition cursor-pointer"
              title="Close"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Printable Document Body (Minimalist International Airline E-Ticket Design) */}
        <div className="p-5 overflow-y-auto bg-slate-100 flex justify-center">
          <div
            ref={printRef}
            style={{
              width: '790px',
              backgroundColor: '#ffffff',
              border: '1px solid #cbd5e1',
              borderRadius: '10px',
              padding: '26px 28px',
              color: '#0f172a',
              fontFamily: "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif"
            }}
          >
            {/* 1. INTERNATIONAL AIRLINE MASTHEAD WITH WORKING CODE-39 BARCODE & PNR */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                paddingBottom: '18px',
                borderBottom: '1.5px solid #0f172a',
                marginBottom: '16px'
              }}
            >
              {/* Left: Document Title */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
                <div>
                  <div
                    style={{
                      fontSize: '9.5px',
                      fontWeight: 700,
                      letterSpacing: '1.8px',
                      textTransform: 'uppercase',
                      color: '#64748b',
                      marginBottom: '3px'
                    }}
                  >
                    Passenger Itinerary Receipt
                  </div>
                  <img
                    src="/images/Taban%20Air%20Gradient%20Airline%20Logo.png"
                    alt="Taban Air"
                    style={{
                      display: 'block',
                      width: '100px',
                      height: '100px',
                      objectFit: 'contain',
                      margin: '3px 0 2px'
                    }}
                  />
                  <div
                    style={{
                      display: 'inline-block',
                      marginTop: '5px',
                      padding: '2px 8px',
                      borderRadius: '4px',
                      backgroundColor: '#f1f5f9',
                      border: '1px solid #cbd5e1',
                      fontSize: '10px',
                      fontWeight: 700,
                      letterSpacing: '0.6px',
                      color: '#1e293b'
                    }}
                  >
                    {statusLabel}
                  </div>
                </div>
              </div>

              {/* Right: Scannable Code-39 Barcode + Airline PNR Box */}
              <div style={{ textAlign: 'right', display: 'flex', alignItems: 'center', gap: '14px' }}>
                <div style={{ textAlign: 'right' }}>
                  <div
                    style={{
                      fontSize: '9.5px',
                      fontWeight: 700,
                      letterSpacing: '1.2px',
                      textTransform: 'uppercase',
                      color: '#64748b'
                    }}
                  >
                    Booking Reference (PNR)
                  </div>
                  <div
                    style={{
                      fontSize: '24px',
                      fontWeight: 800,
                      fontFamily: "'Courier New', Courier, monospace",
                      letterSpacing: '2.5px',
                      color: '#0f172a',
                      lineHeight: '1.15',
                      marginTop: '2px'
                    }}
                  >
                    {booking.PNR}
                  </div>
                  <div style={{ fontSize: '10px', color: '#64748b', marginTop: '2px', fontFamily: 'monospace' }}>
                    ID: {booking.AirGroupBookingID}
                  </div>
                </div>

                {/* Real Scannable ISO Code-39 Barcode encoding *PNR* */}
                <div
                  style={{
                    borderLeft: '1px dashed #cbd5e1',
                    paddingLeft: '12px',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center'
                  }}
                >
                  <svg
                    width="136"
                    height="42"
                    viewBox={`0 0 ${barcodeData.totalWidth} 42`}
                    preserveAspectRatio="none"
                    xmlns="http://www.w3.org/2000/svg"
                    style={{ backgroundColor: '#ffffff', display: 'block' }}
                  >
                    {barcodeData.rects.map((r, i) => (
                      <rect key={i} x={r.x} y="2" width={r.width} height="38" fill="#0f172a" />
                    ))}
                  </svg>
                  <span style={{ fontSize: '8.5px', fontFamily: 'monospace', color: '#64748b', letterSpacing: '1.5px', marginTop: '2px' }}>
                    *{booking.PNR}*
                  </span>
                </div>
              </div>
            </div>

            {/* 2. RESERVATION METADATA STRIP (4-COLUMN CLEAN HAIRLINE GRID) */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns:
                  !isIssued && booking.BookingTimeLimit && booking.BookingTimeLimit !== '-'
                    ? 'repeat(4, 1fr)'
                    : 'repeat(3, 1fr)',
                border: '1px solid #cbd5e1',
                borderRadius: '8px',
                backgroundColor: '#f8fafc',
                marginBottom: '20px',
                overflow: 'hidden'
              }}
            >
              <div style={{ padding: '10px 14px', borderRight: '1px solid #e2e8f0' }}>
                <div style={{ fontSize: '9.5px', fontWeight: 700, color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.6px' }}>
                  {isIssued ? 'Date of Issue' : 'Date of Booking'}
                </div>
                <div style={{ fontSize: '12px', fontWeight: 700, color: '#0f172a', marginTop: '3px' }}>
                  {isIssued ? (booking.ApprovalDateTime || booking.TimeStamp) : booking.TimeStamp}
                </div>
              </div>

              <div style={{ padding: '10px 14px', borderRight: '1px solid #e2e8f0' }}>
                <div style={{ fontSize: '9.5px', fontWeight: 700, color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.6px' }}>
                  Issuing Airline &bull; Agency
                </div>
                <div style={{ fontSize: '12px', fontWeight: 700, color: '#0f172a', marginTop: '3px' }}>
                  {booking.ValidatingCarrierName || 'Taban Airlines'} ({booking.SubCompanyID || 'DIRECT'})
                </div>
              </div>

              <div
                style={{
                  padding: '10px 14px',
                  borderRight:
                    !isIssued && booking.BookingTimeLimit && booking.BookingTimeLimit !== '-'
                      ? '1px solid #e2e8f0'
                      : 'none'
                }}
              >
                <div style={{ fontSize: '9.5px', fontWeight: 700, color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.6px' }}>
                  Journey Type &bull; Cabin
                </div>
                <div style={{ fontSize: '12px', fontWeight: 700, color: '#0f172a', marginTop: '3px' }}>
                  {booking.TripType || 'One Way'} &bull; {booking.FlightCategory || 'Economy'}
                </div>
              </div>

              {!isIssued && booking.BookingTimeLimit && booking.BookingTimeLimit !== '-' && (
                <div style={{ padding: '10px 14px' }}>
                  <div style={{ fontSize: '9.5px', fontWeight: 700, color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.6px' }}>
                    Ticketing Time Limit
                  </div>
                  <div style={{ fontSize: '12px', fontWeight: 700, color: '#0f172a', marginTop: '3px' }}>
                    {booking.BookingTimeLimit}
                  </div>
                </div>
              )}
            </div>

            {/* 3. INTERNATIONAL BOARDING-PASS STYLE FLIGHT COUPONS */}
            <div style={{ marginBottom: '20px' }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginBottom: '8px'
                }}
              >
                <span
                  style={{
                    fontSize: '11px',
                    fontWeight: 800,
                    textTransform: 'uppercase',
                    letterSpacing: '1px',
                    color: '#0f172a'
                  }}
                >
                  Flight Itinerary &amp; Coupon Details
                </span>
                <span style={{ fontSize: '10.5px', color: '#64748b', fontWeight: 600 }}>
                  All times shown are local airport times
                </span>
              </div>

              {segments.length === 0 ? (
                <div
                  style={{
                    border: '1px solid #cbd5e1',
                    borderRadius: '8px',
                    padding: '14px',
                    fontSize: '12px',
                    color: '#475569'
                  }}
                >
                  {booking.FlightTitle || 'Flight Sector'}
                </div>
              ) : (
                segments.map((seg, idx) => {
                  const adtBag =
                    seg.BaggageADT !== undefined && seg.BaggageADT !== ''
                      ? seg.BaggageADT
                      : seg.BaggageCountADT || '20';
                  const cnnBag =
                    seg.BaggageCNN !== undefined && seg.BaggageCNN !== ''
                      ? seg.BaggageCNN
                      : seg.BaggageCountCNN || '20';
                  const infBag =
                    seg.BaggageINF !== undefined && seg.BaggageINF !== ''
                      ? seg.BaggageINF
                      : seg.BaggageCountINF || '0';

                  return (
                    <div
                      key={seg.AirGroupSegmentID || idx}
                      style={{
                        border: '1px solid #cbd5e1',
                        borderRadius: '10px',
                        overflow: 'hidden',
                        marginBottom: idx < segments.length - 1 ? '12px' : 0,
                        backgroundColor: '#ffffff'
                      }}
                    >
                      {/* Top Flight Strip */}
                      <div
                        style={{
                          backgroundColor: '#f8fafc',
                          borderBottom: '1px solid #e2e8f0',
                          padding: '7px 16px',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          fontSize: '11px'
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                          <span
                            style={{
                              fontWeight: 800,
                              color: '#0f172a',
                              textTransform: 'uppercase',
                              letterSpacing: '0.5px'
                            }}
                          >
                            Coupon 0{idx + 1}
                          </span>
                          <span style={{ color: '#cbd5e1' }}>|</span>
                          <span style={{ fontWeight: 700, color: '#0f172a', fontFamily: 'monospace', fontSize: '12px' }}>
                            Flight {seg.FlightNumber}
                          </span>
                          <span style={{ color: '#cbd5e1' }}>|</span>
                          <span style={{ color: '#475569', fontWeight: 500 }}>
                            Operated by {seg.OperatingAirlineName || 'Taban Airlines'}
                          </span>
                        </div>
                        <div style={{ fontWeight: 700, color: '#334155', fontSize: '10.5px', letterSpacing: '0.4px' }}>
                          STATUS: CONFIRMED
                        </div>
                      </div>

                      {/* Main Boarding Pass Body: Left Route (72%) + Dashed Perforation + Right Stub (28%) */}
                      <div
                        style={{
                          display: 'grid',
                          gridTemplateColumns: '1fr 220px'
                        }}
                      >
                        {/* Left Route Timeline */}
                        <div
                          style={{
                            padding: '16px 20px',
                            display: 'grid',
                            gridTemplateColumns: '1fr 120px 1fr',
                            alignItems: 'center',
                            gap: '10px'
                          }}
                        >
                          {/* Origin */}
                          <div>
                            <div style={{ fontSize: '26px', fontWeight: 800, color: '#0f172a', letterSpacing: '-0.5px', lineHeight: '1' }}>
                              {seg.DepartureIata}
                            </div>
                            <div style={{ fontSize: '12.5px', fontWeight: 700, color: '#1e293b', marginTop: '4px' }}>
                              {seg.DepartureCity}
                            </div>
                            <div style={{ fontSize: '10.5px', color: '#64748b', marginTop: '1px' }}>
                              {seg.DepartureAirport}
                            </div>
                            <div style={{ marginTop: '8px', paddingTop: '6px', borderTop: '1px solid #f1f5f9' }}>
                              <div style={{ fontSize: '14px', fontWeight: 800, color: '#0f172a', fontFamily: 'monospace' }}>
                                {extractTime(seg.DepartureDate)}
                              </div>
                              <div style={{ fontSize: '10.5px', color: '#475569', fontWeight: 600 }}>
                                {extractShortDate(seg.DepartureDate)}
                              </div>
                            </div>
                          </div>

                          {/* Center Flight Path Graphic */}
                          <div style={{ textAlign: 'center', padding: '0 4px' }}>
                            <div style={{ fontSize: '10px', fontWeight: 600, color: '#64748b', marginBottom: '6px' }}>
                              {seg.FlightTime || 'Non-Stop'}
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                              <span style={{ width: '5px', height: '5px', borderRadius: '50%', backgroundColor: '#0f172a', display: 'inline-block' }} />
                              <span style={{ flex: 1, borderTop: '1.5px dashed #94a3b8', margin: '0 4px' }} />
                              <span style={{ fontSize: '14px', color: '#0f172a', lineHeight: '1' }}>&#9992;</span>
                              <span style={{ flex: 1, borderTop: '1.5px dashed #94a3b8', margin: '0 4px' }} />
                              <span style={{ width: '5px', height: '5px', borderRadius: '50%', border: '1.5px solid #0f172a', display: 'inline-block' }} />
                            </div>
                            <div style={{ fontSize: '9.5px', color: '#64748b', fontWeight: 600, marginTop: '6px', textTransform: 'uppercase' }}>
                              {seg.AirCraft || 'A320'}
                            </div>
                          </div>

                          {/* Destination */}
                          <div style={{ textAlign: 'right' }}>
                            <div style={{ fontSize: '26px', fontWeight: 800, color: '#0f172a', letterSpacing: '-0.5px', lineHeight: '1' }}>
                              {seg.ArrivalIata}
                            </div>
                            <div style={{ fontSize: '12.5px', fontWeight: 700, color: '#1e293b', marginTop: '4px' }}>
                              {seg.ArrivalCity}
                            </div>
                            <div style={{ fontSize: '10.5px', color: '#64748b', marginTop: '1px' }}>
                              {seg.ArrivalAirport}
                            </div>
                            <div style={{ marginTop: '8px', paddingTop: '6px', borderTop: '1px solid #f1f5f9' }}>
                              <div style={{ fontSize: '14px', fontWeight: 800, color: '#0f172a', fontFamily: 'monospace' }}>
                                {extractTime(seg.ArrivalDate)}
                              </div>
                              <div style={{ fontSize: '10.5px', color: '#475569', fontWeight: 600 }}>
                                {extractShortDate(seg.ArrivalDate)}
                              </div>
                            </div>
                          </div>
                        </div>

                        {/* Right Coupon Stub (Separated by Dashed Perforation) */}
                        <div
                          style={{
                            borderLeft: '1.5px dashed #cbd5e1',
                            backgroundColor: '#fafafa',
                            padding: '14px 16px',
                            display: 'flex',
                            flexDirection: 'column',
                            justifyContent: 'center',
                            gap: '8px',
                            fontSize: '11px'
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                            <span style={{ color: '#64748b', fontWeight: 600, fontSize: '10px', textTransform: 'uppercase' }}>
                              Cabin Class
                            </span>
                            <span style={{ fontWeight: 700, color: '#0f172a' }}>
                              {seg.FlightClass || 'Economy'} ({seg.FlightClassCode || 'Y'})
                            </span>
                          </div>

                          <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                            <span style={{ color: '#64748b', fontWeight: 600, fontSize: '10px', textTransform: 'uppercase' }}>
                              Adult Bag
                            </span>
                            <span style={{ fontWeight: 700, color: '#0f172a', fontFamily: 'monospace' }}>
                              {adtBag} KG
                            </span>
                          </div>

                          <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                            <span style={{ color: '#64748b', fontWeight: 600, fontSize: '10px', textTransform: 'uppercase' }}>
                              Child / Inf
                            </span>
                            <span style={{ fontWeight: 700, color: '#0f172a', fontFamily: 'monospace' }}>
                              {cnnBag} KG / {infBag} KG
                            </span>
                          </div>

                          <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                            <span style={{ color: '#64748b', fontWeight: 600, fontSize: '10px', textTransform: 'uppercase' }}>
                              Meal Service
                            </span>
                            <span style={{ fontWeight: 700, color: '#0f172a' }}>
                              {seg.Meal || 'Included'}
                            </span>
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* 4. PASSENGER & E-TICKET COUPON MANIFEST */}
            <div style={{ marginBottom: '18px' }}>
              <div
                style={{
                  fontSize: '11px',
                  fontWeight: 800,
                  textTransform: 'uppercase',
                  letterSpacing: '1px',
                  color: '#0f172a',
                  marginBottom: '8px'
                }}
              >
                Passenger Details
              </div>

              <div style={{ border: '1px solid #cbd5e1', borderRadius: '8px', overflow: 'hidden' }}>
                <table style={{ width: '100%', fontSize: '11.5px', borderCollapse: 'collapse', color: '#0f172a' }}>
                  <thead>
                    <tr
                      style={{
                        backgroundColor: '#f8fafc',
                        borderBottom: '1px solid #cbd5e1',
                        textAlign: 'left',
                        fontSize: '10px',
                        textTransform: 'uppercase',
                        letterSpacing: '0.6px',
                        color: '#475569'
                      }}
                    >
                      <th style={{ padding: '9px 12px', width: '36px' }}>#</th>
                      <th style={{ padding: '9px 12px' }}>Passenger Name</th>
                      <th style={{ padding: '9px 12px' }}>Type</th>
                      <th style={{ padding: '9px 12px' }}>Date of Birth</th>
                      <th style={{ padding: '9px 12px' }}>Nat.</th>
                      <th style={{ padding: '9px 12px' }}>Passport No.</th>
                      <th style={{ padding: '9px 12px', textAlign: 'right' }}>E-Ticket Number</th>
                    </tr>
                  </thead>
                  <tbody>
                    {passengers.map((p, idx) => (
                      <tr
                        key={p.PassengerID || idx}
                        style={{
                          borderBottom: idx < passengers.length - 1 ? '1px solid #e2e8f0' : 'none'
                        }}
                      >
                        <td style={{ padding: '9px 12px', color: '#64748b', fontFamily: 'monospace' }}>
                          {String(idx + 1).padStart(2, '0')}
                        </td>
                        <td style={{ padding: '9px 12px', fontWeight: 700, color: '#0f172a', textTransform: 'uppercase' }}>
                          {p.LastName} / {p.FirstName} {p.Title}
                        </td>
                        <td style={{ padding: '9px 12px', color: '#334155', fontWeight: 600 }}>
                          {p.PassengerType}
                        </td>
                        <td style={{ padding: '9px 12px', fontFamily: 'monospace', color: '#334155' }}>
                          {formatDobShort(p.DOB)}
                        </td>
                        <td style={{ padding: '9px 12px', fontWeight: 600, color: '#334155' }}>
                          {p.Nationality}
                        </td>
                        <td style={{ padding: '9px 12px', fontFamily: 'monospace', fontWeight: 700, color: '#0f172a' }}>
                          {p.PassportNumber}
                        </td>
                        <td style={{ padding: '9px 12px', fontFamily: 'monospace', fontWeight: 700, textAlign: 'right', color: '#0f172a' }}>
                          {p.TicketNumber || 'PENDING ISSUANCE'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* 5. ISSUING OFFICE & ASSISTANCE CONTACT BOX (MOVED ABOVE PASSENGER NOTICES) */}
            {(() => {
              const agent = booking.AgentDetails;
              const isDirectAdminBooking =
                !agent &&
                (!booking.SubCompanyID ||
                  booking.SubCompanyID === 'DIRECT' ||
                  String(booking.SubCompanyName || '').trim().toUpperCase() === 'BOOKLY DIRECT DESK');

              const contactHeading = isDirectAdminBooking
                ? 'MAIN OFFICE'
                : (
                    agent?.ContactPerson ||
                    booking.SubCompanyName ||
                    'MAIN OFFICE'
                  )
                    .toString()
                    .toUpperCase();

              const officeLine = isDirectAdminBooking
                ? 'MAIN OFFICE'
                : agent
                ? [
                    agent.Address ? agent.Address.trim() : '',
                    agent.CompanyName ? agent.CompanyName.trim() : '',
                    agent.City ? agent.City.trim() : ''
                  ]
                    .filter(Boolean)
                    .join(' - ')
                    .toUpperCase()
                : (booking.SubCompanyName || 'MAIN OFFICE').toUpperCase();

              const phoneVal =
                agent?.Phone || booking.MobileNumber || '+92 318 9515315';
              const emailVal = (
                agent?.Email ||
                booking.EmailAddress ||
                'BOOKINGS@BOOKLY.COM'
              )
                .toString()
                .toUpperCase();

              return (
                <div
                  style={{
                    border: '1px solid #cbd5e1',
                    borderRadius: '8px',
                    backgroundColor: '#ffffff',
                    overflow: 'hidden',
                    marginBottom: '18px'
                  }}
                >
                  <div
                    style={{
                      padding: '8px 16px',
                      backgroundColor: '#f8fafc',
                      borderBottom: '1px solid #cbd5e1',
                      fontSize: '10.5px',
                      fontWeight: 800,
                      color: '#0f172a',
                      letterSpacing: '0.8px',
                      textTransform: 'uppercase',
                      display: 'flex',
                      justifyContent: 'space-between'
                    }}
                  >
                    <span>For Any Assistance Please Contact Issuing Office</span>
                    <span style={{ color: '#64748b', fontWeight: 600 }}>Passenger Support Desk</span>
                  </div>

                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '20px',
                      padding: '12px 18px'
                    }}
                  >
                    <div
                      style={{
                        flexShrink: 0,
                        border: '1px solid #e2e8f0',
                        borderRadius: '8px',
                        padding: '6px',
                        backgroundColor: '#f8fafc'
                      }}
                    >
                      <svg
                        width="46"
                        height="46"
                        viewBox="0 0 80 80"
                        fill="none"
                        xmlns="http://www.w3.org/2000/svg"
                      >
                        <path
                          d="M20 36C20 24.402 28.9543 15 40 15C51.0457 15 60 24.402 60 36"
                          stroke="#334155"
                          strokeWidth="3"
                          strokeLinecap="round"
                        />
                        <ellipse cx="40" cy="36" rx="13" ry="15" fill="#0f172a" />
                        <rect x="16" y="31" width="6" height="13" rx="3" fill="#475569" />
                        <rect x="58" y="31" width="6" height="13" rx="3" fill="#475569" />
                        <path
                          d="M20 42C20 46.5 28 47.5 38 47.5"
                          stroke="#334155"
                          strokeWidth="2"
                          strokeLinecap="round"
                        />
                        <circle cx="39" cy="47.5" r="2" fill="#ffffff" />
                        <path
                          d="M15 70C15 58.5 25 53 40 53C55 53 65 58.5 65 70H15Z"
                          fill="#0f172a"
                        />
                        <path d="M32 53L40 69L48 53H32Z" fill="#ffffff" />
                        <path d="M38 55H42L41.2 60L42.5 68L40 70L37.5 68L38.8 60L38 55Z" fill="#475569" />
                      </svg>
                    </div>

                    <div
                      style={{
                        flex: 1,
                        display: 'grid',
                        gridTemplateColumns: '1.3fr 1fr',
                        gap: '6px 20px',
                        fontSize: '11.5px',
                        color: '#0f172a'
                      }}
                    >
                      <div>
                        <div style={{ fontSize: '9.5px', color: '#64748b', fontWeight: 700, textTransform: 'uppercase' }}>
                          Contact Person / Desk
                        </div>
                        <div style={{ fontWeight: 800, textTransform: 'uppercase' }}>
                          {contactHeading}
                        </div>
                      </div>

                      <div>
                        <div style={{ fontSize: '9.5px', color: '#64748b', fontWeight: 700, textTransform: 'uppercase' }}>
                          Telephone / Helpline
                        </div>
                        <div style={{ fontWeight: 700, fontFamily: 'monospace' }}>
                          {phoneVal}
                        </div>
                      </div>

                      <div>
                        <div style={{ fontSize: '9.5px', color: '#64748b', fontWeight: 700, textTransform: 'uppercase' }}>
                          Office Address
                        </div>
                        <div style={{ fontWeight: 600, color: '#334155', textTransform: 'uppercase' }}>
                          {officeLine}
                        </div>
                      </div>

                      <div>
                        <div style={{ fontSize: '9.5px', color: '#64748b', fontWeight: 700, textTransform: 'uppercase' }}>
                          Email Address
                        </div>
                        <div style={{ fontWeight: 600, color: '#334155', fontFamily: 'monospace' }}>
                          {emailVal}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })()}

            {/* 6. CONDITIONS OF CARRIAGE & IMPORTANT PASSENGER NOTICES (AT THE BOTTOM) */}
            <div
              style={{
                border: '1px solid #cbd5e1',
                borderRadius: '8px',
                padding: '9px 14px',
                backgroundColor: '#fafafa'
              }}
            >
              <div
                style={{
                  fontWeight: 800,
                  fontSize: '10px',
                  textTransform: 'uppercase',
                  letterSpacing: '0.8px',
                  color: '#0f172a',
                  borderBottom: '1px solid #e2e8f0',
                  paddingBottom: '4px',
                  marginBottom: '6px'
                }}
              >
                Disclaimer
              </div>

              <div style={{ fontSize: '9.5px', lineHeight: '1.45', color: '#334155' }}>
                <div
                  dir="rtl"
                  style={{ fontWeight: 700, color: '#0f172a', marginBottom: '5px', textAlign: 'right' }}
                >
                  داشتن ویزا، معتبر و بلیط برگشت برای مسافران ایرانی هنگام ورود به پاکستان الزامی است
                </div>
                <div
                  style={{
                    fontWeight: 800,
                    fontSize: '9.5px',
                    color: '#0f172a',
                    borderBottom: '1px solid #e2e8f0',
                    paddingBottom: '4px',
                    marginBottom: '5px'
                  }}
                >
                  Ticket Terms and Conditions
                </div>
                <div
                  dir="rtl"
                  style={{ marginBottom: '6px', textAlign: 'right' }}
                >
                  اگر از ورود و خروج مسافران ایرانی توسط پلیس مهاجرت و گذرنامه جلوگیری شود تمام هزینه های امور از جمله حمل و نقل و گشت و اقامت بر عهده مسافر می باشد، بورد شرکت هواپیمایی تابان هیچ مسئولیتی در این زمینه ندارد
                </div>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr 1fr',
                    gap: '3.5px 14px',
                    fontSize: '8px',
                    lineHeight: '1.35',
                    color: '#475569'
                  }}
                >
                  <div><strong style={{ color: '#0f172a' }}>Check-in Requirements:</strong> Passengers must report and complete check-in formalities at least three (3) hours prior to the scheduled departure time. The Airline reserves the right to deny boarding to passengers who fail to meet the check-in deadline.</div>
                  <div><strong style={{ color: '#0f172a' }}>Baggage Liability:</strong> The Airline shall not be responsible for cash, jewellery, valuables, important documents, or other valuable items carried in either checked or unchecked baggage, subject to applicable laws and the Airline's Conditions of Carriage.</div>
                  <div><strong style={{ color: '#0f172a' }}>Flight Schedules:</strong> Flight schedules, departure and arrival times are subject to change and are not guaranteed. In the event of delays or cancellations, the Airline's liability and any passenger entitlement shall be governed by the applicable fare rules and relevant laws.</div>
                  <div><strong style={{ color: '#0f172a' }}>Ticket Restrictions:</strong> All tickets are non-transferable and non-endorsable and may only be used by the passenger whose name appears on the ticket.</div>
                  <div><strong style={{ color: '#0f172a' }}>Baggage Allowance:</strong> Excess baggage charges shall apply where baggage exceeds the permitted allowance. Passengers are strictly prohibited from carrying dangerous, hazardous, restricted, or otherwise prohibited items.</div>
                  <div><strong style={{ color: '#0f172a' }}>Non-Refundable Tickets:</strong> All tickets issued by Taban Airline are non-refundable once issued, except where a refund is expressly required under applicable laws or specifically authorized by the Airline in writing.</div>
                  <div><strong style={{ color: '#0f172a' }}>Refund Procedures:</strong> Where a refund is permitted or authorized, it shall be processed at the original place of ticket issuance upon presentation of the original ticket and any required Airline authorization or endorsement.</div>
                  <div><strong style={{ color: '#0f172a' }}>Taxes and Charges:</strong> All applicable taxes and charges known at the time of booking shall be collected during ticket issuance. Any additional taxes, government levies, or charges imposed subsequently may be payable by the passenger at the time of departure.</div>
                  <div><strong style={{ color: '#0f172a' }}>Travel Documents:</strong> Passengers must possess and present valid passports, visas, and all other travel documents required by the relevant authorities at check-in and boarding. Failure to provide the required documents may result in denied boarding without any refund, subject to applicable laws.</div>
                  <div><strong style={{ color: '#0f172a' }}>Force Majeure and Operational Disruptions:</strong> In circumstances beyond the Airline's reasonable control, including but not limited to war, security threats, government restrictions, regulatory directives, operational disruptions, or flight cancellations, Taban Airline reserves the right, at its sole discretion and subject to applicable laws, to re-accommodate passengers on an alternative flight or issue a travel voucher for the unused portion of the journey.</div>
                  <div><strong style={{ color: '#0f172a' }}>Fare Differences:</strong> Where re-accommodation involves an alternative flight or arrangement with a higher applicable fare, the passenger shall be responsible for paying the fare difference. Where a lower-fare alternative is accepted, no refund of the fare difference shall be payable.</div>
                  <div><strong style={{ color: '#0f172a' }}>No-Show and Offload Policy:</strong> No refund shall be payable in cases of passenger no-show or offloading resulting from the passenger's failure to comply with applicable travel, documentation, security, or boarding requirements, subject to applicable laws.</div>
                  <div><strong style={{ color: '#0f172a' }}>Minimum Cash Requirement:</strong> Each passenger must carry a minimum amount of USD 350 in cash and present proof of possession at check-in if requested by the Airline or relevant authorities.</div>
                  <div><strong style={{ color: '#0f172a' }}>Acceptance of Conditions:</strong> Purchase and/or use of this ticket constitutes the passenger's acknowledgement and acceptance of Taban Airline's Conditions of Carriage, applicable fare rules, baggage policies, and liability limitations.</div>
                  <div style={{ gridColumn: '1 / -1' }}><strong style={{ color: '#0f172a' }}>Visa Copies:</strong> Each passenger is required to submit four (4) copies of their valid visa at the boarding counter for verification and record purposes.</div>
                </div>
                <div
                  style={{
                    marginTop: '6px',
                    paddingTop: '5px',
                    borderTop: '1px solid #e2e8f0',
                    fontSize: '8.2px',
                    lineHeight: '1.38',
                    color: '#0f172a'
                  }}
                >
                  <div style={{ fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: '2px' }}>
                    PASSENGER ACKNOWLEDGEMENT
                  </div>
                  <div style={{ fontWeight: 600 }}>
                    I hereby confirm that I have carefully read, understood, and accepted all the above-mentioned Terms &amp; Conditions before purchasing this ticket. I acknowledge that I am responsible for complying with all applicable travel requirements and Airline policies.
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
