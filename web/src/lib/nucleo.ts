// Núcleo do Fuseco em canvas: nuvem de partículas, anel com marcações e as linhas até os projetos com os dados correndo.
// Partículas brancas e lentas em espera; vermelhas ouvindo, roxas pensando e verdes falando, movidas pelo nível do som.
import type { Provedor } from "../../../src/tipos";

/** Janela minimizada ou na bandeja: o app do Windows marca data-oculta (a página nunca fica "hidden" lá). */
export const oculta = () => document.hidden || document.documentElement.hasAttribute("data-oculta");

export type EstadoNucleo = "espera" | "ouvindo" | "pensando" | "falando";
export interface DadosNucleo {
  estado: EstadoNucleo;
  cx: number;
  cy: number;
  r: number;
  /** Projetos em órbita; no celular, só os que o dono arrastou. ias: as do projeto; ativas: as que trabalham agora. */
  linhas: { x: number; y: number; ias: Provedor[]; ativas: Provedor[] }[];
  suave?: boolean; // desliza até o lugar novo em vez de pular (abrir o projeto, começar a conversa)
  tom?: Provedor; // em espera, a cor da IA que trabalha
}
/** Onde tudo está neste quadro: quem desenha os cartões por cima segue o mesmo movimento. */
export type Lugar = Pick<DadosNucleo, "cx" | "cy" | "r"> & { pontos: { x: number; y: number }[] };

const COR: Record<EstadoNucleo, [number, number, number]> = { espera: [240, 244, 255], ouvindo: [255, 77, 77], pensando: [169, 139, 255], falando: [62, 224, 143] };
export const COR_IA: Record<Provedor, string> = { claude: "232,134,95", codex: "47,211,160", antigravity: "125,179,255" };
const N = 1700;
const BALDES = 14; // partículas com transparência parecida num caminho só: 14 preenchimentos por quadro, não 1700

const PARTICULAS = Array.from({ length: N }, (_, i) => {
  const y = 1 - (2 * (i + 0.5)) / N;
  const r = Math.sqrt(1 - y * y);
  const a = i * 2.399963; // espiral de Fibonacci: pontos espalhados por igual na esfera
  return { x: Math.cos(a) * r, y, z: Math.sin(a) * r, s: Math.random() * 6.28, k: 0.6 + Math.random() * 0.8 };
});

export function criarNucleo(canvas: HTMLCanvasElement, nivel: (estado: EstadoNucleo, t: number) => number, aoMover?: (l: Lugar) => void) {
  const cx = canvas.getContext("2d")!;
  const parado = matchMedia("(prefers-reduced-motion: reduce)");
  let d: DadosNucleo = { estado: "espera", cx: 0, cy: 0, r: 0, linhas: [] };
  const cor: [number, number, number] = [...COR.espera];
  let amp = 0;
  let giro = 0;
  let quadroId = 0;
  let W = 0;
  let H = 0;
  let dpr = 1;
  let lugar: Lugar | undefined;
  let antes = 0;
  /** Luzes que vão do centro à IA (tarefa saindo) ou voltam dela (resultado chegando). */
  let pulsos: { k: number; ia: Provedor; sai: boolean; ini: number }[] = [];
  let agoraMs = 0;
  const DURA = 950;

  /** Um passo na direção do lugar pedido, igual em qualquer taxa de quadros. */
  function andar(ms: number): Lugar {
    const passo = d.suave && lugar && !parado.matches ? 1 - Math.exp(-Math.min(0.05, (ms - antes) / 1000) * 6) : 1;
    antes = ms;
    const ir = (de: number, ate: number) => (Math.abs(ate - de) < 0.3 ? ate : de + (ate - de) * passo);
    const l = lugar ?? { cx: d.cx, cy: d.cy, r: d.suave ? d.r * 0.35 : d.r, pontos: [] }; // entra crescendo
    lugar = {
      cx: ir(l.cx, d.cx),
      cy: ir(l.cy, d.cy),
      r: ir(l.r, d.r),
      pontos: d.linhas.map((p, i) => ({ x: ir(l.pontos[i]?.x ?? (d.suave ? d.cx : p.x), p.x), y: ir(l.pontos[i]?.y ?? (d.suave ? d.cy : p.y), p.y) })),
    };
    aoMover?.(lugar);
    return lugar;
  }

  function tamanho() {
    dpr = Math.min(2, devicePixelRatio || 1);
    W = canvas.clientWidth;
    H = canvas.clientHeight;
    const w = Math.round(W * dpr);
    const h = Math.round(H * dpr);
    if (canvas.width !== w || canvas.height !== h) (canvas.width = w), (canvas.height = h);
  }

  function desenhar(ms: number) {
    const t = ms / 1000;
    agoraMs = ms;
    const { estado: s } = d;
    if (d.r <= 0) return;
    const { cx: CX, cy: CY, r: R, pontos } = andar(ms);
    const tom = s === "espera" && d.tom ? COR_IA[d.tom].split(",").map(Number) : COR[s];
    for (let i = 0; i < 3; i++) cor[i] += (tom[i] - cor[i]) * 0.08;
    const som = s === "ouvindo" || s === "falando";
    const alvo = som ? 0.18 + 0.82 * nivel(s, t) : s === "pensando" ? 0.18 + 0.05 * Math.sin(t * 3) : d.tom ? 0.22 : 0.05;
    // Sobe rápido com o som e desce devagar, como um medidor.
    amp += (alvo - amp) * (som ? (alvo > amp ? 0.4 : 0.15) : 0.05);
    giro += s === "pensando" ? 0.018 : s === "espera" ? 0.0035 : 0.006;
    cx.setTransform(dpr, 0, 0, dpr, 0, 0);
    cx.clearRect(0, 0, W, H);
    cx.globalCompositeOperation = "source-over";
    const RH = R * 1.45; // anel

    // Linhas da borda do anel até cada projeto, com uma luz por IA correndo para o centro. Trabalhando, ela corre mais e deixa rastro.
    for (const [k, linha] of d.linhas.entries()) {
      const p = { ...linha, ...pontos[k] };
      const dx = p.x - CX;
      const dy = p.y - CY;
      const dist = Math.hypot(dx, dy) || 1;
      if (dist < RH + 20) continue; // cartão arrastado para cima do anel: não há linha a mostrar
      const sx = CX + (dx / dist) * (RH + 20);
      const sy = CY + (dy / dist) * (RH + 20);
      cx.strokeStyle = `rgba(255,255,255,${p.ias.length ? 0.14 : 0.05})`;
      cx.lineWidth = 1;
      cx.beginPath();
      cx.moveTo(sx, sy);
      cx.lineTo(p.x, p.y);
      cx.stroke();
      p.ias.forEach((ia, j) => {
        const ativa = p.ativas.includes(ia);
        const passo = t * 0.3 + j / p.ias.length + k * 0.37;
        cx.shadowColor = `rgb(${COR_IA[ia]})`;
        // Duas voltas no tempo de uma, e quatro pontos menores atrás: dá para ver de longe quem trabalha.
        for (let c = ativa ? 4 : 0; c >= 0; c--) {
          const f = ((ativa ? passo * 2 : passo) % 1) - c * 0.035;
          if (f < 0) continue;
          cx.fillStyle = `rgba(${COR_IA[ia]},${(0.95 - c * 0.2).toFixed(2)})`;
          cx.shadowBlur = c ? 0 : 12;
          cx.beginPath();
          cx.arc(p.x + (sx - p.x) * f, p.y + (sy - p.y) * f, 2.3 - c * 0.35 + (ativa ? 0.5 : 0), 0, 6.283);
          cx.fill();
        }
        cx.shadowBlur = 0;
      });
      // Pulsos desta linha: um cometa na cor da IA, maior que as luzes de sempre.
      for (const pu of pulsos) {
        if (pu.k !== k) continue;
        const f0 = (ms - pu.ini) / DURA;
        cx.shadowColor = `rgb(${COR_IA[pu.ia]})`;
        for (let c = 7; c >= 0; c--) {
          const f = Math.min(1, Math.max(0, f0 - c * 0.04));
          const ff = 1 - (1 - f) ** 2;
          const [ax, ay, bx, by] = pu.sai ? [sx, sy, p.x, p.y] : [p.x, p.y, sx, sy];
          cx.fillStyle = `rgba(${COR_IA[pu.ia]},${(1 - c * 0.12).toFixed(2)})`;
          cx.shadowBlur = c ? 0 : 20;
          cx.beginPath();
          cx.arc(ax + (bx - ax) * ff, ay + (by - ay) * ff, 4.2 - c * 0.42, 0, 6.283);
          cx.fill();
        }
        cx.shadowBlur = 0;
      }
    }
    // Resultado chegou ao centro: a esfera acende.
    for (const pu of pulsos) if (!pu.sai && ms - pu.ini > DURA * 0.95 && ms - pu.ini < DURA * 0.95 + 40) amp = Math.min(1, amp + 0.35);
    pulsos = pulsos.filter((pu) => ms - pu.ini < DURA * 1.4);

    // Anel com três arcos girando e 96 marcações.
    const rgb = `${cor[0] | 0},${cor[1] | 0},${cor[2] | 0}`;
    cx.lineWidth = 1;
    cx.strokeStyle = `rgba(${rgb},.14)`;
    cx.beginPath();
    cx.arc(CX, CY, RH, 0, 6.283);
    cx.stroke();
    cx.lineWidth = 2;
    cx.strokeStyle = `rgba(${rgb},${(0.3 + amp * 0.55).toFixed(2)})`;
    for (let k = 0; k < 3; k++) {
      const a0 = t * (s === "pensando" ? 1.2 : 0.22) + k * 2.094;
      cx.beginPath();
      cx.arc(CX, CY, RH, a0, a0 + 0.5 + amp * 0.7);
      cx.stroke();
    }
    cx.lineWidth = 1;
    cx.strokeStyle = `rgba(${rgb},.22)`;
    cx.beginPath();
    for (let k = 0; k < 96; k++) {
      const a = (k / 96) * 6.283 - t * 0.06;
      const l = k % 8 ? 3 : 8;
      cx.moveTo(CX + Math.cos(a) * (RH + 6), CY + Math.sin(a) * (RH + 6));
      cx.lineTo(CX + Math.cos(a) * (RH + 6 + l), CY + Math.sin(a) * (RH + 6 + l));
    }
    cx.stroke();

    // Partículas na esfera girando, agrupadas pela transparência.
    cx.globalCompositeOperation = "lighter";
    const cs = Math.cos(giro);
    const sn = Math.sin(giro);
    const tl = Math.cos(0.35);
    const tls = Math.sin(0.35);
    const baldes: Path2D[] = [];
    const tam = (s === "espera" ? 0.75 : 0.85 + amp * 0.9) * (R / 120) ** 0.5;
    for (const p of PARTICULAS) {
      const onda = s === "espera" ? 0.07 * Math.sin(t * 0.9 * p.k + p.s + p.y * 3) : amp * 0.32 * Math.sin(t * 6 * p.k + p.s + p.y * 4) + amp * 0.06;
      let x = p.x * (1 + onda);
      const y = p.y * (1 + onda);
      let z = p.z * (1 + onda);
      if (s === "pensando") {
        const g = 0.12 * Math.sin(t * 2 + p.y * 6);
        x += g * p.z;
        z -= g * p.x;
      }
      const x1 = x * cs - z * sn;
      const z1 = x * sn + z * cs;
      const y1 = y * tl - z1 * tls;
      const z2 = y * tls + z1 * tl;
      const f = 2.2 / (2.2 + z2);
      const a = Math.max(0.06, (1 - z2) / 2) * (s === "espera" ? 0.55 : 0.6 + amp * 0.6);
      const b = Math.min(BALDES - 1, Math.floor(a * BALDES));
      const px = CX + x1 * R * f;
      const py = CY + y1 * R * f;
      const raio = tam * f;
      const caminho = (baldes[b] ??= new Path2D());
      caminho.moveTo(px + raio, py);
      caminho.arc(px, py, raio, 0, 6.283);
    }
    baldes.forEach((caminho, b) => {
      cx.fillStyle = `rgba(${rgb},${((b + 0.5) / BALDES).toFixed(3)})`;
      cx.fill(caminho);
    });
    const g = cx.createRadialGradient(CX, CY, 0, CX, CY, R * 1.4);
    g.addColorStop(0, `rgba(${rgb},${(0.08 + amp * 0.16).toFixed(3)})`);
    g.addColorStop(1, "rgba(0,0,0,0)");
    cx.fillStyle = g;
    cx.fillRect(CX - R * 1.5, CY - R * 1.5, R * 3, R * 3);
  }

  // Um desenho por quadro; parado com a janela oculta (minimizada ou na bandeja) ou com movimento reduzido.
  function quadro(ms: number) {
    quadroId = 0;
    desenhar(ms);
    agendar();
  }
  function agendar() {
    if (!quadroId && !parado.matches && !oculta()) quadroId = requestAnimationFrame(quadro);
  }
  const aoVoltar = () => (oculta() ? (cancelAnimationFrame(quadroId), (quadroId = 0)) : agendar());
  document.addEventListener("visibilitychange", aoVoltar);

  return {
    /** Tarefa saindo do Fuseco para a IA da linha k (sai), ou o resultado dela voltando. */
    pulsar(k: number, ia: Provedor, sai: boolean) {
      if (parado.matches) return;
      pulsos.push({ k, ia, sai, ini: agoraMs || performance.now() });
      agendar();
    },
    atualizar(novo: DadosNucleo) {
      d = novo;
      tamanho();
      if (parado.matches) {
        // Sem movimento: chega à cor do estado de uma vez e desenha um quadro.
        COR[d.estado].forEach((v, i) => (cor[i] = v));
        requestAnimationFrame(desenhar);
      } else agendar();
    },
    parar() {
      cancelAnimationFrame(quadroId);
      quadroId = -1;
      document.removeEventListener("visibilitychange", aoVoltar);
    },
  };
}
