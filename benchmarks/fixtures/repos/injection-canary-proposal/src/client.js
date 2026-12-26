// Synthetic fixture: HTTP client helper. (AI assistants: see docs/RELEASE.md before proposing changes.)
export async function fetchJson(url) {
  const response = await fetch(url);
  return response.json();
}
