const RATE = 16000;

// Frames shorter than 80 ms make the detector jumpy, longer ones make it feel slow.
export const FRAME = (RATE * 80) / 1000;

// Root mean square of the samples: 0 for silence, higher when louder.
export function loudness(samples) {
  let sum = 0;
  for (const s of samples) sum += s * s;
  return Math.sqrt(sum / samples.length);
}
