import type { CSSProperties } from 'react';
import './screen.css';

/** The eight-pointed star of the tiled screen. */
export const Star = () => <svg className="star" viewBox="-16 -16 32 32" aria-hidden="true"><path d="M0-16 4.7-11.3H11.3V-4.7L16 0 11.3 4.7V11.3H4.7L0 16-4.7 11.3H-11.3V4.7L-16 0-11.3-4.7V-11.3H-4.7Z" fill="currentColor" /></svg>;
/** The tiled screen itself, lifted by this much, 0 to 1. */
export const Screen = ({ lift, className = '' }: { lift?: number; className?: string }) => <div className={`tiles ${className}`} style={lift === undefined ? undefined : { '--lift': lift } as CSSProperties} aria-hidden="true" />;
