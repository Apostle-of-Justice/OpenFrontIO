import { TileRef } from "@openfront/engine-api/game/GameMap";
import { PlayerInfo, PlayerType } from "@openfront/engine-api/game/GameTypes";
import {
  decodeSelectRuns,
  encodeSelectRuns,
  selectAttackTilePrice,
} from "@openfront/engine-lib/SelectAttack";
import { AttackExecution } from "@openfront/engine/execution/AttackExecution";
import { SpawnExecution } from "@openfront/engine/execution/SpawnExecution";
import { Game, Player } from "@openfront/engine/game/Game";
import { setup } from "./util/Setup";

let game: Game;
let attacker: Player;
let defender: Player;

// Attacker holds x 0..9, defender x 10..29, rows 0..19 of the plains map.
async function build(): Promise<void> {
  game = await setup("plains", { infiniteGold: true, instantBuild: true });
  const a = new PlayerInfo("attacker", PlayerType.Human, null, "attacker_id");
  const d = new PlayerInfo("defender", PlayerType.Human, null, "defender_id");
  game.addPlayer(a);
  game.addPlayer(d);
  game.addExecution(
    new SpawnExecution("game_id", game.player(a.id).info(), game.ref(4, 10)),
    new SpawnExecution("game_id", game.player(d.id).info(), game.ref(20, 10)),
  );
  game.executeNextTick();
  game.executeNextTick();
  attacker = game.player(a.id);
  defender = game.player(d.id);
  for (let y = 0; y < 20; y++) {
    for (let x = 0; x < 30; x++) {
      const t = game.ref(x, y);
      const want = x < 10 ? attacker : defender;
      if (game.owner(t) !== want) want.conquer(t);
    }
  }
  // Past spawn immunity.
  for (let i = 0; i < 400 && !attacker.canAttackPlayer(defender); i++) {
    game.executeNextTick();
  }
  expect(attacker.canAttackPlayer(defender)).toBe(true);
}

function run(maxTicks = 500) {
  for (let i = 0; i < maxTicks; i++) {
    game.executeNextTick();
    if (attacker.outgoingAttacks().length === 0) return;
  }
}

function rect(x0: number, y0: number, x1: number, y1: number): TileRef[] {
  const out: TileRef[] = [];
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) out.push(game.ref(x, y));
  }
  return out;
}

function owned(p: Player): TileRef[] {
  return [...p.tiles()].sort((a, b) => a - b);
}

describe("Select attack (Brush / Region)", () => {
  beforeEach(build);

  test("takes exactly the selected tiles and nothing else", () => {
    attacker.addTroops(100_000);
    const before = new Set(attacker.tiles());
    const sel = rect(10, 5, 12, 8); // touches the attacker's edge at x=9
    game.addExecution(
      new AttackExecution(50_000, attacker, defender.id(), null, true, sel),
    );
    run();
    const gained = owned(attacker).filter((t) => !before.has(t));
    expect(gained.sort((a, b) => a - b)).toEqual(
      [...sel].sort((a, b) => a - b),
    );
  });

  test("ignores selected tiles that don't connect to the border", () => {
    attacker.addTroops(100_000);
    const linked = rect(10, 2, 11, 3);
    const island = rect(20, 15, 21, 16); // deep inside the defender
    game.addExecution(
      new AttackExecution(50_000, attacker, defender.id(), null, true, [
        ...linked,
        ...island,
      ]),
    );
    run();
    for (const t of linked) expect(game.owner(t)).toBe(attacker);
    for (const t of island) expect(game.owner(t)).toBe(defender);
  });

  test("returns unspent troops when done", () => {
    const sent = 50_000;
    attacker.addTroops(sent);
    const start = attacker.troops();
    const sel = rect(10, 0, 10, 1);
    const price = sel.length * 1000; // far more than two tiles cost
    expect(price).toBeLessThan(sent);
    game.addExecution(
      new AttackExecution(sent, attacker, defender.id(), null, true, sel),
    );
    run();
    for (const t of sel) expect(game.owner(t)).toBe(attacker);
    // Regen adds troops each tick, so the attacker ends above start - price.
    expect(attacker.troops()).toBeGreaterThan(start - price);
  });

  test("stops when the troops run out", () => {
    const price = selectAttackTilePrice(
      game.terrainType(game.ref(10, 0)),
      PlayerType.Human,
      {
        type: PlayerType.Human,
        troops: defender.troops(),
        numTiles: defender.numTilesOwned(),
      },
      false,
    );
    attacker.addTroops(10_000);
    const sel = rect(10, 0, 19, 19);
    // Enough for about three tiles.
    game.addExecution(
      new AttackExecution(
        price * 3.5,
        attacker,
        defender.id(),
        null,
        true,
        sel,
      ),
    );
    const before = attacker.numTilesOwned();
    run();
    const taken = attacker.numTilesOwned() - before;
    expect(taken).toBeGreaterThanOrEqual(2);
    expect(taken).toBeLessThanOrEqual(4);
  });

  test("is deterministic: the same selection falls the same way", async () => {
    const result = async () => {
      await build();
      attacker.addTroops(100_000);
      const sel = rect(10, 0, 25, 19).filter((_, i) => i % 3 !== 0);
      game.addExecution(
        new AttackExecution(3_000, attacker, defender.id(), null, true, sel),
      );
      run();
      return owned(attacker);
    };
    const first = await result();
    const second = await result();
    expect(second).toEqual(first);
  });

  test("a normal attack on the same target doesn't absorb it", () => {
    attacker.addTroops(100_000);
    const sel = rect(10, 5, 11, 6);
    game.addExecution(
      new AttackExecution(20_000, attacker, defender.id(), null, true, sel),
    );
    game.executeNextTick();
    game.addExecution(new AttackExecution(1_000, attacker, defender.id()));
    game.executeNextTick();
    const selective = attacker.outgoingAttacks().filter((a) => a.selective());
    // Either still running or already done, but never merged away early.
    if (selective.length === 0) {
      for (const t of sel) expect(game.owner(t)).toBe(attacker);
    } else {
      expect(selective[0].troops()).toBeGreaterThan(1_000);
    }
  });
});

describe("select attack row runs", () => {
  test("round-trips tiles through row runs", () => {
    const width = 10;
    const tiles = [3, 4, 5, 9, 10, 11, 42, 0];
    const intents = encodeSelectRuns(tiles, width);
    expect(intents).toHaveLength(1);
    // 9 and 10 are on different rows, so they are separate runs.
    expect(intents[0]).toEqual([0, 1, 3, 3, 9, 1, 10, 2, 42, 1]);
    expect(decodeSelectRuns(intents[0], width, 10)).toEqual(
      [...tiles].sort((a, b) => a - b),
    );
  });

  test("drops runs that leave their row or the map", () => {
    expect(decodeSelectRuns([8, 5, 200, 1, 20, 2], 10, 10)).toEqual([20, 21]);
  });
});
