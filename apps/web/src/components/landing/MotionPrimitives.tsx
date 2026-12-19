import { useCallback, useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import {
  motion,
  useInView,
  useMotionTemplate,
  useMotionValue,
  useReducedMotion,
  useSpring,
  useTransform,
} from 'framer-motion';

/**
 * Open-source inspired GPU motion primitives (adapted from Magic UI & Motion Primitives, MIT).
 * All primitives honor `useReducedMotion()` and animate compositor properties only.
 */

export function BorderTrail({
  size = 110,
  duration = 7,
  colorFrom = '#8B74FF',
  colorTo = '#34D399',
  className = '',
}: {
  size?: number;
  duration?: number;
  colorFrom?: string;
  colorTo?: string;
  className?: string;
}) {
  const reduced = useReducedMotion();
  if (reduced) return null;

  return (
    <div
      aria-hidden="true"
      className={`pointer-events-none absolute inset-0 rounded-[inherit] border border-transparent ${className}`}
      style={{
        WebkitMask: 'linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0)',
        WebkitMaskComposite: 'xor',
        maskComposite: 'exclude',
        padding: '1.5px',
      }}
    >
      <motion.div
        className="absolute aspect-square rounded-full"
        style={{
          width: size,
          background: `radial-gradient(circle, ${colorFrom} 0%, ${colorTo} 45%, transparent 72%)`,
          offsetPath: `rect(0 auto auto 0 round ${size}px)`,
        }}
        animate={{ offsetDistance: ['0%', '100%'] }}
        transition={{ repeat: Infinity, duration, ease: 'linear' }}
      />
    </div>
  );
}

export function SpotlightSurface({
  children,
  className = '',
  spotColor = 'rgba(139, 116, 255, 0.14)',
  size = 280,
}: {
  children: ReactNode;
  className?: string;
  spotColor?: string;
  size?: number;
}) {
  const reduced = useReducedMotion();
  const ref = useRef<HTMLDivElement>(null);
  const [hovered, setHovered] = useState(false);
  const mouseX = useSpring(0, { stiffness: 260, damping: 28, mass: 0.4 });
  const mouseY = useSpring(0, { stiffness: 260, damping: 28, mass: 0.4 });

  const handleMove = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (reduced || !ref.current) return;
      const r = ref.current.getBoundingClientRect();
      mouseX.set(e.clientX - r.left);
      mouseY.set(e.clientY - r.top);
    },
    [mouseX, mouseY, reduced],
  );

  const bg = useMotionTemplate`radial-gradient(${size}px circle at ${mouseX}px ${mouseY}px, ${spotColor}, transparent 75%)`;

  return (
    <div
      ref={ref}
      onMouseMove={handleMove}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className={`relative overflow-hidden ${className}`}
    >
      {!reduced && (
        <motion.div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 transition-opacity duration-200"
          style={{ background: bg, opacity: hovered ? 1 : 0 }}
        />
      )}
      <div className="relative z-10 h-full">{children}</div>
    </div>
  );
}

export function TiltStage({
  children,
  className = '',
  rotationFactor = 2.6,
}: {
  children: ReactNode;
  className?: string;
  rotationFactor?: number;
}) {
  const reduced = useReducedMotion();
  const ref = useRef<HTMLDivElement>(null);
  const x = useMotionValue(0);
  const y = useMotionValue(0);
  const xSpring = useSpring(x, { stiffness: 180, damping: 26 });
  const ySpring = useSpring(y, { stiffness: 180, damping: 26 });
  const rotateX = useTransform(ySpring, [-0.5, 0.5], [rotationFactor, -rotationFactor]);
  const rotateY = useTransform(xSpring, [-0.5, 0.5], [-rotationFactor, rotationFactor]);
  const transform = useMotionTemplate`perspective(1200px) rotateX(${rotateX}deg) rotateY(${rotateY}deg)`;

  const handleMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (reduced || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    x.set((e.clientX - r.left) / r.width - 0.5);
    y.set((e.clientY - r.top) / r.height - 0.5);
  };

  return (
    <motion.div
      ref={ref}
      className={className}
      style={reduced ? undefined : { transform, transformStyle: 'preserve-3d' }}
      onMouseMove={handleMove}
      onMouseLeave={() => {
        x.set(0);
        y.set(0);
      }}
    >
      {children}
    </motion.div>
  );
}

export function AnimatedBeam({
  containerRef,
  fromRef,
  toRef,
  curvature = 0,
  duration = 3.2,
  delay = 0,
  active = true,
  gradientStartColor = '#8B74FF',
  gradientStopColor = '#34D399',
}: {
  containerRef: RefObject<HTMLElement | null>;
  fromRef: RefObject<HTMLElement | null>;
  toRef: RefObject<HTMLElement | null>;
  curvature?: number;
  duration?: number;
  delay?: number;
  active?: boolean;
  gradientStartColor?: string;
  gradientStopColor?: string;
}) {
  const id = useId();
  const reduced = useReducedMotion();
  const [pathD, setPathD] = useState('');
  const [dims, setDims] = useState({ width: 0, height: 0 });

  useEffect(() => {
    const update = () => {
      if (!containerRef.current || !fromRef.current || !toRef.current) return;
      const cr = containerRef.current.getBoundingClientRect();
      const ra = fromRef.current.getBoundingClientRect();
      const rb = toRef.current.getBoundingClientRect();
      setDims({ width: cr.width, height: cr.height });
      const raCenterX = ra.left - cr.left + ra.width / 2;
      const rbCenterX = rb.left - cr.left + rb.width / 2;
      const goingRight = rbCenterX >= raCenterX;
      const sx = goingRight ? ra.right - cr.left : ra.left - cr.left;
      const sy = ra.top - cr.top + ra.height / 2;
      const ex = goingRight ? rb.left - cr.left : rb.right - cr.left;
      const ey = rb.top - cr.top + rb.height / 2;
      const cy = (sy + ey) / 2 - curvature;
      setPathD(`M ${sx},${sy} Q ${(sx + ex) / 2},${cy} ${ex},${ey}`);
    };
    const ro = new ResizeObserver(update);
    if (containerRef.current) ro.observe(containerRef.current);
    update();
    return () => ro.disconnect();
  }, [containerRef, fromRef, toRef, curvature]);

  if (!pathD || dims.width === 0) return null;

  return (
    <svg
      aria-hidden="true"
      fill="none"
      width={dims.width}
      height={dims.height}
      viewBox={`0 0 ${dims.width} ${dims.height}`}
      className="pointer-events-none absolute inset-0"
    >
      <path
        d={pathD}
        stroke="currentColor"
        strokeWidth={active ? 1.75 : 1.25}
        strokeOpacity={active ? 0.22 : 0.09}
        strokeLinecap="round"
        className="text-[var(--ink-2)]"
      />
      {!reduced && active && (
        <path
          d={pathD}
          stroke={`url(#${id})`}
          strokeWidth={2.25}
          strokeLinecap="round"
        />
      )}
      <defs>
        <motion.linearGradient
          id={id}
          gradientUnits="userSpaceOnUse"
          initial={{ x1: '0%', x2: '0%', y1: '0%', y2: '0%' }}
          animate={{ x1: ['0%', '115%'], x2: ['-18%', '95%'], y1: ['0%', '0%'], y2: ['0%', '0%'] }}
          transition={{ delay, duration, ease: [0.16, 1, 0.3, 1], repeat: Infinity, repeatDelay: 0.45 }}
        >
          <stop stopColor={gradientStartColor} stopOpacity="0" />
          <stop offset="28%" stopColor={gradientStartColor} />
          <stop offset="68%" stopColor={gradientStopColor} />
          <stop offset="100%" stopColor={gradientStopColor} stopOpacity="0" />
        </motion.linearGradient>
      </defs>
    </svg>
  );
}

export function NumberTicker({ value, suffix = '' }: { value: number; suffix?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const inView = useInView(ref, { once: true, margin: '-40px' });
  const reduced = useReducedMotion();
  const [display, setDisplay] = useState(value);
  const spring = useSpring(reduced ? value : Math.round(value * 0.55), { stiffness: 75, damping: 20 });

  useEffect(() => {
    if (reduced) {
      setDisplay(value);
      return;
    }
    if (inView) spring.set(value);
  }, [inView, value, spring, reduced]);

  useEffect(() => {
    return spring.on('change', (latest) => {
      setDisplay(Math.round(latest));
    });
  }, [spring]);

  return (
    <span ref={ref} className="mono-num">
      {display.toLocaleString('en-US')}
      {suffix}
    </span>
  );
}
