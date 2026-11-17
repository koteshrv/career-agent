export interface MeiliConfig {
  url: string;
  key: string;
  index: string;
}

export function getMeiliConfig(): MeiliConfig {
  return {
    url: (process.env.MEILI_URL || '').replace(/\/+$/, ''),
    key: process.env.MEILI_KEY || '',
    index: process.env.MEILI_INDEX || 'jobs',
  };
}

export function isMeiliEnabled(): boolean {
  const url = process.env.MEILI_URL;
  return typeof url === 'string' && url.trim().length > 0;
}
