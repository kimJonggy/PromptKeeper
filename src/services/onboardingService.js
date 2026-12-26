import { SEED_PROMPTS } from '../data.js';
import { promptRepository } from '../db/repository.js';
import { isIndexedDBSupported } from '../db/index.js';

/**
 * Applies the user's onboarding choice.
 * Demo prompts are persisted through the repository so they survive reload
 * and enter the sync outbox like normal prompts.
 */
export async function applyOnboardingChoice(choice, setPrompts) {
  if (choice === 'demo') {
    if (!isIndexedDBSupported()) {
      const fallback = SEED_PROMPTS.map(p => ({ ...p }));
      if (setPrompts) setPrompts(fallback);
      return fallback;
    }
    const saved = [];
    for (const seed of SEED_PROMPTS) {
      saved.push(await promptRepository.save(seed));
    }
    if (setPrompts) setPrompts(saved);
    return saved;
  }
  if (choice === 'fresh') {
    if (setPrompts) setPrompts([]);
    return [];
  }
  return null;
}
