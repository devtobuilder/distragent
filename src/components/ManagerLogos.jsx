import React, { useId } from 'react';

export function GeminiLogo({ className = 'w-4 h-4', title = 'Gemini Neon' }) {
  const gradId = useId();
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden={title ? undefined : 'true'}
      role={title ? 'img' : undefined}
    >
      {title && <title>{title}</title>}
      <defs>
        <linearGradient id={gradId} x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#4285F4" />
          <stop offset="50%" stopColor="#9B72CB" />
          <stop offset="100%" stopColor="#38BDF8" />
        </linearGradient>
      </defs>
      <path
        d="M12 1.5C12 7.3 7.3 12 1.5 12C7.3 12 12 16.7 12 22.5C12 16.7 16.7 12 22.5 12C16.7 12 12 7.3 12 1.5Z"
        fill={`url(#${gradId})`}
      />
    </svg>
  );
}

export function ChatGptLogo({ className = 'w-4 h-4', mono = false, title = 'Astra 6.3 (ChatGPT Plan)' }) {
  const gradId = useId();
  const strokePaint = mono ? 'currentColor' : `url(#${gradId})`;
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden={title ? undefined : 'true'}
      role={title ? 'img' : undefined}
    >
      {title && <title>{title}</title>}
      {!mono && (
        <defs>
          <linearGradient id={gradId} x1="3" y1="3" x2="21" y2="21" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#10A37F" />
            <stop offset="100%" stopColor="#34D399" />
          </linearGradient>
        </defs>
      )}
      <g
        stroke={strokePaint}
        strokeWidth="1.65"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      >
        {[0, 60, 120, 180, 240, 300].map((deg) => (
          <path
            key={deg}
            d="M14.4 13.386 L14.4 7.4 A4.2 4.2 0 0 0 6.005 7.210"
            transform={deg === 0 ? undefined : `rotate(${deg} 12 12)`}
          />
        ))}
      </g>
    </svg>
  );
}

export function ManagerLogo({ manager, className = 'w-4 h-4', mono = false }) {
  if (manager === 'astra-6.3') {
    return <ChatGptLogo className={className} mono={mono} />;
  }
  return <GeminiLogo className={className} />;
}
