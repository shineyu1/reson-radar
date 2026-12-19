import { useEffect, useState } from 'react';
import { CHAIN_SPECS, normalizeChainKey } from './chain-icon-specs';

interface ChainIconProps {
  slug?: string | null;
  name?: string | null;
  logoUrl?: string | null;
  size?: number;
  className?: string;
}

const FALLBACK_PALETTES = ['#4F46E5', '#0D9488', '#7C3AED', '#2563EB', '#059669', '#D97706', '#E11D48'];

function hashPalette(seed: string): string {
  let h = 0;
  for (let i = 0; i < seed.length; i += 1) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return FALLBACK_PALETTES[h % FALLBACK_PALETTES.length];
}

export function ChainIcon({ slug, name, logoUrl, size = 20, className = '' }: ChainIconProps) {
  const key = normalizeChainKey(slug, name);
  const spec = CHAIN_SPECS[key];
  const resolvedLogo = logoUrl || spec?.logoUrl || '';
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [resolvedLogo]);

  const label = String(name || slug || '?').trim();
  const initial = (label.replace(/[^A-Za-z0-9\u4e00-\u9fa5]/g, '')[0] || '?').toUpperCase();
  const bg = spec?.bg ?? hashPalette(key);
  const ring = spec?.ring ?? 'rgba(255, 255, 255, 0.14)';

  return (
    <span
      aria-hidden="true"
      className={`inline-flex items-center justify-center rounded-full shrink-0 overflow-hidden select-none ${className}`}
      style={{
        width: size,
        height: size,
        backgroundColor: bg,
        boxShadow: `inset 0 0 0 1px ${ring}`,
      }}
    >
      {resolvedLogo && !imgFailed ? (
        <img
          src={resolvedLogo}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setImgFailed(true)}
          className="w-full h-full object-cover block"
        />
      ) : (
        <svg viewBox="0 0 24 24" width={size} height={size} className="block">
          {spec ? (
            spec.render()
          ) : (
            <text
              x="12"
              y="15.8"
              textAnchor="middle"
              fill="#FFFFFF"
              fontSize="11"
              fontWeight="700"
              fontFamily="Inter, sans-serif"
            >
              {initial}
            </text>
          )}
        </svg>
      )}
    </span>
  );
}
