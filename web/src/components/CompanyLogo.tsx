import { useState } from "react";
import { companyInitials, monogramHue, companyLogoUrl, isImageNearEmptyOrWhite } from "../utils/company";
import { API_BASE_URL } from "../lib/api";

/** Names whose logo failed this session: asked for once, then initials only. */
const failedLogos = new Set<string>();

interface CompanyLogoProps {
  name: string;
  size?: number;
  className?: string;
  fallbackIcon?: React.ReactNode;
  loading?: 'lazy' | 'eager';
  onError?: () => void;
  hideLetterFallback?: boolean;
}

export function CompanyLogo({
  name,
  size = 28,
  className = "",
  fallbackIcon,
  loading = "lazy",
  onError,
  hideLetterFallback = false,
}: CompanyLogoProps) {
  // Keyed by name so prop changes immediately reset loaded/error state during render,
  // preventing stale loaded images from previous companies from showing blank tiles.
  const [status, setStatus] = useState<{ forName: string; loaded: boolean; error: boolean }>({
    forName: name,
    loaded: false,
    error: false,
  });

  const isCurrent = status.forName === name;
  const loaded = isCurrent && status.loaded;
  const error = (isCurrent && status.error) || failedLogos.has(name);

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

  const handleLoad = (e: React.SyntheticEvent<HTMLImageElement>) => {
    const img = e.currentTarget;
    if (img.naturalWidth <= 0 || isImageNearEmptyOrWhite(img)) {
      failedLogos.add(name);
      setStatus({ forName: name, loaded: false, error: true });
      onError?.();
    } else {
      setStatus({ forName: name, loaded: true, error: false });
    }
  };

  const handleError = () => {
    failedLogos.add(name);
    setStatus({ forName: name, loaded: false, error: true });
    onError?.();
  };

  return (
    <div 
      className={`relative flex-shrink-0 flex items-center justify-center overflow-hidden ${className}`}
      style={inlineStyle}
      title={name}
    >
      {(!loaded || error || !src) && !hideLetterFallback && (
        <span
          className="font-medium text-white leading-none select-none flex items-center justify-center w-full h-full"
          style={{ fontSize: hasWidth ? '0.6em' : size * 0.45 }}
        >
          {initials}
        </span>
      )}
      {!error && src && (
        <img
          key={src}
          src={src}
          alt={`${name} logo`}
          loading={loading}
          decoding="async"
          className={`${loaded ? 'relative' : 'absolute inset-0 opacity-0'} w-full h-full object-contain p-[12%]`}
          onLoad={handleLoad}
          onError={handleError}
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

