import {
  DataSet,
  RegExpMatcher,
  englishDataset,
  englishRecommendedTransformers,
  pattern,
} from 'obscenity';

// Dutch words on top of the English dataset. `|` marks a word boundary: short
// words that also occur inside harmless words only match on their own (hoer,
// not hoera) or at the start of a word (tering, not catering).
const dutchDataset = new DataSet<{ originalWord: string }>()
  .addPhrase((p) =>
    p.setMetadata({ originalWord: 'kanker' }).addPattern(pattern`kanker`),
  )
  .addPhrase((p) =>
    p.setMetadata({ originalWord: 'kut' }).addPattern(pattern`|kut`),
  )
  .addPhrase((p) =>
    p.setMetadata({ originalWord: 'klootzak' }).addPattern(pattern`klootzak`),
  )
  .addPhrase((p) =>
    p
      .setMetadata({ originalWord: 'hoer' })
      .addPattern(pattern`|hoer|`)
      .addPattern(pattern`hoeren`),
  )
  .addPhrase((p) =>
    p.setMetadata({ originalWord: 'lul' }).addPattern(pattern`|lul|`),
  )
  .addPhrase((p) =>
    p.setMetadata({ originalWord: 'pik' }).addPattern(pattern`|pik|`),
  )
  .addPhrase((p) =>
    p.setMetadata({ originalWord: 'tering' }).addPattern(pattern`|tering`),
  )
  .addPhrase((p) =>
    p.setMetadata({ originalWord: 'tyfus' }).addPattern(pattern`tyfus`),
  )
  .addPhrase((p) =>
    p.setMetadata({ originalWord: 'kolere' }).addPattern(pattern`kolere`),
  )
  .addPhrase((p) =>
    p.setMetadata({ originalWord: 'godver' }).addPattern(pattern`godver`),
  )
  .addPhrase((p) =>
    p.setMetadata({ originalWord: 'mongool' }).addPattern(pattern`mongool`),
  )
  .addPhrase((p) =>
    p.setMetadata({ originalWord: 'flikker' }).addPattern(pattern`flikker`),
  )
  .addPhrase((p) =>
    p.setMetadata({ originalWord: 'nikker' }).addPattern(pattern`nikker`),
  )
  .addPhrase((p) =>
    p.setMetadata({ originalWord: 'neger' }).addPattern(pattern`|neger[s]|`),
  )
  .addPhrase((p) =>
    p.setMetadata({ originalWord: 'slet' }).addPattern(pattern`|slet|`),
  )
  .addPhrase((p) =>
    p.setMetadata({ originalWord: 'teef' }).addPattern(pattern`|teef|`),
  )
  .addPhrase((p) =>
    p.setMetadata({ originalWord: 'trut' }).addPattern(pattern`|trut|`),
  );

const { blacklistedTerms, whitelistedTerms } = new DataSet<{
  originalWord: string;
}>()
  .addAll(englishDataset)
  .addAll(dutchDataset)
  .build();

const matcher = new RegExpMatcher({
  blacklistedTerms,
  // Harmless words the English dataset would otherwise match.
  whitelistedTerms: [...(whitelistedTerms ?? []), 'cockpit'],
  ...englishRecommendedTransformers,
});

/** Whether the text contains a bad word, in English or Dutch. */
export const containsBadWords = (text: string): boolean =>
  // Usernames separate words with underscores, which would otherwise hide
  // word boundaries (de_hoer).
  matcher.hasMatch(text.replace(/_/g, ' '));
