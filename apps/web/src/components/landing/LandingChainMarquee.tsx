import { ChainIcon } from '../ChainIcon';
import type { NavTab } from '../../types/api';

interface LandingChainMarqueeProps {
  label: string;
  onEnterWorkspace: (tab?: NavTab) => void;
}

const FEATURED_CHAINS = [
  { slug: 'hyperevm', name: 'HyperEVM' },
  { slug: 'monad', name: 'Monad' },
  { slug: 'solana', name: 'Solana' },
  { slug: 'base', name: 'Base' },
  { slug: 'arbitrum', name: 'Arbitrum' },
  { slug: 'bsc', name: 'BSC' },
  { slug: 'zero', name: 'Zero' },
  { slug: 'ink', name: 'Ink' },
  { slug: 'sui', name: 'Sui' },
  { slug: 'aptos', name: 'Aptos' },
  { slug: 'ethereum', name: 'Ethereum' },
  { slug: 'giwa', name: 'GIWA' },
  { slug: 'robinhood', name: 'Robinhood' },
  { slug: 'optimism', name: 'Optimism' },
  { slug: 'megaeth', name: 'MegaETH' },
  { slug: 'xlayer', name: 'X Layer' },
  { slug: 'berachain', name: 'Berachain' },
  { slug: 'polygon', name: 'Polygon' },
  { slug: 'starknet', name: 'Starknet' },
  { slug: 'mantle', name: 'Mantle' },
  { slug: 'plasma', name: 'Plasma' },
  { slug: 'ton', name: 'TON' },
];

export function LandingChainMarquee({ label, onEnterWorkspace }: LandingChainMarqueeProps) {
  const doubled = [...FEATURED_CHAINS, ...FEATURED_CHAINS];

  return (
    <div
      data-testid="landing-chain-marquee"
      className="mt-12 sm:mt-14 max-w-[1120px] mx-auto"
    >
      <p className="text-center text-[13px] text-[var(--muted)] mb-5 m-0">{label}</p>
      <div
        className="ar-marquee-group relative overflow-hidden py-1"
        style={{
          WebkitMaskImage:
            'linear-gradient(90deg, transparent 0%, #000 8%, #000 92%, transparent 100%)',
          maskImage:
            'linear-gradient(90deg, transparent 0%, #000 8%, #000 92%, transparent 100%)',
        }}
      >
        <div className="ar-marquee-track flex items-center gap-3">
          {doubled.map((chain, i) => (
            <button
              key={`${chain.slug}-${i}`}
              type="button"
              onClick={() => onEnterWorkspace('discover')}
              className="group h-9 px-3.5 rounded-full border border-[var(--border-soft)] bg-[var(--surface)]/75 hover:border-[var(--brand-border)] hover:bg-[var(--surface)] inline-flex items-center gap-2 shrink-0 ar-ease"
            >
              <ChainIcon slug={chain.slug} name={chain.name} size={18} />
              <span className="text-[13px] font-medium text-[var(--ink-2)] group-hover:text-[var(--ink)] whitespace-nowrap">
                {chain.name}
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
