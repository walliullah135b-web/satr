import type { Guess, Span } from './engine/track';

export type { Guess, Span };

/** All boxes are fractions of the frame (0..1), so they survive any resize. */
export interface Box { x: number; y: number; w: number; h: number }
export interface Key extends Box { t: number }

export type ShapeKind = 'box' | 'oval' | 'free';

/** A cover drawn by hand, or a patch that must stay clear. */
export interface Shape {
  id: string;
  name: string;
  kind: ShapeKind;
  /** 'cover' hides what is under it. 'clear' removes covers under it. */
  does: 'cover' | 'clear';
  start: number;
  end: number;
  keys: Key[];
  /** Outline for 'free' shapes, as fractions of the box. */
  points?: [number, number][];
  /** Move along with this person between keyframes. */
  follow?: string;
}

/** One person, made of every stretch of video they appear in. */
export interface Person {
  id: string;
  name: string;
  spans: Span[];
  guess: Guess;
  thumb: string;
  start: number;
  end: number;
}

export type Rule = 'everyone' | 'women' | 'men' | 'noone';
export type CoverStyle = 'blur' | 'pixels' | 'solid';
export type Area = 'body' | 'face';

export interface Look {
  style: CoverStyle;
  strength: number;
  area: Area;
  /** Softness of the outline, 0..1. */
  feather: number;
  /** Move the outline in (below 0) or out (above 0), -1..1. */
  grow: number;
  colour: string;
}

/** From time t on, this person is covered or shown, until their next cue. */
export interface Cue { t: number; covered: boolean }

/** Everything the user can change. Kept as one immutable value so undo is trivial. */
export interface Edits {
  rule: Rule;
  look: Look;
  overrides: Record<string, boolean>;
  cues: Record<string, Cue[]>;
  /** Corrections to who is who: span id to person id. */
  regroup: Record<string, string>;
  names: Record<string, string>;
  shapes: Shape[];
}

export interface Clip {
  file: File;
  url: string;
  width: number;
  height: number;
  duration: number;
}
