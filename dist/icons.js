// SVG path data for the line icons used across the UI.
const ICON_PATHS = {
  clock: 'M3 11a9 9 0 1 1 2 7M3 5v6h6M12 7v5l3 2',
  up: 'M12 20V4m-7 7 7-7 7 7',
  lazy: 'M3 8h8l-8 10h8M14 4h7l-7 9h7',
  office: 'M3 8h18v12H3zM9 8V5h6v3M3 12l9 2 9-2',
  dev: 'M7 7l-5 5 5 5M17 7l5 5-5 5M14 4l-4 16',
  deep: 'M9 18h6m-5 3h4M9 15c0-3-4-3-4-7a7 7 0 0 1 14 0c0 4-4 4-4 7z',
  down: 'M6 9l6 6 6-6',
  plus: 'M12 4v16M4 12h16',
  cash: 'M17 6c-1-2-10-3-10 2s10 3 10 8-9 4-11 2M12 2v20',
  heart: 'M12 21 3 12C-2 4 8 1 12 7c4-6 14-3 9 5z',
  book: 'M12 6Q8 3 2 5v14q6-2 10 1 4-3 10-1V5q-6-2-10 1v14',
  share: 'M12 16V2m-5 5 5-5 5 5M4 11v10h16V11',
  again: 'M4 10a8 8 0 1 1 1 7M4 4v6h6',
  copy: 'M9 9h12v12H9zM5 15H3V3h12v2',
  yes: 'M2 10h4v11H2zM6 10l5-8q4 0 2 7h7q2 0 1 4l-2 8H6',
  no: 'M2 14h4V3H2zM6 14l5 8q4 0 2-7h7q2 0 1-4l-2-8H6',
  panel: 'M5 3h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2V5q0-2 2-2M9 3v18',
  pen: 'M12 4H6Q3 4 3 7v11q0 3 3 3h11q3 0 3-3v-6M10 14l1-4 8-8 3 3-8 8z',
  search: 'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0M16 16l5 5',
  grid: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  tune: 'M3 7h4m4 0h10M3 17h10m4 0h4M11 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0M17 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  dice: 'M6 3h12q3 0 3 3v12q0 3-3 3H6q-3 0-3-3V6q0-3 3-3M8 8h.6v.6H8zM12 12h.6v.6H12zM16 16h.6v.6H16z',
  temp: 'M5 18l-1 4 5-2M3 15a9 9 0 0 1 0-5M5 6q2-3 5-3M14 3q4 1 5 4M21 11q1 3-1 5M17 19q-2 2-5 2',
  face: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M6.5 10h3m5 0h3M10 15h4',
  moon: 'M21 13A9 9 0 1 1 11 3a7 7 0 0 0 10 10Z',
  sun: 'M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4 19 5',
  system: 'M4 3h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V5q0-2 2-2M12 17v4m-4 0h8'
}

export function icon(name) {
  return '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
    'stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="' + ICON_PATHS[name] + '"/></svg>'
}
