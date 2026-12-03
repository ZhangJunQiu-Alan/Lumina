export const AI_CONTENT_FEATURES_ENABLED = import.meta.env.VITE_AI_CONTENT_FEATURES_ENABLED === 'true';
// IELTS practice is closed to users until its private-bucket images are served correctly.
export const IELTS_PRACTICE_ENABLED = import.meta.env.VITE_IELTS_PRACTICE_ENABLED === 'true';
export const IELTS_LISTENING_ENABLED =
  IELTS_PRACTICE_ENABLED && import.meta.env.VITE_IELTS_LISTENING_ENABLED !== 'false';
export const ARTICLE_REINFORCEMENT_ENABLED =
  AI_CONTENT_FEATURES_ENABLED && import.meta.env.VITE_ARTICLE_REINFORCEMENT_ENABLED === 'true';
export const PERSONAL_VOCAB_IMPORT_ENABLED = import.meta.env.VITE_PERSONAL_VOCAB_IMPORT_ENABLED !== 'false';
