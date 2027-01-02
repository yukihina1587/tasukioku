// Japanese particles and auxiliary verbs. They are in almost every record, so a search for any of its words must not include them.
// Only a query is filtered: the stored words keep them, so this list can change without indexing again.
// Listed word by word, as leaving out everything in hiragana would also drop words such as まとめ and やりとり.
// The splitter may join or split endings, so both forms are listed.
const PARTICLES = new Set([
  // Particles
  'が の を に へ と で や は も か ね よ な ぞ ぜ わ さ ば し て つつ から まで より だけ しか ほど など なんか ばかり くらい ぐらい こそ さえ すら のみ ずつ',
  'ので のに のは のを のが のも では でも には にも へは へも とは とも とか やら かも かな かしら って ても ながら たり だり けど けれど けれども',
  'という といった として とともに について に対して に関する に関して において における によって による によると',
  // Auxiliary verbs
  'だ だっ だった だろ だろう なら です でし でした でしょ でしょう ます まし ました ませ ません ましょ ましょう た たら だら ん ぬ ず',
  'たい たく たかっ たかった たけれ ない なく なかっ なかった なけれ う よう ように ような らしい らしく らしかっ みたい みたいな みたいに べき まい',
  'れ れる れた られ られる られた せ せる せた させ させる させた',
].join(' ').split(' '));

// Words from tokenize() without the above, or all of them if nothing else is left.
export function withoutParticles(words) {
  const kept = words.filter(word => !PARTICLES.has(word));
  return kept.length ? kept : words;
}
