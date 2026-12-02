export interface VocabularyEntryReadinessFields {
  ipa_uk: string;
  ipa_us: string;
  primary_meaning_zh: string;
  memory_tip: string;
  morphology: { summary_zh: string };
  senses: { pos: string; meaning_zh: string; example_sentence: string; example_translation_zh: string }[];
}

export function isVocabularyEntryReady(entry: VocabularyEntryReadinessFields) {
  const sensesReady =
    entry.senses.length > 0 &&
    entry.senses.every((sense) =>
      Boolean(
        sense.pos.trim() &&
        sense.meaning_zh.trim() &&
        sense.example_sentence.trim() &&
        sense.example_translation_zh.trim(),
      ),
    );

  return Boolean(
    entry.ipa_uk.trim() &&
    entry.ipa_us.trim() &&
    entry.primary_meaning_zh.trim() &&
    entry.morphology.summary_zh.trim() &&
    entry.memory_tip.trim() &&
    sensesReady,
  );
}
