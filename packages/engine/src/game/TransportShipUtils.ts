import { TileRef } from "@openfront/engine-api/game/GameMap";
import { UnitType } from "@openfront/engine-api/game/GameTypes";
import { SpatialQuery } from "../pathfinding/spatial/SpatialQuery";
import { Game, Player } from "./Game";

export function canBuildTransportShip(
  game: Game,
  player: Player,
  tile: TileRef,
): TileRef | false {
  if (
    player.unitCount(UnitType.TransportShip) >= game.config().boatMaxNumber()
  ) {
    return false;
  }

  const dst = targetTransportTile(game, player, tile);
  if (dst === null) {
    return false;
  }

  const other = game.owner(tile);
  if (other === player) {
    return false;
  }
  if (other.isPlayer() && !player.canAttackPlayer(other)) {
    return false;
  }

  const spatial = new SpatialQuery(game);
  return spatial.closestShoreByWater(player, dst) ?? false;
}

export function targetTransportTile(
  gm: Game,
  attacker: Player,
  tile: TileRef,
): TileRef | null {
  const spatial = new SpatialQuery(gm);
  // Only consider landing shores the attacker can actually reach by water, so a
  // shore facing a disconnected inland lake is never chosen as the target.
  return spatial.closestReachableShore(gm.owner(tile), attacker, tile);
}

export function bestShoreDeploymentSource(
  gm: Game,
  player: Player,
  dst: TileRef,
): TileRef | null {
  const spatial = new SpatialQuery(gm);
  return spatial.closestShoreByWater(player, dst);
}

/**
 * Where a Brush/Region selection that no land route reaches is landed by
 * boat: a selected shore tile of `targetSmallID`, the one nearest the player's
 * border that a boat can reach. Null when the selection touches the player's
 * land (an ordinary attack takes it) or no selected shore can be reached.
 * Ties go to the lower ref, so every client picks the same tile.
 */
export function selectAttackLanding(
  game: Game,
  player: Player,
  targetSmallID: number,
  tiles: readonly TileRef[],
): TileRef | null {
  const ownSmall = player.smallID();
  const shores: TileRef[] = [];
  for (const t of tiles) {
    if (!game.isValidRef(t) || game.ownerID(t) !== targetSmallID) continue;
    if (!game.isLand(t)) continue;
    let touchesOwner = false;
    for (const n of game.neighbors(t)) {
      if (game.ownerID(n) === ownSmall) {
        touchesOwner = true;
        break;
      }
    }
    if (touchesOwner) return null;
    if (game.isShore(t)) shores.push(t);
  }
  if (shores.length === 0) return null;

  // Distance to (a sample of) the player's border.
  const border: TileRef[] = [];
  player.borderTiles().forEach((b) => border.push(b));
  if (border.length === 0) return null;
  border.sort((a, b) => a - b);
  const step = Math.max(1, Math.floor(border.length / 200));
  const sample = border.filter((_, i) => i % step === 0);
  const dist = new Map<TileRef, number>();
  for (const s of shores) {
    let best = Infinity;
    for (const b of sample) best = Math.min(best, game.manhattanDist(s, b));
    dist.set(s, best);
  }
  shores.sort((a, b) => dist.get(a)! - dist.get(b)! || a - b);
  for (const s of shores.slice(0, 6)) {
    if (canBuildTransportShip(game, player, s) !== false) return s;
  }
  return null;
}
