import { createElement, useMemo, type CSSProperties } from 'react';
import { buildQrSvgPath, encodeQrMatrix } from './qr-encoder';

export { encodeQrMatrix, buildQrSvgPath };

export function renderQrSvgString(value: string, sizePx = 168): string {
  const matrix = encodeQrMatrix(value);
  const { viewBoxSize, pathData } = buildQrSvgPath(matrix, 4);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${sizePx}" height="${sizePx}" viewBox="0 0 ${viewBoxSize} ${viewBoxSize}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#FFFFFF"/><path d="${pathData}" fill="#0F172A"/></svg>`;
}

export interface LocalQrSvgProps {
  value: string;
  size?: number;
  className?: string;
  style?: CSSProperties;
  ariaLabel?: string;
}

export function LocalQrCode({
  value,
  size = 160,
  className = '',
  style,
  ariaLabel = 'QR Code',
}: LocalQrSvgProps) {
  const { viewBoxSize, pathData } = useMemo(
    () => buildQrSvgPath(encodeQrMatrix(value), 4),
    [value]
  );

  return createElement(
    'svg',
    {
      xmlns: 'http://www.w3.org/2000/svg',
      width: size,
      height: size,
      viewBox: `0 0 ${viewBoxSize} ${viewBoxSize}`,
      shapeRendering: 'crispEdges',
      role: 'img',
      'aria-label': ariaLabel,
      className: `rounded-lg bg-white border border-[var(--border)] ${className}`.trim(),
      style,
    },
    createElement('rect', { width: '100%', height: '100%', fill: '#FFFFFF' }),
    createElement('path', { d: pathData, fill: '#0F172A' })
  );
}
