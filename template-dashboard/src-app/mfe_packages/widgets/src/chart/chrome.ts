import type { CSSProperties } from 'react';

// The kit chart container stretched over its cell, with no aspect ratio of its own: the cartesian, pie, radar and
// waterfall charts fill the box the cell gives them.
export const FILL = { '--chart-aspect-ratio': 'auto', blockSize: '100%', inlineSize: '100%' } as CSSProperties;

// Tick text in the chart's chrome colour: Recharts paints it #666, which fails contrast on a dark card.
export const TICK = { fill: 'var(--muted-foreground)' };

// About the width of one tick character at the kit chart's tick size, and the height of a tick line with a gap: the
// estimates the cartesian and the radar charts judge their tick labels with.
export const TICK_CHAR_WIDTH = 6.5;
export const TICK_TEXT_HEIGHT = 15;

/**
 * The row a click on a chart picks: the index of the hovered band, axis or point, or null for a click outside any,
 * which carries no index and must not pick row 0.
 */
export function pickIndexOf(state: { activeTooltipIndex?: number | string | null }): number | null {
  if (state.activeTooltipIndex === null || state.activeTooltipIndex === undefined) return null;
  const index = Number(state.activeTooltipIndex);
  return Number.isInteger(index) && index >= 0 ? index : null;
}

/**
 * The characters a cut category label keeps before its ellipsis at least, so a labelled tick has room for this many
 * plus one: the cartesian chart labels only every n-th category (the axis thins) when a slot cannot hold that.
 */
export const MIN_LABEL_CHARS = 4;

/** The characters of tick text that fit in `room` pixels at the tick size. */
export const charsIn = (room: number) => Math.max(0, Math.floor(room / TICK_CHAR_WIDTH));

/**
 * The width of one glyph of tick text at the kit chart's tick size, calibrated on the kit font at 12 px: the digits,
 * the dot and comma of fractions, the minus sign, the percent sign, the space of a two-part duration, and the unit
 * letters of durations and compact suffixes. A glyph the ticks do not otherwise use takes the default.
 */
const TICK_GLYPH_WIDTH: Record<string, number> = {
  '0': 7,
  '1': 7,
  '2': 7,
  '3': 7,
  '4': 7,
  '5': 7,
  '6': 7,
  '7': 7,
  '8': 7,
  '9': 7,
  '.': 3.5,
  ',': 3.5,
  ' ': 3.5,
  '-': 8,
  '%': 11,
  d: 7,
  h: 7,
  m: 7,
  s: 7,
  K: 7,
  M: 7,
  B: 7,
};

/** The estimated width of `text` in pixels at the kit chart's tick size, from its glyphs. */
export const tickTextWidth = (text: string) =>
  Array.from(text).reduce((width, glyph) => width + (TICK_GLYPH_WIDTH[glyph] ?? 8), 0);

/** One grapheme segmenter for every label, made on first use. */
let graphemes: Intl.Segmenter | undefined;

/** The user-perceived characters of `text`: a letter with its combining marks, or an emoji sequence, is one. */
const charactersOf = (text: string): string[] => {
  if (typeof Intl.Segmenter !== 'function') return Array.from(text);
  graphemes ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  return Array.from(graphemes.segment(text), ({ segment }) => segment);
};

/**
 * `text` cut to at most `max` characters, the last of them an ellipsis; a text that fits stays whole. A character is
 * a grapheme cluster, so a combining mark or an emoji sequence is never split. With `max` 1 it is the ellipsis alone,
 * with `max` 0 or less the empty string.
 */
export function cutLabel(text: string, max: number): string {
  // A UTF-16 length is never below the count of characters, so a text this short fits with no segmenting.
  if (text.length <= max) return text;
  const chars = charactersOf(text);
  if (chars.length <= max) return text;
  if (max < 2) return max === 1 ? '…' : '';
  return `${chars.slice(0, max - 1).join('').trimEnd()}…`;
}
