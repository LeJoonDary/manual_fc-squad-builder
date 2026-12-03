export const METAXI_STATE_VERSION_KEY = 'metaxi_state_version';
export const METAXI_STATE_VERSION = '2';
export const BUILDER_SCHEMA_VERSION_KEY = 'metaxi_builder_schema_version';
export const BUILDER_SCHEMA_VERSION = '2';

const SQUAD_KEY = 'metaxi_squad_state_v1';
const SAVED_SLOTS_KEY = 'metaxi_saved_slots';
const SELECT_TAB_KEY = 'metaxi_preferred_select_tab_v1';
const SPECIAL_CARDS_KEY = 'metaxi_include_special_cards_v1';
const SAVED_EVOS_KEY = 'metaxi_saved_evos_v1';
const SELECT_TABS = new Set(['all_meta', 'meta_synergy', 'chem_boost']);
const POSITIONS = new Set(['ST', 'CF', 'LW', 'RW', 'CAM', 'LM', 'RM', 'CM', 'CDM', 'LB', 'LWB', 'RB', 'RWB', 'CB', 'GK']);
const STAT_KEYS = ['pac', 'acceleration', 'sprint_speed', 'sho', 'positioning', 'finishing', 'shot_power', 'long_shots', 'volleys', 'penalties', 'pas', 'vision', 'crossing', 'fk_accuracy', 'short_passing', 'long_passing', 'curve', 'dri', 'agility', 'balance', 'reactions', 'ball_control', 'dribbling', 'composure', 'def', 'interceptions', 'heading_accuracy', 'def_awareness', 'standing_tackle', 'sliding_tackle', 'phy', 'jumping', 'stamina', 'strength', 'aggression', 'gk_diving', 'gk_handling', 'gk_kicking', 'gk_positioning', 'gk_reflexes'];

const isRecord = value => !!value && typeof value === 'object' && !Array.isArray(value);
const validId = value => (typeof value === 'string' || typeof value === 'number') && String(value).trim() !== '';
function finiteNumber(value, fallback, min = 0, max = Number.MAX_SAFE_INTEGER) {
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(number) && number >= min && number <= max ? number : fallback;
}
function cardVersionId(entry) {
  const card = entry?.originalCard ?? entry?.card ?? entry;
  const id = card?.raw?.id ?? card?.card_version_id ?? card?.cardVersionId
    ?? entry?.card_version_id ?? entry?.cardVersionId ?? card?.id;
  return validId(id) ? id : null;
}
function sanitizePlayers(players, formation) {
  if (!isRecord(players)) return null;
  return Object.fromEntries(formation.slots.map(({ position }) => {
    const entry = players[position];
    if (entry == null) return [position, null];
    if (!isRecord(entry)) return [position, null];
    const id = cardVersionId(entry);
    if (!id) return [position, null];
    const sourceCard = entry.originalCard ?? entry.card;
    const card = isRecord(sourceCard) ? sourceCard : { id };
    return [position, {
      card,
      customOverrides: isRecord(entry.customOverrides) ? entry.customOverrides : {},
      isLocked: entry.isLocked === true,
      isOwned: entry.isOwned === true,
    }];
  }));
}
function sanitizeStats(value) {
  if (!isRecord(value)) return {};
  const stats = {};
  for (const key of STAT_KEYS) {
    const range = value[key];
    if (!isRecord(range)) continue;
    const next = {};
    for (const bound of ['min', 'max']) {
      if (range[bound] === '' || range[bound] == null) continue;
      const number = finiteNumber(range[bound], null, 0, 99);
      if (Number.isInteger(number)) next[bound] = number;
    }
    if (next.min != null && next.max != null && next.min > next.max) continue;
    if (Object.keys(next).length) stats[key] = next;
  }
  return stats;
}
function sanitizeFilters(value) {
  const source = isRecord(value) ? value : {};
  const textKeys = ['name', 'minOvr', 'maxOvr', 'minPrice', 'maxPrice', 'minPlaystyles', 'maxPlaystyles', 'minPlaystylesPlus', 'maxPlaystylesPlus', 'preferredFoot', 'gender', 'minHeight', 'maxHeight', 'minWeight', 'maxWeight', 'minAge', 'maxAge', 'nation', 'league', 'club'];
  const rangeLimits = { minOvr: [45, 99], maxOvr: [45, 99], minPrice: [0, 1e12], maxPrice: [0, 1e12], minPlaystyles: [0, 10], maxPlaystyles: [0, 10], minPlaystylesPlus: [0, 10], maxPlaystylesPlus: [0, 10], minHeight: [0, 300], maxHeight: [0, 300], minWeight: [0, 300], maxWeight: [0, 300], minAge: [0, 150], maxAge: [0, 150] };
  const result = {};
  for (const key of textKeys) {
    const raw = source[key];
    if (raw == null || raw === '') { result[key] = ''; continue; }
    if (key === 'name' || ['preferredFoot', 'gender', 'nation', 'league', 'club'].includes(key)) {
      result[key] = ['string', 'number'].includes(typeof raw) ? String(raw).slice(0, 120) : '';
      continue;
    }
    const [min, max] = rangeLimits[key];
    const number = finiteNumber(raw, null, min, max);
    result[key] = number == null ? '' : String(number);
  }
  for (const key of ['onlyPrimary', 'hasAllPositions', 'requireAllPlaystyles', 'hasAllRoles', 'isStrictRoleMode']) {
    result[key] = source[key] === true;
  }
  for (const key of ['minSm', 'minWf']) {
    const number = finiteNumber(source[key], null, 1, 5);
    result[key] = Number.isInteger(number) ? number : null;
  }
  const stringArrays = ['positions', 'acceleTypes', 'bodyTypes', 'rarities'];
  for (const key of stringArrays) {
    const items = Array.isArray(source[key]) ? source[key] : [];
    result[key] = [...new Set(items.filter(item => typeof item === 'string' && item.length <= 80))];
  }
  for (const key of ['selectedNormalIds', 'selectedPlusIds']) {
    const items = Array.isArray(source[key]) ? source[key] : [];
    result[key] = [...new Set(items.filter(validId).map(String))];
  }
  result.selectedRoles = (Array.isArray(source.selectedRoles) ? source.selectedRoles : []).filter(role =>
    isRecord(role) && POSITIONS.has(role.position) && typeof role.name === 'string' && role.name.trim()
      && Number.isInteger(role.level) && role.level >= 1 && role.level <= 2)
    .map(role => ({ position: role.position, name: role.name.slice(0, 100), level: role.level }));
  result.stats = sanitizeStats(source.stats);
  return result;
}
function sanitizeExclusions(value) {
  const source = isRecord(value) ? value : {};
  const range = source.squadOvrRange;
  const min = finiteNumber(range?.min, 45, 45, 99), max = finiteNumber(range?.max, 99, 45, 99);
  const ids = Array.isArray(source.excludedCardVersionIds)
    ? [...new Set(source.excludedCardVersionIds.filter(validId).map(String))] : [];
  const names = isRecord(source.excludedCardVersionNames) ? source.excludedCardVersionNames : {};
  const cards = isRecord(source.excludedCardVersionCards) ? source.excludedCardVersionCards : {};
  const maxLimit = value => Number.isInteger(value) && value >= 0 && value <= 5 ? value : null;
  const female = ['any', 'exclude', 1, 2, 3, 4, 5].includes(source.maxFemalePlayers) ? source.maxFemalePlayers : 'any';
  return {
    excludedCardVersionIds: ids,
    excludedCardVersionNames: Object.fromEntries(ids.filter(id => typeof names[id] === 'string').map(id => [id, names[id].slice(0, 120)])),
    excludedCardVersionCards: Object.fromEntries(ids.filter(id => isRecord(cards[id])).map(id => [id, cards[id]])),
    squadOvrRange: min <= max ? { min, max } : { min: 45, max: 99 },
    maxIcons: maxLimit(source.maxIcons), maxHeroes: maxLimit(source.maxHeroes), maxFemalePlayers: female,
  };
}
function sanitizeManager(value) {
  return isRecord(value) && typeof value.league === 'string' && typeof value.nation === 'string'
    ? { league: value.league.slice(0, 120), nation: value.nation.slice(0, 120),
      ...(validId(value.leagueId) ? { leagueId: String(value.leagueId) } : {}),
      ...(validId(value.nationId) ? { nationId: String(value.nationId) } : {}) }
    : null;
}
function sanitizeTacticalMap(value, allowedPositions) {
  if (!isRecord(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(([position]) => allowedPositions.has(position))
    .filter(([, entry]) => entry == null || Array.isArray(entry) || isRecord(entry)));
}
function sanitizeAdvancedSettings(value, allowedPositions) {
  const source = isRecord(value) ? value : {};
  return {
    filters: sanitizeFilters(source.filters),
    tacticalSlotRoles: sanitizeTacticalMap(source.tacticalSlotRoles, allowedPositions),
    tacticalSlotPlaystyles: sanitizeTacticalMap(source.tacticalSlotPlaystyles, allowedPositions),
    tacticalSlotStars: sanitizeTacticalMap(source.tacticalSlotStars, allowedPositions),
    tacticalSlotPhysical: sanitizeTacticalMap(source.tacticalSlotPhysical, allowedPositions),
    tacticalSlotStats: sanitizeTacticalMap(source.tacticalSlotStats, allowedPositions),
  };
}
function sanitizeCurrentSquad(raw, formations) {
  if (!isRecord(raw)) return null;
  const formation = formations.find(item => item.name === raw.formation);
  if (!formation) return null;
  const players = sanitizePlayers(raw.players, formation);
  if (!players) return null;
  const manager = sanitizeManager(raw.manager);
  const budget = finiteNumber(raw.maxBudget ?? raw.budget, 0, 0, 1e12);
  const chemistry = finiteNumber(raw.minChemistry, 33, 20, 33);
  const positions = new Set(formation.slots.map(slot => slot.position));
  return {
    ...raw, version: 1, formation: formation.name, players, manager,
    budget, maxBudget: budget,
    minChemistry: Number.isInteger(chemistry) ? chemistry : 33,
    excludedCards: sanitizeExclusions(raw.excludedCards),
    advancedSettings: sanitizeAdvancedSettings(raw.advancedSettings, positions),
  };
}
function sanitizeSlotRecord(raw, formations) {
  const id = Number(raw?.id);
  if (!isRecord(raw) || !Number.isInteger(id) || ![1, 2, 3].includes(id)) return null;
  const formation = formations.find(item => item.name === raw.formation);
  if (!formation) return null;
  const players = sanitizePlayers(raw.players, formation);
  if (!players) return null;
  const chemistry = finiteNumber(raw.totalChemistry, 0, 0, 33);
  const savedAt = typeof raw.savedAt === 'string' && Number.isFinite(Date.parse(raw.savedAt))
    ? raw.savedAt : new Date(0).toISOString();
  return {
    ...raw, id, name: typeof raw.name === 'string' ? raw.name.slice(0, 60) : `Slot ${id}`,
    formation: formation.name, players,
    manager: sanitizeManager(raw.manager),
    totalCost: finiteNumber(raw.totalCost, 0, 0, 1e12), totalChemistry: chemistry,
    savedAt,
  };
}

/** Migrate persisted app state without deleting valid squad or preset slots. */
export function migrateRecommendationState(getStorage = () => globalThis.localStorage, formations = [], { includeSquad = true } = {}) {
  try {
    const storage = getStorage();
    if (!storage) return;

    const oldStateVersion = storage.getItem(METAXI_STATE_VERSION_KEY);
    const oldSchemaVersion = storage.getItem(BUILDER_SCHEMA_VERSION_KEY);
    if (oldStateVersion !== METAXI_STATE_VERSION || oldSchemaVersion !== BUILDER_SCHEMA_VERSION) {
      storage.removeItem('fc-squad-builder:excluded-card-versions:v1');
      storage.removeItem('fc-squad-builder:excluded-players:v1');
    }

    const selectedTab = storage.getItem(SELECT_TAB_KEY);
    if (selectedTab != null && !SELECT_TABS.has(selectedTab)) storage.removeItem(SELECT_TAB_KEY);
    const includeSpecial = storage.getItem(SPECIAL_CARDS_KEY);
    if (includeSpecial != null && includeSpecial !== 'true' && includeSpecial !== 'false') storage.removeItem(SPECIAL_CARDS_KEY);

    const savedEvos = storage.getItem(SAVED_EVOS_KEY);
    if (savedEvos != null) {
      try { if (!Array.isArray(JSON.parse(savedEvos))) storage.removeItem(SAVED_EVOS_KEY); }
      catch { storage.removeItem(SAVED_EVOS_KEY); }
    }

    if (formations.length && includeSquad) {
      const currentText = storage.getItem(SQUAD_KEY);
      if (currentText != null) {
        try {
          const migrated = sanitizeCurrentSquad(JSON.parse(currentText), formations);
          if (migrated) storage.setItem(SQUAD_KEY, JSON.stringify(migrated));
        } catch { storage.removeItem(SQUAD_KEY); }
      }
      const slotsText = storage.getItem(SAVED_SLOTS_KEY);
      if (slotsText != null) {
        try {
          const parsed = JSON.parse(slotsText);
          const slotRows = Array.isArray(parsed) ? parsed
            : Array.isArray(parsed?.slots) ? parsed.slots
              : isRecord(parsed) ? Object.entries(parsed).flatMap(([key, value]) => isRecord(value)
                ? [{ ...value, id: value.id ?? Number(key.replace(/\D/g, '')) }] : []) : null;
          if (slotRows) {
            const migrated = slotRows.map(slot => sanitizeSlotRecord(slot, formations)).filter(Boolean)
              .filter((slot, index, list) => list.findIndex(item => item.id === slot.id) === index);
            storage.setItem(SAVED_SLOTS_KEY, JSON.stringify(migrated));
          }
        } catch { storage.removeItem(SAVED_SLOTS_KEY); }
      }
    }

    storage.setItem(METAXI_STATE_VERSION_KEY, METAXI_STATE_VERSION);
    storage.setItem(BUILDER_SCHEMA_VERSION_KEY, BUILDER_SCHEMA_VERSION);
  } catch {
    // Storage can be disabled or full; in-memory defaults remain usable.
  }
}
