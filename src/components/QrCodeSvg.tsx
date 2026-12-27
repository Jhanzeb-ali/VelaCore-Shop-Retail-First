import React, { useMemo } from 'react';
import { generateQrMatrix, qrMatrixToSvgPath } from '../shared/qr.ts';

interface QrCodeSvgProps {
  value: string;
  size?: number;
  caption?: string;
  subCaption?: string;
  className?: string;
}

export const QrCodeSvg: React.FC<QrCodeSvgProps> = ({
  value,
  size = 84,
  caption,
  subCaption,
  className = '',
}) => {
  const rendered = useMemo(() => {
    try {
      const matrix = generateQrMatrix(value, 1);
      if (!matrix) return null;
      return {
        size: matrix.size,
        path: qrMatrixToSvgPath(matrix),
      };
    } catch {
      return null;
    }
  }, [value]);

  if (!rendered) return null;

  return (
    <div className={`inline-flex flex-col items-center gap-1 ${className}`}>
      <div
        className="bg-white p-1 rounded border border-slate-200 print:border-black"
        style={{ width: size + 10, height: size + 10 }}
      >
        <svg
          width={size}
          height={size}
          viewBox={`0 0 ${rendered.size} ${rendered.size}`}
          shapeRendering="crispEdges"
          role="img"
          aria-label={`QR code for ${value}`}
          className="block"
        >
          <rect width={rendered.size} height={rendered.size} fill="#FFFFFF" />
          <path d={rendered.path} fill="#000000" />
        </svg>
      </div>
      {caption && (
        <div className="font-mono text-[9px] font-semibold text-slate-900 leading-tight text-center break-all">
          {caption}
        </div>
      )}
      {subCaption && (
        <div className="text-[8.5px] text-slate-500 leading-tight text-center">
          {subCaption}
        </div>
      )}
    </div>
  );
};
