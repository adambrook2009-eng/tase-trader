import { useEffect, useRef, useState } from 'react';
import { fmtPrice } from '../lib/format';

/** Price that briefly flashes green/red when it ticks up/down. */
export function PriceCell({ value, decimals = 2, className = '' }: { value: number | null; decimals?: number; className?: string }) {
  const prev = useRef(value);
  const [flash, setFlash] = useState('');

  useEffect(() => {
    if (value !== null && prev.current !== null && value !== prev.current) {
      setFlash(value > prev.current ? 'flash-up' : 'flash-down');
      const t = setTimeout(() => setFlash(''), 600);
      prev.current = value;
      return () => clearTimeout(t);
    }
    prev.current = value;
    return undefined;
  }, [value]);

  return <span className={`mono ${flash} ${className}`}>{fmtPrice(value, decimals)}</span>;
}
