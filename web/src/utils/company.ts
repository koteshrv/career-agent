export function companyInitials(name: string): string {
  if (!name) return "?";
  
  // Clean up suffixes like "Inc", "LLC", etc to get the real core brand letters
  const cleaned = name
    .replace(/\b(Inc\.?|LLC|Ltd\.?|Limited|GmbH|Co\.?|Corp\.?|Corporation|SA|AG|PLC)\b/gi, "")
    .replace(/[^\w\s-]/g, " ")
    .trim();
    
  if (!cleaned) return name.substring(0, 1).toUpperCase();

  const words = cleaned.split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  if (words.length === 1) {
    const word = words[0];
    // If CamelCase (e.g., "YouTube"), pick 'Y' and 'T'
    const caps = word.match(/[A-Z]/g);
    if (caps && caps.length >= 2 && caps.length < word.length) {
      return (caps[0] + caps[1]).toUpperCase();
    }
    // Otherwise just first letter
    return word.substring(0, 1).toUpperCase();
  }
  
  return (words[0].substring(0, 1) + words[1].substring(0, 1)).toUpperCase();
}

export function monogramHue(name: string): number {
  if (!name) return 0;
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = name.charCodeAt(i) + ((hash << 5) - hash);
  }
  return Math.abs(hash % 360);
}

const DOMAIN_OVERRIDES: Record<string, string> = {
  "anthropic": "anthropic.com", "openai": "openai.com", "google": "google.com",
  "meta": "meta.com", "facebook": "meta.com", "microsoft": "microsoft.com",
  "apple": "apple.com", "amazon": "amazon.com", "netflix": "netflix.com",
  "x": "x.com", "twitter": "x.com", "stripe": "stripe.com", "shopify": "shopify.com",
  "airbnb": "airbnb.com", "uber": "uber.com", "spotify": "spotify.com",
  "linkedin": "linkedin.com", "github": "github.com", "gitlab": "gitlab.com",
  "notion": "notion.so", "figma": "figma.com", "databricks": "databricks.com",
  "snowflake": "snowflake.com", "cloudflare": "cloudflare.com", "vercel": "vercel.com",
  "hugging face": "huggingface.co", "huggingface": "huggingface.co",
  "cohere": "cohere.com", "mistral ai": "mistral.ai", "mistral": "mistral.ai",
  "perplexity": "perplexity.ai", "coinbase": "coinbase.com", "atlassian": "atlassian.com",
  "salesforce": "salesforce.com", "oracle": "oracle.com", "ibm": "ibm.com",
  "tcs": "tcs.com", "infosys": "infosys.com", "wipro": "wipro.com",
  "accenture": "accenture.com", "cognizant": "cognizant.com", "capgemini": "capgemini.com",
  "deloitte": "deloitte.com", "zoho": "zoho.com", "flipkart": "flipkart.com",
  "swiggy": "swiggy.com", "razorpay": "razorpay.com", "paytm": "paytm.com",
  "deepgram": "deepgram.com", "supabase": "supabase.com", "hightouch": "hightouch.com",
  "arize ai": "arize.com", "parloa": "parloa.com", "glean": "glean.com",
  "amplemarket": "amplemarket.com", "later": "later.com", "planetscale": "planetscale.com",
  "sierra": "sierra.ai", "celonis": "celonis.com", "faculty": "faculty.ai",
  "airtable": "airtable.com", "travelperk": "travelperk.com", "synthesia": "synthesia.io",
  "intercom": "intercom.com", "langchain": "langchain.com", "hume ai": "hume.ai",
  "pinecone": "pinecone.io",
};

export function guessCompanyDomains(name: string): string[] {
  if (!name) return [];
  const base = name.trim();
  const key = base.toLowerCase();
  const candidates: string[] = [];
  
  if (DOMAIN_OVERRIDES[key]) {
    candidates.push(DOMAIN_OVERRIDES[key]);
  }

  const cleaned = key
    .replace(/\b(inc|llc|ltd|limited|gmbh|co|corp|corporation|sa|ag|plc|technologies|technology|labs|systems)\b/gi, " ")
    .replace(/[.,&'’/()|]+/g, " ");
    
  const slug = cleaned.replace(/\s+/g, "");
  if (slug && !DOMAIN_OVERRIDES[key]) {
    candidates.push(slug + ".com");
    candidates.push(slug + ".ai");
    candidates.push(slug + ".io");
    candidates.push(slug + ".co");
  }

  return [...new Set(candidates)];
}

/** Names that clearly have no logo: empty, over-long, raw ATS slugs ('x (x) [workday] ...'), hex tenant ids, board words. */
export function logoLookupAllowed(name: string): boolean {
  if (!name || name.length > 80 || /[\[\]\n]/.test(name)) return false;
  if (/^[0-9a-f]{12,}$/i.test(name) || /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(name)) return false;
  return !/^(apply|careers|jobs|empleos|nc)$/i.test(name);
}

/**
 * Builds the URL for a company logo served by the API.
 * GET {apiBase}/v1/logos/:company
 * Company name is trimmed and URL-encoded.
 */
export function companyLogoUrl(name: string, apiBase = ''): string {
  const trimmed = name.trim();
  if (!logoLookupAllowed(trimmed)) return '';
  const base = apiBase.replace(/\/+$/, '');
  return `${base}/v1/logos/${encodeURIComponent(trimmed)}`;
}

/**
 * Determines whether raw RGBA pixel data represents an image that is
 * essentially blank (transparent) or solid white / near-white.
 * On a white background tile, such images appear as blank white squares.
 *
 * @param data Array or typed array of RGBA bytes [r, g, b, a, r, g, b, a, ...]
 * @param totalPixels Number of pixels represented by data
 * @param thresholdRatio Minimum ratio of non-white, non-transparent pixels required (default 0.02 = 2%)
 */
export function isPixelDataNearEmptyOrWhite(
  data: ArrayLike<number>,
  totalPixels: number,
  thresholdRatio = 0.02
): boolean {
  if (totalPixels <= 0 || data.length < totalPixels * 4) return true;

  let visibleContentPixels = 0;
  for (let i = 0; i < totalPixels * 4; i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const a = data[i + 3];

    // Transparent pixel: alpha < 16 (out of 255)
    // White/near-white pixel: r > 240 && g > 240 && b > 240
    const isTransparent = a < 16;
    const isNearWhite = r > 240 && g > 240 && b > 240;

    if (!isTransparent && !isNearWhite) {
      visibleContentPixels++;
    }
  }

  // If fewer than threshold (e.g. 2% of pixels) contain visible, contrasting content
  const minRequired = Math.max(2, Math.floor(totalPixels * thresholdRatio));
  return visibleContentPixels < minRequired;
}

/**
 * Checks if an image is essentially empty (transparent) or solid white/near-white.
 * On a white tile background, such images are completely invisible, leaving a blank tile.
 */
export function isImageNearEmptyOrWhite(img: HTMLImageElement): boolean {
  if (typeof document === 'undefined') return false;
  try {
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    if (!w || !h || w <= 0 || h <= 0) return true;

    const sampleW = Math.min(w, 32);
    const sampleH = Math.min(h, 32);
    const canvas = document.createElement('canvas');
    canvas.width = sampleW;
    canvas.height = sampleH;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return false;

    ctx.drawImage(img, 0, 0, sampleW, sampleH);
    const imgData = ctx.getImageData(0, 0, sampleW, sampleH);
    return isPixelDataNearEmptyOrWhite(imgData.data, sampleW * sampleH);
  } catch {
    // If canvas reading fails (e.g. cross-origin restriction), do not reject valid images
    return false;
  }
}

