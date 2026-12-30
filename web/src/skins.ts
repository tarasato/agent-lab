// The skins of a computer node: solder mask, traces under it and the edge, what is printed on it, and the
// colour of the face on its chip.
export type Skin = 'green' | 'blue' | 'black' | 'violet' | 'red' | 'white' | 'teal' | 'pink' | 'carbon' | 'camo';
export interface Paint { base: string; mask: string; edge: string; face: string; print?: 'carbon' | 'camo' }
export const skins: Record<Skin, Paint> = {
  green: { base: '#075036', mask: '#267659', edge: '#73bb80', face: '#74f09c' },
  blue: { base: '#0d306a', mask: '#24568c', edge: '#528bc5', face: '#6cc4ff' },
  black: { base: '#181d28', mask: '#55452c', edge: '#c4994e', face: '#ffc861' },
  violet: { base: '#351e51', mask: '#593978', edge: '#b881d9', face: '#d79dff' },
  red: { base: '#6a1420', mask: '#97303a', edge: '#e0766c', face: '#ff8d82' },
  white: { base: '#b9c4d0', mask: '#94a3b5', edge: '#f2f6fa', face: '#f2f6fa' },
  teal: { base: '#06484f', mask: '#1d7a80', edge: '#5fd0cc', face: '#5ff5ec' },
  pink: { base: '#7a2857', mask: '#a5487d', edge: '#f39ac8', face: '#ffa3d5' },
  carbon: { base: '#14171c', mask: '#3b424d', edge: '#8c97a6', face: '#b8c6d9', print: 'carbon' },
  camo: { base: '#3b4a2c', mask: '#66754a', edge: '#a9b87c', face: '#cde18a', print: 'camo' },
};
/** The ones that a session gets by itself. */
export const plain: Skin[] = ['green', 'blue', 'black', 'violet'];
