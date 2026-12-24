import React from 'react';
import { PlatformType } from '../types';

export const PlatformIcon: React.FC<{ platform: PlatformType; className?: string }> = ({ platform, className = 'w-4 h-4' }) => {
  if (platform === 'TikTok') return (
    <svg viewBox="0 0 24 24" aria-label="TikTok" role="img" className={`${className} inline-block`} fill="currentColor">
      <path d="M19.59 6.69a4.83 4.83 0 0 1-3.77-4.25V2h-3.45v13.67a2.9 2.9 0 0 1-2.9 2.9 2.9 2.9 0 1 1 2.9-2.9c0-.22-.02-.44-.05-.65V11.5a6.34 6.34 0 1 0 3.5 5.67V9.82a8.18 8.18 0 0 0 4.78 1.54V7.91a4.84 4.84 0 0 1-1.01-.11Z" />
    </svg>
  );
  if (platform === 'Facebook') return <span role="img" aria-label="Facebook" className={`${className} inline-flex items-center justify-center font-bold`}>f</span>;
  if (platform === 'YouTube') return <span role="img" aria-label="YouTube" className={`${className} inline-flex items-center justify-center`}>▶</span>;
  return (
    <svg viewBox="0 0 24 24" aria-label="Instagram" role="img" className={`${className} inline-block`} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="2" y="2" width="20" height="20" rx="5" ry="5" />
      <path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z" />
      <line x1="17.5" y1="6.5" x2="17.51" y2="6.5" />
    </svg>
  );
};
