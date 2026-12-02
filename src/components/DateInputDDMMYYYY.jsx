import React, { useState, useEffect } from 'react';

/**
 * Converts an ISO date string (YYYY-MM-DD...) to DD/MM/YYYY for UI display.
 */
export function formatDateDDMMYYYY(val) {
  if (!val) return '';
  const clean = String(val).trim();
  const isoMatch = clean.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    return `${isoMatch[3]}/${isoMatch[2]}/${isoMatch[1]}`;
  }
  const slashMatch = clean.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (slashMatch) {
    return clean;
  }
  return clean;
}

/**
 * Converts DD/MM/YYYY user input into ISO YYYY-MM-DD string if complete & valid.
 */
export function parseDDMMYYYYToIso(displayStr) {
  const digits = String(displayStr || '').replace(/\D/g, '').slice(0, 8);
  if (digits.length < 8) return null;
  const dd = Number(digits.slice(0, 2));
  const mm = Number(digits.slice(2, 4));
  const yyyy = Number(digits.slice(4, 8));
  if (mm < 1 || mm > 12 || dd < 1 || dd > 31 || yyyy < 1900 || yyyy > 2100) {
    return null;
  }
  const testDate = new Date(yyyy, mm - 1, dd);
  if (
    testDate.getFullYear() !== yyyy ||
    testDate.getMonth() !== mm - 1 ||
    testDate.getDate() !== dd
  ) {
    return null;
  }
  return `${String(yyyy).padStart(4, '0')}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
}

function autoMaskDDMMYYYY(rawInput) {
  const digits = String(rawInput || '').replace(/\D/g, '').slice(0, 8);
  if (digits.length <= 2) return digits;
  if (digits.length <= 4) return `${digits.slice(0, 2)}/${digits.slice(2)}`;
  return `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4, 8)}`;
}

/**
 * Keyboard-friendly DD/MM/YYYY input with NO browser native calendar popup.
 * Stores/emits ISO YYYY-MM-DD so backend and Excel (.xlsx) exports stay 100% intact.
 */
export default function DateInputDDMMYYYY({
  value = '',
  onChange,
  className = '',
  placeholder = 'DD/MM/YYYY',
  required = false,
  disabled = false
}) {
  const [text, setText] = useState(() => formatDateDDMMYYYY(value));

  useEffect(() => {
    const formattedProp = formatDateDDMMYYYY(value);
    if (formattedProp && formattedProp !== text) {
      const currentIso = parseDDMMYYYYToIso(text);
      if (currentIso !== value) {
        setText(formattedProp);
      }
    } else if (!value && text.length === 10) {
      setText('');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  const handleChange = (e) => {
    const masked = autoMaskDDMMYYYY(e.target.value);
    setText(masked);
    if (masked === '') {
      onChange?.('');
      return;
    }
    const iso = parseDDMMYYYYToIso(masked);
    if (iso) {
      onChange?.(iso);
    }
  };

  const handleBlur = () => {
    if (!text) return;
    const iso = parseDDMMYYYYToIso(text);
    if (iso) {
      setText(formatDateDDMMYYYY(iso));
      onChange?.(iso);
    } else if (value) {
      setText(formatDateDDMMYYYY(value));
    }
  };

  return (
    <input
      type="text"
      inputMode="numeric"
      value={text}
      onChange={handleChange}
      onBlur={handleBlur}
      placeholder={placeholder}
      maxLength={10}
      required={required}
      disabled={disabled}
      className={className}
    />
  );
}

/**
 * Split DD/MM/YYYY + HH:MM (24h) input replacing browser MM/DD/YYYY datetime-local inputs.
 * Emits ISO "YYYY-MM-DDTHH:MM".
 */
export function DateTimeInputDDMMYYYY({
  value = '',
  onChange,
  className = '',
  required = false
}) {
  const datePart = value ? String(value).slice(0, 10) : '';
  const timePart = value && String(value).includes('T') ? String(value).slice(11, 16) : '12:00';

  const handleDateChange = (nextIsoDate) => {
    if (!nextIsoDate) {
      onChange?.('');
      return;
    }
    onChange?.(`${nextIsoDate}T${timePart || '12:00'}`);
  };

  const handleTimeChange = (e) => {
    const nextTime = e.target.value || '00:00';
    if (datePart) {
      onChange?.(`${datePart}T${nextTime}`);
    }
  };

  return (
    <div className="flex items-center gap-1.5">
      <DateInputDDMMYYYY
        value={datePart}
        onChange={handleDateChange}
        placeholder="DD/MM/YYYY"
        required={required}
        className={`${className} flex-1 font-mono`}
      />
      <input
        type="time"
        value={timePart}
        onChange={handleTimeChange}
        required={required}
        className="px-2.5 py-2 rounded-lg border border-slate-300 font-mono text-xs focus:border-[#1B3664] focus:outline-none w-[108px]"
      />
    </div>
  );
}
