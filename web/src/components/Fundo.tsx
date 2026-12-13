import { useEffect, useRef } from "react";
import { oculta } from "@/lib/nucleo";

/** Fundo de todas as abas: três luzes, grade de pontos e o campo de estrelas, que sobe devagar. */
export function Fundo() {
  const ceu = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ceu.current!;
    const cx = c.getContext("2d")!;
    const parado = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const estrelas = Array.from({ length: 150 }, () => ({ x: Math.random(), y: Math.random(), v: 0.00003 + Math.random() * 0.0001, r: Math.random() * 1.1 + 0.2, a: Math.random() * 6 }));
    let id = 0;
    const quadro = () => {
      id = 0;
      const dpr = Math.min(2, devicePixelRatio || 1);
      const w = c.clientWidth;
      const h = c.clientHeight;
      if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) (c.width = Math.round(w * dpr)), (c.height = Math.round(h * dpr));
      cx.setTransform(dpr, 0, 0, dpr, 0, 0);
      cx.clearRect(0, 0, w, h);
      for (const p of estrelas) {
        p.y -= p.v;
        if (p.y < 0) p.y = 1;
        p.a += 0.004;
        cx.fillStyle = `rgba(210,225,255,${(0.12 + 0.3 * Math.abs(Math.sin(p.a))).toFixed(2)})`;
        cx.beginPath();
        cx.arc(p.x * w, p.y * h, p.r, 0, 6.283);
        cx.fill();
      }
      agendar();
    };
    const agendar = () => {
      if (!id && !parado && !oculta()) id = requestAnimationFrame(quadro);
    };
    const aoVoltar = () => (oculta() ? (cancelAnimationFrame(id), (id = 0)) : agendar());
    document.addEventListener("visibilitychange", aoVoltar);
    const ro = new ResizeObserver(() => parado && requestAnimationFrame(quadro));
    ro.observe(c);
    if (parado) requestAnimationFrame(quadro);
    else agendar();
    return () => {
      cancelAnimationFrame(id);
      id = -1;
      ro.disconnect();
      document.removeEventListener("visibilitychange", aoVoltar);
    };
  }, []);
  return (
    <div className="fundo" aria-hidden="true">
      <i />
      <i />
      <i />
      <canvas ref={ceu} />
    </div>
  );
}
