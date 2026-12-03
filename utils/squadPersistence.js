import { sanitizeCustom } from './slotCustom.js';
export const SQUAD_STORAGE_KEY = 'metaxi_squad_state_v1';
export function readSquadState(storage, formations) {
  try {
    const state = JSON.parse(storage.getItem(SQUAD_STORAGE_KEY));
    const formation = formations.find(f => f.name === state?.formation);
    // Read compatible older snapshots by their formation and card IDs. The
    // startup hydrator replaces these card objects with current DB records.
    if (!formation || !state.players || typeof state.players !== 'object' || Array.isArray(state.players)) return null;
    const players = {};
    for (const { position } of formation.slots) {
      const entry = state.players[position];
      if (!entry) { players[position] = null; continue; }
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) { players[position] = null; continue; }
      const card = entry.originalCard ?? entry.card;
      const id = card?.raw?.id ?? card?.card_version_id ?? card?.cardVersionId ?? entry.card_version_id ?? card?.id;
      if ((typeof id !== 'number' && typeof id !== 'string') || !String(id).trim()) { players[position] = null; continue; }
      const customOverrides = sanitizeCustom(entry.customOverrides);
      players[position] = { card: card && typeof card === 'object' ? card : { id }, originalCard: card && typeof card === 'object' ? card : { id },
        customOverrides, isLocked: entry.isLocked === true, isOwned: entry.isOwned === true };
    }
    const manager = state.manager;
    const safeManager = manager && typeof manager === 'object' && !Array.isArray(manager)
      && typeof manager.league === 'string' && typeof manager.nation === 'string' ? manager : null;
    const budget = state.maxBudget ?? state.budget;
    const parsedBudget = typeof budget === 'number' ? budget : Number(budget);
    return { formation, players, manager: safeManager,
      budget: Number.isFinite(parsedBudget) && parsedBudget >= 0 ? parsedBudget : 0,
      minChemistry: Number.isInteger(state.minChemistry) && state.minChemistry >= 20 && state.minChemistry <= 33 ? state.minChemistry : 33,
      excludedCards: state.excludedCards && typeof state.excludedCards === 'object' && !Array.isArray(state.excludedCards) ? state.excludedCards : {},
      advancedSettings: state.advancedSettings && typeof state.advancedSettings === 'object' && !Array.isArray(state.advancedSettings) ? state.advancedSettings : {},
    };
  } catch { return null; }
}
export function writeSquadState(storage, state) {
  try {
    const players = Object.fromEntries(Object.entries(state.players).map(([slot, entry]) => [slot, entry ? {
      card: entry.originalCard ?? entry.card, customOverrides: sanitizeCustom(entry.customOverrides), isLocked: entry.isLocked === true, isOwned: entry.isOwned === true,
    } : null]));
    storage.setItem(SQUAD_STORAGE_KEY, JSON.stringify({ ...state, players, version: 1 }, (_, value) => value instanceof Set ? [...value] : value));
    return true;
  } catch { return false; }
}

// Calls before restoration are intentionally ignored, including unload flushes.
export function createSquadAutosave(write, delay = 175) {
  let hydrated = false, timer = null;
  const flush = () => {
    clearTimeout(timer); timer = null;
    if (!hydrated) return;
    try { write(); } catch { /* Unavailable or full storage is non-fatal. */ }
  };
  return {
    hydrate() { hydrated = true; },
    schedule() { if (!hydrated) return; clearTimeout(timer); timer = setTimeout(flush, delay); },
    flush,
  };
}
