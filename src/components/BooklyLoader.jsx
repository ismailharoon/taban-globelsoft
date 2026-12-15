import React from 'react';
import BooklyLogo from './BooklyLogo';

export default function BooklyLoader({
  title = '',
  size = 'md',
  overlay = false
}) {
  const isLg = size === 'lg';
  const ringBox = isLg ? 66 : 54;
  const logoSize = isLg ? 36 : 30;

  const core = (
    <div className="flex flex-col items-center justify-center gap-2.5 select-none">
      <div
        className="relative flex items-center justify-center"
        style={{ width: ringBox, height: ringBox }}
      >
        {/* Single clean, thin spinning ring around the logo */}
        <div
          className="absolute inset-0 rounded-full border-[2.5px] border-slate-200/80 border-t-[#1B3664] border-r-[#38BDF8] animate-spin"
          style={{ animationDuration: '0.85s' }}
        />

        {/* Center Bookly Logo */}
        <div className="relative z-10 rounded-lg overflow-hidden shadow-xs">
          <BooklyLogo size={logoSize} />
        </div>
      </div>

      {title && (
        <div className="text-xs font-medium text-slate-600 tracking-wide">
          {title}
        </div>
      )}
    </div>
  );

  if (!overlay) return core;

  return (
    <div className="fixed inset-0 z-60 flex items-center justify-center bg-white/60 backdrop-blur-[2px]">
      {core}
    </div>
  );
}
