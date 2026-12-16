import React, { useEffect, useRef, useState } from 'react';
import { Printer, Users, X, Loader2 } from 'lucide-react';
import BooklyLoader from './BooklyLoader';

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
  const preRenderPromiseRef = useRef(null);
  const [busyAction, setBusyAction] = useState(null);
  const [progressText, setProgressText] = useState('');

  // Pre-render the ticket canvas silently right after the modal opens so clicking
  // "Print" or "Print Individual" opens the print dialog almost instantly!
  useEffect(() => {
    if (!booking) return;
    preRenderPromiseRef.current = null;
    const timer = setTimeout(() => {
      if (printRef.current && !preRenderPromiseRef.current) {
        preRenderPromiseRef.current = renderTicketCanvas(1.75).catch(() => {
          preRenderPromiseRef.current = null;
          return null;
        });
      }
    }, 120);
    return () => {
      clearTimeout(timer);
      preRenderPromiseRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [booking?.AirGroupBookingID, booking?.ApprovalStatus, booking?.Passengers?.length]);

  const getTicketCanvasCached = async () => {
    if (preRenderPromiseRef.current) {
      const cached = await preRenderPromiseRef.current;
      if (cached) return cached;
    }
    const fresh = renderTicketCanvas(1.75);
    preRenderPromiseRef.current = fresh;
    return await fresh;
  };

  if (!booking) return null;

  const isIssued = booking.ApprovalStatus === 'Ticket Issued';
  const statusLabel = isIssued
    ? 'CONFIRMED • E-TICKET ISSUED'
    : `RESERVATION ${(booking.ApprovalStatus || 'BOOKED').toUpperCase()}`;

  const barcodeData = buildCode39Bars(booking.PNR);

  const renderTicketCanvas = async (scale = 2.0) => {
    if (!printRef.current) throw new Error('Ticket preview is not ready.');

    // Clone into an off-screen, unclipped full-height container so the modal's
    // overflow-y-auto scroll container never cuts off the bottom half of the ticket.
    const wrapper = document.createElement('div');
    wrapper.style.position = 'fixed';
    wrapper.style.left = '-10000px';
    wrapper.style.top = '0';
    wrapper.style.width = '790px';
    wrapper.style.height = 'auto';
    wrapper.style.maxHeight = 'none';
    wrapper.style.overflow = 'visible';
    wrapper.style.backgroundColor = '#ffffff';
    wrapper.style.zIndex = '-1';

    const clone = printRef.current.cloneNode(true);
    clone.style.width = '790px';
    clone.style.height = 'auto';
    clone.style.maxHeight = 'none';
    clone.style.overflow = 'visible';
    clone.style.margin = '0';
    clone.style.border = 'none';
    clone.style.borderRadius = '0';
    clone.style.padding = '16px 20px';

    wrapper.appendChild(clone);
    document.body.appendChild(wrapper);

    try {
      await new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve))
      );
      const fullWidth = Math.ceil(clone.scrollWidth || 790);
      const fullHeight = Math.ceil(clone.scrollHeight || clone.offsetHeight);

      // Measure exact Y bounds of every table row (<tr>), atomic blocks, and section boundaries
      // so both group slicing and single-pass individual ticket assembly are pixel-exact.
      const cloneRect = clone.getBoundingClientRect();
      const protectedRanges = [];
      clone.querySelectorAll('tr, [data-pdf-block]').forEach((el) => {
        const r = el.getBoundingClientRect();
        const top = Math.max(0, Math.round((r.top - cloneRect.top) * scale));
        const bottom = Math.round((r.bottom - cloneRect.top) * scale);
        if (bottom > top) {
          protectedRanges.push({ top, bottom });
        }
      });

      const theadEl = clone.querySelector('thead');
      const tableBoxEl = clone.querySelector('[data-pdf-table-box]');
      const disclaimerEl = clone.querySelector('[data-pdf-disclaimer]');
      const paxRows = Array.from(clone.querySelectorAll('tbody tr')).map((tr) => {
        const r = tr.getBoundingClientRect();
        return {
          top: Math.max(0, Math.round((r.top - cloneRect.top) * scale)),
          bottom: Math.round((r.bottom - cloneRect.top) * scale)
        };
      });

      const layoutMetrics = {
        scale,
        headerEnd: theadEl ? Math.round((theadEl.getBoundingClientRect().bottom - cloneRect.top) * scale) : 0,
        tableBoxLeft: tableBoxEl ? Math.round((tableBoxEl.getBoundingClientRect().left - cloneRect.left) * scale) : 0,
        tableBoxWidth: tableBoxEl ? Math.round(tableBoxEl.getBoundingClientRect().width * scale) : 0,
        disclaimerTop: disclaimerEl ? Math.round((disclaimerEl.getBoundingClientRect().top - cloneRect.top) * scale) : 0,
        paxRows
      };

      const { default: html2canvas } = await import('html2canvas');
      const canvas = await html2canvas(clone, {
        scale,
        useCORS: true,
        backgroundColor: '#ffffff',
        width: fullWidth,
        height: fullHeight,
        windowWidth: fullWidth,
        windowHeight: fullHeight,
        scrollX: 0,
        scrollY: 0,
        logging: false
      });

      return { canvas, protectedRanges, layoutMetrics };
    } finally {
      document.body.removeChild(wrapper);
    }
  };

  // Slice a tall canvas into full-width A4 page canvases, snapping cleanly before any <tr> or block
  const sliceCanvasToPages = (canvas, maxPageHeightPx, protectedRanges = []) => {
    if (canvas.height <= maxPageHeightPx) {
      return [canvas];
    }

    const pages = [];
    let y = 0;

    while (y < canvas.height) {
      let targetEnd = Math.min(y + maxPageHeightPx, canvas.height);

      if (targetEnd < canvas.height) {
        // Find any protected row/block that straddles targetEnd and snap cleanly before its top
        let adjusted = true;
        let guard = 0;
        while (adjusted && guard < 10) {
          adjusted = false;
          guard++;
          for (const range of protectedRanges) {
            if (range.top < targetEnd && range.bottom - 2 > targetEnd) {
              // Only snap if the element isn't taller than an entire page
              if (range.top > y + 80) {
                targetEnd = Math.max(y + 80, range.top);
                adjusted = true;
              }
            }
          }
        }
      }

      const sliceH = Math.max(1, targetEnd - y);
      const pageCanvas = document.createElement('canvas');
      pageCanvas.width = canvas.width;
      pageCanvas.height = sliceH;
      const pCtx = pageCanvas.getContext('2d');
      pCtx.fillStyle = '#ffffff';
      pCtx.fillRect(0, 0, pageCanvas.width, pageCanvas.height);
      pCtx.drawImage(canvas, 0, y, canvas.width, sliceH, 0, 0, canvas.width, sliceH);
      pages.push(pageCanvas);
      y += sliceH;
    }
    return pages;
  };

  const writePrintWindow = (win, pageCanvases, titleSuffix = '') => {
    const pagesHtml = pageCanvases
      .map(
        (pCanvas, idx) =>
          `<div class="ticket-page"><img src="${pCanvas.toDataURL('image/jpeg', 0.92)}" alt="Electronic Ticket ${booking.PNR} Page ${idx + 1}" /></div>`
      )
      .join('');

    win.document.open();
    win.document.write(`
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="utf-8" />
        <title>Electronic Ticket Receipt - ${booking.PNR}${titleSuffix}</title>
        <style>
          @page { size: A4 portrait; margin: 6mm; }
          * { box-sizing: border-box; }
          body {
            background: #FFFFFF;
            margin: 0;
            padding: 0;
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }
          .ticket-page {
            width: 100%;
            page-break-after: always;
            break-after: page;
            display: flex;
            justify-content: center;
          }
          .ticket-page:last-child {
            page-break-after: auto;
            break-after: auto;
          }
          img {
            width: 100%;
            max-width: 198mm;
            height: auto;
            display: block;
          }
        </style>
      </head>
      <body>
        ${pagesHtml}
        <script>
          window.onload = function() {
            setTimeout(function() {
              window.print();
            }, 80);
          };
        </script>
      </body>
      </html>
    `);
    win.document.close();
  };

  const handlePrint = async () => {
    if (busyAction) return;
    setBusyAction('print');
    setProgressText('Preparing Print...');
    const win = window.open('', '_blank', 'width=920,height=980');
    try {
      const { canvas, protectedRanges } = await getTicketCanvasCached();
      const maxPageHeightPx = Math.floor((285 / 198) * canvas.width);
      const pageCanvases = sliceCanvasToPages(canvas, maxPageHeightPx, protectedRanges);
      if (!win) {
        window.print();
        return;
      }
      writePrintWindow(win, pageCanvases);
    } catch (err) {
      console.error('Ticket print failed:', err);
      if (win) win.close();
      window.print();
    } finally {
      setBusyAction(null);
      setProgressText('');
    }
  };

  const handlePrintIndividual = async () => {
    if (busyAction) return;
    const totalPax = (booking.Passengers || []).length;
    if (totalPax <= 1) {
      return handlePrint();
    }
    setBusyAction('individual');
    setProgressText(`Preparing ${totalPax} individual tickets...`);
    const win = window.open('', '_blank', 'width=920,height=980');
    if (win) {
      win.document.write(
        '<!DOCTYPE html><html><body style="font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;color:#334155;">Preparing individual passenger e-tickets...</body></html>'
      );
    }
    try {
      // Single-pass capture (reuses background pre-rendered canvas for instant output!)
      const { canvas, layoutMetrics } = await getTicketCanvasCached();
      const { headerEnd, tableBoxLeft, tableBoxWidth, disclaimerTop, paxRows, scale } = layoutMetrics;
      const disclaimerH = Math.max(0, canvas.height - disclaimerTop);
      const gapPx = Math.round(18 * scale);
      const maxPageHeightPx = Math.floor((285 / 198) * canvas.width);

      const allPages = [];
      for (const row of paxRows) {
        const rowH = Math.max(1, row.bottom - row.top);
        const totalH = headerEnd + rowH + gapPx + disclaimerH;
        const paxCanvas = document.createElement('canvas');
        paxCanvas.width = canvas.width;
        paxCanvas.height = totalH;
        const ctx = paxCanvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, paxCanvas.width, paxCanvas.height);

        // 1. Header + Flight Itinerary + Passenger Table Header
        ctx.drawImage(canvas, 0, 0, canvas.width, headerEnd, 0, 0, canvas.width, headerEnd);
        // 2. Single Passenger Row
        ctx.drawImage(canvas, 0, row.top, canvas.width, rowH, 0, headerEnd, canvas.width, rowH);
        // Close the rounded table border cleanly under the single passenger row
        if (tableBoxWidth > 0) {
          ctx.fillStyle = '#cbd5e1';
          ctx.fillRect(tableBoxLeft, headerEnd + rowH - 1, tableBoxWidth, Math.max(1, Math.round(scale)));
        }
        // 3. Disclaimer Section
        if (disclaimerH > 0) {
          ctx.drawImage(
            canvas,
            0,
            disclaimerTop,
            canvas.width,
            disclaimerH,
            0,
            headerEnd + rowH + gapPx,
            canvas.width,
            disclaimerH
          );
        }

        if (paxCanvas.height <= maxPageHeightPx) {
          allPages.push(paxCanvas);
        } else {
          allPages.push(...sliceCanvasToPages(paxCanvas, maxPageHeightPx, []));
        }
      }

      if (!win) {
        window.print();
        return;
      }
      writePrintWindow(win, allPages, ' (Individual)');
    } catch (err) {
      console.error('Individual ticket print failed:', err);
      if (win) win.close();
    } finally {
      setBusyAction(null);
      setProgressText('');
    }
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
              disabled={Boolean(busyAction)}
              className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-white text-slate-900 hover:bg-slate-100 disabled:opacity-60 font-semibold text-xs transition cursor-pointer shadow-xs"
            >
              {busyAction === 'print' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Printer className="w-3.5 h-3.5" />
              )}
              {busyAction === 'print' ? 'Preparing...' : 'Print'}
            </button>
            <button
              onClick={handlePrintIndividual}
              disabled={Boolean(busyAction)}
              className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-60 font-semibold text-xs transition cursor-pointer shadow-xs"
              title="Print separate full ticket page for each passenger"
            >
              {busyAction === 'individual' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Users className="w-3.5 h-3.5" />
              )}
              {busyAction === 'individual' ? 'Preparing...' : 'Print Individual'}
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
        <div className="p-5 overflow-y-auto bg-slate-100 flex justify-center relative">
          {busyAction && (
            <BooklyLoader
              overlay
              size="md"
              title={progressText || 'Preparing Print...'}
            />
          )}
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

              <div data-pdf-table-box="true" style={{ border: '1px solid #cbd5e1', borderRadius: '8px', overflow: 'hidden' }}>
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

            {/* 5. CONDITIONS OF CARRIAGE & IMPORTANT PASSENGER NOTICES (AT THE BOTTOM) */}
            <div
              data-pdf-disclaimer="true"
              style={{
                border: '1px solid #cbd5e1',
                borderRadius: '8px',
                padding: '9px 14px',
                backgroundColor: '#fafafa'
              }}
            >
              <div data-pdf-block="true">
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
                <div
                  dir="rtl"
                  style={{ fontSize: '9.5px', lineHeight: '1.45', fontWeight: 700, color: '#0f172a', marginBottom: '5px', textAlign: 'right' }}
                >
                  داشتن ویزا، معتبر و بلیط برگشت برای مسافران ایرانی هنگام ورود به پاکستان الزامی است
                </div>
              </div>

              <div style={{ fontSize: '9.5px', lineHeight: '1.45', color: '#334155' }}>
                <div data-pdf-block="true">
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
                  <div data-pdf-block="true"><strong style={{ color: '#0f172a' }}>Check-in Requirements:</strong> Passengers must report and complete check-in formalities at least three (3) hours prior to the scheduled departure time. The Airline reserves the right to deny boarding to passengers who fail to meet the check-in deadline.</div>
                  <div data-pdf-block="true"><strong style={{ color: '#0f172a' }}>Baggage Liability:</strong> The Airline shall not be responsible for cash, jewellery, valuables, important documents, or other valuable items carried in either checked or unchecked baggage, subject to applicable laws and the Airline's Conditions of Carriage.</div>
                  <div data-pdf-block="true"><strong style={{ color: '#0f172a' }}>Flight Schedules:</strong> Flight schedules, departure and arrival times are subject to change and are not guaranteed. In the event of delays or cancellations, the Airline's liability and any passenger entitlement shall be governed by the applicable fare rules and relevant laws.</div>
                  <div data-pdf-block="true"><strong style={{ color: '#0f172a' }}>Ticket Restrictions:</strong> All tickets are non-transferable and non-endorsable and may only be used by the passenger whose name appears on the ticket.</div>
                  <div data-pdf-block="true"><strong style={{ color: '#0f172a' }}>Baggage Allowance:</strong> Excess baggage charges shall apply where baggage exceeds the permitted allowance. Passengers are strictly prohibited from carrying dangerous, hazardous, restricted, or otherwise prohibited items.</div>
                  <div data-pdf-block="true"><strong style={{ color: '#0f172a' }}>Non-Refundable Tickets:</strong> All tickets issued by Taban Airline are non-refundable once issued, except where a refund is expressly required under applicable laws or specifically authorized by the Airline in writing.</div>
                  <div data-pdf-block="true"><strong style={{ color: '#0f172a' }}>Refund Procedures:</strong> Where a refund is permitted or authorized, it shall be processed at the original place of ticket issuance upon presentation of the original ticket and any required Airline authorization or endorsement.</div>
                  <div data-pdf-block="true"><strong style={{ color: '#0f172a' }}>Taxes and Charges:</strong> All applicable taxes and charges known at the time of booking shall be collected during ticket issuance. Any additional taxes, government levies, or charges imposed subsequently may be payable by the passenger at the time of departure.</div>
                  <div data-pdf-block="true"><strong style={{ color: '#0f172a' }}>Travel Documents:</strong> Passengers must possess and present valid passports, visas, and all other travel documents required by the relevant authorities at check-in and boarding. Failure to provide the required documents may result in denied boarding without any refund, subject to applicable laws.</div>
                  <div data-pdf-block="true"><strong style={{ color: '#0f172a' }}>Force Majeure and Operational Disruptions:</strong> In circumstances beyond the Airline's reasonable control, including but not limited to war, security threats, government restrictions, regulatory directives, operational disruptions, or flight cancellations, Taban Airline reserves the right, at its sole discretion and subject to applicable laws, to re-accommodate passengers on an alternative flight or issue a travel voucher for the unused portion of the journey.</div>
                  <div data-pdf-block="true"><strong style={{ color: '#0f172a' }}>Fare Differences:</strong> Where re-accommodation involves an alternative flight or arrangement with a higher applicable fare, the passenger shall be responsible for paying the fare difference. Where a lower-fare alternative is accepted, no refund of the fare difference shall be payable.</div>
                  <div data-pdf-block="true"><strong style={{ color: '#0f172a' }}>No-Show and Offload Policy:</strong> No refund shall be payable in cases of passenger no-show or offloading resulting from the passenger's failure to comply with applicable travel, documentation, security, or boarding requirements, subject to applicable laws.</div>
                  <div data-pdf-block="true"><strong style={{ color: '#0f172a' }}>Minimum Cash Requirement:</strong> Each passenger must carry a minimum amount of USD 350 in cash and present proof of possession at check-in if requested by the Airline or relevant authorities.</div>
                  <div data-pdf-block="true"><strong style={{ color: '#0f172a' }}>Acceptance of Conditions:</strong> Purchase and/or use of this ticket constitutes the passenger's acknowledgement and acceptance of Taban Airline's Conditions of Carriage, applicable fare rules, baggage policies, and liability limitations.</div>
                  <div data-pdf-block="true" style={{ gridColumn: '1 / -1' }}><strong style={{ color: '#0f172a' }}>Visa Copies:</strong> Each passenger is required to submit four (4) copies of their valid visa at the boarding counter for verification and record purposes.</div>
                </div>
                <div
                  data-pdf-block="true"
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
