import {
  DataSet,
  RegExpMatcher,
  englishDataset,
  englishRecommendedTransformers,
  parseRawPattern,
} from 'obscenity';

// Words on top of the English dataset: Dutch words, spelling variants the
// dataset misses, and hate terms. Patterns are matched after the text is
// lowercased, leetspeak is resolved (k4nker -> kanker) and repeated letters
// are collapsed to one, except b, e, o, l, s and g (flikker -> fliker,
// klootzak stays). So write them in that collapsed form.
//
// `|` marks a word boundary: short words that also occur inside harmless
// words only match on their own (hoer, not hoera) or at the start of a word
// (tering, not catering). `[x]` makes a letter optional.
//
// Left out on purpose, as they are also everyday words or names: kunt (you
// can), dik (fat), mongol (Mongolia), isis.
const extraWords: Record<string, string[]> = {
  // Dutch
  kanker: ['kanker', 'kankr', 'knkr', 'kenker'],
  kut: ['|kut', 'kutje', 'kuthoer', '|kvt|'],
  klootzak: ['klo[o]tzak'],
  hoer: ['|hoer|', 'hoeren', 'hoertje', 'hoerejong'],
  lul: ['|lul|', '|lull|', 'lulletje'],
  pik: ['|pik|'],
  tering: ['|tering'],
  tyfus: ['tyfus', 'tiefus'],
  kolere: ['kolere'],
  godverdomme: ['godver', 'godfer', '|gvd|'],
  mongool: ['mongool'],
  flikker: ['|fliker'],
  nikker: ['|niker'],
  neger: ['|neger[s]|', 'negertje'],
  slet: ['|slet|', '|sletje'],
  teef: ['|teef|'],
  trut: ['|trut|'],
  // English spelling variants
  fuck: ['phuck', 'phuk', '|fuc|', 'fcuk', 'fuxk', 'fuack'],
  shit: ['shyt', '|sht|', 'shiet'],
  bitch: ['biatch', 'bytch'],
  cunt: ['cvnt'],
  pussy: ['pussi', 'pussey'],
  nigger: ['|niga|', 'nigah'],
  porn: ['|pron|'],
  // Hate
  hitler: ['hitler'],
  nazi: ['|nazi'],
  'sieg heil': ['siegheil', 'sieg heil'],
};

const extraDataset = new DataSet<{ originalWord: string }>();
for (const [word, patterns] of Object.entries(extraWords)) {
  extraDataset.addPhrase((phrase) => {
    phrase.setMetadata({ originalWord: word });
    for (const p of patterns) phrase.addPattern(parseRawPattern(p));
    return phrase;
  });
}

const { blacklistedTerms, whitelistedTerms } = new DataSet<{
  originalWord: string;
}>()
  .addAll(englishDataset)
  .addAll(extraDataset)
  .build();

const matcher = new RegExpMatcher({
  blacklistedTerms,
  // Harmless words the English dataset would otherwise match.
  whitelistedTerms: [
    ...(whitelistedTerms ?? []),
    'cockpit',
    'pushit',
    'push it',
    'kikker',
    'flikkeren',
  ],
  ...englishRecommendedTransformers,
});

// Collapsing repeated letters turns these into a single letter, so they are
// checked on the lowercased text as is.
const rawPatterns = [/kkk/, /(^|_|\s)kkr($|_|\s)/];

/**
 * Joins neighbouring parts of a name, split by underscores, spaces, dots or
 * dashes, that `belong` says are pieces of one word.
 */
const joinParts = (
  text: string,
  belong: (a: string, b: string) => boolean,
): string =>
  text
    .split(/[_\s.-]+/)
    .reduce(
      (joined, part, i, parts) =>
        i > 0 && belong(parts[i - 1], part)
          ? joined + part
          : joined + (i > 0 ? ' ' : '') + part,
      '',
    );

// Ways a word gets split to sneak it past the filter. Real words stay apart,
// as joining those makes words that aren't there (his_hit -> hishit).
const splitWords = [
  // Letter by letter, next to real words: De K.U.T club -> De KUT club.
  (a: string, b: string) => a.length === 1 && b.length === 1,
  // In short pieces: f_u_c_k -> fuck, sh_it -> shit, s_hit -> shit.
  (a: string, b: string) => {
    const short = Math.min(a.length, b.length);
    const long = Math.max(a.length, b.length);
    return long <= 2 || (short === 1 && long <= 3);
  },
];

/** Whether the text contains a bad word, in English or Dutch. */
export const containsBadWords = (text: string): boolean => {
  const lower = text.toLowerCase();
  return (
    rawPatterns.some((re) => re.test(lower)) ||
    // Usernames separate words with underscores, which would otherwise hide
    // word boundaries (de_hoer)...
    matcher.hasMatch(text.replace(/_/g, ' ')) ||
    // ...or split a word to sneak it past the filter (f_u_c_k).
    splitWords.some((belong) => matcher.hasMatch(joinParts(text, belong)))
  );
};
