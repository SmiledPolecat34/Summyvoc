/** Shared vector identity: a speech bubble containing a voice waveform. */
export function BrandMark({ className = 'size-8' }: { className?: string }) {
  return <img src="/favicon.svg" alt="" aria-hidden="true" className={`shrink-0 ${className}`} />;
}

export function BrandLogo({ className = '', markClassName = 'size-8' }: { className?: string; markClassName?: string }) {
  return <span className={`inline-flex min-w-0 items-center gap-2.5 font-semibold tracking-tight ${className}`}><BrandMark className={markClassName} /><span>Summyvoc</span></span>;
}
