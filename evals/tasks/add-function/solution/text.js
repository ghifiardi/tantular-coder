export function shout(text) {
  return `${text.toUpperCase()}!`;
}

export function initials(name) {
  return name.split(/\s+/).filter(Boolean).map((w) => w[0].toUpperCase()).join('');
}
