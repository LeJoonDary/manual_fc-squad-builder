export const METAXI_STATE_VERSION_KEY = 'metaxi_state_version';
export const METAXI_STATE_VERSION = '2';

const SELECT_TABS = new Set(['all_meta', 'meta_synergy', 'chem_boost']);
const SELECT_TAB_KEY = 'metaxi_preferred_select_tab_v1';
const SPECIAL_CARDS_KEY = 'metaxi_include_special_cards_v1';
const SAVED_EVOS_KEY = 'metaxi_saved_evos_v1';

/**
 * Validate only recommendation-related preferences. Squad data is deliberately
 * left intact here and is migrated field-by-field by the squad hydrator.
 */
export function migrateRecommendationState(getStorage = () => globalThis.localStorage) {
  try {
    const storage = getStorage();
    if (!storage) return;

    const previousVersion = storage.getItem(METAXI_STATE_VERSION_KEY);
    if (previousVersion !== METAXI_STATE_VERSION) {
      // These pre-resume snapshots were superseded by the excluded-card state
      // stored inside the squad snapshot. Never touch metaxi_squad_state_v1.
      storage.removeItem('fc-squad-builder:excluded-card-versions:v1');
      storage.removeItem('fc-squad-builder:excluded-players:v1');
    }

    const selectedTab = storage.getItem(SELECT_TAB_KEY);
    if (selectedTab != null && !SELECT_TABS.has(selectedTab)) storage.removeItem(SELECT_TAB_KEY);

    const includeSpecial = storage.getItem(SPECIAL_CARDS_KEY);
    if (includeSpecial != null && includeSpecial !== 'true' && includeSpecial !== 'false') {
      storage.removeItem(SPECIAL_CARDS_KEY);
    }

    // This key contains user-created cards, so valid records are retained. A
    // malformed container is removed so it cannot poison the custom-card tab.
    const savedEvos = storage.getItem(SAVED_EVOS_KEY);
    if (savedEvos != null) {
      try {
        if (!Array.isArray(JSON.parse(savedEvos))) storage.removeItem(SAVED_EVOS_KEY);
      } catch {
        storage.removeItem(SAVED_EVOS_KEY);
      }
    }

    // No persistent player-result cache is used by the app; search result
    // caches live in memory. Record the migration without clearing squad slots.
    storage.setItem(METAXI_STATE_VERSION_KEY, METAXI_STATE_VERSION);
  } catch {
    // Storage can be disabled or full; in-memory defaults remain usable.
  }
}
