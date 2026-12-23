"use client";
// Turns a word (somebody's first name) into dots: the word is written on a hidden canvas and dots are dropped on the ink.
// Works for any alphabet the browser can draw. The word never leaves the browser.

export type WordDots = { x: Float32Array; y: Float32Array; accent: Uint8Array; ratio: number };

/** `count` dots; x runs from -1 to 1, y upwards in the same scale. null when there is nothing to draw. */
export function wordDots(word: string, count: number): WordDots | null {
  const text = [...word.trim()].slice(0, 16).join("");
  const pen = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!text || !pen) return null;
  const font = `800 120px ${getComputedStyle(document.body).fontFamily}`;
  pen.font = font;
  const width = Math.ceil(pen.measureText(text).width) + 20;
  const height = 180;
  pen.canvas.width = width;
  pen.canvas.height = height;
  pen.font = font; // resizing a canvas forgets the font
  pen.textBaseline = "middle";
  pen.fillText(text, 10, height / 2);
  const pixels = pen.getImageData(0, 0, width, height).data;
  const ink: number[] = [];
  for (let i = 0; i < width * height; i++) if (pixels[i * 4 + 3] > 128) ink.push(i);
  if (ink.length === 0) return null;
  const dots: WordDots = { x: new Float32Array(count), y: new Float32Array(count), accent: new Uint8Array(count), ratio: height / width };
  for (let k = 0; k < count; k++) {
    const i = ink[Math.floor(Math.random() * ink.length)];
    dots.x[k] = (((i % width) + Math.random()) / width) * 2 - 1;
    dots.y[k] = -((Math.floor(i / width) + Math.random() - height / 2) / width) * 2;
    dots.accent[k] = Math.random() < 0.16 ? 1 : 0;
  }
  return dots;
}
