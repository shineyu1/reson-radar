import { getStatusLabel } from '../lib/admin-labels';
import { useI18n } from '../lib/i18n';
import type { AdminOrderRow } from '../types/api';

interface AdminOrdersTabProps {
  orders: AdminOrderRow[];
  busyId: string | null;
  onVerify: (orderId: string) => void;
}

export function AdminOrdersTab({ orders, busyId, onVerify }: AdminOrdersTabProps) {
  const { lang, pick } = useI18n();

  return (
    <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
      <div className="px-4 py-2.5 border-b border-[var(--border-soft)] text-sm font-bold text-[var(--ink)]">
        {pick('BEpusdt USD 收款订单', 'BEpusdt USD Orders')} ({orders.length})
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="bg-[var(--surface-sub)] border-b border-[var(--border-soft)] text-2xs text-[var(--muted)]">
              <th className="py-2 px-3">{pick('订单号', 'Order ID')}</th>
              <th className="py-2 px-3">{pick('套餐', 'Plan')}</th>
              <th className="py-2 px-3">{pick('通道', 'Rail')}</th>
              <th className="py-2 px-3">{pick('金额 (USD)', 'Amount (USD)')}</th>
              <th className="py-2 px-3">{pick('状态', 'Status')}</th>
              <th className="py-2 px-3">{pick('操作', 'Action')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border-soft)]">
            {orders.map((o) => (
              <tr key={o.order_id}>
                <td className="py-2 px-3 mono-num text-[var(--ink)]">{o.order_id}</td>
                <td className="py-2 px-3 font-semibold">{o.plan_tier}</td>
                <td className="py-2 px-3 mono-num">{o.chain_code}</td>
                <td className="py-2 px-3 mono-num font-bold">${o.actual_amount}</td>
                <td className="py-2 px-3">{getStatusLabel(o.status, lang)}</td>
                <td className="py-2 px-3">
                  {o.status === 'pending' && (
                    <button
                      type="button"
                      disabled={busyId === o.order_id}
                      onClick={() => onVerify(o.order_id)}
                      className="h-6 px-2 rounded bg-[var(--green-soft)] text-[var(--green)] font-bold text-2xs"
                    >
                      {pick('人工核销', 'Verify')}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
