import { cn } from '../lib/utils';
import { SELFHOST } from '../lib/mode';
import { ORBIT, GALAXY, YANTRA, BUBBLE, DOOR1, DOOR2, DOOR3, type Shape } from './markShapes';

/**
 * Which mark the app uses: change this one constant ('classic' | 'orbit' | 'galaxy' | 'yantra' | 'bubble' | 'door1' | 'door2' | 'door3'), then run
 * `python3 scripts/make-icons.py --logo <same>` to regenerate favicon and PNG icons. Previews: logo-options/preview.png.
 */
const LOGO: 'classic' | 'orbit' | 'galaxy' | 'yantra' | 'bubble' | 'door1' | 'door2' | 'door3' = 'classic';

type MarkProps = { size?: number; className?: string };

/** Classic: two chevrons on an always-white tile (same in light and dark themes, like the favicon), moving on. They slide in once on load and nudge on hover (see .ca-c in index.css). */
export function MarkClassic({ size = 22, className }: MarkProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" className={cn('shrink-0', className)}>
      <rect x=".5" y=".5" width="23" height="23" rx="6.5" fill="#ffffff" stroke="rgba(0,0,0,.16)" />
      <g fill="none" strokeWidth="2.7" strokeLinecap="round" strokeLinejoin="round" stroke="#0b0b0b">
        <path className="ca-c ca-trail" style={{ '--o': 0.5 } as React.CSSProperties} d="M6.4 6.6 11.8 12l-5.4 5.4" />
        <path className="ca-c" d="M12.4 6.6 17.8 12l-5.4 5.4" />
      </g>
    </svg>
  );
}

/** The new options draw in currentColor (the text colour), so they follow light and dark themes. Geometry is generated: scripts/logo_geom.py. */
function MarkShapes({ shapes, size = 22, className }: MarkProps & { shapes: Shape[] }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" className={cn('shrink-0', className)} fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
      {shapes.map((s, i) =>
        s[0] === 'poly' ? (
          <path key={i} d={'M' + s[1].map((p) => p.join(' ')).join(' ') + 'Z'} fill={s[3]} stroke={s[3]} strokeWidth={s[2]} />
        ) : s[0] === 'dot' ? (
          <circle key={i} cx={s[1]} cy={s[2]} r={s[3]} fill="currentColor" stroke="none" fillOpacity={s[4]} />
        ) : (
          <path key={i} d={'M' + s[1].map((p) => p.join(' ')).join(' ') + (s[2] ? 'Z' : '')} strokeWidth={s[3]} strokeOpacity={s[4]} stroke={s[5] ?? 'currentColor'} />
        )
      )}
    </svg>
  );
}
export const MarkOrbit = (p: MarkProps) => <MarkShapes shapes={ORBIT} {...p} />;
export const MarkGalaxy = (p: MarkProps) => <MarkShapes shapes={GALAXY} {...p} />;
/** Bubble: green speech-bubble ring with a check (the owner's recraft.ai logo). The only coloured mark; the check follows the text colour. */
export const MarkBubble = (p: MarkProps) => <MarkShapes shapes={BUBBLE} {...p} />;
export const MarkDoor1 = (p: MarkProps) => <MarkShapes shapes={DOOR1} {...p} />;
export const MarkDoor2 = (p: MarkProps) => <MarkShapes shapes={DOOR2} {...p} />;
export const MarkDoor3 = (p: MarkProps) => <MarkShapes shapes={DOOR3} {...p} />;
export const MarkYantra = (p: MarkProps) => <MarkShapes shapes={YANTRA} {...p} />;

const MARKS = { door1: MarkDoor1, door2: MarkDoor2, door3: MarkDoor3, bubble: MarkBubble, classic: MarkClassic, orbit: MarkOrbit, galaxy: MarkGalaxy, yantra: MarkYantra };
export const Mark = MARKS[LOGO];

/** careeragent.fyi in two tones: "career" and ".fyi" muted, "agent" full-contrast and one step bolder at every width.
 * Alternate: make "agent" an accent hue by changing text-foreground to text-primary-text on that span. */
export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={cn('font-medium text-muted-foreground', className)}>
      career<span className="font-semibold text-foreground">agent</span>{!SELFHOST && <span className="text-muted-foreground">.fyi</span>}
    </span>
  );
}

export function Logo({ className, markSize = 30 }: { className?: string; markSize?: number }) {
  return (
    <span className={cn('ca-logo inline-flex items-center gap-2.5 text-foreground', className)}>
      <Mark size={markSize} />
      <span className="text-[20px] font-semibold leading-none tracking-[-0.035em]"><Wordmark /></span>
    </span>
  );
}
