// The "What moved spend" ranking switch, shared by the Cost page and the Money/Overview card.
import { fmtMoney, fmtMoneyShort } from "../format";

export type MoverBy = "change" | "amount";
// The movers card ranks by the change or by the spend itself; the other figure stays beside each bar.
export function MoverBySwitch({ value, onChange }: { value: MoverBy; onChange: (v: MoverBy) => void }) {
  return (
    <div className="ws-actions grain-switch" role="group" aria-label="Rank by change or by amount">
      <button type="button" className={value === "change" ? "on" : ""} onClick={() => onChange("change")}>Change</button>
      <button type="button" className={value === "amount" ? "on" : ""} onClick={() => onChange("amount")}>Amount</button>
    </div>
  );
}
/** One mover bar: by change the bar is the change and the two amounts sit beside it; by amount the reverse. */
export function moverBar(by: MoverBy, g: { prev: number; cur: number; delta: number }) {
  const signed = `${g.delta >= 0 ? "+" : "−"}${fmtMoney(Math.abs(g.delta), 0)}`;
  return by === "amount"
    ? { value: g.cur, valueText: fmtMoney(g.cur, 0), share: `${signed} from ${fmtMoneyShort(g.prev)}`, tone: "c1" as const }
    : { value: g.delta, valueText: signed, share: `${fmtMoneyShort(g.prev)} → ${fmtMoneyShort(g.cur)}`, tone: g.delta >= 0 ? "c2" as const : "c3" as const };
}
