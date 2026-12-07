import { TileRef } from "@openfront/engine-api/game/GameMap";
import { PlayerInfo, PlayerType } from "@openfront/engine-api/game/GameTypes";
import { StampedIntent } from "@openfront/engine-api/Schemas";
import { encodeSelectRuns } from "@openfront/engine-lib/SelectAttack";
import { AttackExecution } from "@openfront/engine/execution/AttackExecution";
import { Executor } from "@openfront/engine/execution/ExecutionManager";
import { TransportShipExecution } from "@openfront/engine/execution/TransportShipExecution";
import { Game, Player } from "@openfront/engine/game/Game";
import { selectAttackLanding } from "@openfront/engine/game/TransportShipUtils";
import { setup } from "./util/Setup";

// ocean_and_land: land at x <= 7, open water, and a small island at x >= 14.
describe("Select attack across water (boat)", () => {
  let game: Game;
  let attacker: Player;
  let defender: Player;

  beforeEach(async () => {
    game = await setup("ocean_and_land", { instantBuild: true }, [
      new PlayerInfo(
        "attacker",
        PlayerType.Human,
        "attacker_client",
        "attacker_id",
      ),
      new PlayerInfo("defender", PlayerType.Human, null, "defender_id"),
    ]);
    attacker = game.player("attacker_id");
    defender = game.player("defender_id");
    game.map().forEachTile((tile) => {
      if (!game.map().isLand(tile)) return;
      (game.x(tile) <= 7 ? attacker : defender).conquer(tile);
    });
    while (game.inSpawnPhase()) game.executeNextTick();
    for (let i = 0; i < 400 && !attacker.canAttackPlayer(defender); i++) {
      game.executeNextTick();
    }
    expect(attacker.canAttackPlayer(defender)).toBe(true);
    attacker.setTroops(100_000);
    defender.setTroops(1_000);
  });

  function islandTiles(): TileRef[] {
    return [...defender.tiles()].sort((a, b) => a - b);
  }

  test("lands on a selected shore tile when no land route exists", () => {
    const sel = islandTiles().slice(0, 4);
    const landing = selectAttackLanding(
      game,
      attacker,
      defender.smallID(),
      sel,
    );
    expect(landing).not.toBeNull();
    expect(sel).toContain(landing);
  });

  test("no boat when the selection touches your land", () => {
    // A defender tile next to the attacker's coast.
    const coast = [...attacker.borderTiles()].find((t) => game.isShore(t))!;
    const n = game.neighbors(coast).find((t) => game.isLand(t));
    if (n === undefined) return;
    defender.conquer(n);
    expect(
      selectAttackLanding(game, attacker, defender.smallID(), [n]),
    ).toBeNull();
  });

  test("the boat lands in the selection and attacks only those tiles", () => {
    const sel = islandTiles().slice(0, 3);
    const landing = selectAttackLanding(
      game,
      attacker,
      defender.smallID(),
      sel,
    );
    expect(landing).not.toBeNull();
    const spy = vi.spyOn(game, "addExecution");
    game.addExecution(
      new TransportShipExecution(attacker, landing!, 20_000, sel),
    );
    for (let i = 0; i < 300; i++) {
      game.executeNextTick();
      if (spy.mock.calls.some((c) => c[0] instanceof AttackExecution)) break;
    }
    const attack = spy.mock.calls
      .map((c) => c[0])
      .find((e) => e instanceof AttackExecution) as AttackExecution;
    expect(attack).toBeDefined();
    expect(game.owner(landing!)).toBe(attacker);
    // The attack it starts keeps to the selection.
    const allowed = [...(attack["allowed"] as Set<TileRef>)];
    for (const t of allowed) expect(sel).toContain(t);
    for (let i = 0; i < 100; i++) game.executeNextTick();
    for (const t of sel) expect(game.owner(t)).toBe(attacker);
  });

  test("a select_attack intent across water becomes a boat", () => {
    const sel = islandTiles().slice(0, 3);
    const exec = new Executor(game, "game_id", undefined).createExec({
      type: "select_attack",
      clientID: "attacker_client",
      targetID: defender.id(),
      troops: 5_000,
      runs: encodeSelectRuns(sel, game.width())[0],
    } as StampedIntent);
    expect(exec).toBeInstanceOf(TransportShipExecution);
  });
});
