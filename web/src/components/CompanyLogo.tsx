import { useState, useEffect, useRef } from "react";
import { companyInitials, monogramHue, companyLogoUrl } from "../utils/company";
import { API_BASE_URL } from "../lib/api";

interface CompanyLogoProps {
  name: string;
  size?: number;
  className?: string;
  fallbackIcon?: React.ReactNode;
  loading?: 'lazy' | 'eager';
}

export function CompanyLogo({ name, size = 28, className = "", fallbackIcon, loading = "lazy" }: CompanyLogoProps) {
  // The letter tile shows until the logo has really loaded, so a company without one (or a slow one) is never a blank white square.
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState(false);
  const imgRef = useRef<HTMLImageElement>(null);

  useEffect(() => {
    setError(false);
    setLoaded(Boolean(imgRef.current?.complete && imgRef.current.naturalWidth > 0));
  }, [name]);

  const src = companyLogoUrl(name, API_BASE_URL);
  const initials = companyInitials(name);
  const hue = monogramHue(name);

  const hasWidth = className.includes('w-') || className.includes('w:');
  const hasHeight = className.includes('h-') || className.includes('h:');
  const inlineStyle: React.CSSProperties = {
    backgroundColor: loaded && !error && src ? '#ffffff' : `hsl(${hue}, 45%, 38%)`,
    minWidth: !hasWidth ? size : undefined,
    width: !hasWidth ? size : undefined,
    height: !hasHeight ? size : undefined,
  };

  return (
    <div 
      className={`relative flex-shrink-0 flex items-center justify-center overflow-hidden ${className}`}
      style={inlineStyle}
      title={name}
    >
      {(!loaded || error || !src) && (
        <span
          className="font-medium text-white leading-none select-none flex items-center justify-center w-full h-full"
          style={{ fontSize: hasWidth ? '0.6em' : size * 0.45 }}
        >
          {initials}
        </span>
      )}
      {!error && src && (
        <img
          ref={imgRef}
          src={src}
          alt={`${name} logo`}
          loading={loading}
          decoding="async"
          className={`${loaded ? 'relative' : 'absolute inset-0 opacity-0'} w-full h-full object-contain p-[12%]`}
          onLoad={(e) => (e.currentTarget.naturalWidth > 0 ? setLoaded(true) : setError(true))}
          onError={() => setError(true)}
        />
      )}

      {fallbackIcon && (
        <div className="absolute -bottom-1 -right-1 w-[50%] h-[50%] bg-background rounded-full flex items-center justify-center shadow-sm border border-border">
          {fallbackIcon}
        </div>
      )}
    </div>
  );
}

