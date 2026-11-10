import { useState, useEffect } from "react";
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
  const [error, setError] = useState(false);

  useEffect(() => {
    setError(false);
  }, [name]);

  const src = companyLogoUrl(name, API_BASE_URL);
  const initials = companyInitials(name);
  const hue = monogramHue(name);

  const hasWidth = className.includes('w-') || className.includes('w:');
  const hasHeight = className.includes('h-') || className.includes('h:');
  const inlineStyle: React.CSSProperties = {
    backgroundColor: (error || !src) ? `hsl(${hue}, 45%, 38%)` : '#ffffff',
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
      {(!error && src) ? (
        <img
          src={src}
          alt={`${name} logo`}
          loading={loading}
          decoding="async"
          className="w-full h-full object-contain p-[12%]"
          onError={() => {
            setError(true);
          }}
        />
      ) : (
        <span 
          className="font-medium text-white leading-none select-none flex items-center justify-center w-full h-full"
          style={{ fontSize: hasWidth ? '0.6em' : size * 0.45 }}
        >
          {initials}
        </span>
      )}
      
      {fallbackIcon && (
        <div className="absolute -bottom-1 -right-1 w-[50%] h-[50%] bg-background rounded-full flex items-center justify-center shadow-sm border border-border">
          {fallbackIcon}
        </div>
      )}
    </div>
  );
}

