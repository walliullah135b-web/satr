import type { Mode } from './engine/pace';

export const MODES: { mode: Mode; name: string; about: string }[] = [
  { mode: 'fast', name: 'Fast', about: 'Best for most videos. Adapts to this device, including older computers and phones.' },
  { mode: 'standard', name: 'Standard', about: 'Two to four times slower, with slightly closer outlines.' },
  { mode: 'thorough', name: 'Thorough', about: 'Slowest. Best for crowds and people far away. Needs a good graphics card.' },
];
