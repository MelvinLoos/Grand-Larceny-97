// The 2D drawing surface (browser only): kept out of state.js so the simulation can load headless.
export const canvas = document.getElementById('gameCanvas');
export const ctx = canvas.getContext('2d');
