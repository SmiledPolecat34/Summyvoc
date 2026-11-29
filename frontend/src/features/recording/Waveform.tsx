import { useEffect, useRef } from 'react';

/** Animated oscilloscope-style waveform driven by an AnalyserNode. */
export function Waveform({ analyser, active }: { analyser: AnalyserNode | null; active: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const ratio = window.devicePixelRatio || 1;
    const resize = () => {
      canvas.width = canvas.clientWidth * ratio;
      canvas.height = canvas.clientHeight * ratio;
    };
    resize();
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const data = new Uint8Array(new ArrayBuffer(analyser?.fftSize ?? 1024));
    const bars = 64;
    const history = new Array<number>(bars).fill(0);
    let raf = 0;
    let last = 0;
    const draw = (t: number) => {
      raf = requestAnimationFrame(draw);
      if (t - last < (reduce ? 200 : 40)) return;
      last = t;
      let peak = 0;
      if (analyser && active) {
        analyser.getByteTimeDomainData(data);
        for (const v of data) peak = Math.max(peak, Math.abs(v - 128) / 128);
      }
      history.push(peak);
      history.shift();
      const { width: w, height: h } = canvas;
      ctx.clearRect(0, 0, w, h);
      const style = getComputedStyle(canvas);
      ctx.fillStyle = style.getPropertyValue('--accent').trim() || '#0f766e';
      const bw = w / bars;
      history.forEach((v, i) => {
        const bh = Math.max(3 * ratio, Math.min(1, v * 2.4) * h);
        ctx.globalAlpha = 0.35 + 0.65 * (i / bars);
        ctx.beginPath();
        ctx.roundRect(i * bw + bw * 0.2, (h - bh) / 2, bw * 0.6, bh, bw * 0.3);
        ctx.fill();
      });
    };
    raf = requestAnimationFrame(draw);
    window.addEventListener('resize', resize);
    return () => { cancelAnimationFrame(raf); window.removeEventListener('resize', resize); };
  }, [analyser, active]);

  return <canvas ref={ref} role="img" aria-label="Forme d’onde du signal audio" className="my-4 h-20 w-full" />;
}
