// Lente do vidro (Liquid Glass) em toda peça `.vidro`: mapa de deslocamento pela lei de Snell aplicado como
// backdrop-filter: url(#filtro), com franja de cor fina na borda. Porte enxuto do runtime do DigiUrban.
// Só no Chromium (o app é Electron); no iPhone e no Firefox fica o desfoque do CSS.
import { buildDisplacementMap, clampRadius, supportsBackdropRefraction } from "./refracao";

const NS = "http://www.w3.org/2000/svg";
const CANAL = { R: "1 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1 0", G: "0 0 0 0 0 0 1 0 0 0 0 0 0 0 0 0 0 0 1 0", B: "0 0 0 0 0 0 0 0 0 0 0 0 1 0 0 0 0 0 1 0" };
const FORCA = 1.35;
const FRANJA = 0.035;
const AUMENTO = 0.08;

const fe = (tag: string, attrs: Record<string, string | number>) => {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  return n;
};

function criarFiltro(id: string, w: number, h: number, r: number): Element | null {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const cx = c.getContext("2d");
  if (!cx) return null;
  const bezel = Math.max(10, Math.min(40, Math.min(w, h) * 0.5));
  const pixels = buildDisplacementMap({ width: w, height: h, radius: r, bezel, magnify: AUMENTO });
  const img = cx.createImageData(w, h);
  img.data.set(pixels);
  cx.putImageData(img, 0, 0);
  const escala = Math.round(bezel * 0.95 * FORCA * 2);
  const f = fe("filter", { id, filterUnits: "userSpaceOnUse", primitiveUnits: "userSpaceOnUse", x: 0, y: 0, width: w, height: h, "color-interpolation-filters": "sRGB" });
  const entortar = (s: number, result: string) => fe("feDisplacementMap", { in: "b", in2: "m", scale: s, xChannelSelector: "R", yChannelSelector: "G", result });
  const canal = (de: "R" | "G" | "B") => fe("feColorMatrix", { in: `d${de}`, type: "matrix", values: CANAL[de], result: `c${de}` });
  const somar = (a: string, b: string, result: string) => fe("feComposite", { in: a, in2: b, operator: "arithmetic", k1: 0, k2: 1, k3: 1, k4: 0, result });
  f.append(
    fe("feGaussianBlur", { in: "SourceGraphic", stdDeviation: 0.6, edgeMode: "duplicate", result: "b" }),
    fe("feImage", { href: c.toDataURL(), x: 0, y: 0, width: w, height: h, preserveAspectRatio: "none", result: "m" }),
    // Vermelho entorta menos e azul mais: a franja de cor aparece só na borda.
    entortar(Math.round(escala * (1 - FRANJA)), "dR"),
    canal("R"),
    entortar(escala, "dG"),
    canal("G"),
    entortar(Math.round(escala * (1 + FRANJA)), "dB"),
    canal("B"),
    somar("cR", "cG", "rg"),
    somar("rg", "cB", "x"),
    fe("feColorMatrix", { in: "x", type: "saturate", values: 1.15 }),
  );
  return f;
}

/** Liga a lente na página inteira; peças novas e mudanças de tamanho entram sozinhas. Devolve a função que desliga. */
export function iniciarVidro(): () => void {
  const solido = matchMedia("(prefers-reduced-transparency: reduce)").matches;
  if (solido || !supportsBackdropRefraction(navigator as Navigator & { userAgentData?: { brands?: { brand: string }[] } })) return () => {};
  const raiz = fe("svg", { width: 0, height: 0, "aria-hidden": "true" }) as SVGSVGElement;
  raiz.style.cssText = "position:absolute;width:0;height:0;overflow:hidden;pointer-events:none";
  const defs = fe("defs", {});
  raiz.append(defs);
  document.body.append(raiz);
  const filtros = new Map<string, { id: string; no: Element }>();
  const observadas = new Set<HTMLElement>();
  let seq = 0;
  let agendado = 0;

  function varrer() {
    agendado = 0;
    const usados = new Set<string>();
    for (const el of observadas) if (!el.isConnected || !el.matches(".vidro")) (observadas.delete(el), tamanho.unobserve(el));
    for (const el of document.querySelectorAll<HTMLElement>(".vidro")) {
      if (!observadas.has(el)) (observadas.add(el), tamanho.observe(el));
      const w = Math.round(el.offsetWidth);
      const h = Math.round(el.offsetHeight);
      if (w < 8 || h < 8 || w * h > 1_200_000) continue;
      const r = clampRadius(parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0, w, h);
      const chave = `${w}x${h}r${Math.round(r)}`;
      usados.add(chave);
      if (el.dataset.lente === chave) continue;
      let f = filtros.get(chave);
      if (!f) {
        const id = `vidro-${++seq}`;
        const no = criarFiltro(id, w, h, r);
        if (!no) continue;
        defs.append(no);
        filtros.set(chave, (f = { id, no }));
      }
      el.style.setProperty("backdrop-filter", `url(#${f.id})`);
      el.dataset.lente = chave;
    }
    // Tamanho que ninguém usa mais (janela redimensionada): o filtro sai.
    for (const [chave, f] of filtros) if (!usados.has(chave)) (f.no.remove(), filtros.delete(chave));
  }
  const agendar = () => void (agendado ||= requestAnimationFrame(varrer));
  const tamanho = new ResizeObserver(agendar);
  const mudancas = new MutationObserver(agendar);
  mudancas.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
  agendar();
  return () => {
    mudancas.disconnect();
    tamanho.disconnect();
    cancelAnimationFrame(agendado);
    for (const el of observadas) {
      el.style.removeProperty("backdrop-filter");
      delete el.dataset.lente;
    }
    raiz.remove();
  };
}
