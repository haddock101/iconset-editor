// Path data exercising every command type: absolute and relative, implicit repeats, smooth
// curves, arcs, closes, commas, and a second subpath (bell).
export const PATHS = [
  "M4 4L20 4Q20 20 4 20A8 8 0 0 1 4 4Z",
  "m4 4l16 0q0 16-16 16a8 8 0 0 1 0-16z",
  "M2 2 6 2 6 6 10 10",
  "M2 12C2 6 8 6 8 12S14 18 14 12T20 12",
  "m2 12c0-6 6-6 6 0s6 6 6 0t6 0",
  "M18,8c0,7,3,9,3,9H3s3-2,3-9A6,6,0,0,1,18,8M10.27,21a2,2,0,0,0,3.46,0",
  "M3 12A9 9 0 1 1 21 12h-4v-3",
];
