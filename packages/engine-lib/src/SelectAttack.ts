import { PlayerType, TerrainType } from "@openfront/engine-api/game/GameTypes";

/**
 * Select attacks (Brush and Region): the player picks exact tiles and the
 * attack takes only those, in a fixed order, at a fixed price per tile. The
 * price lives here so the engine charges exactly what the client previews.
 */

/** Most row runs one select-attack intent carries (2 numbers each, schema max 500). */
export const SELECT_ATTACK_MAX_RUNS_PER_INTENT = 250;
/** Most tiles the client lets a player select at once. */
export const SELECT_ATTACK_MAX_SELECTION = 3000;

/**
 * Packs tiles into row runs, flat [firstTile, length, ...], split into one
 * list per intent. A very scattered selection needs more than one intent;
 * each becomes its own attack.
 */
export function encodeSelectRuns(
  tiles: readonly number[],
  width: number,
): number[][] {
  const sorted = [...tiles].sort((a, b) => a - b);
  const runs: [number, number][] = [];
  for (const t of sorted) {
    const last = runs[runs.length - 1];
    if (
      last !== undefined &&
      last[0] + last[1] === t &&
      Math.floor(last[0] / width) === Math.floor(t / width)
    ) {
      last[1]++;
    } else {
      runs.push([t, 1]);
    }
  }
  const intents: number[][] = [];
  for (let i = 0; i < runs.length; i += SELECT_ATTACK_MAX_RUNS_PER_INTENT) {
    intents.push(
      runs.slice(i, i + SELECT_ATTACK_MAX_RUNS_PER_INTENT).flat(),
    );
  }
  return intents;
}

/** Unpacks row runs, dropping any that leave their row or the map. */
export function decodeSelectRuns(
  runs: readonly number[],
  width: number,
  height: number,
): number[] {
  const tiles: number[] = [];
  const numTiles = width * height;
  for (let i = 0; i + 1 < runs.length; i += 2) {
    const start = runs[i];
    const len = runs[i + 1];
    if (start >= numTiles || len < 1 || (start % width) + len > width) {
      continue;
    }
    for (let k = 0; k < len; k++) tiles.push(start + k);
  }
  return tiles;
}

// Matches EngineConfig.defensePostDefenseBonus.
const DEFENSE_POST_PRICE_MULT = 5;
// Matches EngineConfig's BOT_DEFENDER_LOSS_MULT.
const BOT_DEFENDER_PRICE_MULT = 0.7;
// The normal attack's loss at an even fight (defender army = attack stack).
const PRICE_BASE = 0.463;
const PRICE_PER_DENSITY = 0.0039;

function terrainMag(terrain: TerrainType): number {
  switch (terrain) {
    case TerrainType.Plains:
      return 80;
    case TerrainType.Highland:
      return 100;
    case TerrainType.Mountain:
      return 120;
    default:
      return 0;
  }
}

export interface SelectAttackDefender {
  type: PlayerType;
  troops: number;
  numTiles: number;
}

/** Troops it costs the attacker to take one selected tile. */
export function selectAttackTilePrice(
  terrain: TerrainType,
  attackerType: PlayerType,
  defender: SelectAttackDefender | null,
  nearDefensePost: boolean,
): number {
  let mag = terrainMag(terrain);
  if (defender === null) {
    return mag / (attackerType === PlayerType.Bot ? 10 : 5);
  }
  if (nearDefensePost) mag *= DEFENSE_POST_PRICE_MULT;
  if (
    (attackerType === PlayerType.Human || attackerType === PlayerType.Nation) &&
    defender.type === PlayerType.Bot
  ) {
    mag *= BOT_DEFENDER_PRICE_MULT;
  }
  const density = defender.troops / Math.max(1, defender.numTiles);
  return mag * (PRICE_BASE + PRICE_PER_DENSITY * density);
}

/** Troops to send for a selection priced at `cost`: a small margin, since the defender's army moves while the attack runs. Unspent troops come back. */
export function selectAttackTroopsToSend(cost: number): number {
  return Math.ceil(cost * 1.05) + 5;
}
