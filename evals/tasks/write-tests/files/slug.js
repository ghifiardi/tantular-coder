/** "Halo, Dunia!" becomes "halo-dunia". At most `max` characters, never ending in a dash. */
export function slug(text, max = 40) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, max)
    .replace(/-+$/, '');
}
