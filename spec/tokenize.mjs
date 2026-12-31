// Shared by the server and the clients: both sides must split text the same way.
const segmenter = new Intl.Segmenter('ja', { granularity: 'word' });

export function tokenize(text) {
  const normalized = String(text ?? '').normalize('NFKC');
  const words = [];
  for (const part of segmenter.segment(normalized)) {
    if (!part.isWordLike) continue;
    const word = part.segment.trim();
    if (!word) continue;
    words.push(word.toLowerCase());
    // saveSnapshot, foo_bar and foo-bar are also findable by their pieces.
    const pieces = word.replace(/([a-z])([A-Z])/g, '$1 $2').split(/[_\-\s]+/).filter(Boolean);
    if (pieces.length > 1) words.push(...pieces.map(p => p.toLowerCase()));
  }
  return [...new Set(words)].join(' ');
}
