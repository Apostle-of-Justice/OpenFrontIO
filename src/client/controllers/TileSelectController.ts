/**
 * TileSelectController — the Brush and Region attack tools.
 *
 * Brush paints the exact tiles to take; Region adds a whole connected area of
 * one owner (nearest to your border first). Attack sends one select_attack
 * intent per owner, which takes only the selected tiles that connect to your
 * border, in a fixed order, at the fixed price from engine-lib/SelectAttack.
 * The normal click attack is untouched: the "Normal" tool turns this off.
 *
 * Drawing is a screen-space 2D canvas over the map (pointer-events: none),
 * the same approach as the warship drag rectangle.
 */

import { TileRef } from "@openfront/engine-api/game/GameMap";
import { Cell, UnitType } from "@openfront/engine-api/game/GameTypes";
import { renderTroops } from "@openfront/engine-lib/Format";
import {
  encodeSelectRuns,
  SELECT_ATTACK_MAX_SELECTION,
  selectAttackTilePrice,
  selectAttackTroopsToSend,
} from "@openfront/engine-lib/SelectAttack";
import { EventBus } from "@openfront/shared/EventBus";
import { Controller } from "../Controller";
import {
  DragEvent,
  MouseMoveEvent,
  TileSelectPointerEvent,
} from "../InputHandler";
import { TransformHandler } from "../TransformHandler";
import { SendSelectAttackIntentEvent } from "../Transport";
import { UIState } from "../UIState";
import { translateText } from "../Utils";
import { GameView, PlayerView } from "../view";

type Tool = "off" | "brush" | "region" | "erase";

interface Plan {
  /** Reachable tiles, in the order they connect outward from your border. */
  order: TileRef[];
  reach: Set<TileRef>;
  /** Reachable tiles per owner smallID (0 = wilderness). */
  groups: Map<number, TileRef[]>;
  groupCost: Map<number, number>;
  /** Selected tiles no land route reaches, per owner: a boat lands on them. */
  boatGroups: Map<number, TileRef[]>;
  boatCost: Map<number, number>;
  boatTiles: number;
  cost: number;
  afford: number;
}

const EMPTY_PLAN: Plan = {
  order: [],
  reach: new Set(),
  groups: new Map(),
  groupCost: new Map(),
  boatGroups: new Map(),
  boatCost: new Map(),
  boatTiles: 0,
  cost: 0,
  afford: 0,
};

// Region gives up past this many tiles of the clicked area (wilderness can be huge).
const REGION_SCAN_LIMIT = 300_000;

export class TileSelectController implements Controller {
  private tool: Tool = "off";
  private radius = 2;
  private selected = new Set<TileRef>();
  private plan: Plan = EMPTY_PLAN;
  private planDirty = true;
  private ticksSincePlan = 0;
  private full = false;

  private lastPaint: { x: number; y: number } | null = null;
  private lastPointer: { x: number; y: number } | null = null;
  private mouse: { x: number; y: number } | null = null;

  private panel: HTMLDivElement | null = null;
  private statusEl: HTMLDivElement | null = null;
  private attackBtn: HTMLButtonElement | null = null;
  private sizeEl: HTMLSpanElement | null = null;
  private sizeRow: HTMLDivElement | null = null;
  private toolBtns = new Map<Tool, HTMLButtonElement>();
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private raf = 0;
  private nbuf: TileRef[] = [0, 0, 0, 0];
  private nbuf2: TileRef[] = [0, 0, 0, 0];

  constructor(
    private game: GameView,
    private eventBus: EventBus,
    private uiState: UIState,
    private transformHandler: TransformHandler,
  ) {}

  init() {
    this.buildPanel();
    this.buildCanvas();
    this.eventBus.on(TileSelectPointerEvent, (e) => this.onPointer(e));
    this.eventBus.on(MouseMoveEvent, (e) => {
      this.mouse = { x: e.x, y: e.y };
    });
    const onKey = (e: KeyboardEvent) => this.onKey(e);
    window.addEventListener("keydown", onKey);
    const frame = () => {
      this.draw();
      this.raf = requestAnimationFrame(frame);
    };
    this.raf = requestAnimationFrame(frame);
    this.setTool("off");
    return () => {
      window.removeEventListener("keydown", onKey);
      cancelAnimationFrame(this.raf);
      this.panel?.remove();
      this.canvas?.remove();
      this.uiState.tileSelectActive = false;
    };
  }

  tick() {
    // Troops and borders move every tick; refresh the preview twice a second.
    if (this.selected.size === 0) return;
    if (++this.ticksSincePlan >= 5) this.planDirty = true;
    if (this.planDirty) this.updatePlan();
  }

  // ---- input ----

  private setTool(tool: Tool) {
    this.tool = tool;
    this.uiState.tileSelectActive = tool !== "off";
    for (const [t, b] of this.toolBtns) {
      const on = t === tool;
      b.style.background = on ? "rgba(59,130,246,0.85)" : "rgba(30,41,59,0.9)";
    }
    if (this.sizeRow) {
      this.sizeRow.style.display =
        tool === "brush" || tool === "erase" ? "flex" : "none";
    }
    if (tool === "off") this.clear();
    this.renderStatus();
  }

  private onKey(e: KeyboardEvent) {
    if (this.tool === "off") return;
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA"))
      return;
    if (e.key === "Escape") {
      if (this.selected.size > 0) this.clear();
      else this.setTool("off");
    } else if (e.key === "Enter") {
      e.preventDefault();
      this.launch();
    } else if (e.key === "[") {
      this.setRadius(this.radius - 1);
    } else if (e.key === "]") {
      this.setRadius(this.radius + 1);
    }
  }

  private setRadius(r: number) {
    this.radius = Math.max(0, Math.min(12, r));
    if (this.sizeEl) this.sizeEl.textContent = String(this.radius);
  }

  private onPointer(e: TileSelectPointerEvent) {
    if (this.tool === "off") return;
    if (this.tool === "region") {
      // Region picks on tap; a drag still pans the map.
      if (e.phase === "down") {
        this.lastPointer = { x: e.x, y: e.y };
      } else if (e.phase === "move" && this.lastPointer) {
        this.eventBus.emit(
          new DragEvent(e.x - this.lastPointer.x, e.y - this.lastPointer.y),
        );
        this.lastPointer = { x: e.x, y: e.y };
      } else if (e.phase === "up") {
        this.lastPointer = null;
        if (e.isTap) this.selectRegion(e.x, e.y, e.erase);
      }
      return;
    }
    const erase = this.tool === "erase" || e.erase;
    const w = this.transformHandler.screenToWorldCoordinatesFloat(e.x, e.y);
    if (e.phase === "down") {
      this.paintAt(w.x, w.y, erase);
      this.lastPaint = w;
    } else if (e.phase === "move") {
      const from = this.lastPaint ?? w;
      const steps = Math.max(
        1,
        Math.ceil(Math.hypot(w.x - from.x, w.y - from.y) / 0.75),
      );
      for (let i = 1; i <= steps; i++) {
        this.paintAt(
          from.x + ((w.x - from.x) * i) / steps,
          from.y + ((w.y - from.y) * i) / steps,
          erase,
        );
      }
      this.lastPaint = w;
    } else {
      this.lastPaint = null;
    }
  }

  // ---- selection ----

  private selectable(t: TileRef, mySmall: number): boolean {
    return (
      this.game.isLand(t) &&
      !this.game.isImpassable(t) &&
      this.game.ownerID(t) !== mySmall
    );
  }

  private add(t: TileRef): boolean {
    if (this.selected.has(t)) return true;
    if (this.selected.size >= SELECT_ATTACK_MAX_SELECTION) {
      this.full = true;
      return false;
    }
    this.selected.add(t);
    return true;
  }

  private paintAt(wx: number, wy: number, erase: boolean) {
    const me = this.game.myPlayer();
    if (!me) return;
    const mySmall = me.smallID();
    const cx = Math.floor(wx);
    const cy = Math.floor(wy);
    const r = this.radius;
    const r2 = (r + 0.5) * (r + 0.5);
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (dx * dx + dy * dy > r2) continue;
        const x = cx + dx;
        const y = cy + dy;
        if (!this.game.isValidCoord(x, y)) continue;
        const t = this.game.ref(x, y);
        if (erase) {
          this.selected.delete(t);
        } else if (this.selectable(t, mySmall)) {
          if (!this.add(t)) break;
        }
      }
    }
    if (erase) this.full = false;
    this.planDirty = true;
    this.updatePlan();
  }

  private selectRegion(sx: number, sy: number, erase: boolean) {
    const me = this.game.myPlayer();
    if (!me) return;
    const mySmall = me.smallID();
    const cell = this.transformHandler.screenToWorldCoordinates(sx, sy);
    if (!this.game.isValidCoord(cell.x, cell.y)) return;
    const start = this.game.ref(cell.x, cell.y);
    if (!this.selectable(start, mySmall)) return;
    const owner = this.game.ownerID(start);

    // The connected area of that owner around the click.
    const area = new Set<TileRef>([start]);
    const queue: TileRef[] = [start];
    for (let h = 0; h < queue.length && area.size < REGION_SCAN_LIMIT; h++) {
      const n = this.game.neighbors4(queue[h], this.nbuf);
      for (let i = 0; i < n; i++) {
        const k = this.nbuf[i];
        if (
          !area.has(k) &&
          this.game.isLand(k) &&
          !this.game.isImpassable(k) &&
          this.game.ownerID(k) === owner
        ) {
          area.add(k);
          queue.push(k);
        }
      }
    }

    if (erase) {
      for (const t of area) this.selected.delete(t);
      this.full = false;
    } else {
      // Fill outward from the part touching your border, so a capped
      // selection is the part you can actually reach.
      const seeds = queue.filter((t) => this.touchesOwner(t, mySmall));
      const order = seeds.length > 0 ? seeds : [start];
      const seen = new Set<TileRef>(order);
      for (let h = 0; h < order.length; h++) {
        if (!this.add(order[h])) break;
        const n = this.game.neighbors4(order[h], this.nbuf);
        for (let i = 0; i < n; i++) {
          const k = this.nbuf[i];
          if (area.has(k) && !seen.has(k)) {
            seen.add(k);
            order.push(k);
          }
        }
      }
    }
    this.planDirty = true;
    this.updatePlan();
  }

  private touchesOwner(t: TileRef, smallID: number): boolean {
    const n = this.game.neighbors4(t, this.nbuf2);
    for (let i = 0; i < n; i++) {
      if (this.game.ownerID(this.nbuf2[i]) === smallID) return true;
    }
    return false;
  }

  private clear() {
    this.selected.clear();
    this.full = false;
    this.plan = EMPTY_PLAN;
    this.planDirty = false;
    this.renderStatus();
  }

  // ---- preview ----

  private updatePlan() {
    this.planDirty = false;
    this.ticksSincePlan = 0;
    const me = this.game.myPlayer();
    if (!me || this.selected.size === 0) {
      this.plan = EMPTY_PLAN;
      this.renderStatus();
      return;
    }
    const mySmall = me.smallID();
    for (const t of this.selected) {
      if (this.game.ownerID(t) === mySmall) this.selected.delete(t);
    }

    // Owner smallID -> the defender (null for wilderness); allies and
    // teammates are left out, since they can't be attacked.
    const attackable = new Map<number, PlayerView | null>();
    const friendly = new Set<number>();
    const canTake = (ownerID: number): boolean => {
      if (!attackable.has(ownerID) && !friendly.has(ownerID)) {
        const o = this.game.playerBySmallID(ownerID);
        if (!o.isPlayer()) attackable.set(ownerID, null);
        else if (me.isFriendly(o as PlayerView)) friendly.add(ownerID);
        else attackable.set(ownerID, o as PlayerView);
      }
      return attackable.has(ownerID);
    };

    // Same rule as the engine: start from selected tiles touching you, then
    // spread only through selected tiles of the same owner.
    const reach = new Set<TileRef>();
    const order: TileRef[] = [];
    for (const t of [...this.selected].sort((a, b) => a - b)) {
      if (canTake(this.game.ownerID(t)) && this.touchesOwner(t, mySmall)) {
        reach.add(t);
        order.push(t);
      }
    }
    for (let h = 0; h < order.length; h++) {
      const t = order[h];
      const owner = this.game.ownerID(t);
      const n = this.game.neighbors4(t, this.nbuf);
      for (let i = 0; i < n; i++) {
        const k = this.nbuf[i];
        if (
          this.selected.has(k) &&
          !reach.has(k) &&
          this.game.ownerID(k) === owner
        ) {
          reach.add(k);
          order.push(k);
        }
      }
    }

    // The rest, across water: per owner, the selected tiles no land route
    // reaches go by boat, if any of them is on a shore. The engine picks the
    // landing tile and the attack spreads from it through the selection.
    const boatGroups = new Map<number, TileRef[]>();
    for (const t of [...this.selected].sort((a, b) => a - b)) {
      if (reach.has(t)) continue;
      const owner = this.game.ownerID(t);
      if (!canTake(owner) || !this.game.isLand(t)) continue;
      if (!boatGroups.has(owner)) boatGroups.set(owner, []);
      boatGroups.get(owner)!.push(t);
    }
    let boatTiles = 0;
    for (const [owner, tiles] of [...boatGroups]) {
      if (!tiles.some((t) => this.game.isShore(t))) {
        boatGroups.delete(owner);
        continue;
      }
      boatTiles += tiles.length;
      for (const t of tiles) {
        reach.add(t);
        order.push(t);
      }
    }

    const groups = new Map<number, TileRef[]>();
    const groupCost = new Map<number, number>();
    const boatCost = new Map<number, number>();
    const range = this.game.config().defensePostRange();
    let cost = 0;
    let afford = 0;
    const have = me.troops();
    const landCount = order.length - boatTiles;
    for (const [i, t] of order.entries()) {
      const ownerID = this.game.ownerID(t);
      const def = attackable.get(ownerID) ?? null;
      const price = selectAttackTilePrice(
        this.game.terrainType(t),
        me.type(),
        def === null
          ? null
          : {
              type: def.type(),
              troops: def.troops(),
              numTiles: def.numTilesOwned(),
            },
        def !== null &&
          this.game.hasUnitNearby(t, range, UnitType.DefensePost, def.id()),
      );
      cost += price;
      if (cost <= have) afford++;
      if (i >= landCount) {
        boatCost.set(ownerID, (boatCost.get(ownerID) ?? 0) + price);
        continue;
      }
      if (!groups.has(ownerID)) groups.set(ownerID, []);
      groups.get(ownerID)!.push(t);
      groupCost.set(ownerID, (groupCost.get(ownerID) ?? 0) + price);
    }
    this.plan = {
      order,
      reach,
      groups,
      groupCost,
      boatGroups,
      boatCost,
      boatTiles,
      cost,
      afford,
    };
    this.renderStatus();
  }

  private launch() {
    const me = this.game.myPlayer();
    if (!me || this.game.inSpawnPhase()) return;
    this.updatePlan();
    if (this.plan.order.length === 0) return;
    let left = Math.floor(me.troops());
    const width = this.game.width();
    const sends: [number, TileRef[], number][] = [
      ...[...this.plan.groups].map(
        ([o, tiles]): [number, TileRef[], number] => [
          o,
          tiles,
          this.plan.groupCost.get(o) ?? 0,
        ],
      ),
      ...[...this.plan.boatGroups].map(
        ([o, tiles]): [number, TileRef[], number] => [
          o,
          tiles,
          this.plan.boatCost.get(o) ?? 0,
        ],
      ),
    ];
    for (const [ownerID, tiles, groupCost] of sends) {
      if (left < 1) break;
      const send = Math.min(left, selectAttackTroopsToSend(groupCost));
      left -= send;
      const owner = this.game.playerBySmallID(ownerID);
      const targetID = owner.isPlayer() ? (owner as PlayerView).id() : null;
      const chunks = encodeSelectRuns(tiles, width);
      const total = tiles.length;
      for (const runs of chunks) {
        let n = 0;
        for (let i = 1; i < runs.length; i += 2) n += runs[i];
        const troops = Math.floor((send * n) / total);
        if (troops < 1) continue;
        this.eventBus.emit(
          new SendSelectAttackIntentEvent(targetID, troops, runs),
        );
      }
    }
    this.clear();
  }

  // ---- UI ----

  private renderStatus() {
    if (!this.statusEl || !this.attackBtn) return;
    const me = this.game.myPlayer();
    const p = this.plan;
    if (this.tool === "off") {
      this.statusEl.textContent = "";
      this.statusEl.style.display = "none";
      this.attackBtn.style.display = "none";
      return;
    }
    this.statusEl.style.display = "block";
    this.attackBtn.style.display = "block";
    if (this.selected.size === 0) {
      this.statusEl.textContent = translateText(
        "select_attack.nothing_selected",
      );
      this.attackBtn.disabled = true;
      this.attackBtn.style.opacity = "0.5";
      return;
    }
    const lines = [
      translateText("select_attack.summary", {
        reach: p.order.length,
        cost: renderTroops(p.cost),
        have: renderTroops(me?.troops() ?? 0),
      }),
    ];
    if (p.boatTiles > 0) {
      lines.push(
        translateText("select_attack.by_boat", { count: p.boatTiles }),
      );
    }
    const unreachable = this.selected.size - p.order.length;
    if (unreachable > 0) {
      lines.push(
        translateText("select_attack.unreachable", { count: unreachable }),
      );
    }
    if (p.afford < p.order.length) {
      lines.push(translateText("select_attack.short", { afford: p.afford }));
    }
    if (this.full) {
      lines.push(
        translateText("select_attack.too_many", {
          max: SELECT_ATTACK_MAX_SELECTION,
        }),
      );
    }
    this.statusEl.textContent = lines.join(" ");
    const ok = p.order.length > 0 && !this.game.inSpawnPhase();
    this.attackBtn.disabled = !ok;
    this.attackBtn.style.opacity = ok ? "1" : "0.5";
  }

  private button(label: string, onClick: () => void): HTMLButtonElement {
    const b = document.createElement("button");
    b.textContent = label;
    b.style.cssText =
      "padding:4px 8px;border-radius:6px;border:1px solid rgba(148,163,184,0.4);" +
      "background:rgba(30,41,59,0.9);color:#fff;font-size:13px;cursor:pointer;min-height:30px";
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      onClick();
    });
    return b;
  }

  private buildPanel() {
    const panel = document.createElement("div");
    panel.id = "select-attack-panel";
    panel.style.cssText =
      "position:fixed;left:10px;top:50%;transform:translateY(-50%);z-index:40;" +
      "background:rgba(15,23,42,0.85);color:#fff;border-radius:10px;padding:8px;" +
      "font-size:13px;width:220px;display:flex;flex-direction:column;gap:6px;" +
      "pointer-events:auto;box-shadow:0 4px 14px rgba(0,0,0,0.4)";
    for (const ev of ["pointerdown", "wheel", "contextmenu"]) {
      panel.addEventListener(ev, (e) => e.stopPropagation());
    }

    const title = document.createElement("div");
    title.textContent = translateText("select_attack.title");
    title.style.fontWeight = "700";
    panel.appendChild(title);

    const tools = document.createElement("div");
    tools.style.cssText = "display:flex;flex-wrap:wrap;gap:4px";
    const names: [Tool, string][] = [
      ["off", "select_attack.normal"],
      ["brush", "select_attack.brush"],
      ["region", "select_attack.region"],
      ["erase", "select_attack.erase"],
    ];
    for (const [tool, key] of names) {
      const b = this.button(translateText(key), () => this.setTool(tool));
      b.dataset.tool = tool;
      this.toolBtns.set(tool, b);
      tools.appendChild(b);
    }
    panel.appendChild(tools);

    const sizeRow = document.createElement("div");
    sizeRow.style.cssText = "display:flex;align-items:center;gap:6px";
    const sizeLabel = document.createElement("span");
    sizeLabel.textContent = translateText("select_attack.brush_size");
    const minus = this.button("−", () => this.setRadius(this.radius - 1));
    const plus = this.button("+", () => this.setRadius(this.radius + 1));
    this.sizeEl = document.createElement("span");
    this.sizeEl.textContent = String(this.radius);
    const clear = this.button(translateText("select_attack.clear"), () =>
      this.clear(),
    );
    sizeRow.append(sizeLabel, minus, this.sizeEl, plus, clear);
    this.sizeRow = sizeRow;
    panel.appendChild(sizeRow);

    this.statusEl = document.createElement("div");
    this.statusEl.style.cssText = "line-height:1.35;color:#e2e8f0";
    panel.appendChild(this.statusEl);

    this.attackBtn = this.button(translateText("select_attack.attack"), () =>
      this.launch(),
    );
    this.attackBtn.id = "select-attack-go";
    this.attackBtn.style.background = "rgba(220,38,38,0.9)";
    this.attackBtn.style.fontWeight = "700";
    panel.appendChild(this.attackBtn);

    const hint = document.createElement("div");
    hint.textContent = translateText("select_attack.hint");
    hint.style.cssText = "font-size:11px;color:#94a3b8;line-height:1.3";
    panel.appendChild(hint);

    document.body.appendChild(panel);
    this.panel = panel;
  }

  private buildCanvas() {
    const c = document.createElement("canvas");
    c.id = "select-attack-overlay";
    c.style.cssText =
      "position:fixed;left:0;top:0;width:100vw;height:100vh;pointer-events:none;z-index:20";
    document.body.appendChild(c);
    this.canvas = c;
    this.ctx = c.getContext("2d");
  }

  private draw() {
    const c = this.canvas;
    const ctx = this.ctx;
    if (!c || !ctx) return;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(window.innerWidth * dpr);
    const h = Math.round(window.innerHeight * dpr);
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (this.tool === "off") return;
    ctx.scale(dpr, dpr);

    const size = this.transformHandler.scale;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const pad = Math.max(0.5, size * 0.08);
    for (const t of this.selected) {
      const p = this.transformHandler.worldToScreenCoordinates(
        new Cell(this.game.x(t), this.game.y(t)),
      );
      if (p.x < -size || p.y < -size || p.x > vw || p.y > vh) continue;
      ctx.fillStyle = this.plan.reach.has(t)
        ? "rgba(250,204,21,0.55)"
        : "rgba(148,163,184,0.45)";
      ctx.fillRect(p.x + pad, p.y + pad, size - 2 * pad, size - 2 * pad);
    }

    if ((this.tool === "brush" || this.tool === "erase") && this.mouse) {
      ctx.strokeStyle =
        this.tool === "erase"
          ? "rgba(248,113,113,0.9)"
          : "rgba(250,204,21,0.9)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(
        this.mouse.x,
        this.mouse.y,
        Math.max(2, (this.radius + 0.5) * size),
        0,
        Math.PI * 2,
      );
      ctx.stroke();
    }
  }
}
