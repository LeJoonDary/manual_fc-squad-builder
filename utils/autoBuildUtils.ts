import { getPlayerUniqueKey, isSamePlayer } from './playerIdentity.js';
import { isAcquisitionCard, getPickerCost } from './cardCost';
import { calculatePlaystyleAndSkillBonus } from './playstyleBonus';
import { applyAffiliationQuery, matchesAffiliation } from './affiliationFilters.js';
import { STAT_KEYS, activeStats, applyStatQuery, matchesDetailedStats } from './statFilters.js';
import type { DetailedStatsRequirements } from '../types/playerStats';
import { applyPhysicalRequirements, matchesPhysicalRequirements } from './physicalFilters.js';
import type { PhysicalRequirements } from '../types/physical';
export { getPlaystyleTier, getPsScore, calculatePlaystyleAndSkillBonus } from './playstyleBonus';
import { priorityGroup } from './priorityGroups.js';
import { isCardIcon, isCardHero } from './specialCardIdentity.js';
export { isCardIcon, isCardHero } from './specialCardIdentity.js';
// Prepared candidates have already passed the robust raw-card classifier.
const engineIcon = (card: any): boolean => card?.card && card?.slotPosition && typeof card.isIcon === 'boolean' ? card.isIcon : isCardIcon(card);
import { calculateChemistry, prepareChemistryDelta } from './chemistry.ts';
import { sharedClubKey, getSharedClubKey } from './clubIdentity';
export { getSharedClubKey } from './clubIdentity';
import type { ChemistryResult, PlayerCard, SquadSlot } from '../types/chemistry';
import type { SupabaseClient } from '@supabase/supabase-js';
import { adaptChemistryPlayerCard, isPositionMatched, normalizeChemistryPosition } from './chemistry.ts';
import { FORMATIONS } from './formations.js';
import { getCardCoinPrice, calculateSquadTotalCost } from './squadCost.ts';
import { getCardVersionId, normalizeExcludedCardVersionIds, validateMaxFemalePlayers, validateSpecialCardLimit, validateSquadOvrRange } from './excludedCardVersions.js';

export interface PlaystyleReqItem { id: number; name: string; isPlus: boolean; }
export interface RoleReqItem { name: string; minLevel: 1 | 2; }
export interface SlotRequirement {
  detailedStats?: DetailedStatsRequirements;
  physical?: PhysicalRequirements;
  minSm?: number;
  minWf?: number;
  minSkillMoves?: number;
  minWeakFoot?: number;
  roles?: RoleReqItem[];
  playstyles?: PlaystyleReqItem[];
  role?: { name: string; minLevel: 1 | 2 };
  playstyle?: { idOrName: string | number; isPlus: boolean };
}
export type MaxFemalePlayers = 'any' | 'exclude' | 1 | 2 | 3 | 4 | 5;

export function isFemaleCandidate(card: any): boolean {
  const raw = card?.card ?? card?.raw ?? card;
  const sources = [raw, raw?.raw, raw?.player, raw?.playerDef, relation(raw?.players),
    relation(raw?.raw?.players), card];
  return sources.some(source => /women|female/i.test(String(source?.gender ?? '')));
}
export function withinFemaleLimit(players: readonly any[], options: AutoBuildOptions = {}): boolean {
  const limit = options.maxFemalePlayers ?? 'any';
  return limit === 'any' || players.filter(player => !player.isLocked && isFemaleCandidate(player)).length
    <= (limit === 'exclude' ? 0 : limit);
}

export type CurrentSquadEntry = { card: Record<string, any>; isOwned?: boolean; isLocked?: boolean };
export interface AutoBuildOptions {
  /** Internal search stage: only matching rescue Heroes may exceed the slot cap. */
  allowVipRescue?: boolean;
  /** Internal: derived once from a low-budget build with no locks. */
  lowBudgetPooling?: boolean;
  maxFemalePlayers?: MaxFemalePlayers;
  slotRequirements?: Record<string, SlotRequirement>;

  excludeZeroPriceCards?: boolean;
  squadOvrRange?: { min: number; max: number };
  /** card_versions.id values: other versions of the same player remain eligible. */
  excludedCardVersionIds?: Array<string | number>;
  focus?: SquadFocus;
  isStrictRoleMode?: boolean;
  roleRequirementsBySlot?: boolean;
  slotRoleRequirements?: Record<string, { roleName: string; minLevel: 1 | 2 }>;
  currentSquad?: Record<string, CurrentSquadEntry | null> | (CurrentSquadEntry | null)[];
  /** Combined Icon/Hero maximum. null/undefined means unlimited (11). */
  maxSpecialCards?: number | null;
  maxIcons?: number | null;
  maxHeroes?: number | null;
}
function specialLimit(options: AutoBuildOptions): number {
  const limit = options.maxSpecialCards ?? 11;
  if (!Number.isInteger(limit) || limit < 0 || limit > 11) throw new RangeError('Icon / Hero Limit must be between 0 and 11.');
  return limit;
}
function withinCardLimits(players: readonly any[], options: AutoBuildOptions): boolean {
  const icons = validateSpecialCardLimit(options.maxIcons) ?? 11;
  const heroes = validateSpecialCardLimit(options.maxHeroes) ?? 11;
  return (icons === 11 || players.filter(player => !player.isLocked && isCardIcon(player)).length <= icons)
    && (heroes === 11 || players.filter(player => !player.isLocked && isCardHero(player)).length <= heroes);
}
function passesMarketPriceFilter(card: Record<string, any>, options: AutoBuildOptions): boolean {
  return card.price != null && Number.isFinite(Number(card.price)) && Number(card.price) > 0;
}
function rawEntryCard(entry: CurrentSquadEntry) {
  return entry.card.raw ?? entry.card;
}

/** Resolve by slot identity, never by Object.values order (sparse squads omit slots). */
export function getNormalizedSquadArray(
  currentSquad: AutoBuildOptions['currentSquad'], slotCount = 11,
  slots: readonly { position: string }[] = [],
): (CurrentSquadEntry | null)[] {
  if (Array.isArray(currentSquad)) return Array.from({ length: slotCount }, (_, index) => currentSquad[index] ?? null);
  const result: (CurrentSquadEntry | null)[] = Array(slotCount).fill(null);
  if (!currentSquad) return result;
  const has = (key: string | number) => Object.prototype.hasOwnProperty.call(currentSquad, key);
  const assigned = new Set<number>();
  const reserved = new Set<string>();
  // Resolve exact identities first, including explicit empty slots. A CM key
  // belongs to the central CM and cannot also supply LCM or RCM.
  for (let index = 0; index < slotCount; index++) {
    const position = slots[index]?.position;
    if (has(index)) {
      result[index] = currentSquad[index] ?? null;
      assigned.add(index);
      if (position) reserved.add(position);
    } else if (position && has(position)) {
      reserved.add(position);
      if (slots.filter(slot => slot.position === position).length === 1) {
        result[index] = currentSquad[position] ?? null;
        assigned.add(index);
      }
    }
  }
  // Legacy normalized aliases are safe only when exactly one unassigned slot
  // can consume the key. Ambiguous CM/ST/CB inputs require slot IDs or indices.
  const aliases = new Map<string, number[]>();
  slots.slice(0, slotCount).forEach(({ position }, index) => {
    if (assigned.has(index)) return;
    const alias = getNormalizedSlot(position);
    if (reserved.has(alias) || !has(alias)) return;
    aliases.set(alias, [...(aliases.get(alias) ?? []), index]);
  });
  for (const [alias, indices] of aliases) {
    if (indices.length === 1) result[indices[0]] = currentSquad[alias] ?? null;
  }
  return result;
}
function exclusionSet(options: AutoBuildOptions, formation: string): Set<string> {
  const excluded = new Set<string>(normalizeExcludedCardVersionIds(options.excludedCardVersionIds));
  const slots = FORMATIONS.find(item => item.name === formation)?.slots ?? [];
  for (const entry of getNormalizedSquadArray(options.currentSquad, slots.length, slots)) {
    if (entry?.isLocked && excluded.has(getCardVersionId(entry.card))) {
      throw new Error('An excluded card is locked in your squad. Unlock it or remove its exclusion, then try again.');
    }
  }
  return excluded;
}
function isSpecialCard(card: Record<string, any>): boolean {
  return engineIcon(card) || isCardHero(card);
}

export type BudgetGroup = 'FW' | 'MF' | 'DF';
export type SquadFocus = 'attack' | 'balanced' | 'defense';
const CANDIDATE_LIMITS = { FW: 300, MF: 300, DF: 300 };
export const STAGE_TIMEOUT_MS = 9500;
export const MAX_BACKTRACK_ITERATIONS = 50000;
// Explicit solver and pitch display fields; omit full card-detail joins.
export const AUTO_BUILD_CANDIDATE_SELECT = `
  id,player_id,overall,price,sbc_price,token_cost,season_pass_level,version,card_type,club_id,league_id,image_url,background_url,sm,wf,preferred_foot,body_type,body_type_group,accele_type,
  players!inner(id,name,long_name,nation_id,gender,height,weight,nations(name,flag_url)),
  clubs(id,name,logo_url),leagues(id,name,logo_url),card_positions(is_primary,meta_score,positions(name)),
  card_roles(role_level,roles(position,role_name)),
  card_playstyles(playstyle_id,is_plus,playstyles(id,name,image_url,image_url_plus)),
  player_stats(${STAT_KEYS.join(',')})
`;

export function getPositionBudgetGroup(position: string, isThreeBack: boolean): BudgetGroup {
  const normalized = normalizeChemistryPosition(position);
  if (['ST', 'CF', 'LW', 'RW', 'CAM'].includes(normalized)) return 'FW';
  if (['LM', 'RM'].includes(normalized)) return isThreeBack ? 'MF' : 'FW';
  if (['CM', 'CDM'].includes(normalized)) return 'MF';
  if (['CB', 'LB', 'RB', 'LWB', 'RWB', 'GK'].includes(normalized)) return 'DF';
  throw new Error(`Unsupported position: ${position}`);
}

/** Reserve locked purchases before spending the shared balance on open slots.
 * Render callers may disable the over-budget exception to display a warning; execution stays strict.
 */
export function getRemainingAutoBuildBudget(totalBudget: number | null | undefined, formation: string, options: AutoBuildOptions = {}, validateLockedCost = true) {
  totalBudget = totalBudget ?? 0;
  if (!Number.isFinite(totalBudget) || totalBudget < 0) throw new RangeError('Total budget must be a finite number of 0 or more.');
  const layout = FORMATIONS.find(item => item.name === formation);
  if (!layout) throw new Error(`Unsupported formation: ${formation}`);
  const lockedCost = getNormalizedSquadArray(options.currentSquad, layout.slots.length, layout.slots).reduce((sum, entry) => {
    return Math.min(Number.MAX_VALUE, sum + (entry?.isLocked && !entry.isOwned ? getCardCoinPrice(rawEntryCard(entry)) : 0));
  }, 0);
  const unlimited = totalBudget === 0;
  if (validateLockedCost && !unlimited && lockedCost > totalBudget) throw new Error(
    `Locked players cost (${lockedCost.toLocaleString('en-US')} C) exceeds target budget (${totalBudget.toLocaleString('en-US')} C). Please increase budget or unlock cards.`);
  // Unlimited has no finite remaining amount to display; the solver uses Infinity.
  return { lockedCost, unlimited, remainingTotalBudget: unlimited ? Infinity : totalBudget - lockedCost,
    distributableBudget: unlimited ? 0 : Math.max(0, totalBudget - lockedCost) };
}

/** Compatibility exports: legacy focus values no longer alter engine behavior. */
export function getFocusWeight(_position: string, _focus?: SquadFocus): number { return 1; }
export function getSlotEvaluationOrder(_focus: SquadFocus, positions: readonly string[]): string[] {
  return getAnchorSlotOrder(positions);
}

/** Elastic ceilings never manufacture coins when the balance is below the reserve. */
export function getElasticSlotCap(targetPos: string, slotBaseBudget: number, currentRemainingBudget: number, remainingSlotsCount: number): number {
  const pos = normalizeChemistryPosition(targetPos);
  const multiplier = ['ST', 'CF', 'LW', 'RW', 'LM', 'RM', 'CAM'].includes(pos) ? 1.7
    : pos === 'CB' ? 1.4 : ['CM', 'CDM'].includes(pos) ? 1 : .85;
  return Math.max(0, Math.min(Math.floor(slotBaseBudget * multiplier),
    currentRemainingBudget - Math.max(0, remainingSlotsCount) * 1000));
}

export function getMaxSlotPrice(position: string, focus: SquadFocus, targetBudget: number, remainingBudget: number, remainingSlotsCount = 0): number {
  return Math.max(0, Math.floor(remainingBudget - Math.max(0, remainingSlotsCount) * 1000));
}

export type CandidatePlayer = Record<string, unknown> & {
  id: string | number;
  candidateGroups: BudgetGroup[];
};

/**
 * Returns raw UI-compatible card_versions rows, retaining full card_positions and relations.
 * candidateGroups identifies eligible positions, without partitioning purchase funds.
 * Fetch enough candidates for both the 150, 200 and 300-card search passes.
 * All positions share the total balance left after locked purchases.
 * Price 0 is allowed only when its exclusion toggle is off; null/negative prices are excluded.
 */
export async function fetchCandidatePlayers(
  totalBudget: number | null | undefined, formation: string,
  isThreeBack: boolean, supabase: SupabaseClient,
  options: AutoBuildOptions = {},
): Promise<CandidatePlayer[]> {
  const { remainingTotalBudget, unlimited } = getRemainingAutoBuildBudget(totalBudget, formation, options);

  if (isThreeBack !== formation.startsWith('3')) throw new Error('Formation does not match the isThreeBack setting.');
  const fetchSlots = FORMATIONS.find(layout => layout.name === formation)!.slots;
  const fetchSquad = getNormalizedSquadArray(options.currentSquad, fetchSlots.length, fetchSlots)
    .map(entry => entry?.isLocked === true ? entry : null);
  options = { ...options, currentSquad: fetchSquad };
  const openSlots = fetchSlots.filter((_, index) => !fetchSquad[index]?.isLocked);
  const formationPositions = FORMATIONS.find(layout => layout.name === formation)!.slots.map(slot => slot.position);
  const selectionOrder = buildDynamicFillOrder(FORMATIONS.find(layout => layout.name === formation)!.slots)
    .filter(slot => openSlots.some(open => open.position === slot.position)).map(slot => slot.position);
  const plan = (['FW', 'MF', 'DF'] as BudgetGroup[]).map(group => ({ group, limit: CANDIDATE_LIMITS[group],
    positions: [...new Set(openSlots.filter(slot => getPositionBudgetGroup(slot.position, isThreeBack) === group)
      .map(slot => normalizeChemistryPosition(slot.position)))] }));
  const excluded = exclusionSet(options, formation);
  const squadOvrRange = validateSquadOvrRange(options.squadOvrRange);
  const maxSpecial = specialLimit(options);
  const entries = Object.entries(options.currentSquad ?? {}).filter(([, entry]) => entry?.card);
  if (!supabase) throw new Error('Supabase connection is not configured.');
  // A separate inner-join alias filters parents without truncating the full position list.
  const select = `${AUTO_BUILD_CANDIDATE_SELECT}, candidate_positions:card_positions!inner(positions!inner(name))`;
  const results = await Promise.all(plan.map(async item => {
    if (!item.positions.length) return { group: item.group, rows: [] };
    const queryRows = async (cap: number | null, limit: number, cheapest = false, positions = item.positions, roleSlot = positions[0], req?: { roleName: string; minLevel: 1 | 2 }) => {
      const styles = requiredPlaystyles(options.slotRequirements?.[roleSlot]);
      const slotStats = slotRequirement(roleSlot, options)?.detailedStats;
      const projection = (activeStats(slotStats).length ? select.replace('player_stats(', 'player_stats!inner(') : select) + (req ? ', required_roles:card_roles!inner(role_level,roles!inner(position,role_name))' : '')
        + styles.map((_, index) => ', ' + styleAlias(index) + ':card_playstyles!inner(is_plus,playstyles!inner(id,name))').join('');
      let query = supabase.from('card_versions').select(projection)
        .in('candidate_positions.positions.name', positions)
        .gte('overall', Math.max(80, squadOvrRange.min, (unlimited || (totalBudget ?? 0) >= 5000000) ? 85 : 0)).lte('overall', squadOvrRange.max).gte('price', 0);
      // Filter the joined player before LIMIT so the other gender cannot crowd out candidates.
      if (options.maxFemalePlayers === 'exclude') query = query.or('gender.is.null,and(gender.not.ilike.*women*,gender.not.ilike.*female*)', { referencedTable: 'players' });
      const stars = slotRequirement(roleSlot, options);
      query = applyPhysicalRequirements(query, stars?.physical);
      query = applyStatQuery(query, slotStats);
      if (stars?.minSm ?? stars?.minSkillMoves) query = query.gte('sm', (stars.minSm ?? stars.minSkillMoves)!);
      if (stars?.minWf ?? stars?.minWeakFoot) query = query.gte('wf', (stars.minWf ?? stars.minWeakFoot)!);
      if (req) query = query.eq('required_roles.roles.position', positions[0])
        .eq('required_roles.roles.role_name', req.roleName).gte('required_roles.role_level', req.minLevel);
      for (const [index, ps] of styles.entries()) {
        const field = typeof ps.idOrName === 'number' || /^\d+$/.test(String(ps.idOrName)) ? 'id' : 'name';
        query = query.eq(styleAlias(index) + '.playstyles.' + field, ps.idOrName);
        if (ps.isPlus) query = query.eq(styleAlias(index) + '.is_plus', true);
      }
      if (options.excludeZeroPriceCards === true) query = query.gt('price', 0);
      if (excluded.size) query = query.not('id', 'in', `(${[...excluded].join(',')})`);
      if (cap !== null) query = query.lte('price', Math.floor(cap));
      if (maxSpecial === 0) query = query.or('card_type.is.null,card_type.not.in.(ICON,SPECIAL_ICON,HERO,SPECIAL_HERO)');
      if (cheapest) query = query.order('price', { ascending: true });
      query = query.order('overall', { ascending: false, nullsFirst: false });
      query = query.order('id', { ascending: true });
      const { data, error } = await query.limit(Math.min(limit, item.limit));
      if (error) throw new Error(item.group + ' candidate search failed: ' + error.message, { cause: error });
      return data ?? [];
    };
    const roleSlots = (options.roleRequirementsBySlot || options.slotRequirements) ? openSlots.filter(slot => item.positions.includes(normalizeChemistryPosition(slot.position))).map(slot => slot.position) : item.positions;
    const uniqueRoleSlots = [...new Map(roleSlots.map(slot => [
      JSON.stringify([normalizeChemistryPosition(slot), slotRequirement(slot, options)]), slot,
    ])).values()];
    const perPosition = await Promise.all(uniqueRoleSlots.map(async slot => {
      const position = normalizeChemistryPosition(slot);
      const roles = requiredRoles(slotRequirement(slot, options));
      // Each alternative gets its own filtered query before LIMIT; union implements OR.
      const alternatives = roles.length ? roles : [undefined];
      const rows = await Promise.all(alternatives.map(role => queryRows(
        // Later caps may grow after cheap selections; fetch up to the true remaining balance.
        unlimited ? null : remainingTotalBudget,
        300, false, [position], slot, role ? { roleName: role.name, minLevel: role.minLevel } : undefined)));
      return rows.flat();
    }));
    return { group: item.group, rows: [...new Map(perPosition.flat().map(row => [row.id, row])).values()] };

  }));
  const candidates = new Map<string, CandidatePlayer>();
  for (const { group, rows } of results) {
    for (const row of rows) {
      if (!withinFemaleLimit([row], options) || !withinCardLimits([row], options) || excluded.has(getCardVersionId(row)) || !passesMarketPriceFilter(row, options)) continue;
      const { candidate_positions: _matchedPositions, ...card } = row;
      const existing = candidates.get(String(card.id));
      if (existing) existing.candidateGroups.push(group);
      else candidates.set(String(card.id), { ...card, candidateGroups: [group] } as CandidatePlayer);
    }
  }
  // Owned cards bypass market-price pruning, including cards absent from the DB top-N.
  for (const [, entry] of entries) {
    if (!entry!.isOwned) continue;
    const card = rawEntryCard(entry!);
    if (!withinFemaleLimit([card], options) || !withinCardLimits([card], options) || !passesMarketPriceFilter(card, options)) continue;

    if (excluded.has(getCardVersionId(card)) || card.overall == null || card.overall < squadOvrRange.min || card.overall > squadOvrRange.max) continue;
    if (isSpecialCard(card) && maxSpecial === 0 && !entry!.isLocked) continue;
    const candidateGroups = plan.filter(item => item.positions.some(position => prepareCandidate(card, position, isThreeBack, true))).map(item => item.group);
    candidates.set(String(card.id), { ...card, candidateGroups, isOwned: true } as CandidatePlayer);
  }
  return [...candidates.values()].sort((a, b) => Number(b.overall ?? 0) - Number(a.overall ?? 0));
}

export type AutoBuildPlayer = PlayerCard & { slotPosition?: string };

export interface BestManagerResult {
  bestLeagueId: PlayerCard['leagueId'] | null;
  bestNationId: PlayerCard['nationId'] | null;
  maxChemistry: number;
  addedChemistry: number;
}

function uniqueAffiliations(ids: Array<number | string>): Array<number | string> {
  const unique = new Map<string, number | string>();
  for (const id of ids) {
    if (id == null) continue;
    const key = String(id).normalize('NFKC').trim().toLocaleLowerCase('en-US');
    if (key && !unique.has(key)) unique.set(key, id);
  }
  return [...unique.values()];
}

/**
 * Simulates every represented league/nation combination using the UI's calculator.
 * Pass chemistry PlayerCards (adapt raw DB cards with adaptChemistryPlayerCard first).
 * IDs are returned unchanged, including canonical keys produced by that adapter.
 * slotPosition is the assigned formation slot; omitted means the primary position.
 * Ties keep the first combination in player order. Missing affiliations return null.
 * addedChemistry compares against the same squad with no manager.
 */
export function findBestManager(players: readonly AutoBuildPlayer[], smart = false): BestManagerResult {
  if (players.length > 11) throw new RangeError('A squad can contain at most 11 players.');

  const squad: SquadSlot[] = players.map(player => ({
    position: player.slotPosition ?? player.position,
    player,
  }));
  const baselineResult = calculateChemistry(squad);
  const baseline = baselineResult.totalChemistry;
  const useful = (kind: 'league' | 'nation', id: number | string) => !smart ||
    (kind === 'league' ? [3, 5, 8] : [2, 5, 8]).includes(
      (baselineResult.groupCounts[kind][chemistryLeagueKey(String(id))] ?? 0) + 1);
  const leagues = uniqueAffiliations(players.map(player => player.leagueId)).filter(id => !['2118', 'icons'].includes(String(id).trim().toLowerCase().replace(/^league:(id|name):/, ''))).filter(id => useful('league', id));
  const nations = uniqueAffiliations(players.map(player => player.nationId)).filter(id => useful('nation', id));
  let best: BestManagerResult | undefined;

  // A missing dimension must not prevent a useful bonus from the other one.
  for (const leagueId of leagues.length ? leagues : [null]) {
    for (const nationId of nations.length ? nations : [null]) {
      const manager = {
        leagueId: leagueId ?? undefined,
        nationId: nationId ?? undefined,
      };
      const total = calculateChemistry(squad, manager).totalChemistry;
      if (!best || total > best.maxChemistry) {
        best = {
          bestLeagueId: leagueId,
          bestNationId: nationId,
          maxChemistry: total,
          addedChemistry: total - baseline,
        };
      }
      // No later manager can improve on full chemistry; preserve first-tie behavior.
      if (total === 33) return best!;
    }
  }

  return best!;
}

type RawCandidate = Record<string, any>;
export type CandidateGroups = Record<BudgetGroup, RawCandidate[]>;
export interface GeneratedPlayer extends AutoBuildPlayer {
  /** Sampled once per build/slot; never part of pure performance. */
  searchJitter?: number;
  isOwned: boolean;
  isLocked: boolean;
  slotPosition: string;
  price: number;
  metaScore: number;
  playerKey: string;
  card: RawCandidate;
}
export interface GeneratedSquad {
  remainingBudget?: number;
  finalScore: number;
  squad: GeneratedPlayer[];
  manager: BestManagerResult | null;
  totalCost: number;
  totalChemistry: number;
  teamMetaScore: number;
  success: boolean;
  status: 'success' | 'incomplete' | 'chemistry_unmet';
  minChemistryTarget: number;
  iterations: number;
  searchLimitReached: boolean;
  searchStage: 1 | 2 | 3 | 4;
  stageAttempts: number[];
}

const relation = (value: any): RawCandidate => (Array.isArray(value) ? value[0] : value) ?? {};

function getRoleRequirement(position: string, options: AutoBuildOptions) {
  const role = options.slotRequirements?.[position]?.role;
  if (role) return { roleName: role.name, minLevel: role.minLevel };
  return options.slotRoleRequirements?.[position] ?? (options.roleRequirementsBySlot ? undefined : options.slotRoleRequirements?.[normalizeChemistryPosition(position)]);
}
export function isFemalePlayer(card: any): boolean {
  return [card, card.playerDef, relation(card.players), card.raw, card.raw?.playerDef, relation(card.raw?.players)].filter(Boolean)
    .some(source => ['female', 'f', '0'].includes(String(source.gender).toLowerCase()) || source.is_women === true || source.isWomen === true);
}
export function defensiveMetaPenalty(card: any, position: string, locked = false): number {
  const pos = normalizeChemistryPosition(position);
  if (locked || !['CB', 'GK'].includes(pos)) return 0;
  return passesNewCandidateFilter(card, pos, 0) ? 0 : -250;
}
export function isMalePlayer(card: any): boolean {
  const sources = [card, card.playerDef, relation(card.players), card.raw, card.raw?.playerDef, relation(card.raw?.players)].filter(Boolean);
  return sources.some(source => ['Male', 'M', 1, '1'].includes(source.gender)
    || source.is_women === false || source.isWomen === false);
}
export function getMatchedRoleLevel(card: any, position: string, roleName: string): number {
  const rows = card.roles ?? card.card_roles ?? card.raw?.roles ?? card.raw?.card_roles ?? [];
  return (Array.isArray(rows) ? rows : []).reduce((highest: number, row: any) => {
    const role = row.roles ? relation(row.roles) : row;
    const rolePosition = role.position ?? row.position;
    if ((role.role_name ?? role.name) !== roleName
      || (rolePosition && normalizeChemistryPosition(rolePosition) !== normalizeChemistryPosition(position))) return highest;
    return Math.max(highest, Number(row.role_level ?? row.level ?? 0));
  }, 0);
}
function requiredRoles(req?: SlotRequirement): RoleReqItem[] {
  return req?.roles ?? (req?.role ? [req.role] : []);
}
function styleAlias(index: number): string { return index === 0 ? 'required_styles' : 'required_styles_' + index; }
function requiredPlaystyles(req?: SlotRequirement) {
  return req?.playstyles ? req.playstyles.map(ps => ({ ...ps, idOrName: ps.id })) : req?.playstyle ? [req.playstyle] : [];
}
function hasPlaystyle(card: any, target: string | number, goldOnly = false): boolean {
  const matches = (p: any) => String(p?.playstyle_id ?? p?.id ?? p) === String(target) || p?.name === String(target);
  return [card, card.raw].filter(Boolean).some(source => {
    const normal = Array.isArray(source.playstyles) ? source.playstyles : [];
    const plus = [source.playstyles_plus, source.playstylesPlus].flatMap(rows => Array.isArray(rows) ? rows : []);
    const joined = Array.isArray(source.card_playstyles) ? source.card_playstyles : [];
    return plus.some(matches)
      || normal.some((p: any) => matches(p) && (!goldOnly || p?.is_plus === true || p?.isPlus === true))
      || joined.some((row: any) => (!goldOnly || row.is_plus === true) && (matches(row) || matches(relation(row.playstyles))));
  });
}
export function matchesSlotRequirements(card: any, req?: SlotRequirement, slotPos = ''): boolean {
  if (!req) return true;
  if (!matchesDetailedStats(card, req.detailedStats)) return false;
  if (!matchesPhysicalRequirements(card, req.physical)) return false;
  const source = card?.card ?? card?.raw ?? card;
  const minSm = req.minSm ?? req.minSkillMoves;
  const minWf = req.minWf ?? req.minWeakFoot;
  if (minSm && !(Number(source?.skill_moves ?? source?.sm) >= minSm)) return false;
  if (minWf && !(Number(source?.weak_foot ?? source?.wf) >= minWf)) return false;
  const roles = requiredRoles(req);
  if (roles.length && !roles.some(role => getMatchedRoleLevel(card, slotPos, role.name) >= role.minLevel)) return false;
  return requiredPlaystyles(req).every(ps => hasPlaystyle(card, ps.idOrName, ps.isPlus));
}
export function evaluateCardScoreWithRequirements(card: any, targetPos: string, req?: SlotRequirement): number {
  if (!matchesSlotRequirements(card, req, targetPos)) return -9999;
  const baseScore = calculateMetaPaceScore(card, targetPos);
  let tacticalBonus = requiredRoles(req).reduce((best, role) => {
    const level = getMatchedRoleLevel(card, targetPos, role.name);
    return level >= role.minLevel ? Math.max(best, level >= 2 ? 5 : 2.5) : best;
  }, 0);
  for (const ps of requiredPlaystyles(req)) {
    if (hasPlaystyle(card, ps.idOrName, true)) tacticalBonus += 4;
    else if (!ps.isPlus && hasPlaystyle(card, ps.idOrName)) tacticalBonus += 2;
  }
  return baseScore + Math.min(tacticalBonus, 12);
}
function slotRequirement(position: string, options: AutoBuildOptions): SlotRequirement | undefined {
  const role = getRoleRequirement(position, options);
  return options.slotRequirements?.[position] ?? (role ? { role: { name: role.roleName, minLevel: role.minLevel } } : undefined);
}

export function hasSlotConstraints(position: string, options: AutoBuildOptions = {}): boolean {
  const active = (value: unknown): boolean => {
    if (Array.isArray(value)) return value.some(active);
    if (value && typeof value === 'object') return Object.values(value).some(active);
    return value !== undefined && value !== null && value !== false && value !== '' && value !== 0;
  };
  return active(slotRequirement(position, options));
}

/** Constraint groups differ from construction budgets: LM/RM always belong to midfield. */
export function getConstraintBudgetGroup(position: string): BudgetGroup {
  const normalized = normalizeChemistryPosition(position);
  if (['ST', 'CF', 'LW', 'RW', 'CAM'].includes(normalized)) return 'FW';
  if (['CM', 'CDM', 'LM', 'RM'].includes(normalized)) return 'MF';
  return 'DF';
}

export function getConstraintSlotCap(position: string, selected: readonly GeneratedPlayer[],
  totalBudget: number, options: AutoBuildOptions = {}): number {
  if (!Number.isFinite(totalBudget) || totalBudget === 0 || !hasSlotConstraints(position, options)) return Infinity;
  const group = getConstraintBudgetGroup(position);
  const spent = selected.filter(p => hasSlotConstraints(p.slotPosition, options)
    && getConstraintBudgetGroup(p.slotPosition) === group).reduce((sum, p) => sum + p.price, 0);
  return Math.max(0, Math.min(totalBudget * .30, totalBudget * .50 - spent));
}

export function withinConstraintBudget(players: readonly GeneratedPlayer[], totalBudget: number,
  options: AutoBuildOptions = {}): boolean {
  // Explicit locks stay fixed, but their constrained spending reduces the automatic allowance.
  return players.every((player, index) => player.isLocked || player.price <= getConstraintSlotCap(
    player.slotPosition, players.filter((_, i) => i !== index), totalBudget, options));
}

/** Scarce slots precede unrestricted slots; stable sorting preserves position priority. */
export function getMrvSlotOrder(
  slots: readonly { position: string }[], rawPools: readonly (readonly unknown[])[],
  lockedIndices: ReadonlySet<number>, options: AutoBuildOptions = {},
): number[] {
  const ordered = buildDynamicFillOrder(slots.map((slot, index) => ({ ...slot, index })))
    .map(slot => slot.index).filter(index => !lockedIndices.has(index));
  const scarce = (index: number) => hasSlotConstraints(slots[index].position, options) || rawPools[index].length === 0;
  return ordered.sort((a, b) => Number(scarce(b)) - Number(scarce(a))
    || (scarce(a) && scarce(b) ? rawPools[a].length - rawPools[b].length : 0));
}
function meetsRoleRequirement(card: any, position: string, options: AutoBuildOptions): boolean {
  return matchesSlotRequirements(card, slotRequirement(position, options), position);
}

/** Count real league memberships, not Icon placeholders or missing identifiers. */
export function withinLeagueLimit(players: readonly any[], limit = 6): boolean {
  const counts = new Map<string, number>();
  for (const player of players) {
    if (player.isIcon || player.isHero) continue;
    const id = player.leagueId ?? player.league_id ?? player.league?.id;
    if (id == null || id === '') continue;
    const key = String(id);
    const count = (counts.get(key) ?? 0) + 1;
    if (count > limit) return false;
    counts.set(key, count);
  }
  return true;
}
export const HYBRID_SKELETONS = [[4, 4, 3], [5, 4, 2], [5, 3, 3]] as const;
function leagueDistribution(players: readonly any[]): number[] {
  const counts = new Map<string, number>();
  for (const player of players) {
    if (engineIcon(player)) continue;
    const id = player.leagueId ?? player.league_id ?? player.league?.id;
    if (id == null || id === '') continue;
    counts.set(String(id), (counts.get(String(id)) ?? 0) + 1);
  }
  return [...counts.values()].sort((a, b) => b - a);
}
export function fitsHybridSkeleton(players: readonly any[], skeleton: readonly number[]): boolean {
  const counts = leagueDistribution(players);
  return counts.length <= skeleton.length && counts.every((count, index) => count <= skeleton[index]);
}
export function evaluateHybridStructure(players: readonly any[]): number {
  const counts = leagueDistribution(players);
  const penalty = (count: number) => count >= 6 ? -300 : 0;
  let bonus = counts.reduce((sum, count) => sum + penalty(count), 0);
  if (HYBRID_SKELETONS.some(pattern => counts.length === pattern.length && counts.every((count, i) => count === pattern[i]))) bonus += 150;
  const nations = new Map<string, number>();
  const clubs = new Map<string, number>();
  for (const player of players) {
    if (!player || player.isIcon) continue;
    const nation = player.nationId ?? player.nation_id ?? player.nation?.id;
    if (nation != null && nation !== '') nations.set(String(nation), (nations.get(String(nation)) ?? 0) + 1);
    const id = sharedClubKey(player) || (player.clubId ?? player.club_id ?? player.club?.id);
    if (id != null && id !== '') clubs.set(String(id), (clubs.get(String(id)) ?? 0) + 1);
  }
  for (const count of nations.values()) bonus += penalty(count);
  for (const count of clubs.values()) bonus += count === 2 ? 40 : count === 3 || count === 4 ? 60 : 0;
  return bonus;
}
export const evaluateSquadBalance = evaluateHybridStructure;
/** Assigned slot, rather than a card's primary position, controls midfield penalties. */
export function calculatePlayerStrength(input: any, assignedPosition?: string): number {
  const card = input.card ?? input.raw ?? input;
  const stats = relation(card.player_stats ?? card.raw?.player_stats);
  const number = (values: any[], fallback: number) => {
    const value = values.find(value => value != null && value !== '' && Number.isFinite(Number(value)));
    return value == null ? fallback : Number(value);
  };
  const pace = number([card.facePace, card.pace, card.pac, card.face_stats?.pac,
    stats.pac, card.attributeSprintSpeed, card.detail_stats?.sprint_speed, stats.sprint_speed], 70);
  const defending = number([card.faceDefending, card.def, card.stats?.def, card.face_stats?.def, stats.def], 60);
  const position = normalizeChemistryPosition(assignedPosition ?? input.slotPosition ?? input.assignedPosition ?? card.assignedPosition ?? card.position ?? '');
  const penalty = position === 'CM' && defending < 70 ? 250 : position === 'CDM' && defending < 75 ? 300 : 0;
  return pace * 1.2 - penalty;
}

/** Shared saturation-aware affiliation bonus. */
export function selectionSynergyBonus(card: PlayerCard, teammates: readonly PlayerCard[]): number {
  return anchorSynergyScore(card, teammates);
}
/** Canonical priorities retain every formation alias and repeated midfield/CB slot. */
export const DEFAULT_FILL_ORDER = ['ST', 'CAM', 'WIDE', 'CM', 'CB', 'FB', 'GK'];
export function buildDynamicFillOrder<T extends { position: string }>(slots: readonly T[]): T[] {
  const rank = (position: string) => {
    const index = DEFAULT_FILL_ORDER.indexOf(priorityGroup(position));
    return index < 0 ? DEFAULT_FILL_ORDER.length : index;
  };
  return [...slots].sort((a, b) => rank(a.position) - rank(b.position));
}
export function getAnchorSlotOrder(positions: readonly string[]): string[] {
  return buildDynamicFillOrder(positions.map(position => ({ position }))).map(slot => slot.position);
}

const LINK_RULES = { club: [3, 4], league: [5, 2.5], nation: [4, 1.5] } as const;
type LinkKind = keyof typeof LINK_RULES;
const LINK_KINDS = Object.keys(LINK_RULES) as LinkKind[];
function linkKeys(input: any): Record<LinkKind, string | null> {
  const card = input.card ?? input.raw ?? input;
  const key = (value: any) => value == null || value === '' ? null : String(value);
  return {
    club: engineIcon(input) || isCardHero(input) ? null : key(getSharedClubKey(input)),
    league: engineIcon(input) ? null : key(input.leagueId ?? card.leagueId ?? card.league_id ?? relation(card.league).id),
    nation: key(input.nationId ?? card.nationId ?? card.nation_id ?? relation(card.nation).id ?? relation(card.players).nation_id),
  };
}
function linkCounts(squad: readonly any[]) {
  const counts = { club: new Map<string, number>(), league: new Map<string, number>(), nation: new Map<string, number>() };
  for (const player of squad) {
    const keys = linkKeys(player);
    for (const kind of LINK_KINDS) {
      const id = keys[kind];
      if (id !== null) counts[kind].set(id, (counts[kind].get(id) ?? 0) + 1);
    }
  }
  return counts;
}
function linkBonus(card: any, counts: ReturnType<typeof linkCounts>, anchor?: any, leagueMultiplier = 1): number {
  const keys = linkKeys(card), target = anchor ? linkKeys(anchor) : null;
  return LINK_KINDS.reduce((score, kind) => {
    const id = keys[kind], count = id === null ? 0 : counts[kind].get(id) ?? 0;
    return score + (count > 0 && count < LINK_RULES[kind][0] && (!target || id === target[kind])
      ? LINK_RULES[kind][1] * (kind === 'league' ? leagueMultiplier : 1) : 0);
  }, 0);
}
export function anchorSynergyScore(card: PlayerCard, teammates: readonly PlayerCard[]): number {
  return linkBonus(card, linkCounts(teammates));
}
/** Saturation guides search only; actual chemistry uses the unchanged UI rules. */
export function selectDynamicAnchor(squad: readonly GeneratedPlayer[], considerManager = false,
  formationPositions = squad.map(p => p.slotPosition)): GeneratedPlayer | null {
  if (!squad.length) return null;
  const order = buildDynamicFillOrder(formationPositions.map(position => ({ position }))).map(s => s.position);
  const ranked = squad.filter(p => !engineIcon(p) && !isCardHero(p)).slice().sort((a, b) =>
    order.indexOf(a.slotPosition) - order.indexOf(b.slotPosition) || b.metaScore - a.metaScore || a.id.localeCompare(b.id));
  const primary = ranked[0];
  if (!primary) return null;
  const counts = linkCounts(squad), keys = linkKeys(primary);
  if (!(['club', 'league'] as LinkKind[]).some(kind => keys[kind] !== null
    && (counts[kind].get(keys[kind]!) ?? 0) >= LINK_RULES[kind][0])) return null;
  const chemistry = calculateSquadChemistry(squad, considerManager);
  return ranked.find(player => player !== primary && (chemistry.playerChemMap[player.id] ?? 0) < 3
    && LINK_KINDS.some(kind => {
      const id = linkKeys(player)[kind];
      return id !== null && (counts[kind].get(id) ?? 0) < LINK_RULES[kind][0];
    })) ?? null;
}

function primaryCardPosition(input: any): string {
  const card = input.card ?? input.raw ?? input;
  const rows = card.card_positions ?? [];
  const primary = rows.find((row: any) => row.is_primary);
  return relation(primary?.positions).name ?? card.position ?? card.primary_position ?? '';
}

/** Null-safe in-game scoring, using the assigned slot and object/array DB joins. */
export function calculateMetaScore(input: any, assignedPosition: string, _budget = 0): number {
  if (!input) return 0;
  return calculateBaseMetaScore(input, assignedPosition)
    + calculatePlaystyleAndSkillBonus(input, assignedPosition)
    + (normalizeChemistryPosition(assignedPosition) === 'CB'
      && primaryCardPosition(input) === 'CB' ? 10 : 0);
}
function calculateBaseMetaScore(input: any, assignedPosition: string): number {
  if (!input) return 0;
  const card = input.card ?? input.raw ?? input;
  const stats = relation(card.player_stats ?? card.raw?.player_stats);
  const sources = [card, card.raw, stats, card.detail_stats, card.face_stats].filter(Boolean);
  const read = (keys: string[], fallback: number) => {
    for (const key of keys) for (const source of sources) {
      const value = source[key];
      if (value != null && value !== '' && Number.isFinite(Number(value))) return Number(value);
    }
    return fallback;
  };
  const ovr = read(['overall'], 80), pac = read(['facePace','pac','pace','attributeSprintSpeed'], 70);
  const sho = read(['faceShooting','sho','shooting'],70), pas = read(['facePassing','pas','passing'],70), dri = read(['faceDribbling','dri','dribbling'],70);
  const def = read(['faceDefending','def','defending'],70), phy = read(['facePhysicality','phy','physicality'],70);
  // 626줄 부근 (def, phy 정의 이후)에 추가
  const agi = read(['agility', 'movement_agility'], dri);
  const bal = read(['balance', 'movement_balance'], dri);
  const comp = read(['composure', 'mentality_composure'], sho);

  const pos = normalizeChemistryPosition(assignedPosition);
  if (pos === 'GK') return ovr;

  // ST / CF: 살마 상향 & 홀란드 감점 (합계 100%)
  if (['ST', 'CF'].includes(pos)) {
    return ovr * 0.10 + pac * 0.30 + (sho * 0.23 + comp * 0.05) + (dri * 0.08 + agi * 0.10 + bal * 0.09) + pas * 0.05;
  }

  if (['LB', 'RB', 'LWB', 'RWB'].includes(pos)) return ovr * 0.15 + pac * 0.40 + def * 0.25 + phy * 0.20;
  if (['CM', 'CDM'].includes(pos)) return ovr * 0.15 + pas * 0.30 + dri * 0.25 + def * 0.15 + pac * 0.10 + phy * 0.05;
  if (pos === 'CB') {
    // Shared by pureMetaScore and calculateMetaScore: apply the pace penalty once.
    const pacePenalty = pac <= 75 ? 5 : pac < 77 ? 4 : pac < 78 ? 1 : 0;
    return ovr * 0.10 + def * 0.35 + pac * 0.35 + phy * 0.20 - pacePenalty;
  }

  // CAM: 본마티 1티어 & 무시알라 드리블 체감 특화 (합계 100%)
  if (pos === 'CAM') {
    return ovr * 0.10 + pac * 0.15 + (sho * 0.15 + comp * 0.05) + pas * 0.25 + (dri * 0.05 + agi * 0.13 + bal * 0.12);
  }

  return ovr * 0.15 + pac * 0.40 + dri * 0.25 + sho * 0.10 + pas * 0.10;
}

/** Price affects affordability only, never a candidate's performance score. */
export function evaluateCandidateScore(input: any, position: string, squad: readonly PlayerCard[], budget: number): number {
  return calculateMetaScore(input, position, budget) + anchorSynergyScore(input, squad);
}

export function evaluatePartialSquadCohesion(squad: readonly any[]): number {
  const counts = linkCounts(squad);
  let score = 0;
  for (const kind of LINK_KINDS) for (const count of counts[kind].values()) {
    score += Math.min(Math.max(0, count - 1), LINK_RULES[kind][0] - 1) * LINK_RULES[kind][1];
  }
  return score;
}
export function isActiveLeagueCandidate(card: PlayerCard, squad: readonly PlayerCard[]): boolean {
  if (hasFewUnlockedSlots(squad)) return true;
  if (sharesExistingLeagueOrClub(card, squad)) return true;
  const deficits = getChemistryDeficits(squad);
  const keys = linkKeys(card);
  if (LINK_KINDS.some(kind => keys[kind] !== null
    && deficits[kind].has(chemistryLeagueKey(keys[kind]!)))) return true;
  const leagues = new Set(squad.filter(p => !engineIcon(p) && p.leagueId != null && p.leagueId !== '').map(p => String(p.leagueId)));
  return leagues.size <= 3 && (engineIcon(card) || leagues.has(String(card.leagueId)) || leagues.size < 3);
}

const chemistryLeagueKey = (id: string) => id.normalize('NFKC').trim().toLocaleLowerCase('en-US');

function hasFewUnlockedSlots(squad: readonly (PlayerCard & { isLocked?: boolean })[]): boolean {
  return 11 - squad.filter(player => player?.isLocked).length <= 4;
}

function sharesExistingLeagueOrClub(card: PlayerCard, squad: readonly PlayerCard[]): boolean {
  const league = linkKeys(card).league;
  const club = getSharedClubKey(card);
  return squad.some(player => (league !== null && !engineIcon(player)
    && linkKeys(player).league !== null
    && chemistryLeagueKey(linkKeys(player).league!) === chemistryLeagueKey(league))
    || (club !== '' && getSharedClubKey(player) === club));
}

/** Locked leagues cannot be removed: additions linked to that core must remain legal. */
function withinLeagueCountLimit(players: readonly (PlayerCard & { isLocked?: boolean })[], maxLeagues = 3): boolean {
  if (hasFewUnlockedSlots(players) || leagueDistribution(players).length <= maxLeagues) return true;
  const connected = players.filter(player => player.isLocked);
  if (leagueDistribution(connected).length < maxLeagues) return false;
  let pending = players.filter(player => !player.isLocked);
  while (pending.length) {
    const linked = pending.filter(player => engineIcon(player) || sharesExistingLeagueOrClub(player, connected));
    if (!linked.length) return false;
    connected.push(...linked);
    pending = pending.filter(player => !linked.includes(player));
  }
  return true;
}

function getSaturatedLeagues(squad: readonly AutoBuildPlayer[],
  chemistry = calculateSquadChemistry(squad, false)): Set<string> {
  const remainingSlots = Math.max(0, 11 - squad.length);
  return new Set(Object.entries(chemistry.groupCounts.league).filter(([league, count]) => {
    const nextTier = [3, 5, 8].find(threshold => threshold > count);
    const members = squad.filter(player => !engineIcon(player)
      && chemistryLeagueKey(String(player.leagueId)) === league);
    return members.length > 0 && members.every(player => chemistry.playerChemMap[player.id] === 3)
      && (nextTier === undefined || count + remainingSlots < nextTier);
  }).map(([league]) => league));
}

/** Use the calculator's weighted counts, including Heroes, Icons and the selected manager. */
export function getEffectiveCoreLeague(squad: readonly GeneratedPlayer[], preferredLeague: string | null = null,
  considerManager = false, chemistry: ChemistryResult = calculateSquadChemistry(squad, considerManager)): string | null {
  const leaguePoints = chemistry.groupCounts.league;
  const leagueOf = (player: GeneratedPlayer) => {
    const id = linkKeys(player).league;
    return id === null ? null : chemistryLeagueKey(id);
  };
  const leagues = [...new Set(squad.filter(player => isPositionMatched(player.slotPosition ?? player.position, player))
    .map(leagueOf).filter((id): id is string => id !== null))];
  const saturated = getSaturatedLeagues(squad, chemistry);
  const unfinished = leagues.filter(id => !saturated.has(id) && (leaguePoints[id] ?? 0) < 8);
  const rescue = new Set(squad.filter(player => chemistry.playerChemMap[player.id] === 0).map(leagueOf));
  const urgent = unfinished.filter(id => rescue.has(id) && (leaguePoints[id] ?? 0) < 3);
  if (urgent.length) return urgent.sort((a, b) => (leaguePoints[a] ?? 0) - (leaguePoints[b] ?? 0))[0];
  const preferred = preferredLeague === null ? null : chemistryLeagueKey(preferredLeague);
  if (preferred !== null && unfinished.includes(preferred)) return preferred;
  return unfinished.sort((a, b) => (leaguePoints[b] ?? 0) - (leaguePoints[a] ?? 0))[0] ?? null;
}

function getZeroChemistryTargets(squad: readonly GeneratedPlayer[], considerManager = false) {
  const chemistry = calculateSquadChemistry(squad, considerManager);
  return squad.filter(player => chemistry.playerChemMap[player.id] === 0).map(linkKeys);
}

function isZeroChemistryRescue(card: GeneratedPlayer, targets: ReturnType<typeof getZeroChemistryTargets>): boolean {
  const keys = linkKeys(card);
  return targets.some(target => target.nation !== null && keys.nation === target.nation
    && (engineIcon(card) || (isCardHero(card) && target.league !== null && keys.league === target.league)));
}

function effectiveSlotBudget(slotCap: number, remainingBudget: number,
  squad: readonly GeneratedPlayer[], options: AutoBuildOptions = {}): number {
  const lockedCount = options.currentSquad
    ? Object.values(options.currentSquad).filter(player => player?.isLocked).length
    : squad.filter(player => player?.isLocked).length;
  return 11 - lockedCount <= 2 ? remainingBudget : slotCap;
}

function chemistryAffinity(card: GeneratedPlayer, squad: readonly GeneratedPlayer[], isolatedLocked: readonly GeneratedPlayer[] = []): number {
  if (!squad.some(player => player.isLocked)) return 0;
  const keys = linkKeys(card);
  const active = linkCounts(squad);
  const locked = squad.filter(player => player.isLocked);
  const lockedNations = locked.map(player => linkKeys(player).nation);
  const dispersedNations = locked.length > 1 && lockedNations.every(nation => nation !== null)
    && new Set(lockedNations).size === locked.length;
  const bridgeClub = dispersedNations && keys.club !== null && (active.club.get(keys.club) ?? 0) >= 2;
  const saturatedLeague = keys.league !== null && (active.league.get(keys.league) ?? 0) >= 3
    && getSaturatedLeagues(squad).has(chemistryLeagueKey(keys.league));
  // A scarce nation must not outrank attainable club/league links for a locked card.
  const fallback = isolatedLocked.reduce((bonus, player) => {
    const target = linkKeys(player);
    const clubCount = target.club === null ? 0 : active.club.get(target.club) ?? 0;
    const leagueCount = target.league === null ? 0 : active.league.get(target.league) ?? 0;
    const clubTarget = leagueCount >= 5 ? 2 : 4;
    return bonus + (target.club !== null && keys.club === target.club && clubCount < clubTarget ? 40 : 0)
      + (target.league !== null && keys.league === target.league && leagueCount < 5 ? 30 : 0);
  }, 0);
  return fallback + (bridgeClub ? 80 : 0)
    + (!dispersedNations && keys.nation !== null && active.nation.has(keys.nation) ? 20 : 0)
    + (keys.league !== null && !saturatedLeague && active.league.has(keys.league) ? 15 : 0)
    + (keys.club !== null && active.club.has(keys.club) ? 10 : 0);
}

/** Few unlocked slots and VIP rescues bypass the slot cap, never the total budget. */
function passesDynamicBudget(card: GeneratedPlayer, slotCap: number, remainingBudget: number,
  targets: ReturnType<typeof getZeroChemistryTargets>, _allowVipRescue = false,
  squad: readonly GeneratedPlayer[] = [], options: AutoBuildOptions = {}): boolean {
  const price = Number(card.price ?? card.card?.price ?? 0);
  return price <= remainingBudget && (price <= effectiveSlotBudget(slotCap, remainingBudget, squad, options) || isZeroChemistryRescue(card, targets));
}

/** Prefer the assigned position's DB score over any mapped score or OVR. */
export function getCardMetaScore(card: any, targetPosition: string): number {
  const target = normalizeChemistryPosition(targetPosition);
  const sources = [card?.card, card?.raw, card].filter(Boolean);
  const numeric = (value: any): number | undefined =>
    value != null && value !== '' && Number.isFinite(Number(value)) ? Number(value) : undefined;
  for (const source of sources) {
    const entries = [source.positions, source.card_positions].flatMap(rows => Array.isArray(rows) ? rows : []);
    for (const entry of entries) {
      const name = entry.name ?? (typeof entry.position === 'string' ? entry.position : entry.position?.name)
        ?? relation(entry.positions).name;
      const score = numeric(entry.meta_score);
      if (typeof name === 'string' && normalizeChemistryPosition(name) === target && score !== undefined) return score;
    }
  }
  for (const source of sources) {
    const score = numeric(source.meta_score) ?? numeric(source.metaScore);
    if (score !== undefined) return score;
  }
  for (const source of sources) {
    const ovr = numeric(source.overall) ?? numeric(source.rating) ?? numeric(source.overall_rating);
    if (ovr !== undefined) return ovr;
  }
  return 75;
}

type AnchorRank = { clubPriority: number; score: number; clubLinks: number; meta: number; price: number; id: string };
function createAnchorRanker(position: string, squad: readonly GeneratedPlayer[]) {
  const counts = linkCounts(squad);
  const lockedClubs = squad.filter(p => p.isLocked).map(p => linkKeys(p).club);
  return (card: GeneratedPlayer): AnchorRank => {
    const club = linkKeys(card).club;
    const clubLinks = club === null ? 0 : lockedClubs.filter(key => key === club).length;
    const meta = getCardMetaScore(card, position);
    return { clubPriority: Number(priorityGroup(position) === 'ST' && clubLinks >= 2),
      score: meta + linkBonus(card, counts) + (card.searchJitter ?? 0), clubLinks, meta, price: card.price, id: card.id };
  };
}
function compareAnchorRanks(a: AnchorRank, b: AnchorRank): number {
  // A multi-player locked club link is a priority tier, not an arbitrary numeric weight.
  return b.clubPriority - a.clubPriority || b.score - a.score || b.clubLinks - a.clubLinks
    || b.meta - a.meta || b.price - a.price || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** Partition before truncating so one missing link cannot crowd out all other links. */
function mixedShortlist<T extends { card: GeneratedPlayer }>(ranked: T[], limit: number,
  targets: ReturnType<typeof getZeroChemistryTargets>): T[] {
  if (!targets.length) return ranked.slice(0, limit);
  const rescue: T[] = [], regular: T[] = [];
  for (const entry of ranked) {
    const keys = linkKeys(entry.card);
    const linked = targets.some(target => LINK_KINDS.some(kind => keys[kind] !== null && keys[kind] === target[kind]));
    (linked ? rescue : regular).push(entry);
  }
  const selected = new Set([...rescue.slice(0, 8), ...regular].slice(0, limit));
  return ranked.filter(entry => selected.has(entry));
}

/** Dynamic pruning happens after links and hard constraints, never before. */
export function getDynamicCandidatesForSlot(position: string, squad: readonly GeneratedPlayer[], pool: readonly GeneratedPlayer[], budget: number,
  anchor: GeneratedPlayer | null = selectDynamicAnchor(squad), candidateLimit = 25, coreLeague: string | null = null, considerManager = false, minChemistryTarget = 33, options: AutoBuildOptions = {}, bridgePool: readonly GeneratedPlayer[] = pool, remainingBudget = budget, totalBudget = 0, isolatedLocked: readonly GeneratedPlayer[] = [], useSmallGapShortlist = false): GeneratedPlayer[] {
  const used = new Set(squad.map(p => p.playerKey));
  const counts = linkCounts(squad);
  const includeManager = position === 'GK' || considerManager;
  const chemistry = calculateSquadChemistry(squad, options.lowBudgetPooling ? false : includeManager);
  const saturated = chemistry.totalChemistry >= minChemistryTarget;
  const zeroChemistryTargets = squad.filter(p => chemistry.playerChemMap[p.id] === 0).map(linkKeys);
  const basePoolIds = new Set(pool.map(p => p.id));
  const fullPool = [...new Map([...pool, ...(zeroChemistryTargets.length ? bridgePool : [])].map(p => [p.id, p])).values()];
  const candidates = fullPool.filter(p => getAvailableCardPositions(p).includes(normalizeChemistryPosition(position))
    && !used.has(p.playerKey) && passesDynamicBudget(p, budget, remainingBudget, zeroChemistryTargets, options.allowVipRescue, squad, options) && isActiveLeagueCandidate(p, squad)
    && withinFemaleLimit([...squad, p], options) && isNewSelectionValid([...squad, p], options)
    && withinCardLimits([...squad, p], options) && withinConstraintBudget([...squad, p], totalBudget, options)
    && [...squad, p].filter(player => !player.isLocked && (engineIcon(player) || isCardHero(player))).length <= specialLimit(options));
  const slotCap = effectiveSlotBudget(budget, remainingBudget, squad, options);
  const validCandidates = candidates;
  const rankAnchor = createAnchorRanker(position, squad);
  const finalDelta = options.lowBudgetPooling && squad.length === 10
    ? prepareChemistryDelta(squad.map(player => ({ position: player.slotPosition, player }))) : null;
  const ranked = validCandidates.map(card => {
      // Evaluate the actual completed squad, including manager/Icon effects, rather than
      // assuming that a number of Icons guarantees chemistry for every possible card.
      const reachesTarget = squad.length === 10
        ? (finalDelta ? finalDelta(card).totalChemistry : calculateSquadChemistry([...squad, card], includeManager).totalChemistry) >= minChemistryTarget
        : saturated;
      const baseMetaScore = getCardMetaScore(card, position);
      const linkScore = reachesTarget ? 0 : linkBonus(card, counts, anchor);
      const score = baseMetaScore + linkScore + (card.searchJitter ?? 0);
      const keys = linkKeys(card);
      const support = options.lowBudgetPooling ? [
        keys.league === null ? 0 : Math.min(5, counts.league.get(keys.league) ?? 0),
        keys.club === null ? 0 : counts.club.get(keys.club) ?? 0,
        keys.nation === null ? 0 : counts.nation.get(keys.nation) ?? 0,
      ] : [];
      return { card, saturated: reachesTarget ? 1 : 0, score, anchorRank: rankAnchor(card), support };
    });
  const getCardOvr = (card: any): number => {
    const value = [card?.overall, card?.card?.overall, card?.rating, card?.overall_rating,
      card?.card?.rating, card?.card?.overall_rating]
      .find(value => value != null && value !== '' && Number.isFinite(Number(value)));
    return value === undefined ? 0 : Number(value);
  };
  const compare = (a: typeof ranked[number], b: typeof ranked[number]) => {
    // For the final slot, prioritize a complete solution including the requested manager.
    if (squad.length === 10 && b.saturated !== a.saturated) return b.saturated - a.saturated;
    if (options.lowBudgetPooling) {
      const left = a.support, right = b.support;
      for (let i = 0; i < left.length; i++) if (left[i] !== right[i]) return right[i] - left[i];
    }
    if (priorityGroup(position) === 'ST') return compareAnchorRanks(a.anchorRank, b.anchorRank);
    if (squad.some(player => player.isLocked) && !(a.saturated && b.saturated)) {
      const affinity = chemistryAffinity(b.card, squad, isolatedLocked) - chemistryAffinity(a.card, squad, isolatedLocked);
      if (affinity) return affinity;
      const meta = getCardMetaScore(b.card, position) + (b.card.searchJitter ?? 0) - getCardMetaScore(a.card, position) - (a.card.searchJitter ?? 0);
      if (meta) return meta;
    }
    if (b.saturated !== a.saturated) return b.saturated - a.saturated;
    if (position === 'GK') {
      const ovrDiff = getCardOvr(b.card) - getCardOvr(a.card);
      if (ovrDiff !== 0) return ovrDiff;
    }
    if (b.score !== a.score) return b.score - a.score;
    return (b.card.price ?? 0) - (a.card.price ?? 0) || a.card.id.localeCompare(b.card.id);
  };
  if (useSmallGapShortlist) {
    const eligible = ranked.filter(entry => (basePoolIds.has(entry.card.id) || zeroChemistryTargets.length)
      && (entry.card.price <= slotCap || isZeroChemistryRescue(entry.card, zeroChemistryTargets))).sort(compare);
    return mixedShortlist(eligible, candidateLimit, zeroChemistryTargets).map(entry => entry.card);
  }
  const baseCandidates = ranked.filter(entry => basePoolIds.has(entry.card.id)
    && Number(entry.card.price ?? 0) <= slotCap).sort(compare).slice(0, candidateLimit);
  if (!zeroChemistryTargets.length) return baseCandidates.map(entry => entry.card);
  const baseIds = new Set(baseCandidates.map(entry => entry.card.id));
  const reserves = ranked.filter(entry => !baseIds.has(entry.card.id)).sort(compare);
  const heroBridge = reserves.filter(({ card }) => {
    if (!isCardHero(card)) return false;
    const keys = linkKeys(card);
    return zeroChemistryTargets.some(target => target.nation !== null && target.league !== null
      && keys.nation === target.nation && keys.league === target.league);
  }).slice(0, 2);
  const iconBridge = reserves.filter(({ card }) => engineIcon(card)
    && zeroChemistryTargets.some(target => target.nation !== null && linkKeys(card).nation === target.nation)).slice(0, 1);
  return [...new Map([...baseCandidates, ...heroBridge, ...iconBridge].map(entry => [entry.card.id, entry])).values()]
    .sort(compare).map(entry => entry.card);
}

/** Hard caps apply only to automatic selections, including newly selected Icons' nations. */
function withinSelectionQuota(players: readonly any[], limits: readonly number[]): boolean {
  const counts = [new Map<string, number>(), new Map<string, number>(), new Map<string, number>()];
  for (const player of players) {
    if (!player || player.isLocked) continue;
    const card = player.card ?? player.raw ?? player;
    const icon = player.card && player.slotPosition ? player.isIcon : engineIcon(player);
    const ids = [player.nationId ?? card.nation_id ?? card.nation?.id ?? relation(card.players).nation_id,
      icon ? null : player.leagueId ?? card.league_id ?? card.league?.id,
      icon ? null : sharedClubKey(player) || (player.clubId ?? card.club_id ?? card.club?.id
        ?? card.club?.name ?? card.club_name ?? relation(card.clubs).name)];
    for (let i = 0; i < ids.length; i++) {
      if (ids[i] == null || ids[i] === '') continue;
      const key = String(ids[i]);
      const count = (counts[i].get(key) ?? 0) + 1;
      if (count > limits[i]) return false;
      counts[i].set(key, count);
    }
  }
  return true;
}

export const isStrictSelectionValid = (players: readonly any[]) => withinSelectionQuota(players, [5, 5, 4]);
export const isRelaxedSelectionValid = (players: readonly any[]) => withinSelectionQuota(players, [6, 6, 5]);
export function getLeagueConstraints(options: AutoBuildOptions = {}) {
  // The settings store represents Exclude as 0 and Any as null.
  const allowConcentratedLeagues = options.lowBudgetPooling || options.maxIcons === 0 && options.maxHeroes === 0;
  return { minLeagues: allowConcentratedLeagues ? 2 : 3, maxLeagues: 3, maxPlayersPerLeague: allowConcentratedLeagues ? 9 : 5 };
}
export function isNewSelectionValid(players: readonly any[], options: AutoBuildOptions = {}): boolean {
  const constraints = getLeagueConstraints(options);
  if (!withinSelectionQuota(players, [6, constraints.maxPlayersPerLeague, 5])) return false;
  // Keep the existing normal-mode and lock behavior; no-special completed squads
  // must still use at least two leagues, even with a lower chemistry target.
  if (constraints.maxPlayersPerLeague === 9) {
    const leagues = leagueDistribution(players);
    return withinLeagueCountLimit(players, constraints.maxLeagues)
      && (players.length < 11 || leagues.length >= constraints.minLeagues);
  }
  return true;
}

export const WOMEN_LEAGUES = new Set([1, 6, 8, 9, 10, 15, 16, 31, 38, 44, 49, 53, 2215, 2216, 2218, 2221, 2222]);

export const DEFAULT_BUDGET_CAP = .18;

type BudgetPlayer = Pick<GeneratedPlayer, 'slotPosition' | 'price'> & Partial<Pick<GeneratedPlayer, 'isLocked' | 'isOwned'>>;

/** Paid automatic strikers share the group allowance even after the first is selected. */
function strikerSlotBudget(position: string, totalBudget: number, formationPositions: readonly string[],
  filledPlayers: readonly BudgetPlayer[]): number {
  const strikers = formationPositions.filter(slot => priorityGroup(slot) === 'ST');
  const fixedPartners = filledPlayers.filter(player => player.slotPosition !== position
    && priorityGroup(player.slotPosition) === 'ST'
    && (player.isLocked || player.isOwned && player.price === 0));
  const automaticSlots = Math.max(1, strikers.length - fixedPartners.length);
  const spent = filledPlayers.filter(player => priorityGroup(player.slotPosition) === 'ST')
    .reduce((sum, player) => sum + player.price, 0);
  return Math.max(0, Math.min(totalBudget * .50 / automaticSlots, totalBudget * .50 - spent));
}

/** Formation group targets plus unspent targets from filled slots. */
export function calculateDynamicSlotCap(position: string, unfilledPositions: readonly string[], remainingBudget: number,
  isUnlimited = false, totalBudget = remainingBudget,
  formationPositions: readonly string[] = unfilledPositions,
  filledPlayers: readonly BudgetPlayer[] = []): number {
  if (isUnlimited || totalBudget === Infinity) return Infinity;
  if (remainingBudget <= 0 || totalBudget <= 0) return 0;
  if (priorityGroup(position) === 'ST') return Math.floor(Math.min(
    strikerSlotBudget(position, totalBudget, formationPositions, filledPlayers),
    Math.max(0, remainingBudget - (Math.max(1, unfilledPositions.length) - 1) * 1000)));
  const hasWings = formationPositions.some(p => priorityGroup(p) === 'WIDE');
  const ratios: Record<string, number> = {
    ST: .35, CAM: .25, WIDE: .20, CB: .16,
    CM: hasWings ? .13 : .20, FB: .10, GK: .08,
  };
  const groupCounts = new Map<string, number>();
  for (const p of formationPositions) {
    const group = priorityGroup(p);
    groupCounts.set(group, (groupCounts.get(group) ?? 0) + 1);
  }
  const groupSlots = (group: string) => Math.max(1, groupCounts.get(group) ?? 0);
  const groupRatio = (group: string) => ratios[group] ?? DEFAULT_BUDGET_CAP;
  // Savings use the original target, without the slot multiplier.
  // Prepared owned cards already have a zero purchase price.
  const targetFilledBudget = filledPlayers.reduce((sum, player) => {
    const group = priorityGroup(player.slotPosition);
    return sum + totalBudget * groupRatio(group) / groupSlots(group);
  }, 0);
  const actualFilledCost = filledPlayers.reduce((sum, player) => sum + player.price, 0);
  const carryover = Math.max(0, targetFilledBudget - actualFilledCost);
  const group = priorityGroup(position);
  const baseGroupBudget = totalBudget * groupRatio(group);
  const maxCarryoverPerSlot = totalBudget * 0.12;
  const effectiveCarryover = Math.min(carryover, maxCarryoverPerSlot);
  const availableGroupBudget = baseGroupBudget + effectiveCarryover;
  const groupTotalSlots = groupSlots(group);
  const multiplier = group === 'ST' ? 1.5 : 1.3;
  const isFirstSlotInGroup = formationPositions.find(p => priorityGroup(p) === group) === position
    && !filledPlayers.some(player => priorityGroup(player.slotPosition) === group);
  const calculatedCap = Math.max((availableGroupBudget / groupTotalSlots) * multiplier,
    group === 'ST' && isFirstSlotInGroup ? Math.min(350000, totalBudget * 0.35) : 0);
  const remainingSlots = Math.max(1, unfilledPositions.length);
  const reservedCap = Math.max(0, remainingBudget - (remainingSlots - 1) * 1000);
  return Math.floor(Math.min(calculatedCap, reservedCap));
}

export interface AnchorBudgetContext { allowAcquisitionCards?: boolean; skipFullbackPriceRatio?: boolean; anchorStepIndex?: number; remainingBudget?: number; remainingSlotsCount?: number; maxPriceCap?: number; }
export function passesNewCandidateFilter(card: any, position: string, budget: number, formationPositions?: readonly string[], context: AnchorBudgetContext = {}): boolean {
  if (!card) return false;
  const getNormalizedSlot = (slot: string): string => {
    const normalized = normalizeChemistryPosition(slot);
    const aliases: Record<string, string> = {
      CCM: 'CM', LST: 'ST', RST: 'ST', CF: 'ST', LWB: 'LB', RWB: 'RB',
    };
    return aliases[normalized] ?? normalized;
  };
  const normSlot = getNormalizedSlot(position);
  const primaryPos = getNormalizedSlot(primaryCardPosition(card));
  const cardObj = card.card ?? card.raw ?? card;
  const cardPrice = Number(cardObj.price ?? card.price ?? 0);
  const totalBudget = budget;

  // Attack slots must not replace specialist attackers with primary defenders.
  if (['LW', 'RW', 'LM', 'RM', 'ST'].includes(normSlot)
    && ['LB', 'RB', 'CB', 'LWB', 'RWB'].includes(primaryPos)) {
    return false;
  }

  // CM/CDM 슬롯에 주포지션 수비수 진입 차단.
  if (['CM', 'CDM'].includes(normSlot) && ['CB', 'LB', 'RB'].includes(primaryPos)) {
    return false;
  }

  // 풀백 슬롯에 주포지션 CB 진입 차단.
  //if (['LB', 'RB'].includes(normSlot) && primaryPos === 'CB') {
  //  return false;
  //}

  // 풀백 단일 카드 가격은 총예산의 6.5% 이내로 제한.
  if (['LB', 'RB'].includes(normSlot)
    && !context.skipFullbackPriceRatio && totalBudget > 0 && cardPrice > totalBudget * 0.065) {
    return false;
  }

  const pos = normalizeChemistryPosition(position);
  const sourceCard = card.card ?? card.raw ?? card;
  if ((!budget || budget >= 5000000) && Number(sourceCard.overall ?? 80) < 85) return false;
  const sources = [card, sourceCard, card.raw, sourceCard.raw].filter(Boolean);
  if (!context.allowAcquisitionCards && sources.some(source => [source.version, source.card_type]
    .some(value => /potm|sbc/i.test(String(value ?? ''))))) return false;
  const pace = calculatePlayerStrength(sourceCard, 'ST') / 1.2;
  const price = Number(sourceCard.price ?? 0);
  if (price > (context.maxPriceCap ?? calculateDynamicSlotCap(position, formationPositions ?? [position], context.remainingBudget ?? budget, budget === 0, budget, formationPositions))) return false;
  if (['ST', 'CF', 'LB', 'RB', 'LWB', 'RWB'].includes(pos) && pace < 82) return false;
  if (['LB', 'RB'].includes(normSlot)) {
    const statSources = [sourceCard, sourceCard.raw, sourceCard.stats, sourceCard.face_stats,
      relation(sourceCard.player_stats ?? sourceCard.raw?.player_stats)].filter(Boolean);
    const faceStat = (keys: string[]) => {
      for (const key of keys) for (const source of statSources) {
        const value = source[key];
        if (value != null && value !== '' && Number.isFinite(Number(value))) return Number(value);
      }
      return 0;
    };
    if (faceStat(['faceDribbling', 'dri', 'dribbling']) < 76
      || faceStat(['facePassing', 'pas', 'passing']) < 65) return false;
  }
  if (pos === 'CB') {
    // CB: 주/부포지션과 수비력에 관계없이 페이스 75 이상 요구.
    if (pace < 75) return false;
  } else if (['CM', 'CDM'].includes(pos)) {
    const stats = relation(sourceCard.player_stats);
    const defending = [sourceCard.faceDefending, sourceCard.def, sourceCard.stats?.def, sourceCard.face_stats?.def, stats.def]
      .find(value => value != null && value !== '' && Number.isFinite(Number(value)));
    if (pace < 72 || Number(defending ?? 60) < 72) return false;
  }
  if (['ST', 'CF', 'LB', 'RB', 'LWB', 'RWB'].includes(pos)) {
    const stats = relation(sourceCard.player_stats);
    const physicality = [sourceCard.facePhysicality, sourceCard.phy, sourceCard.face_stats?.phy, stats.phy]
      .find(value => value != null && value !== '' && Number.isFinite(Number(value)));
    const highPhysicalityFloor = !budget || budget >= 500000;
    const minPhy = ['ST', 'CF'].includes(pos) ? (highPhysicalityFloor ? 70 : 66) : (highPhysicalityFloor ? 65 : 0);
    if (Number(physicality ?? 60) < minPhy) return false;
  }
  if (pos === 'CAM' && pace < 79) return false;
  if (budget >= 300000) {
    if (['LM','RM','LW','RW'].includes(pos) && pace < 85) return false;
  }
  if (!['CB', 'GK'].includes(pos)) return true;
  const source = card.card ?? card.raw ?? card;
  const league = card.leagueId ?? card.league_id ?? card.league?.id
    ?? source.leagueId ?? source.league_id ?? source.league?.id ?? relation(source.leagues).id;
  return !isFemalePlayer(card) && !isFemalePlayer(source) && !WOMEN_LEAGUES.has(Number(league));
}

/** Recheck the full selection order after a repair or upgrade changes remaining funds. */
export function fitsAnchorBudgetCaps(squad: readonly GeneratedPlayer[], budget: number, considerManager = false, allowVipRescue = false, options: AutoBuildOptions = {}): boolean {
  if (budget === 0) return true;
  const positions = squad.map(p => p.slotPosition);
  const order = buildDynamicFillOrder(squad.filter(p => !p.isLocked).map(player => ({ position: player.slotPosition, player })));
  const occupied = squad.filter(p => p.isLocked);
  let remaining = budget - occupied.reduce((sum, p) => sum + p.price, 0);
  if (remaining < 0) return false;
  for (const [step, slot] of order.entries()) {
    const cap = calculateDynamicSlotCap(slot.position, order.slice(step).map(s => s.position), remaining,
      false, budget, positions, occupied);
    if (!passesDynamicBudget(slot.player, cap, remaining, getZeroChemistryTargets(occupied, considerManager), allowVipRescue, occupied, options)) return false;
    remaining -= slot.player.price;
    occupied.push(slot.player);
  }
  return remaining >= 0;
}

export function calculateFinalSquadScore(squad: readonly any[], chemistry: number, budget = 0, relaxed = false, minChemistryTarget = 33, options: AutoBuildOptions = {}): number {
  if (!withinConstraintBudget(squad, budget, options)) return -Infinity;
  if (!withinFemaleLimit(squad, options)) return -Infinity;
  if (!(relaxed && getLeagueConstraints(options).maxPlayersPerLeague === 5 ? isRelaxedSelectionValid(squad) : isNewSelectionValid(squad, options))) return -Infinity;
  if (budget > 0 && squad.reduce((sum, p) => sum + Number(p.price ?? p.card?.price ?? 0), 0) > budget) return -Infinity;
  if (chemistry < minChemistryTarget) return -20000 + chemistry * 100;
  if (!withinLeagueCountLimit(squad)) return -Infinity;
  return squad.reduce((sum, p) => sum + evaluateCandidateScore(p, p.slotPosition ?? p.assignedPosition ?? p.position, [], budget), 10000);
}
export function clubSynergyBonus(card: any, teammates: readonly any[]): number {
  const id = linkKeys(card).club;
  const count = id === null ? 0 : linkCounts(teammates).club.get(id) ?? 0;
  return count > 0 && count < 3 ? 18 : 0;
}

/** Slot-specific solver score; supports API joins and normalized card inputs. */
export function calculateMetaPaceScore(card: any, targetPos: string, options: AutoBuildOptions = {}): number {
  if (!meetsRoleRequirement(card, targetPos, options)) return -9999;
  targetPos = normalizeChemistryPosition(targetPos);
  const stats = relation(card.player_stats ?? card.raw?.player_stats);
  const p = card.detail_stats ?? stats;
  const f = card.face_stats ?? { ...card, ...stats };
  const pace = f.pac ?? ((p.acceleration ?? 75) * .5 + (p.sprint_speed ?? 75) * .5);
  const agilityBalance = (p.agility ?? f.dri ?? 75) * .5 + (p.balance ?? f.dri ?? 75) * .5;
  const finishingComposure = (p.finishing ?? f.sho ?? 70) * .6 + (p.composure ?? 75) * .4;
  const def = (p.def_awareness ?? f.def ?? 60) * .5 + (p.standing_tackle ?? f.def ?? 60) * .5;
  const phy = (p.strength ?? f.phy ?? 65) * .6 + (p.stamina ?? f.phy ?? 65) * .4;
  const hexagonAvg = ((f.pac ?? 70) + (f.sho ?? 70) + (f.pas ?? 70) + (f.dri ?? 70) + (f.def ?? 60) + (f.phy ?? 65)) / 6;
  let baseScore;
  if (['ST', 'CF', 'LW', 'RW', 'LM', 'RM', 'CAM'].includes(targetPos)) {
    baseScore = pace * .50 + finishingComposure * .20 + agilityBalance * .20 + phy * .10;
    if (pace < (targetPos === 'CAM' ? 80 : 82)) baseScore -= 25;
  } else if (['CM', 'CDM'].includes(targetPos)) {
    const pass = (p.vision ?? f.pas ?? 70) * .5 + (p.short_passing ?? f.pas ?? 70) * .5;
    baseScore = pace * .45 + hexagonAvg * .30 + pass * .15 + phy * .10;
    if ((p.def_awareness ?? f.def ?? 50) < 60) baseScore -= 30;
    const sources = [card, card.raw].filter(Boolean);
    const primaryPositions = sources.flatMap(source => [
      source.primary_position_str ?? source.primary_position ?? source.position_name ?? source.position,
      ...[source.positions, source.card_positions].flatMap(rows => Array.isArray(rows)
        ? rows.filter(row => row?.is_primary).map(row => relation(row.positions).name ?? relation(row.position).name ?? row.position_name ?? row.name) : []),
    ]);
    if (primaryPositions.some(pos => typeof pos === 'string' && ['ST', 'CF', 'LW', 'RW'].includes(normalizeChemistryPosition(pos)))) baseScore -= 10;
    if (pace < 70) baseScore -= 25;
  } else if (['LB', 'RB', 'LWB', 'RWB'].includes(targetPos)) {
    const pass = (p.vision ?? f.pas ?? 70) * .5 + (p.short_passing ?? f.pas ?? 70) * .5;
    baseScore = pace * .50 + def * .20 + phy * .15 + pass * .15;
    if (pace < 82) baseScore -= 25;
  } else if (targetPos === 'CB') {
    baseScore = pace * .50 + def * .30 + phy * .20;
    // DB cards keep gender on the joined player; normalized cards may expose it directly.
    if (!passesNewCandidateFilter(card, targetPos, 0)) baseScore -= 25;
  } else {
    baseScore = calculatePlayerStrength(card, targetPos);
    if (targetPos === 'GK') baseScore -= isFemalePlayer(card) ? 25 : 0;
  }
  // Match the actual primary position, never an unmarked alternate position.
  // Support normalized cards and both object/array Supabase relation shapes.
  const matchesPrimary = (value: unknown) => {
    if (typeof value !== 'string') return false;
    const primary = normalizeChemistryPosition(value);
    return primary === targetPos || [['LM', 'LW'], ['RM', 'RW'], ['LB', 'LWB'], ['RB', 'RWB']]
      .some(pair => pair.includes(targetPos) && pair.includes(primary));
  };
  const hasPrimary = (source: any) => {
    if (!source) return false;
    if (matchesPrimary(source.primary_position_str ?? source.primary_position ?? source.position_name ?? source.position)) return true;
    return [source.positions, source.card_positions].some(rows => Array.isArray(rows)
      && rows.some(row => row?.is_primary && matchesPrimary(
        relation(row.positions).name ?? relation(row.position).name ?? row.position_name ?? row.name)));
  };
  const primaryBonus = hasPrimary(card) || hasPrimary(card.raw) ? 5 : 0;
  const bodyType = String(card.body_type ?? card.raw?.body_type ?? '').toLowerCase();
  const bodyBonus = targetPos !== 'GK' && bodyType.includes('lean') && bodyType.includes('tall') ? 2 : 0;
  return baseScore + primaryBonus + bodyBonus;
}

/** Accepts either the grouped input or the flat, annotated output of fetchCandidatePlayers. */
export function groupCandidatePlayers(candidates: CandidatePlayer[]): CandidateGroups {
  return Object.fromEntries(['FW', 'MF', 'DF'].map(group => [group,
    candidates.filter(card => card.candidateGroups.includes(group as BudgetGroup)),
  ])) as CandidateGroups;
}

export function getAvailableCardPositions(input: any): string[] {
  const positions = [input, input?.card, input?.raw].filter(Boolean).flatMap(card => {
    const adapted = adaptChemistryPlayerCard(card);
    const rows = [card.positions, card.card_positions].flatMap(value => Array.isArray(value) ? value : []);
    return [adapted.position, ...(adapted.altPositions ?? []), ...rows.map(row => typeof row === 'string' ? row
      : row.name ?? row.position_name ?? (typeof row.position === 'string' ? row.position : relation(row.position).name)
        ?? relation(row.positions).name)];
  });
  return [...new Set(positions.filter(value => typeof value === 'string' && value.trim()).map(normalizeChemistryPosition))];
}

function prepareCandidate(card: RawCandidate, slotPosition: string, threeBack: boolean, isOwned = false, isLocked = false): GeneratedPlayer | null {
  const noMarketCost = isOwned || (isLocked && isAcquisitionCard(card));
  if (card.id == null || (!noMarketCost && (card.price == null || String(card.price).trim() === ''))) return null;
  const marketPrice = Number(card.price);
  if (!noMarketCost && (!Number.isFinite(marketPrice) || marketPrice < 0)) return null;
  const price = calculateSquadTotalCost({ candidate: { card, isOwned } });
  const rows = card.card_positions ?? [];
  const primary = rows.find((row: RawCandidate) => row.is_primary) ?? rows[0];
  const player = relation(card.players);
  const position = relation(primary?.positions).name ?? card.position ?? card.primary_position;
  const altPositions = getAvailableCardPositions(card);
  // Canonical chemistry cards must not pass through the adapter a second time.
  const canonical = ['nationId', 'leagueId', 'clubId'].every(key => key in card);
  const chemistryCard = canonical ? { ...card, id: String(card.id), position, altPositions } as PlayerCard
    : adaptChemistryPlayerCard({ ...card, name: card.name ?? player.name, position, altPositions });
  chemistryCard.isIcon = engineIcon(card);
  chemistryCard.isHero = isCardHero(card);
  chemistryCard.clubId = sharedClubKey(card) || chemistryCard.clubId;
  if (!isLocked && !isPositionMatched(slotPosition, chemistryCard)) return null;
  const normalized = normalizeChemistryPosition(slotPosition);
  const metaScore = calculatePlayerStrength(card, normalized);
  return { ...chemistryCard, slotPosition, price, metaScore, card, isOwned, isLocked,
    playerKey: getPlayerUniqueKey(card)! };
}

/** Reuses the exact UI chemistry rules and simulates the manager only when enabled. */
export function calculateSquadChemistry(players: readonly AutoBuildPlayer[], considerManager: boolean, smartManager = false) {
  const best = considerManager ? findBestManager(players, smartManager) : null;
  const manager = best && (best.bestLeagueId != null || best.bestNationId != null) ? best : null;
  const result = calculateChemistry(players.map(player => ({ position: player.slotPosition ?? player.position, player })),
    manager ? { leagueId: manager.bestLeagueId ?? undefined, nationId: manager.bestNationId ?? undefined } : null);
  return { ...result, manager };
}

export function getChemistryDeficits(squad: readonly AutoBuildPlayer[]) {
  const { groupCounts } = calculateSquadChemistry(squad, false);
  const thresholds = { nation: [2, 5, 8], club: [2, 4, 7], league: [3, 5, 8] };
  return Object.fromEntries(LINK_KINDS.map(kind => [kind, new Set(Object.entries(groupCounts[kind])
    .filter(([, count]) => thresholds[kind].includes(count + 1)).map(([id]) => id))])) as Record<LinkKind, Set<string>>;
}

export function getNormalizedSlot(slot: string): string {
  return normalizeChemistryPosition(slot);
}

/** At most 30 candidates per slot, stopping at the first complete solution. */
export async function solveDirectChemistryGap(
  fixed: GeneratedPlayer[], positions: string[], pools: GeneratedPlayer[][],
  totalBudget: number, minChemistry: number, considerManager: boolean, options: AutoBuildOptions,
): Promise<GeneratedSquad> {
  const spendingLimit = totalBudget === 0 ? Infinity : totalBudget;
  const fixedCost = fixed.reduce((sum, player) => sum + player.price, 0);
  let truncated = false;
  // Cache card-only data once instead of adapting every card for every second-slot trial.
  const preparedPools = pools.map((pool, index) => {
    const target = getNormalizedSlot(positions[index]);
    return pool.filter(p => getAvailableCardPositions(p).includes(target)).map(card => ({
      card, keys: linkKeys(card), meta: getCardMetaScore(card, target),
    }));
  });
  const shortlist = (index: number, squad: GeneratedPlayer[], remaining: number) => {
    const deficits = getChemistryDeficits(squad);
    const saturatedLeagues = getSaturatedLeagues(squad);
    const counts = linkCounts(squad);
    const used = new Set(squad.map(p => p.playerKey));
    const weights = { nation: 20, league: 15, club: 10 };
    const legal = preparedPools[index].filter(({ card }) => !used.has(card.playerKey) && card.price <= remaining
      && card.price <= getConstraintSlotCap(positions[index], squad, totalBudget, options))
      .map(entry => ({ ...entry,
        deficit: LINK_KINDS.reduce((sum, kind) => {
          const val = entry.keys[kind];
          if (val === null || val === undefined) return sum;
          const isDeficit = deficits[kind].has(chemistryLeagueKey(val));
          return sum + (isDeficit ? weights[kind] : 0);
        }, 0),
        affinity: LINK_KINDS.reduce((sum, kind) => sum + (entry.keys[kind] !== null
          && !(kind === 'league' && saturatedLeagues.has(chemistryLeagueKey(entry.keys[kind]!)))
          && counts[kind].has(entry.keys[kind]!) ? weights[kind] : 0), 0),
      }));
    truncated ||= legal.length > 30;
    // All legal cards remain eligible; threshold bridges precede other chemistry links.
    const ranked = legal.sort((a, b) => b.deficit - a.deficit || b.affinity - a.affinity || (b.meta + (b.card.searchJitter ?? 0)) - (a.meta + (a.card.searchJitter ?? 0))
      || a.card.price - b.card.price || a.card.id.localeCompare(b.card.id));
    return mixedShortlist(ranked, 30, getZeroChemistryTargets(squad, considerManager)).map(entry => entry.card);
  };
  const evaluate = (squad: GeneratedPlayer[], iterations: number): GeneratedSquad => {
    const chemistry = calculateSquadChemistry(squad, considerManager, true);
    const totalCost = squad.reduce((sum, p) => sum + p.price, 0);
    const success = squad.length === 11 && chemistry.totalChemistry >= minChemistry;
    return { squad, manager: chemistry.manager, totalCost, totalChemistry: chemistry.totalChemistry,
      teamMetaScore: squad.reduce((sum, p) => sum + getCardMetaScore(p, p.slotPosition), 0) / squad.length,
      finalScore: calculateFinalSquadScore(squad, chemistry.totalChemistry, totalBudget, false, minChemistry, options),
      success, status: success ? 'success' : squad.length === 11 ? 'chemistry_unmet' : 'incomplete',
      minChemistryTarget: minChemistry, remainingBudget: spendingLimit - totalCost,
      iterations, searchLimitReached: false, searchStage: 1, stageAttempts: [iterations, 0, 0, 0] };
  };
  let best = evaluate(fixed, 0);
  let iterations = 0;
  let lastYield = performance.now();
  if (positions.length > 2) {
    // Rank against the locked core once per slot. Search inexpensive legal combinations
    // in position order, then evaluate the final slot in batches against a shared prefix.
    const counts = linkCounts(fixed);
    const teammates = fixed.map(linkKeys);
    const fixedChemistry = calculateSquadChemistry(fixed, false);
    const zero = fixed.filter(p => fixedChemistry.playerChemMap[p.id] === 0).map(linkKeys);
    // A zero target ceases to need rescue as soon as its first threshold is reached.
    const stillZero = (target: ReturnType<typeof linkKeys>, added: GeneratedPlayer[]) => LINK_KINDS.every(kind => {
      const key = target[kind];
      if (key === null) return true;
      let count = fixedChemistry.groupCounts[kind][chemistryLeagueKey(key)] ?? 0;
      for (const card of added) {
        const icon = engineIcon(card), hero = isCardHero(card);
        if (kind === 'league' && icon) count++;
        else if (linkKeys(card)[kind] === key) count += (kind === 'nation' && icon || kind === 'league' && hero) ? 2 : 1;
      }
      return count < (kind === 'league' ? 3 : 2);
    });
    const order = getMrvSlotOrder(positions.map(position => ({ position })), pools, new Set(), options);
    const rankedPools = order.map(index => {
      const ranked = preparedPools[index].filter(({ card }) => card.price <= spendingLimit - fixedCost
        && card.price <= getConstraintSlotCap(positions[index], fixed, totalBudget, options))
        .map(entry => ({ ...entry,
          sharedLinks: teammates.filter(keys => keys.club !== null && keys.club === entry.keys.club
            && (keys.league === entry.keys.league || keys.nation === entry.keys.nation)).length,
          score: entry.meta + linkBonus(entry.card, counts),
        })).sort((a, b) => b.sharedLinks - a.sharedLinks || b.score - a.score || a.card.price - b.card.price);
      return ranked;
    });
    const deadline = performance.now() + STAGE_TIMEOUT_MS;
    const stack = [{ squad: fixed, remaining: spendingLimit - fixedCost, depth: 0 }];
    while (stack.length && iterations < MAX_BACKTRACK_ITERATIONS && performance.now() < deadline) {
      if (performance.now() - lastYield >= 8) {
        await new Promise(resolve => setTimeout(resolve, 0));
        lastYield = performance.now();
      }
      const { squad, remaining, depth } = stack.pop()!;
      const finalSlot = depth === rankedPools.length - 1;
      const cap = Math.min(remaining, getConstraintSlotCap(positions[order[depth]], squad, totalBudget, options));
      const used = new Set(squad.map(p => p.playerKey));
      const legal = rankedPools[depth].filter(({ card }) => card.price <= cap && !used.has(card.playerKey));
      const targets = zero.filter(target => stillZero(target, squad.slice(fixed.length)));
      const cards = mixedShortlist(legal, 30, targets).map(entry => entry.card);
      truncated ||= legal.length > cards.length;
      const delta = finalSlot && cards.length
        ? prepareChemistryDelta(squad.map(player => ({ position: player.slotPosition, player }))) : null;
      for (const card of finalSlot ? cards : cards.reverse()) {
        const trial = [...squad, card];
        if (!withinFemaleLimit(trial, options) || !withinCardLimits(trial, options) || !isNewSelectionValid(trial, options)
          || trial.filter(p => !p.isLocked && isSpecialCard(p)).length > specialLimit(options)) continue;
        if (!finalSlot) {
          stack.push({ squad: trial, remaining: remaining - card.price, depth: depth + 1 });
          continue;
        }
        iterations++;
        let chemistry = delta!(card).totalChemistry;
        if (considerManager && chemistry < minChemistry) {
          const leagues = new Set(trial.filter(p => !engineIcon(p)).map(p => p.leagueId));
          const nations = new Set(trial.map(p => p.nationId));
          for (const leagueId of leagues) {
            for (const nationId of nations) {
              chemistry = Math.max(chemistry, delta!(card, { leagueId, nationId }).totalChemistry);
              if (chemistry >= minChemistry) break;
            }
            if (chemistry >= minChemistry) break;
          }
        }
        if (best.squad.length < trial.length || chemistry > best.totalChemistry || chemistry >= minChemistry) {
          best = evaluate(trial, iterations);
          if (best.success) return best;
        }
      }
    }
    return { ...best, iterations, stageAttempts: [iterations, 0, 0, 0], searchLimitReached: truncated || stack.length > 0 };
  }
  const first = shortlist(0, fixed, spendingLimit - fixedCost);
  for (const a of first) {
    const second = positions.length === 2
      ? shortlist(1, [...fixed, a], spendingLimit - fixedCost - a.price) : [null];
    for (const b of second) {
      const trial = [...fixed, a, ...(b ? [b] : [])];
      if (!withinFemaleLimit(trial, options) || !withinCardLimits(trial, options)
        || !isNewSelectionValid(trial, options) || !isActiveLeagueCandidate(a, fixed)
        || (b && !isActiveLeagueCandidate(b, [...fixed, a]))
        || trial.filter(p => !p.isLocked && (engineIcon(p) || isCardHero(p))).length > specialLimit(options)) continue;
      const result = evaluate(trial, ++iterations);
      if (result.success) return result;
      if (result.squad.length > best.squad.length || (result.success && !best.success)
        || result.success === best.success && (result.success
          ? result.teamMetaScore > best.teamMetaScore || result.teamMetaScore === best.teamMetaScore && result.totalCost < best.totalCost
          : result.totalChemistry > best.totalChemistry)) best = result;
      if (performance.now() - lastYield >= 8) {
        await new Promise(resolve => setTimeout(resolve, 0));
        lastYield = performance.now();
      }
    }
    // Yield even when every pair fails a hard constraint.
    if (performance.now() - lastYield >= 8) {
      await new Promise(resolve => setTimeout(resolve, 0));
      lastYield = performance.now();
    }
  }
  return { ...best, iterations, stageAttempts: [iterations, 0, 0, 0], searchLimitReached: truncated };
}

/**
 * Bounded heuristic, not a proof of global optimality. Await the result.
 * Uses formation slot priority, affordable reserves and
 * complete-squad scoring and a time-bounded, remaining-budget chemistry repair.
 * State/inputs are never mutated; unsuccessful results explicitly describe failure.
 * Tuple and free backtracking passes share an 8,000-iteration safety guard.
 */
/** Standard search always runs first; both passes reuse the fetched candidate pool. */
export async function generateOptimalSquad(
  formation: string, candidates: CandidateGroups | CandidatePlayer[], totalBudget: number | null | undefined,
  minChemistry: number = 33, considerManager: boolean,
  options: AutoBuildOptions = {},
): Promise<GeneratedSquad> {
  // Let the loading state paint before preparing the full candidate pool.
  const formationSlots = FORMATIONS.find(item => item.name === formation)?.slots || [];
  const squadArray = getNormalizedSquadArray(options.currentSquad, formationSlots.length, formationSlots)
    .map(entry => entry?.isLocked === true ? entry : null);
  options = { ...options, currentSquad: squadArray,
    lowBudgetPooling: Number(totalBudget) > 0 && Number(totalBudget) <= 100000 && !squadArray.some(Boolean) };
  const directSlotCount = squadArray.filter(entry => !entry?.isLocked).length;
  await new Promise(resolve => setTimeout(resolve, 0));
  const searchGuard = { iterationCount: 0, exhausted: false, lastYield: performance.now(),
    deadline: options.lowBudgetPooling ? performance.now() + 2500 : Infinity };
  const standard = await generateOptimalSquadPass(formation, candidates, totalBudget,
    minChemistry, considerManager, { ...options, allowVipRescue: false }, searchGuard);
  if (standard.success || searchGuard.exhausted || performance.now() >= searchGuard.deadline) return standard;
  const openCount = directSlotCount;
  if (openCount >= 1 && openCount <= 4) return standard;

  const rescue = await generateOptimalSquadPass(formation, candidates, totalBudget,
    minChemistry, considerManager, { ...options, allowVipRescue: true }, searchGuard);
  if (rescue.success) return rescue;
  // A failed rescue must not replace a more complete/better-chemistry standard result.
  if (standard.squad.length > rescue.squad.length
    || (standard.squad.length === rescue.squad.length && standard.totalChemistry > rescue.totalChemistry)) {
    return standard;
  }
  return rescue;
}

async function generateOptimalSquadPass(
  formation: string, candidates: CandidateGroups | CandidatePlayer[], totalBudget: number | null | undefined,
  minChemistry: number = 33, considerManager: boolean,
  options: AutoBuildOptions = {},
  searchGuard = { iterationCount: 0, exhausted: false, lastYield: performance.now(), deadline: Infinity },
): Promise<GeneratedSquad> {
  const layout = FORMATIONS.find(item => item.name === formation);
  if (!layout) throw new Error(`Unsupported formation: ${formation}`);
  // Normalize before exclusions, locked-cost reservation, ownership and fixed-player restoration.
  const squadArray = getNormalizedSquadArray(options.currentSquad, layout.slots.length, layout.slots)
    .map(entry => entry?.isLocked === true ? entry : null);
  options = { ...options, currentSquad: squadArray };
  totalBudget = totalBudget ?? 0;
  if (!Number.isFinite(totalBudget) || totalBudget < 0) throw new RangeError('Budget must be 0 or more.');
  const spendingLimit = totalBudget === 0 ? Infinity : totalBudget;
  if (!Number.isInteger(minChemistry) || minChemistry < 0 || minChemistry > 33) throw new RangeError('Chemistry must be between 0 and 33.');
  const groups = Array.isArray(candidates) ? groupCandidatePlayers(candidates) : candidates;
  const excluded = exclusionSet(options, formation);
  const squadOvrRange = validateSquadOvrRange(options.squadOvrRange);
  const threeBack = formation.startsWith('3');
  const maxSpecial = specialLimit(options);
  const existing = options.currentSquad ?? {};
  // Locked purchases are reserved before filling any unlocked slot.
  const { remainingTotalBudget } = getRemainingAutoBuildBudget(totalBudget, formation, options);

  const ownedIds = new Set(Object.values(existing).filter(entry => entry?.isOwned).map(entry => String(rawEntryCard(entry!).id)));
  const fixedPlayers = new Map<number, GeneratedPlayer>();
  layout.slots.forEach(({ position }, index) => {
    const entry = squadArray[index];
    if (!entry?.isLocked) return;
    const fixed = prepareCandidate(rawEntryCard(entry), position, threeBack, entry.isOwned === true, true);
    if (!fixed) throw new Error('Check the price and card details of your locked players.');
    if (!meetsRoleRequirement(rawEntryCard(entry), position, options)) throw new Error('A locked player does not meet the selected tactical requirements. Unlock it or change the tactical requirements.');
    fixed.metaScore = evaluateCandidateScore(fixed, position, [], totalBudget);
    fixedPlayers.set(index, fixed);
  });
  const specialCount = (players: GeneratedPlayer[]) => players.filter(p => !p.isLocked && (engineIcon(p) || isCardHero(p))).length;
  const fixedPlayerKeys = new Set([...fixedPlayers.values()].map(p => p.playerKey));
  if (fixedPlayerKeys.size !== fixedPlayers.size) throw new Error('The same player is locked in multiple positions.');
  const formationPositions = layout.slots.map(slot => slot.position);
  const automaticStrikerCount = layout.slots.filter((slot, index) =>
    priorityGroup(slot.position) === 'ST' && !fixedPlayers.has(index)).length;
  const unassignedCount = layout.slots.length - fixedPlayers.size;
  // Fix the strategy at build start, independently of the remaining DFS depth.
  const usedDirectSolver = unassignedCount >= 1 && unassignedCount <= 4;
  const selectionOrder = buildDynamicFillOrder(layout.slots)
    .filter(slot => !fixedPlayers.has(layout.slots.indexOf(slot))).map(slot => slot.position);
  // Repeated positions read the same full source; no rank ranges are assigned to slots.
  const owned = Object.values(existing).filter(entry => entry?.isOwned).map(entry => rawEntryCard(entry!));
  const sharedSources = new Map<string, RawCandidate[]>();
  for (const { position } of layout.slots) {
    const normalized = normalizeChemistryPosition(position);
    if (!sharedSources.has(normalized)) sharedSources.set(normalized,
      [...new Map([...Object.values(groups).flat(), ...owned]
        .map(card => [String(card.id), card])).values()]);
  }
  const broadPools: GeneratedPlayer[][] = layout.slots.map(() => []);
  const rawPools: GeneratedPlayer[][] = await Promise.all(layout.slots.map(async ({ position }, index) => {
    if (fixedPlayers.has(index)) return [];
    const unique = new Map<string, GeneratedPlayer>();
    let preparationYield = performance.now();
    for (const card of sharedSources.get(normalizeChemistryPosition(position))!) {
      if (options.lowBudgetPooling && performance.now() >= searchGuard.deadline) break;
      if ((usedDirectSolver || options.lowBudgetPooling) && performance.now() - preparationYield >= 8) {
        await new Promise(resolve => setTimeout(resolve, 0));
        preparationYield = performance.now();
      }
      if (usedDirectSolver && !getAvailableCardPositions(card).includes(getNormalizedSlot(position))) continue;
      // Locked slots are restored separately via fixedPlayers, never filtered here.
      if (!withinFemaleLimit([card], options) || !withinCardLimits([card], options) || !passesMarketPriceFilter(card, options)) continue;

      // Exclusions and advanced requirements must precede scoring and every stage slice.
      if (excluded.has(getCardVersionId(card)) || card.overall == null || card.overall < squadOvrRange.min || card.overall > squadOvrRange.max) continue;
      if (!meetsRoleRequirement(card, position, options)) continue;
      const prepared = prepareCandidate(card, position, threeBack, ownedIds.has(String(card.id)) || card.isOwned === true);
      if (prepared && (fixedPlayerKeys.has(prepared.playerKey) || [...fixedPlayers.values()].some(player => isSamePlayer(player.card, card)))) continue;
      if (prepared && prepared.price > remainingTotalBudget) continue;
      if (prepared) {
        prepared.searchJitter = 0;
        // Rescue retains every eligible affordable positional match before heuristic caps.
        broadPools[index].push(prepared);
      }
      // Main-search construction caps do not truncate the rescue source.
      if (prepared && (!usedDirectSolver || priorityGroup(position) === 'ST' && automaticStrikerCount >= 2) && totalBudget > 0
        && prepared.price > (priorityGroup(position) === 'ST'
          ? strikerSlotBudget(position, totalBudget, formationPositions, [...fixedPlayers.values()]) : totalBudget * .30)) continue;
      if (prepared && prepared.price > getConstraintSlotCap(position, [...fixedPlayers.values()], totalBudget, options)) continue;
      if (prepared && (prepared.isIcon || prepared.isHero) && maxSpecial === 0) continue;
      if (prepared) {
        prepared.metaScore = getCardMetaScore(card, position);
        unique.set(prepared.id, prepared);
      }
    }
    const sorted = usedDirectSolver ? [...unique.values()] : [...unique.values()].sort((a, b) =>
      chemistryAffinity(b, [...fixedPlayers.values()]) - chemistryAffinity(a, [...fixedPlayers.values()]) || (b.metaScore + (b.searchJitter ?? 0)) - (a.metaScore + (a.searchJitter ?? 0))
      || a.price - b.price || a.id.localeCompare(b.id));
    const filtered = sorted.filter(p => passesNewCandidateFilter(p.card, position, totalBudget, formationPositions,
      { maxPriceCap: Infinity }));
    // Keep lower-tier legal links available for the expanded pass.
    return filtered;
  }));
  // Count players, not versions or repeated position entries, across the full pool.
  const availablePlayers = [...fixedPlayers.values(), ...rawPools.flat()];
  const isolatedLocked = [...fixedPlayers.values()].filter(player => {
    const target = linkKeys(player);
    return !engineIcon(player) && !isCardHero(player) && target.nation !== null && target.league !== null
      && new Set(availablePlayers.filter(candidate => {
        const keys = linkKeys(candidate);
        return keys.nation === target.nation && keys.league === target.league;
      }).map(candidate => candidate.playerKey)).size < 2;
  });
  const affinity = (card: GeneratedPlayer, squad: readonly GeneratedPlayer[]) =>
    chemistryAffinity(card, squad, isolatedLocked);
  const openPositions = layout.slots.filter((_, i) => !fixedPlayers.has(i)).map(slot => slot.position);
  if (usedDirectSolver) {
    const result = await solveDirectChemistryGap([...fixedPlayers.values()], openPositions,
      rawPools.filter((_, index) => !fixedPlayers.has(index)), totalBudget, minChemistry, considerManager, options);
    const selected = result.squad.filter(player => !player.isLocked);
    const squad = layout.slots.flatMap(({ position }, index) => {
      const locked = fixedPlayers.get(index);
      if (locked) return [locked];
      const match = selected.findIndex(player => player.slotPosition === position);
      return match < 0 ? [] : selected.splice(match, 1);
    });
    if (squad.length !== 11) return { ...result, squad };
    const processed = await postProcessSquad(squad, rawPools, spendingLimit,
      considerManager, minChemistry, options, searchGuard.deadline, Math.random, broadPools);
    const success = processed.totalChemistry >= minChemistry;
    return { ...result, ...processed, success, status: success ? 'success' : 'chemistry_unmet',
      teamMetaScore: processed.squad.reduce((sum, player) => sum + player.metaScore, 0) / processed.squad.length,
      finalScore: calculateFinalSquadScore(processed.squad, processed.totalChemistry, totalBudget, false, minChemistry, options) };
  }
  const order = getMrvSlotOrder(layout.slots, rawPools, new Set(fixedPlayers.keys()), options);
  const hasConstrainedSlots = layout.slots.some(slot => hasSlotConstraints(slot.position, options));
  const uncappedLiveSlotBudget = (index: number, slots: Array<GeneratedPlayer | undefined>, cost: number) => {
    if (options.lowBudgetPooling || hasSlotConstraints(layout.slots[index].position, options)
      || (!hasConstrainedSlots && rawPools[index].length <= 15)) {
      const used = new Set(slots.filter(Boolean).map(player => player!.playerKey));
      let reserve = 0;
      for (const other of order) {
        if (other === index || slots[other]) continue;
        let cheapest = Infinity;
        for (const candidate of rawPools[other]) {
          if (!used.has(candidate.playerKey)) cheapest = Math.min(cheapest, candidate.price);
        }
        if (!Number.isFinite(cheapest)) return 0;
        reserve += cheapest;
      }
      return Math.min(Math.max(0, spendingLimit - cost - reserve), getConstraintSlotCap(
        layout.slots[index].position, slots.filter((p): p is GeneratedPlayer => Boolean(p)), totalBudget, options));
    }
    return calculateDynamicSlotCap(layout.slots[index].position,
      order.filter(i => !slots[i]).map(i => layout.slots[i].position), spendingLimit - cost,
      totalBudget === 0, totalBudget, formationPositions,
      slots.filter((player): player is GeneratedPlayer => player !== undefined));
  };
  const liveSlotCap = (index: number, slots: Array<GeneratedPlayer | undefined>, cost: number) => {
    const position = layout.slots[index].position;
    if (totalBudget === 0 || priorityGroup(position) !== 'ST')
      return Math.min(uncappedLiveSlotBudget(index, slots, cost), totalBudget === 0 ? Infinity : totalBudget * .30);
    const occupied = slots.filter((p): p is GeneratedPlayer => Boolean(p));
    const used = new Set(occupied.map(p => p.playerKey));
    const reserve = order.filter(other => other !== index && !slots[other]).reduce((sum, other) =>
      sum + rawPools[other].reduce((min, card) => used.has(card.playerKey) ? min : Math.min(min, card.price), Infinity), 0);
    return Math.max(0, Math.min(strikerSlotBudget(position, totalBudget, formationPositions, occupied), spendingLimit - cost - reserve,
      getConstraintSlotCap(position, occupied, totalBudget, options)));
  };
  const prioritySlots = [...fixedPlayers.keys(), ...order].map(index => layout.slots[index].position);
  const preferredCoreLeagueFor = (squad: readonly GeneratedPlayer[]) => {
    const saturated = getSaturatedLeagues(squad);
    for (const position of prioritySlots) {
      const player = squad.find(p => p.slotPosition === position && !engineIcon(p) && !isCardHero(p));
      if (player) {
        const league = linkKeys(player).league;
        if (league !== null && !saturated.has(chemistryLeagueKey(league))) return league;
      }
    }
    return null;
  };
  const fixedCost = [...fixedPlayers.values()].reduce((sum, p) => sum + p.price, 0);
  if (fixedCost > spendingLimit) throw new Error('Locked players exceed the target budget. Unlock players or increase the budget.');
  type State = { slots: Array<GeneratedPlayer | undefined>; cost: number };
  const initial: State = { slots: Array(11), cost: fixedCost };
  fixedPlayers.forEach((player, index) => initial.slots[index] = player);
  let bestPartial = initial;
  let iterations = 0;
  let pruned = false;
  const filled = (state: State) => state.slots.filter((p): p is GeneratedPlayer => Boolean(p));
  const evaluate = (state: State) => {
    const squad = filled(state);
    // Use the actual joint league/nation boost, never an unconditional +2.
    // A completed XI has no empty slots, but its manager can still close the gap.
    const chemistry = calculateSquadChemistry(squad, considerManager, true);
    return { squad, totalCost: state.cost, totalChemistry: chemistry.totalChemistry, manager: chemistry.manager,
      teamMetaScore: squad.length ? squad.reduce((sum, p) => sum + p.metaScore, 0) / squad.length : 0,
      finalScore: calculateFinalSquadScore(squad, chemistry.totalChemistry, totalBudget, false, minChemistry, options) };
  };
  let bestComplete: ReturnType<typeof evaluate> | null = order.length ? null : evaluate(initial);
  const choose = (a: ReturnType<typeof evaluate>, b: ReturnType<typeof evaluate>) =>
    (a.totalChemistry >= minChemistry && b.totalChemistry < minChemistry) || (a.totalChemistry >= minChemistry) === (b.totalChemistry >= minChemistry)
      && (a.finalScore > b.finalScore || a.finalScore === b.finalScore && (a.teamMetaScore > b.teamMetaScore
        || a.teamMetaScore === b.teamMetaScore && a.totalCost < b.totalCost));
  let resolverPools: GeneratedPlayer[][] = [];
  let searchStage: 1 | 2 | 3 | 4 = 1;
  const stageAttempts = [0, 0, 0, 0];
  const started = performance.now();
  const searchDeadline = started + STAGE_TIMEOUT_MS;
  const continueSearch = async (): Promise<boolean> => {
    if (searchGuard.exhausted || performance.now() >= searchGuard.deadline || ++searchGuard.iterationCount > 8000) {
      searchGuard.exhausted = true;
      pruned = true;
      return false;
    }
    // A node limit alone cannot keep expensive synchronous chemistry work responsive.
    if (performance.now() - searchGuard.lastYield >= 8) {
      await new Promise(resolve => setTimeout(resolve, 0));
      searchGuard.lastYield = performance.now();
    }
    return true;
  };
  // Reserve time and nodes for each expansion rather than exhausting them at 150.
  for (const [stageIndex, limit] of [150, 200, 300, 300].entries()) {
    if (bestComplete && bestComplete.totalChemistry >= minChemistry) break;
    searchStage = (stageIndex + 1) as 1 | 2 | 3 | 4;
    // ST ranking must not change with CPU scheduling. Its existing node budget and
    // cooperative yields bound the search without timing out a higher-ranked anchor.
    const deterministicAnchors = order.length > 0 && priorityGroup(layout.slots[order[0]].position) === 'ST';
    const deadline = Math.min(searchGuard.deadline, deterministicAnchors ? Infinity : started + STAGE_TIMEOUT_MS * [0.2, 0.4, 0.7, 1][stageIndex]);
    const nodeLimit = [10000, 20000, 35000, MAX_BACKTRACK_ITERATIONS][stageIndex];
    const anchorPosition = order.length ? priorityGroup(layout.slots[order[0]].position) : null;
    // The fourth pass releases all anchor sets, retaining every hard constraint.
    const pools = rawPools.map(pool => pool.slice(0, limit));
    resolverPools = pools;
    const visit = async (state: State, depth: number, branchDeadline = deadline, branchLimit = nodeLimit): Promise<boolean> => {
      if (performance.now() >= branchDeadline || iterations >= branchLimit) { pruned = true; return false; }
      if (!await continueSearch()) return false;
      const occupied = filled(state);
      if (occupied.length > filled(bestPartial).length) bestPartial = state;
      if (depth === order.length) {
        if (!withinFemaleLimit(occupied, options) || !isNewSelectionValid(occupied, options)) return false;
        const result = evaluate(state);
        if (!bestComplete || choose(result, bestComplete)) bestComplete = result;
        return result.totalChemistry >= minChemistry;
      }
      if (depth === 0 && stageIndex < 3) {
        // 동일 그룹이 3슬롯 이상이어도 앵커 조합은 최대 2슬롯으로 제한한다.
        // Only batch a contiguous prefix: MRV may interleave different groups.
        const groupIndices = order.slice(0, 2)
          .filter((index, offset) => offset === 0 || priorityGroup(layout.slots[index].position) === anchorPosition);
        if (groupIndices.length > 0) {
          const combinations: Array<{ state: State; score: number; affinity: number }> = [];
          const collect = async (partial: State, offset: number, score: number, affinityScore: number): Promise<void> => {
            if (filled(partial).length > filled(bestPartial).length) bestPartial = partial;
            if (!await continueSearch()) return;
            if (performance.now() >= branchDeadline || iterations >= branchLimit) { pruned = true; return; }
            if (offset === groupIndices.length) { combinations.push({ state: partial, score, affinity: affinityScore }); return; }
            const slotIndex = groupIndices[offset];
            const players = filled(partial);
            const cap = liveSlotCap(slotIndex, partial.slots, partial.cost);
            const remainingBudget = spendingLimit - partial.cost;
            const targets = getZeroChemistryTargets(players, considerManager);
            const rankAnchor = createAnchorRanker(layout.slots[slotIndex].position, players);
            const source = rawPools[slotIndex].filter(p => p.price <= getConstraintSlotCap(p.slotPosition, players, totalBudget, options)
              && passesDynamicBudget(p, cap, remainingBudget, targets, options.allowVipRescue, players, options))
              .map(card => ({ card, rank: rankAnchor(card) }))
              .sort((a, b) => priorityGroup(layout.slots[slotIndex].position) === 'ST'
                ? compareAnchorRanks(a.rank, b.rank)
                : affinity(b.card, players) - affinity(a.card, players) || compareAnchorRanks(a.rank, b.rank))
              .slice(0, limit).map(entry => entry.card);
            const eligible = getDynamicCandidatesForSlot(layout.slots[slotIndex].position, players, source,
              Math.min(cap, spendingLimit - partial.cost), selectDynamicAnchor(players, considerManager, formationPositions),
              25, preferredCoreLeagueFor(players), considerManager, minChemistry, options, rawPools[slotIndex], remainingBudget, totalBudget, isolatedLocked, usedDirectSolver);
            for (const player of eligible) {
              if (!await continueSearch()) break;
              if (searchGuard.exhausted || performance.now() >= branchDeadline || iterations >= branchLimit) { pruned = true; return; }
              if (partial.cost + player.price > spendingLimit
                || players.some(p => p.playerKey === player.playerKey)) continue;
              const trial = [...players, player];
              if (!withinFemaleLimit(trial, options) || !isNewSelectionValid(trial, options) || !isActiveLeagueCandidate(player, players) || specialCount(trial) > maxSpecial || !withinCardLimits(trial, options)) continue;
              const slots = partial.slots.slice(); slots[slotIndex] = player;
              await collect({ slots, cost: partial.cost + player.price }, offset + 1,
                score + player.metaScore, affinityScore + affinity(player, players));
            }
          };
          await collect(state, 0, 0, 0);
          if (searchGuard.exhausted) return false;
          const rankAnchor = createAnchorRanker(layout.slots[groupIndices[0]].position, [...fixedPlayers.values()]);
          const rankSet = (state: State): AnchorRank => groupIndices.map(index => rankAnchor(state.slots[index]!))
            .reduce((a, b) => ({ clubPriority: a.clubPriority + b.clubPriority, score: a.score + b.score,
              clubLinks: a.clubLinks + b.clubLinks, meta: a.meta + b.meta, price: a.price + b.price,
              id: a.id + '|' + b.id }));
          const ranks = new Map(combinations.map(item => [item, rankSet(item.state)]));
          const coreLeagues = (state: State) => new Set(groupIndices.map(index =>
            linkKeys(state.slots[index]!).league).filter(Boolean)).size;
          combinations.sort((a, b) => (options.lowBudgetPooling ? coreLeagues(a.state) - coreLeagues(b.state) : 0)
            || (anchorPosition === 'ST' ? 0 : b.affinity - a.affinity)
            || compareAnchorRanks(ranks.get(a)!, ranks.get(b)!));
          // Different assignments of the same cards are one tuple, not separate sets.
          // Keep the best legal assignment (slot requirements and budgets were checked).
          const uniqueSets = new Map<string, typeof combinations[number]>();
          for (const combination of combinations) {
            const signature = groupIndices.map(index => combination.state.slots[index]!.id).sort().join('|');
            if (!uniqueSets.has(signature)) uniqueSets.set(signature, combination);
          }
          const topAnchorSets = [...uniqueSets.values()].slice(0, 5);
          for (const [i, combination] of topAnchorSets.entries()) {
            if (searchGuard.exhausted || performance.now() >= branchDeadline || iterations >= branchLimit) { pruned = true; return false; }
            iterations++; stageAttempts[stageIndex]++;
            const left = topAnchorSets.length - i;
            const now = performance.now();
            if (await visit(combination.state, groupIndices.length, now + (branchDeadline - now) / left,
              iterations + Math.ceil((branchLimit - iterations) / left))) return true;
          }
          return false;
        }
      }
      const index = order[depth];
      const slotCap = liveSlotCap(index, state.slots, state.cost);
      const anchor = selectDynamicAnchor(occupied, considerManager, formationPositions);
      const remainingBudget = spendingLimit - state.cost;
      const targets = getZeroChemistryTargets(occupied, considerManager);
      const source = rawPools[index].filter(p => p.price <= getConstraintSlotCap(p.slotPosition, occupied, totalBudget, options)
        && passesDynamicBudget(p, slotCap, remainingBudget, targets, options.allowVipRescue, occupied, options) && withinFemaleLimit([...occupied, p], options) && withinCardLimits([...occupied, p], options))
        .sort((a, b) => {
          const position = layout.slots[index].position;
          const scoreA = (Number.isFinite(a.metaScore) ? a.metaScore : calculateMetaScore(a, position, remainingBudget))
            + anchorSynergyScore(a, occupied) + (a.searchJitter ?? 0);
          const scoreB = (Number.isFinite(b.metaScore) ? b.metaScore : calculateMetaScore(b, position, remainingBudget))
            + anchorSynergyScore(b, occupied) + (b.searchJitter ?? 0);
          return (scoreB - scoreA) || (a.price - b.price);
        }).slice(0, limit);
      const eligible = getDynamicCandidatesForSlot(layout.slots[index].position, occupied, source,
        Math.min(slotCap, spendingLimit - state.cost), anchor, 25, preferredCoreLeagueFor(occupied), considerManager, minChemistry, options, rawPools[index], remainingBudget, totalBudget, isolatedLocked, usedDirectSolver);
      for (const [candidateIndex, candidate] of eligible.entries()) {
        if (!await continueSearch()) break;
        if (searchGuard.exhausted || performance.now() >= branchDeadline || iterations >= branchLimit) { pruned = true; return false; }
        iterations++; stageAttempts[stageIndex]++;
        const squad = [...occupied, candidate];
        const cost = state.cost + candidate.price;
        if (cost > spendingLimit) continue;
        if (!withinFemaleLimit(squad, options) || specialCount(squad) > maxSpecial || !withinCardLimits(squad, options)) continue;
        const used = new Set(squad.map(p => p.playerKey));
        let reserve = 0;
        for (const remaining of order.slice(depth + 1)) {
          let cheapest = Infinity;
          for (const p of rawPools[remaining]) {
            if (p.price < cheapest && !used.has(p.playerKey)
              && withinCardLimits([...squad, p], options) && isActiveLeagueCandidate(p, squad) && withinFemaleLimit([...squad, p], options) && isNewSelectionValid([...squad, p], options)) cheapest = p.price;
          }
          reserve += cheapest;
        }
        if (!Number.isFinite(reserve) || cost + reserve > spendingLimit) continue;
        const slots = state.slots.slice(); slots[index] = candidate;
        // One difficult ace must not consume the entire stage before the next can run.
        const remainingAnchors = eligible.length - candidateIndex;
        const now = performance.now();
        const childDeadline = depth === 0 ? now + (branchDeadline - now) / remainingAnchors : branchDeadline;
        const childLimit = depth === 0 ? iterations + Math.ceil((branchLimit - iterations) / remainingAnchors) : branchLimit;
        if (await visit({ slots, cost }, depth + 1, childDeadline, childLimit)) return true;
      }
      return false;
    };
    await visit(initial, 0);
    if (searchGuard.exhausted) break;
  }
  if (bestComplete) {
    const processed = await postProcessSquad(bestComplete.squad, rawPools, spendingLimit,
      considerManager, minChemistry, options, searchGuard.deadline, Math.random, broadPools);
    bestComplete = evaluate({ slots: processed.squad, cost: processed.totalCost });
  }
  const result = bestComplete ?? evaluate(bestPartial);
  const complete = result.squad.length === 11;
  const success = complete && result.totalChemistry >= minChemistry && withinFemaleLimit(result.squad, options) && isNewSelectionValid(result.squad, options);
  return { ...result, remainingBudget: spendingLimit - result.totalCost, success, minChemistryTarget: minChemistry, status: success ? 'success' : complete ? 'chemistry_unmet' : 'incomplete', iterations, searchLimitReached: pruned,
    searchStage, stageAttempts };
}

/** Performance only: neither chemistry nor primary-position status contributes. */
export function pureMetaScore(player: any, slot: string): number {
  const card = player?.card ?? player?.raw ?? player;
  if (!card) return 0;
  return calculateBaseMetaScore(card, slot) + calculatePlaystyleAndSkillBonus(card, slot);
}

export function weightedTopThree<T>(ranked: readonly T[], score: (item: T) => number, random = Math.random): T | undefined {
  const top = ranked.slice(0, 3);
  if (!top.length) return undefined;
  const weights = top.map(item => Math.max(0, score(item)));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  let draw = Math.min(1 - Number.EPSILON, Math.max(0, random())) * total;
  for (let i = 0; i < top.length; i++) {
    draw -= weights[i];
    if (draw < 0) return top[i];
  }
  return top[0];
}

/** Improvement-weighted diversity; absolute card scores never dominate the draw. */
export function weightedTopFive<T>(ranked: readonly T[], score: (item: T) => number,
  currentSlotScore: number, random = Math.random): T | undefined {
  const top = ranked.slice(0, 5);
  const weights = top.map(item => Math.max(0, score(item) - currentSlotScore));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  if (!top.length || total <= 0) return undefined;
  let draw = Math.min(1 - Number.EPSILON, Math.max(0, random())) * total;
  for (let i = 0; i < top.length; i++) { draw -= weights[i]; if (draw < 0) return top[i]; }
  return top[top.length - 1];
}

/** Independently bounded rescue, optimization and optional final rescue. */
export async function postProcessSquad(
  initial: GeneratedPlayer[], pools: readonly (readonly GeneratedPlayer[])[], spendingLimit: number,
  considerManager: boolean, target = 33, options: AutoBuildOptions = {}, _deadlineLimit = Infinity,
  random = Math.random, broadPools: readonly (readonly GeneratedPlayer[])[] = pools,
) {
  let squad = initial.slice();
  let totalCost = squad.reduce((sum, player) => sum + player.price, 0);
  let chemistry = calculateSquadChemistry(squad, considerManager);
  const rescueTarget = Math.max(target, 33);
  const now = performance.now();
  let deadline = now + 1500;
  let rescueEvaluations = 0, upgradeEvaluations = 0, finalRescueEvaluations = 0;
  let stage: 'rescue' | 'upgrade' | 'final' = 'rescue', lastYield = now;
  const evaluations = () => stage === 'rescue' ? rescueEvaluations : stage === 'upgrade' ? upgradeEvaluations : finalRescueEvaluations;
  const exhausted = () => performance.now() >= deadline || evaluations() >= 1500;
  const startStage = (next: typeof stage) => { stage = next; deadline = performance.now() + 1500; };
  const budget = Number.isFinite(spendingLimit) ? spendingLimit : 0;
  const excluded = new Set(normalizeExcludedCardVersionIds(options.excludedCardVersionIds));
  const range = validateSquadOvrRange(options.squadOvrRange);
  const scores = new Map<string, number>();
  const score = (player: GeneratedPlayer, slot: string) => {
    const key = `${slot}:${player.id}`;
    if (!scores.has(key)) scores.set(key, pureMetaScore(player, slot));
    return scores.get(key)!;
  };
  // Cross-slot union includes alternates even when a narrow slot pool omitted them.
// Cross-slot union includes alternates, strictly enforcing hard caps per slot.
  const formationPositions = squad.map(p => p.slotPosition);
  const source = [...new Map(broadPools.flat().map(p => [p.id, p])).values()];
  const candidatesBySlot = squad.map(player => source.filter(candidate => !candidate.isLocked
    && isPositionMatched(player.slotPosition, candidate)
    && Number.isFinite(candidate.price) && candidate.price >= 0
    && !excluded.has(getCardVersionId(candidate.card))
    && candidate.card.overall != null && candidate.card.overall >= range.min && candidate.card.overall <= range.max
    && meetsRoleRequirement(candidate.card, player.slotPosition, options)
    && passesNewCandidateFilter(candidate.card, player.slotPosition, budget, formationPositions, { maxPriceCap: Infinity })));
  const legalTrial = (trial: GeneratedPlayer[]) => {
    if (exhausted()) return false;
    return trial.reduce((sum, p) => sum + p.price, 0) <= spendingLimit
      && new Set(trial.map(p => p.id)).size === trial.length
      && new Set(trial.map(p => p.playerKey)).size === trial.length
      && withinConstraintBudget(trial, budget, options) && withinFemaleLimit(trial, options)
      && withinCardLimits(trial, options) && isNewSelectionValid(trial, options)
      && trial.filter(p => !p.isLocked && isSpecialCard(p)).length <= specialLimit(options);
  };
  const replace = (base: GeneratedPlayer[], candidate: GeneratedPlayer, index: number) =>
    base.map((p, i) => i === index ? { ...candidate, slotPosition: p.slotPosition } : p);
  const evaluate = async (trial: GeneratedPlayer[]) => {
    if (performance.now() - lastYield >= 8) {
      await new Promise(resolve => setTimeout(resolve, 0)); lastYield = performance.now();
    }
    if (!legalTrial(trial)) return null;
    if (stage === 'rescue') rescueEvaluations++;
    else if (stage === 'upgrade') upgradeEvaluations++;
    else finalRescueEvaluations++;
    return { trial, chemistry: calculateSquadChemistry(trial, considerManager) };
  };
  const commit = (result: NonNullable<Awaited<ReturnType<typeof evaluate>>>) => {
    squad = result.trial; chemistry = result.chemistry;
    totalCost = squad.reduce((sum, player) => sum + player.price, 0);
  };
  const linked = (candidate: GeneratedPlayer, others: GeneratedPlayer[]) => {
    const keys = linkKeys(candidate);
    return others.some(p => LINK_KINDS.some(kind => keys[kind] !== null && keys[kind] === linkKeys(p)[kind]));
  };
  const rescue = async () => {
    while (chemistry.totalChemistry < rescueTarget && !exhausted()) {
      const indices = squad.flatMap((p, i) => p.isLocked ? [] : [i]).sort((a, b) =>
        (chemistry.playerChemMap[squad[a].id] ?? 0) - (chemistry.playerChemMap[squad[b].id] ?? 0) || a - b);
      let improved = false;
      const singleLimit = Math.min(1500, evaluations() + Math.floor((1500 - evaluations()) / 2));
      for (const index of indices) {
        const others = squad.filter((_, i) => i !== index);
        const candidates = candidatesBySlot[index].filter(p => p.id !== squad[index].id && linked(p, others))
          .sort((a, b) => a.price - b.price || score(b, squad[index].slotPosition) - score(a, squad[index].slotPosition) || a.id.localeCompare(b.id));
        for (const candidate of candidates) {
          if (exhausted() || evaluations() >= singleLimit) break;
          const result = await evaluate(replace(squad, candidate, index));
          if (result && result.chemistry.totalChemistry > chemistry.totalChemistry) { commit(result); improved = true; break; }
        }
        if (improved || exhausted() || evaluations() >= singleLimit) break;
      }
      if (!improved && !exhausted()) {
        const deficient = indices.filter(i => (chemistry.playerChemMap[squad[i].id] ?? 0) < 3);
        const seenPairs = new Set<string>();
        for (const i of deficient.length ? deficient : indices) {
          for (const j of indices) {
            if (i === j || seenPairs.has([i, j].sort((a, b) => a - b).join(':'))) continue;
            seenPairs.add([i, j].sort((a, b) => a - b).join(':'));
            const others = squad.filter((_, index) => index !== i && index !== j);
            const counts = linkCounts(squad);
            const bridgeScore = (p: GeneratedPlayer) => {
              const keys = linkKeys(p);
              return LINK_KINDS.reduce((sum, kind) => sum + (keys[kind] === null ? 0 : counts[kind].get(keys[kind]!) ?? 0), 0);
            };
            const shortlist = (index: number) => candidatesBySlot[index]
              .filter(p => p.id !== squad[index].id && p.price <= spendingLimit - totalCost + squad[i].price + squad[j].price
                && linked(p, others) && !others.some(other => other.playerKey === p.playerKey))
              .sort((a, b) => bridgeScore(b) - bridgeScore(a) || a.price - b.price || a.id.localeCompare(b.id)).slice(0, 30);
            const leftPool = shortlist(i), rightPool = shortlist(j);
            const pairs = leftPool.flatMap(left => rightPool.map(right => ({ left, right })))
              .sort((a, b) => a.left.price + a.right.price - b.left.price - b.right.price);
            for (const { left, right } of pairs) {
              if (exhausted()) break;
              const result = await evaluate(replace(replace(squad, left, i), right, j));
              if (result && result.chemistry.totalChemistry > chemistry.totalChemistry) { commit(result); improved = true; break; }
            }
            if (improved || exhausted()) break;
          }
          if (improved || exhausted()) break;
        }
      }
      if (!improved) break;
    }
  };
  if (squad.length === 11) {
    startStage('rescue');
    await rescue();
    startStage('upgrade');
    for (let pass = 0; pass < 3 && !exhausted() && totalCost < spendingLimit; pass++) {
      const indices = squad.flatMap((p, i) => p.isLocked ? [] : [i]).sort((a, b) =>
        score(squad[a], squad[a].slotPosition) - score(squad[b], squad[b].slotPosition) || a - b);
      let improved = false;
      for (const index of indices) {
        if (exhausted()) break;
        const remaining = spendingLimit - totalCost;
        if (remaining <= 0) break;
        // [기존 코드 - 2101번째 줄]
        const extra = Math.min(remaining, Math.max(15000, Math.floor(remaining * .40)));
        const slot = squad[index].slotPosition, currentScore = score(squad[index], slot);
        const candidates = candidatesBySlot[index].filter(p => p.id !== squad[index].id
          && p.price <= squad[index].price + extra && score(p, slot) > currentScore)
          .sort((a, b) => score(b, slot) - score(a, slot) || a.price - b.price || a.id.localeCompare(b.id));
        const valid: { candidate: GeneratedPlayer; result: NonNullable<Awaited<ReturnType<typeof evaluate>>> }[] = [];
        for (const candidate of candidates) {
          if (exhausted()) break;
          const result = await evaluate(replace(squad, candidate, index));
          if (result && result.chemistry.totalChemistry >= chemistry.totalChemistry) valid.push({ candidate, result });
          if (chemistry.totalChemistry >= 33 && valid.length === 1) break;
        }
        const fullChemistry = valid.filter(item => item.result.chemistry.totalChemistry >= 33);
        const poolToPick = chemistry.totalChemistry < 33 && fullChemistry.length ? fullChemistry : valid;
        const selected = poolToPick[0];
        if (selected) { commit(selected.result); improved = true; }
      }
      if (!improved) break;
    }
    if (chemistry.totalChemistry < rescueTarget) { startStage('final'); await rescue(); }
  }
  return { squad, totalCost, remainingBudget: spendingLimit - totalCost,
    totalChemistry: chemistry.totalChemistry, manager: chemistry.manager };
}

/** Bounded local repair using slot-aligned, already validated prepared pools.
 * Returns null on failure; never mutates the incumbent or the search pools.
 */
export async function repairNearMissSquad(
  squad: GeneratedPlayer[], rawPools: readonly (readonly GeneratedPlayer[])[], spendingLimit: number,
  considerManager: boolean, minChemistry = 33, options: AutoBuildOptions = {}, deadlineLimit = Infinity,
): Promise<GeneratedPlayer[] | null> {
  const deadline = Math.min(performance.now() + 2500, deadlineLimit);
  let repairEvaluations = 0;
  if (squad.length !== 11) return null;
  const canReachTarget = (trial: GeneratedPlayer[], delta: ReturnType<typeof prepareChemistryDelta>) => {
    const last = trial[trial.length - 1];
    // Reuse the ten-player prefix for both the no-manager check and manager deltas.
    if (delta(last).totalChemistry >= minChemistry) return true;
    if (!considerManager) return false;
    const leagues = new Set(trial.filter(p => !engineIcon(p)).map(p => p.leagueId));
    const nations = new Set(trial.map(p => p.nationId));
    for (const leagueId of leagues) for (const nationId of nations) {
      if (performance.now() >= deadline) return false;
      if (delta(last, { leagueId, nationId }).totalChemistry >= minChemistry) return true;
    }
    return false;
  };
  const prepareDelta = (players: GeneratedPlayer[]) => prepareChemistryDelta(players.map(player =>
    ({ position: player.slotPosition, player })));
  if (canReachTarget(squad, prepareDelta(squad.slice(0, -1)))) return null;
  const unlockedIndices = squad.flatMap((player, index) => player.isLocked ? [] : [index]);
  const currentCost = squad.reduce((sum, player) => sum + player.price, 0);
  const maxSpecial = specialLimit(options);
  const legal = (players: GeneratedPlayer[]) => withinFemaleLimit(players, options)
    && withinConstraintBudget(players, spendingLimit, options)
    && withinCardLimits(players, options) && isNewSelectionValid(players, options)
    && players.filter(p => !p.isLocked && isSpecialCard(p)).length <= maxSpecial
    && new Set(players.map(p => p.playerKey)).size === players.length;
  const shortlist = (index: number, others: GeneratedPlayer[], budget: number, limit: number) => {
    const candidates: GeneratedPlayer[] = [];
    for (const player of rawPools[index] ?? []) {
      if (performance.now() >= deadline) break;
      if (!player.isLocked && player.id !== squad[index].id
        && player.slotPosition === squad[index].slotPosition && isPositionMatched(squad[index].slotPosition, player)
        && Number.isFinite(player.price) && player.price >= 0 && player.price <= budget
        && legal([...others, player])) candidates.push(player);
    }
    return candidates.sort((a, b) => b.metaScore - a.metaScore || a.price - b.price || a.id.localeCompare(b.id)).slice(0, limit);
  };
  let lastYield = performance.now();
  const reachesTarget = async (trial: GeneratedPlayer[], delta: ReturnType<typeof prepareChemistryDelta>) => {
    if (performance.now() - lastYield >= 8) {
      await new Promise(resolve => setTimeout(resolve, 0));
      lastYield = performance.now();
    }
    return performance.now() < deadline && canReachTarget(trial, delta);
  };
  for (const index of unlockedIndices) {
    if (performance.now() >= deadline) return null;
    const others = squad.filter((_, i) => i !== index);
    const budget = spendingLimit - (currentCost - squad[index].price);
    const delta = prepareDelta(others);
    for (const player of shortlist(index, others, budget, 60)) {
      if (performance.now() >= deadline || ++repairEvaluations > 1500) return null;
      const trial = squad.slice(); trial[index] = player;
      // Descending meta order selects the best successful card for this slot.
      if (await reachesTarget([...others, player], delta)) return trial;
    }
  }
  for (let a = 0; a < unlockedIndices.length; a++) {
    for (const j of unlockedIndices.slice(a + 1)) {
      if (performance.now() >= deadline) return null;
      const i = unlockedIndices[a];
      const others = squad.filter((_, index) => index !== i && index !== j);
      const budget = spendingLimit - (currentCost - squad[i].price - squad[j].price);
      const first = shortlist(i, others, budget, 20);
      const second = shortlist(j, others, budget, 20);
      const pairs = first.flatMap(left => second.filter(right => performance.now() < deadline && left.price + right.price <= budget
        && legal([...others, left, right])).map(right => ({ left, right })));
      pairs.sort((a, b) => (b.left.metaScore + b.right.metaScore) - (a.left.metaScore + a.right.metaScore));
      const deltas = new Map<string, ReturnType<typeof prepareChemistryDelta>>();
      for (const { left, right } of pairs) {
        if (performance.now() >= deadline || ++repairEvaluations > 1500) return null;
        if (!deltas.has(left.id)) deltas.set(left.id, prepareDelta([...others, left]));
        const trial = squad.slice(); trial[i] = left; trial[j] = right;
        if (await reachesTarget([...others, left, right], deltas.get(left.id)!)) return trial;
      }
    }
  }
  return null;
}

/** One cheapest-first pass using the shared remaining balance, without construction slot caps. */
export function refineCompletedSquad(
  squad: GeneratedPlayer[], remainingBudget: number, totalBudget: number,
  pool: GeneratedPlayer[], considerManager: boolean, minChemistryTarget = 33,
  options: AutoBuildOptions = {},
): { squad: GeneratedPlayer[]; remainingBudget: number } {
  const refinedSquad = [...squad];
  const initialChemistry = calculateSquadChemistry(squad, considerManager).totalChemistry;
  if (squad.length !== 11 || initialChemistry < minChemistryTarget) {
    return { squad: refinedSquad, remainingBudget };
  }
  const cost = squad.reduce((sum, player) => sum + player.price, 0);
  let currentRemaining = Math.max(0, Math.min(remainingBudget,
    totalBudget === 0 ? Infinity : totalBudget - cost));
  const chemistryFloor = Math.max(minChemistryTarget, initialChemistry);
  const excluded = new Set(normalizeExcludedCardVersionIds(options.excludedCardVersionIds));
  const ovrRange = validateSquadOvrRange(options.squadOvrRange);
  const maxSpecial = specialLimit(options);
  const positions = squad.map(player => player.slotPosition);
  const balancedStrikers = squad.filter(player => priorityGroup(player.slotPosition) === 'ST'
    && !player.isLocked && !(player.isOwned && player.price === 0)).length >= 2;
  const upgradeTargets = squad.map((player, index) => ({ player, index }))
    .filter(({ player }) => !player.isLocked)
    .sort((a, b) => a.player.price - b.player.price
      || getCardMetaScore(a.player, a.player.slotPosition) - getCardMetaScore(b.player, b.player.slotPosition));

  for (const { player, index } of upgradeTargets) {
    if (currentRemaining < 3000) break;
    const targetSlot = player.slotPosition;
    const maxAffordablePrice = player.price + currentRemaining;
    const others = refinedSquad.filter((_, i) => i !== index);
    const currentScore = getCardMetaScore(player, targetSlot);
    const candidates = pool.filter(candidate => {
      const card = candidate.card;
      return !candidate.isLocked && isPositionMatched(targetSlot, candidate)
        && (!balancedStrikers || totalBudget === 0 || priorityGroup(targetSlot) !== 'ST'
          || candidate.price <= strikerSlotBudget(targetSlot, totalBudget, positions, others))
        && !refinedSquad.some(p => p.id === candidate.id)
        && !others.some(p => p.playerKey === candidate.playerKey)
        && Number.isFinite(candidate.price) && candidate.price > player.price && candidate.price <= maxAffordablePrice
        && !excluded.has(getCardVersionId(card))
        && passesMarketPriceFilter(card, options)
        && card.overall != null && card.overall >= ovrRange.min && card.overall <= ovrRange.max
        && meetsRoleRequirement(card, targetSlot, options)
        && passesNewCandidateFilter(card, targetSlot, totalBudget, positions, { maxPriceCap: Infinity })
        && getCardMetaScore(candidate, targetSlot) > currentScore;
    }).sort((a, b) => getCardMetaScore(b, targetSlot) - getCardMetaScore(a, targetSlot)
      || a.price - b.price || a.id.localeCompare(b.id));

    for (const candidate of candidates) {
      const currentPlayer = refinedSquad[index];
      const candidateScore = getCardMetaScore(candidate, targetSlot);
      if (candidateScore <= getCardMetaScore(currentPlayer, targetSlot)) continue;
      const replacement = { ...candidate, slotPosition: targetSlot,
        metaScore: candidateScore };
      const trial = [...refinedSquad];
      trial[index] = replacement;
      if (!withinConstraintBudget(trial, totalBudget, options) || !withinFemaleLimit(trial, options) || !withinCardLimits(trial, options)
        || !isNewSelectionValid(trial, options)
        || trial.filter(p => !p.isLocked && (engineIcon(p) || isCardHero(p))).length > maxSpecial
        || calculateSquadChemistry(trial, considerManager).totalChemistry < chemistryFloor) continue;
      currentRemaining -= candidate.price - player.price;
      refinedSquad[index] = replacement;
      break; // Descending DB score guarantees the best legal upgrade for this slot.
    }
  }
  return { squad: refinedSquad, remainingBudget: currentRemaining };
}

/** Strictly stronger replacements at any affordable price; at most 12 accepted swaps. */
export function upgradeSquadToTargetBudgetRatio(
  squad: GeneratedPlayer[], totalBudget: number, candidatePools: Record<string, readonly GeneratedPlayer[]>,
  considerManager = true, options: AutoBuildOptions = {}, minChemistryTarget = 33, deadline = Infinity,
): GeneratedPlayer[] {
  if (!Number.isFinite(totalBudget) || totalBudget < 0 || squad.length !== 11
    || calculateSquadChemistry(squad, considerManager).totalChemistry < minChemistryTarget) return squad;
  let current = squad;
  const excluded = new Set(normalizeExcludedCardVersionIds(options.excludedCardVersionIds));
  const ovrRange = validateSquadOvrRange(options.squadOvrRange);
  const maxSpecial = specialLimit(options);
  const chemistryFloor = Math.max(minChemistryTarget, calculateSquadChemistry(squad, considerManager).totalChemistry);
  const selectionOrder = buildDynamicFillOrder(squad.map(p => ({ position: p.slotPosition })))
    .filter(slot => !squad.find(p => p.slotPosition === slot.position)!.isLocked).map(slot => slot.position);
  for (let pass = 0; pass < 12; pass++) {
    const cost = current.reduce((sum, player) => sum + player.price, 0);
    const remaining = totalBudget === 0 ? Infinity : totalBudget - cost;
    const targets = current.filter(player => !player.isLocked)
      .sort((a, b) => calculateMetaScore(a, a.slotPosition, totalBudget) - calculateMetaScore(b, b.slotPosition, totalBudget)
        || a.price - b.price);
    let replaced = false;
    for (const target of targets) {
      if (performance.now() >= deadline) return current;
      const position = target.slotPosition;
      const others = current.filter(player => player !== target);
      const targetScore = calculateMetaScore(target, position, totalBudget);
      const upgrades = (candidatePools[position] ?? []).filter(candidate => {
        const card = candidate.card;
        return candidate.slotPosition === position && candidate.id !== target.id
          && withinFemaleLimit([card], options) && passesMarketPriceFilter(card, options) && isPositionMatched(position, candidate)
          && candidate.price <= target.price + remaining
          && !others.some(player => player.playerKey === candidate.playerKey)
          && !excluded.has(getCardVersionId(card))
          && card.overall != null && card.overall >= ovrRange.min && card.overall <= ovrRange.max
          && meetsRoleRequirement(card, position, options)
          && passesNewCandidateFilter(card, position, totalBudget, squad.map(player => player.slotPosition),
            { maxPriceCap: Infinity })
          && calculateMetaScore(candidate, position, totalBudget) > targetScore;
      }).sort((a, b) => calculateMetaScore(b, position, totalBudget) - calculateMetaScore(a, position, totalBudget)
        || a.price - b.price || a.id.localeCompare(b.id)).slice(0, 175);
      for (const candidate of upgrades) {
        if (performance.now() >= deadline) return current;
        if (!isActiveLeagueCandidate(candidate, others)) continue;
        const trial = current.map(player => player === target ? candidate : player);
        if (!withinConstraintBudget(trial, totalBudget, options) || !withinCardLimits(trial, options) || !withinFemaleLimit(trial, options) || !isNewSelectionValid(trial, options) || !fitsAnchorBudgetCaps(trial, totalBudget, considerManager, options.allowVipRescue, options)
          || trial.filter(player => !player.isLocked && (engineIcon(player) || isCardHero(player))).length > maxSpecial
          || calculateSquadChemistry(trial, considerManager).totalChemistry < chemistryFloor) continue;
        current = trial;
        replaced = true;
        break;
      }
      if (replaced) break; // Recompute cost, affordability and weakest-slot order after every swap.
    }
    if (!replaced) break;
  }
  return current;
}


export interface EmptySlotRecommendationOptions extends AutoBuildOptions {
  affiliation?: { leagueId?: string; clubId?: string; nationId?: string };
  formation: string;
  slotPosition: string;
  totalBudget: number;
  slotMaxPrice?: number | null;
  sort?: 'meta_synergy' | 'instant_chem' | 'maintain_chem' | 'all_meta';
  mode?: 'empty' | 'replace';
  includeAcquisitionCards?: boolean;
  manager?: { leagueId?: string; nationId?: string } | null;
  considerManager?: boolean;
}

function sanitizeEmptySlotOptions(input: EmptySlotRecommendationOptions): EmptySlotRecommendationOptions {
  const source: any = input && typeof input === 'object' ? input : {};
  const layout = FORMATIONS.find(item => item.name === source.formation) ?? FORMATIONS[0];
  const storedSquad = source.currentSquad;
  const position = layout.slots.some(slot => slot.position === source.slotPosition) ? source.slotPosition
    : (source.mode === 'replace'
      ? layout.slots.find((slot, index) => (Array.isArray(storedSquad) ? storedSquad[index] : storedSquad?.[slot.position])?.card)?.position
      : layout.slots.find((slot, index) => !(Array.isArray(storedSquad) ? storedSquad[index] : storedSquad?.[slot.position])?.card)?.position)
      ?? layout.slots[0].position;
  const validId = (value: unknown) => (typeof value === 'string' || typeof value === 'number')
    && String(value).trim() !== '' && !['undefined', 'null', 'nan'].includes(String(value).trim().toLowerCase());
  const numeric = (value: unknown, min: number, max: number) => {
    const number = typeof value === 'number' ? value : Number(value);
    return Number.isFinite(number) && number >= min && number <= max ? number : null;
  };
  const sourceRange = source.squadOvrRange;
  let squadOvrRange = { min: 45, max: 99 };
  try { squadOvrRange = validateSquadOvrRange(sourceRange); } catch { /* Discard incompatible legacy bounds. */ }
  const affiliation = Object.fromEntries(['leagueId', 'clubId', 'nationId'].flatMap(key =>
    validId(source.affiliation?.[key]) ? [[key, String(source.affiliation[key])]] : []));
  const currentSquad = Array.isArray(source.currentSquad)
    ? source.currentSquad.map((entry: any) => entry && typeof entry === 'object' && entry.card && validId(getCardVersionId(entry.card)) ? entry : null)
    : source.currentSquad && typeof source.currentSquad === 'object'
      ? Object.fromEntries(Object.entries(source.currentSquad).map(([key, entry]: [string, any]) => [key,
        entry && typeof entry === 'object' && entry.card && validId(getCardVersionId(entry.card)) ? entry : null]))
      : {};
  const rawRequirements = source.slotRequirements && typeof source.slotRequirements === 'object' && !Array.isArray(source.slotRequirements)
    ? source.slotRequirements : {};
  const slotRequirements: Record<string, SlotRequirement> = {};
  for (const slot of layout.slots) {
    const raw = rawRequirements[slot.position];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const clean: SlotRequirement = {};
    for (const key of ['minSm', 'minWf', 'minSkillMoves', 'minWeakFoot'] as const) {
      const value = numeric(raw[key], 1, 5);
      if (Number.isInteger(value)) clean[key] = value!;
    }
    if (Array.isArray(raw.roles)) clean.roles = raw.roles.filter((role: any) => role && typeof role.name === 'string'
      && role.name.trim() && (role.minLevel === 1 || role.minLevel === 2)).map((role: any) => ({ name: role.name, minLevel: role.minLevel }));
    if (Array.isArray(raw.playstyles)) clean.playstyles = raw.playstyles.filter((item: any) => item && validId(item.id)
      && Number.isInteger(Number(item.id)) && Number(item.id) > 0
      && typeof item.name === 'string' && typeof item.isPlus === 'boolean')
      .map((item: any) => ({ id: Number(item.id), name: item.name, isPlus: item.isPlus }));
    if (raw.physical && typeof raw.physical === 'object' && !Array.isArray(raw.physical)) {
      const physical: any = {};
      const accelerations = new Set(['Explosive', 'Lengthy', 'Controlled']);
      const bodyTypes = new Set(['Lean Short', 'Lean Medium', 'Lean Tall', 'Average Short', 'Average Medium', 'Average Tall', 'Stocky Short', 'Stocky Medium', 'Stocky Tall', 'Unique']);
      if (Array.isArray(raw.physical.acceleTypes)) physical.acceleTypes = raw.physical.acceleTypes.filter((value: unknown) => accelerations.has(value as string));
      if (Array.isArray(raw.physical.bodyTypes)) physical.bodyTypes = raw.physical.bodyTypes.filter((value: unknown) => bodyTypes.has(value as string));
      if (['Left', 'Right'].includes(raw.physical.preferredFoot)) physical.preferredFoot = raw.physical.preferredFoot;
      if (['Male', 'Female'].includes(raw.physical.gender)) physical.gender = raw.physical.gender;
      for (const [key, min, max] of [['minHeight', 120, 230], ['maxHeight', 120, 230], ['minWeight', 35, 200], ['maxWeight', 35, 200]] as const) {
        const value = numeric(raw.physical[key], min, max); if (value != null) physical[key] = value;
      }
      if (physical.minHeight > physical.maxHeight) { delete physical.minHeight; delete physical.maxHeight; }
      if (physical.minWeight > physical.maxWeight) { delete physical.minWeight; delete physical.maxWeight; }
      if (Object.values(physical).some(value => Array.isArray(value) ? value.length > 0 : value !== '')) clean.physical = physical;
    }
    const statsSource = raw.detailedStats && typeof raw.detailedStats === 'object' && !Array.isArray(raw.detailedStats)
      ? raw.detailedStats : {};
    const detailedStats: any = {};
    for (const stat of STAT_KEYS) {
      const range = statsSource[stat]; if (!range || typeof range !== 'object' || Array.isArray(range)) continue;
      const bounds: any = {};
      for (const key of ['min', 'max']) {
        const value = numeric(range[key], 0, 99); if (Number.isInteger(value)) bounds[key] = value;
      }
      if (bounds.min != null && bounds.max != null && bounds.min > bounds.max) continue;
      if (Object.keys(bounds).length) detailedStats[stat] = bounds;
    }
    if (Object.keys(detailedStats).length) clean.detailedStats = detailedStats;
    if (Object.keys(clean).length) slotRequirements[slot.position] = clean;
  }
  let maxFemalePlayers: any = 'any';
  try { maxFemalePlayers = validateMaxFemalePlayers(source.maxFemalePlayers); } catch { /* Reset to the unrestricted default. */ }
  const cleanLimit = (value: unknown) => { try { return validateSpecialCardLimit(value as any); } catch { return null; } };
  const rawRange = source.squadOvrRange;
  if (rawRange && squadOvrRange.min === 45 && squadOvrRange.max === 99
    && (Number(rawRange.min) !== 45 || Number(rawRange.max) !== 99)) squadOvrRange = { min: 45, max: 99 };
  const sort = ['all_meta', 'meta_synergy', 'instant_chem', 'maintain_chem'].includes(source.sort) ? source.sort : undefined;
  const budget = numeric(source.totalBudget, 0, 1e12) ?? 0;
  const maxPrice = source.slotMaxPrice == null ? undefined : numeric(source.slotMaxPrice, 0, 1e12) ?? undefined;
  return {
    ...source, formation: layout.name, slotPosition: position, currentSquad,
    totalBudget: budget, slotMaxPrice: maxPrice, sort,
    mode: source.mode === 'replace' ? 'replace' : 'empty',
    affiliation, squadOvrRange, slotRequirements,
    excludedCardVersionIds: normalizeExcludedCardVersionIds(Array.isArray(source.excludedCardVersionIds) ? source.excludedCardVersionIds.filter(validId) : []),
    maxFemalePlayers, maxIcons: cleanLimit(source.maxIcons), maxHeroes: cleanLimit(source.maxHeroes),
    includeAcquisitionCards: typeof source.includeAcquisitionCards === 'boolean' ? source.includeAcquisitionCards : true,
    manager: source.manager && typeof source.manager === 'object' && !Array.isArray(source.manager) ? source.manager : null,
  } as EmptySlotRecommendationOptions;
}

export function getEmptySlotPriceCap(options: EmptySlotRecommendationOptions): number | null {
  if (options.slotMaxPrice != null) {
    const maxPrice = Number(options.slotMaxPrice);
    if (Number.isFinite(maxPrice) && maxPrice >= 0) return maxPrice;
  }
  if (Object.values(options.affiliation ?? {}).some(value => value != null && value !== '') || options.slotMaxPrice === null) return null;
  const totalBudget = Number(options.totalBudget);
  if (!Number.isFinite(totalBudget) || totalBudget <= 0) return null;
  const layout = FORMATIONS.find(item => item.name === options.formation);
  const entries = getNormalizedSquadArray(options.currentSquad, layout?.slots.length ?? 11, layout?.slots ?? []);
  const targetIndex = layout?.slots.findIndex(slot => slot.position === options.slotPosition);
  const spent = entries.filter((_, index) => index !== targetIndex).reduce((sum, entry) =>
    sum + (entry && !entry.isOwned ? getCardCoinPrice(rawEntryCard(entry)) : 0), 0);
  return Math.max(0, totalBudget - spent);
}

/** Compatibility entry point: empty-slot activation and ranking stay unchanged. */
export function getRecommendedPlayersForEmptySlot(
  supabase: SupabaseClient, options: EmptySlotRecommendationOptions, candidates?: any[], signal?: AbortSignal,
) {
  return getRecommendedPlayersForSlot(supabase, { ...options, mode: 'empty' }, candidates, signal);
}
export const getSlotRecommendationPriceCap = getEmptySlotPriceCap;
export type SlotRecommendationOptions = EmptySlotRecommendationOptions;

/** Shared DB, eligibility, chemistry and meta pipeline; independent of auto-build search. */
export async function getRecommendedPlayersForSlot(
  supabase: SupabaseClient, options: EmptySlotRecommendationOptions, candidates?: any[], signal?: AbortSignal,
) {
  options = sanitizeEmptySlotOptions(options);
  const layout = FORMATIONS.find(item => item.name === options.formation);
  if (!layout) throw new Error('Unsupported formation');
  const entries = getNormalizedSquadArray(options.currentSquad, layout.slots.length, layout.slots);
  const replacing = options.mode === 'replace';
  const targetIndex = layout.slots.findIndex(slot => slot.position === options.slotPosition);
  if (targetIndex < 0) throw new Error('Unsupported slot');
  const target = entries[targetIndex];
  const lockedCount = entries.filter((entry, index) => index !== targetIndex && entry?.card).length;
  const sort = options.sort ?? (replacing ? 'maintain_chem' : lockedCount ? 'meta_synergy' : 'all_meta');
  if (replacing ? !target?.card : (!lockedCount && sort !== 'all_meta')) return [];
  const considerManager = replacing && (options.considerManager ?? true);
  const fullSquad = entries.flatMap((entry, index) => {
    if (!entry) return [];
    const raw = rawEntryCard(entry);
    const player = prepareCandidate({ ...raw, price: raw.price ?? 0 }, layout.slots[index].position, false, entry.isOwned, true);
    return player ? [player] : [];
  });
  const current = fullSquad.filter(player => player.slotPosition !== options.slotPosition);
  const replacedId = target?.card ? getCardVersionId(target.card) : null;
  const affiliationActive = Object.values(options.affiliation ?? {}).some(Boolean);
  const cap = getEmptySlotPriceCap(options);
  const range = validateSquadOvrRange(options.squadOvrRange);
  const minOvr = Math.max(80, range.min, cap !== null && cap < 5000000 ? 0 : (!options.totalBudget || options.totalBudget >= 5000000 ? 85 : 0));
  const excluded = new Set(normalizeExcludedCardVersionIds(options.excludedCardVersionIds));
  if (!candidates) {
    const slotStats = slotRequirement(options.slotPosition, options)?.detailedStats;
    let query = supabase.from('card_versions')
      .select((activeStats(slotStats).length ? AUTO_BUILD_CANDIDATE_SELECT.replace('player_stats(', 'player_stats!inner(') : AUTO_BUILD_CANDIDATE_SELECT) + ', candidate_positions:card_positions!inner(positions!inner(name))')
      .eq('candidate_positions.positions.name', normalizeChemistryPosition(options.slotPosition));
    if (!affiliationActive) query = query.gte('overall', minOvr).lte('overall', range.max);
    // Acquisition costs are checked below; market price cannot bound this pool.
    query = applyAffiliationQuery(query, options.affiliation);
    if (options.maxFemalePlayers === 'exclude') query = query.or('gender.is.null,and(gender.not.ilike.*women*,gender.not.ilike.*female*)', { referencedTable: 'players' });
    const stars = slotRequirement(options.slotPosition, options);
    query = applyPhysicalRequirements(query, stars?.physical);
    query = applyStatQuery(query, slotStats);
    if (stars?.minSm ?? stars?.minSkillMoves) query = query.gte('sm', (stars.minSm ?? stars.minSkillMoves)!);
    if (stars?.minWf ?? stars?.minWeakFoot) query = query.gte('wf', (stars.minWf ?? stars.minWeakFoot)!);
    const usedIds = [...current.map(player => getCardVersionId(player.card)), replacedId].filter(Boolean);
    if (usedIds.length) query = query.not('id', 'in', `(${usedIds.join(',')})`);
    if (excluded.size) query = query.not('id', 'in', `(${[...excluded].join(',')})`);
    if (signal) query = query.abortSignal(signal);
    query = query.order('overall', { ascending: false }).order('id', { ascending: true });
    candidates = [];
    for (let offset = 0; ; offset += 300) {
      const { data, error } = await query.range(offset, offset + 299);
      if (error) throw error;
      candidates.push(...(data ?? []));
      if (!data || data.length < 300) break;
    }
  }
  const counts = linkCounts(current);
  const leagues = counts.league;
  const icons = current.filter(isCardIcon).length, heroes = current.filter(isCardHero).length;
  const dynamicMax = Math.min(5, 3 + icons + (heroes > 0 ? 1 : 0));
  const chemistryFor = (players: GeneratedPlayer[]) => replacing
    ? calculateSquadChemistry(players, considerManager, true)
    : { ...calculateChemistry(players.map(player => ({ position: player.slotPosition, player })), options.manager ?? null), manager: null };
  const baseline = chemistryFor(replacing ? fullSquad : current).totalChemistry;
  const deficits = getChemistryDeficits(current);
  const results = [];
  for (const card of candidates) {
    const acquisition = isAcquisitionCard(card);
    if (options.includeAcquisitionCards === false && (acquisition || !passesMarketPriceFilter(card, options))) continue;
    const pickerCard = { ...card, price: getPickerCost(card) };
    const candidate = prepareCandidate(pickerCard, options.slotPosition, false);
    if (!candidate || !isPositionMatched(options.slotPosition, candidate)
      || candidate.id === replacedId
      || !matchesAffiliation(card, options.affiliation)
      || current.some(p => isSamePlayer(p.card, card))
      || excluded.has(getCardVersionId(card)) || (!affiliationActive && !acquisition && !passesMarketPriceFilter(card, options))
      || (!affiliationActive && (card.overall < minOvr || card.overall > range.max)) || (cap !== null && getPickerCost(card) > cap)
      || !matchesSlotRequirements(card, slotRequirement(options.slotPosition, options), options.slotPosition)
      || (!affiliationActive && !passesNewCandidateFilter(pickerCard, options.slotPosition, cap !== null ? Math.max(1, cap) : options.totalBudget,
        layout.slots.map(s => s.position), { maxPriceCap: cap ?? Infinity, skipFullbackPriceRatio: true, allowAcquisitionCards: true }))) continue;
    const trial = [...current, candidate];
    // Recommendation limits count everyone already on the pitch.
    const limitPlayers = trial.map(p => ({ ...p, isLocked: false }));
    if (!withinFemaleLimit(limitPlayers, options) || (!affiliationActive && (!withinCardLimits(limitPlayers, options)
      || trial.filter(isSpecialCard).length > specialLimit(options)))) continue;
    const keys = linkKeys(candidate);
    const shares = (kind: LinkKind) => keys[kind] !== null && counts[kind].has(keys[kind]!);
    const chemistry = chemistryFor(trial);
    const allowed = isCardIcon(candidate) || shares('league') || shares('club')
      || (isCardHero(candidate) ? shares('nation')
        : shares('nation') && (leagues.size < dynamicMax || chemistry.playerChemMap[candidate.id] >= 2));
    if (!affiliationActive && sort !== 'all_meta' && !allowed) continue;
    const chemDelta = chemistry.totalChemistry - baseline;
    if (replacing && sort === 'maintain_chem' && chemDelta < 0) continue;
    const hitsDeficit = LINK_KINDS.some(kind => keys[kind] !== null && deficits[kind].has(keys[kind]!));
    if (!affiliationActive && sort === 'instant_chem' && chemDelta <= 0 && !hitsDeficit) continue;
    const calculatedMeta = pureMetaScore(candidate, options.slotPosition);
    const meta = Number.isFinite(calculatedMeta) ? calculatedMeta : 0;
    const link = LINK_KINDS.find(shares);
    const linkName = isCardIcon(candidate) ? 'ICON' : isCardHero(candidate) ? 'HERO'
      : link === 'club' ? relation(card.clubs).name ?? keys.club
      : link === 'league' ? relation(card.leagues).name ?? keys.league
      : link === 'nation' ? relation(relation(card.players).nations).name ?? keys.nation : '';
    const leagueLabel = isCardIcon(candidate) ? 'ICON' : isCardHero(candidate) ? 'HERO'
      : relation(card.leagues).name ?? card.league ?? keys.league ?? '';
    const newLeagueWarning = lockedCount > 0 && !isCardIcon(candidate) && !isCardHero(candidate)
      && !link && keys.league !== null && !leagues.has(keys.league) && leagues.size >= dynamicMax;
    results.push({ card, lockedCount, leagueLabel, newLeagueWarning, beforeChem: baseline, afterChem: chemistry.totalChemistry, bestManager: chemistry.manager, chemDelta, hitsDeficit, linkName, meta, metaScore: meta,
      score: meta + anchorSynergyScore(candidate, current) + (chemDelta > 0 ? chemDelta * 2 : replacing ? chemDelta * 1.5 : 0) });
  }
  return results.sort((a, b) => (sort === 'all_meta' ? b.meta - a.meta
    : sort === 'maintain_chem' && replacing ? b.meta - a.meta || b.chemDelta - a.chemDelta
    : sort === 'instant_chem'
    ? b.chemDelta - a.chemDelta || Number(b.hitsDeficit) - Number(a.hitsDeficit) || b.meta - a.meta
    : b.score - a.score) || (affiliationActive ? Number(b.card.overall) - Number(a.card.overall) : 0) || Number(a.card.price) - Number(b.card.price) || String(a.card.id).localeCompare(String(b.card.id))).slice(0, affiliationActive ? undefined : 40);
}
