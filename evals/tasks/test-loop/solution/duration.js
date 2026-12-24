/** Minutes as text: 45 -> "45m", 60 -> "1h", 125 -> "2h 5m". */
export function duration(minutes) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return [h && `${h}h`, m && `${m}m`].filter(Boolean).join(' ') || '0m';
}
