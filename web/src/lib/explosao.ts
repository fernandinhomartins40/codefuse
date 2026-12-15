// O plano em partículas: a esfera do Fuseco explode e cada pedaço dela vira uma tarefa. Todas as partículas têm uma casa
// (um nó ou um caminho) e uma mola que as leva até lá; mudar de plano ou de estado só muda a casa.
import type { Provedor } from "../../../src/tipos";
import { COR_IA, oculta } from "./nucleo";
import { curva, type Desenho, type EstadoVisual, type Lugar } from "./fluxograma";

export interface Origem {
  cx: number;
  cy: number;
  r: number;
  tom?: Provedor;
}
export interface Cena {
  desenho: Desenho;
  tarefas: Map<string, { estado: EstadoVisual; ia?: Provedor }>;
  aceso?: Set<string>; // com uma tarefa ou uma IA em foco, o resto apaga
}
type Cor = [number, number, number];
interface Particula {
  x: number;
  y: number;
  vx: number;
  vy: number;
  ux: number; // lugar na esfera do nó
  uy: number;
  uz: number;
  s: number;
  k: number;
  no: string; // "" é o Fuseco; "~n" é o caminho n
  u: number; // posição no caminho
  espera: number; // quanto voa solta antes de a mola puxar
}
interface Bola {
  cor: Cor;
  luz: number;
  estado: EstadoVisual | "fuseco";
  mudou: number;
}

const N = 1900;
const NO_CENTRO = 440; // o Fuseco, maior que as tarefas
const NO_CAMINHO = 16;
const BRANCO: Cor = [240, 244, 255];
const AVISO: Cor = [255, 174, 66];
const BALDES = 6;
// A volta para a conversa: as partículas se juntam no meio da tela com as cores das tarefas, depois a bola desliza
// até o lugar da esfera e as cores viram a da IA que trabalha.
const JUNTA = 650;
const VIAJA = 800;
const suave = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2);
const rgbDe = (ia?: Provedor): Cor => (ia ? (COR_IA[ia].split(",").map(Number) as Cor) : BRANCO);
const bezier = (c: [number, number][], u: number): [number, number] => {
  const v = 1 - u;
  const [a, b, d, e] = [v * v * v, 3 * v * v * u, 3 * v * u * u, u * u * u];
  return [a * c[0][0] + b * c[1][0] + d * c[2][0] + e * c[3][0], a * c[0][1] + b * c[1][1] + d * c[2][1] + e * c[3][1]];
};

export function criarExplosao(canvas: HTMLCanvasElement, origem: Origem, rolagem: () => { x: number; y: number }, janela: () => { topo: number; pe: number; rola: boolean }) {
  const cx = canvas.getContext("2d")!;
  const parado = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const ini = performance.now();
  let cena: Cena | undefined;
  let caminhos: [number, number][][] = [];
  let arranjo = ""; // quais nós e caminhos existem: muda, as partículas se redistribuem
  let quadroId = 0;
  let antes = 0;
  let fim: { ini: number; pronto: () => void; juntou?: boolean } | undefined;
  let ondas: { x: number; y: number; ini: number; cor: Cor; ate: number }[] = [];
  const bolas = new Map<string, Bola>();
  // Nasce no desenho da esfera que estava na tela.
  const particulas: Particula[] = Array.from({ length: N }, (_, i) => {
    const y = 1 - (2 * (i + 0.5)) / N;
    const raio = Math.sqrt(1 - y * y);
    const a = i * 2.399963;
    const [px, py] = [Math.cos(a) * raio, y];
    const forca = 600 + Math.random() * 1900;
    const giro = Math.atan2(py, px) + (Math.random() - 0.5) * 0.9;
    return { x: origem.cx + px * origem.r, y: origem.cy + py * origem.r, vx: Math.cos(giro) * forca, vy: Math.sin(giro) * forca, ux: 0, uy: 0, uz: 0, s: Math.random() * 6.28, k: 0.6 + Math.random() * 0.8, no: "", u: 0, espera: 0.24 + Math.random() * 0.24 };
  });
  // Embaralhadas: cada tarefa leva partículas da esfera toda, não uma fatia dela.
  const ordem = particulas.map((_, i) => i).sort(() => Math.random() - 0.5);
  if (!parado) ondas.push({ x: origem.cx, y: origem.cy, ini, cor: rgbDe(origem.tom), ate: 900 });

  function repartir(d: Desenho, primeira: boolean) {
    const nosCaminhos = d.arestas.length * NO_CAMINHO;
    const porNo = d.nos.length ? Math.floor((N - NO_CENTRO - nosCaminhos) / d.nos.length) : 0;
    const vagas: { no: string; n: number; etapa: number }[] = [
      { no: "", n: NO_CENTRO, etapa: -1 },
      ...d.nos.map((no) => ({ no: no.id, n: porNo, etapa: no.etapa })),
      ...d.arestas.map((a, i) => ({ no: `~${i}`, n: NO_CAMINHO, etapa: (d.nos.find((x) => x.id === a.para)?.etapa ?? 0) + 0.5 })),
    ];
    let i = 0;
    for (const v of vagas)
      for (let j = 0; j < v.n; j++) {
        const p = particulas[ordem[i++]];
        const y = 1 - (2 * (j + 0.5)) / v.n;
        const raio = Math.sqrt(1 - y * y);
        Object.assign(p, { no: v.no, ux: Math.cos(j * 2.399963) * raio, uy: y, uz: Math.sin(j * 2.399963) * raio, u: j / v.n });
        if (primeira) p.espera += 0.11 * (v.etapa + 1); // as etapas se formam uma depois da outra
      }
    for (; i < N; i++) particulas[ordem[i]].no = ""; // a sobra da divisão engrossa o centro
  }

  const corDo = (e: EstadoVisual, ia?: Provedor): Cor => (e === "bloqueado" || e === "ressalva" ? AVISO : e === "falta" ? (rgbDe(ia).map((c) => c * 0.55 + 90) as Cor) : rgbDe(ia));

  function desenhar(ms: number) {
    const dt = Math.min(0.033, (ms - antes) / 1000 || 0.016);
    antes = ms;
    if (!cena) return;
    const t = ms / 1000;
    const idade = (ms - ini) / 1000;
    const { desenho: d, tarefas, aceso } = cena;
    const dpr = Math.min(2, devicePixelRatio || 1);
    const [W, H] = [canvas.clientWidth, canvas.clientHeight];
    const [w, h] = [Math.round(W * dpr), Math.round(H * dpr)];
    if (canvas.width !== w || canvas.height !== h) (canvas.width = w), (canvas.height = h);
    // As partículas vivem nas coordenadas da tela; a casa delas anda com a rolagem.
    const rol = rolagem();
    const na = (l: Lugar): Lugar => ({ x: l.x - rol.x, y: l.y - rol.y, r: l.r });
    const lugares = new Map<string, Lugar>([["", na(d.centro)], ...d.nos.map((n) => [n.id, na(n)] as [string, Lugar])]);
    cx.setTransform(dpr, 0, 0, dpr, 0, 0);
    cx.globalCompositeOperation = "source-over";
    cx.clearRect(0, 0, W, H);
    const tf = fim ? ms - fim.ini : 0;
    const viajando = !!fim && tf > JUNTA;
    const some = fim ? Math.max(0, 1 - (ms - fim.ini) / 260) : parado ? 1 : Math.min(1, Math.max(0, (idade - 0.55) / 0.7)); // anéis e linhas

    for (const [id] of lugares) {
      const tar = tarefas.get(id);
      const estado = id ? (tar?.estado ?? "falta") : "fuseco";
      const alvo = fim ? (viajando ? rgbDe(origem.tom) : ([...(bolas.get(id)?.cor ?? BRANCO)] as Cor)) : id ? corDo(estado as EstadoVisual, tar?.ia) : BRANCO;
      const luz = !aceso || aceso.has(id) ? 1 : 0.16;
      const b = bolas.get(id);
      if (!b) bolas.set(id, { cor: parado ? alvo : [...rgbDe(origem.tom)], luz, estado, mudou: -1e9 });
      else {
        if (b.estado !== estado && !fim) {
          // Mudou de estado: o nó estoura e se refaz na forma nova.
          b.estado = estado;
          b.mudou = ms;
          const l = lugares.get(id)!;
          if (!parado) {
            ondas.push({ x: l.x, y: l.y, ini: ms, cor: alvo, ate: 150 });
            for (const p of particulas) if (p.no === id) (p.vx += p.ux * 420 * p.k), (p.vy += p.uy * 420 * p.k);
          }
        }
        const f = parado ? 1 : 1 - Math.exp(-dt * 4.5);
        for (let i = 0; i < 3; i++) b.cor[i] += (alvo[i] - b.cor[i]) * f;
        b.luz += (luz - b.luz) * f;
      }
    }

    // Caminhos: acesos de onde já saiu trabalho pronto, tracejados no que ainda falta.
    cx.lineWidth = 1.4;
    d.arestas.forEach((a, i) => {
      const [de, para] = [bolas.get(a.de ?? "")!, bolas.get(a.para)!];
      const c = caminhos[i].map(([x, y]) => [x - rol.x, y - rol.y] as [number, number]);
      const pronto = a.de === null ? para.estado !== "falta" : de.estado === "feito";
      const cor = (pronto ? para : de).cor;
      cx.setLineDash(pronto ? [] : [2, 7]);
      cx.strokeStyle = `rgba(${cor.map(Math.round).join()},${((pronto ? 0.5 : 0.4) * some * Math.min(de.luz, para.luz)).toFixed(3)})`;
      cx.beginPath();
      cx.moveTo(...c[0]);
      cx.bezierCurveTo(...c[1], ...c[2], ...c[3]);
      cx.stroke();
    });
    cx.setLineDash([]);

    // Anel de cada nó: inteiro quando está feito, girando quando a IA trabalha, quebrado quando travou, tracejado no que falta.
    for (const [id, l] of lugares) {
      const b = bolas.get(id)!;
      const R = l.r * 1.45;
      const tinta = (a: number) => `rgba(${b.cor.map(Math.round).join()},${(a * some * b.luz).toFixed(3)})`;
      const arco = (a0: number, a1: number, a: number, larg = 2) => {
        cx.lineWidth = larg;
        cx.strokeStyle = tinta(a);
        cx.beginPath();
        cx.arc(l.x, l.y, R, a0, a1);
        cx.stroke();
      };
      if (b.estado === "feito") {
        const f = Math.min(1, (ms - b.mudou) / 800);
        arco(-1.57, -1.57 + 6.283 * f, 0.85);
      } else if (b.estado === "fazendo") {
        arco(0, 6.283, 0.16, 1);
        for (let k = 0; k < 3; k++) arco(t * 1.5 + k * 2.094, t * 1.5 + k * 2.094 + 0.95, 0.95, 2.4);
      } else if (b.estado === "bloqueado") for (let k = 0; k < 5; k++) arco(k * 1.256 + 0.2, k * 1.256 + 0.75, 0.75);
      else if (b.estado === "parou") arco(1.57, 4.71, 0.5);
      else if (b.estado === "fuseco") {
        arco(0, 6.283, 0.14, 1);
        for (let k = 0; k < 3; k++) arco(t * 0.22 + k * 2.094, t * 0.22 + k * 2.094 + 0.6, 0.4);
      } else {
        cx.setLineDash([2, 6]);
        arco(0, 6.283, 0.6, 1);
        cx.setLineDash([]);
      }
      if (b.estado === "fazendo" || b.estado === "feito") {
        const g = cx.createRadialGradient(l.x, l.y, 0, l.x, l.y, l.r * 2.6);
        g.addColorStop(0, tinta(b.estado === "fazendo" ? 0.22 + 0.08 * Math.sin(t * 3) : 0.14));
        g.addColorStop(1, "rgba(0,0,0,0)");
        cx.fillStyle = g;
        cx.fillRect(l.x - l.r * 3, l.y - l.r * 3, l.r * 6, l.r * 6);
      }
    }

    // Ondas da explosão e de cada tarefa que muda.
    ondas = ondas.filter((o) => ms - o.ini < 900);
    for (const o of ondas) {
      const f = (ms - o.ini) / 900;
      cx.lineWidth = 2 * (1 - f) + 0.2;
      cx.strokeStyle = `rgba(${o.cor.join()},${(0.5 * (1 - f) ** 2).toFixed(3)})`;
      cx.beginPath();
      cx.arc(o.x, o.y, 20 + o.ate * (1 - (1 - f) ** 3), 0, 6.283);
      cx.stroke();
    }

    // Partículas, num preenchimento por cor e transparência.
    cx.globalCompositeOperation = "lighter";
    const baldes = new Map<string, Path2D[]>();
    const [tl, tls] = [Math.cos(0.35), Math.sin(0.35)];
    for (const p of particulas) {
      let hx: number, hy: number, a: number, tam: number, dono: string;
      if (fim) {
        // Volta a ser a esfera: primeiro uma bola girando no meio da tela, depois ela desliza até a conversa.
        const k = viajando ? suave(Math.min(1, (tf - JUNTA) / VIAJA)) : 0;
        const [mx, my, mr] = [W / 2, H / 2 - 20, origem.r * 1.15];
        const [bx, by, br] = [mx + (origem.cx - mx) * k, my + (origem.cy - my) * k, mr + (origem.r - mr) * k];
        const g = tf / 450;
        const [x1, z1] = [p.ux * Math.cos(g) - p.uz * Math.sin(g), p.ux * Math.sin(g) + p.uz * Math.cos(g)];
        [hx, hy, a, tam, dono] = [bx + x1 * br, by + p.uy * br, 0.3 + (1 - z1) * 0.35, 1, p.no.startsWith("~") ? "" : p.no];
      } else if (p.no.startsWith("~")) {
        const i = +p.no.slice(1);
        const ar = d.arestas[i];
        const [de, para] = [bolas.get(ar.de ?? "")!, bolas.get(ar.para)!];
        const andando = para.estado === "fazendo";
        const pronto = ar.de === null ? para.estado !== "falta" : de.estado === "feito";
        const u = parado ? p.u : (p.u + dt * (andando ? 0.42 : pronto ? 0.1 : 0.025) * (0.8 + p.k * 0.25)) % 1;
        const deu = u < p.u;
        p.u = u;
        const [bx, by] = bezier(caminhos[i], u);
        const sai = andando ? 2 : 4;
        [hx, hy] = [bx - rol.x + Math.sin(p.s + t) * sai, by - rol.y + Math.cos(p.s * 1.7 + t) * sai];
        if (deu && idade > 1.6) [p.x, p.y, p.vx, p.vy] = [hx, hy, 0, 0]; // recomeça no início do caminho sem atravessar a tela
        a = (andando ? 0.95 : pronto ? 0.6 : 0.22) * Math.sin(Math.PI * Math.min(1, Math.max(0.05, u)));
        tam = andando ? 1.7 : 1.1;
        dono = pronto || andando ? ar.para : (ar.de ?? "");
      } else {
        const l = lugares.get(p.no);
        const b = bolas.get(p.no);
        if (!l || !b) continue;
        const e = b.estado;
        const giro = t * (e === "fazendo" ? 1.5 : e === "bloqueado" ? 0.05 : 0.28) + l.x;
        const [cs, sn] = [Math.cos(giro), Math.sin(giro)];
        const incha = e === "fazendo" ? 1.04 + 0.2 * Math.sin(t * 4 * p.k + p.s + p.uy * 4) : e === "bloqueado" ? 0.85 + 0.85 * (p.k - 0.6) ** 2 + (p.ux + p.uy > 0.5 ? 0.45 * p.k : 0) : 1 + 0.05 * Math.sin(t * 0.9 * p.k + p.s);
        const x1 = (p.ux * cs - p.uz * sn) * incha;
        const z1 = (p.ux * sn + p.uz * cs) * incha;
        const y1 = p.uy * incha * tl - z1 * tls;
        const z2 = p.uy * incha * tls + z1 * tl;
        const f = Math.min(1.7, 2.2 / Math.max(1, 2.2 + z2));
        [hx, hy] = [l.x + x1 * l.r * f, l.y + y1 * l.r * f];
        a = Math.max(0.08, (1 - z2) / 2) * { feito: 0.95, ressalva: 0.95, fazendo: 1, falta: 0.6, bloqueado: 0.75, espera: 0.6, parou: 0.55, fuseco: 0.7 }[e];
        tam = { feito: 1.05, ressalva: 1.05, fazendo: 1.25, falta: 0.9, bloqueado: 0.95, espera: 0.9, parou: 0.85, fuseco: 0.9 }[e] * f;
        dono = p.no;
      }
      if (parado) [p.x, p.y] = [hx, hy];
      else {
        if (!fim && idade < p.espera) {
          const freio = Math.exp(-dt * 2.4);
          p.vx *= freio;
          p.vy *= freio;
        } else {
          const mola = fim ? (viajando ? 170 : 38) : 70; // juntando: mola mole, o caminho até o meio é uma curva; viajando: firme, a bola anda inteira
          const freia = fim ? (viajando ? 21 : 9) : 12.5;
          p.vx += ((hx - p.x) * mola - p.vx * freia) * dt;
          p.vy += ((hy - p.y) * mola - p.vy * freia) * dt;
        }
        p.x += p.vx * dt;
        p.y += p.vy * dt;
      }
      if (p.x < -5 || p.y < -5 || p.x > W + 5 || p.y > H + 5) continue;
      const b = bolas.get(dono)!;
      const veloz = Math.min(1, Math.hypot(p.vx, p.vy) / 500); // em voo, mais clara
      const alfa = Math.min(1, (a + veloz * 0.5) * b.luz);
      const lista = baldes.get(dono) ?? [];
      baldes.set(dono, lista);
      const caminho = (lista[Math.min(BALDES - 1, Math.floor(alfa * BALDES))] ??= new Path2D());
      caminho.moveTo(p.x + tam, p.y);
      caminho.arc(p.x, p.y, tam, 0, 6.283);
    }
    for (const [id, lista] of baldes) {
      const cor = bolas.get(id)!.cor.map(Math.round).join();
      lista.forEach((c, i) => {
        cx.fillStyle = `rgba(${cor},${((i + 0.6) / BALDES).toFixed(2)})`;
        cx.fill(c);
      });
    }
    // Rolando, o desenho some nas bordas da área em vez de passar por cima do título e dos botões.
    const area = janela();
    if (area.rola && !fim && idade > 1.5) {
      cx.globalCompositeOperation = "destination-out";
      for (const [borda, dentro, fora] of [[area.topo, 26, 0], [area.pe, -26, H]]) {
        const g = cx.createLinearGradient(0, borda, 0, borda + dentro);
        g.addColorStop(0, "#000");
        g.addColorStop(1, "rgba(0,0,0,0)");
        cx.fillStyle = g;
        cx.fillRect(0, Math.min(fora, borda + dentro), W, Math.abs(borda + dentro - fora));
      }
    }
    if (fim && viajando && !fim.juntou && !parado) {
      fim.juntou = true; // a bola se fechou: uma onda leve antes de ela sair
      ondas.push({ x: W / 2, y: H / 2 - 20, ini: ms, cor: BRANCO, ate: origem.r * 1.6 });
    }
    if (fim && tf > JUNTA + VIAJA + 120) {
      const { pronto } = fim;
      cancelAnimationFrame(quadroId);
      quadroId = -1;
      pronto();
    }
  }

  function quadro(ms: number) {
    quadroId = 0;
    desenhar(ms);
    agendar();
  }
  function agendar() {
    if (!quadroId && !parado && !oculta()) quadroId = requestAnimationFrame(quadro);
  }
  const aoVoltar = () => (oculta() ? (cancelAnimationFrame(quadroId), (quadroId = 0)) : agendar());
  document.addEventListener("visibilitychange", aoVoltar);

  return {
    mostrar(nova: Cena) {
      const d = nova.desenho;
      const lugar = (id: string | null) => (id === null ? d.centro : d.nos.find((n) => n.id === id)!);
      caminhos = d.arestas.map((a) => curva(lugar(a.de), lugar(a.para), d.vertical));
      const novo = [...d.nos.map((n) => n.id), ...d.arestas.map((a) => `${a.de}>${a.para}`)].join();
      if (novo !== arranjo) {
        repartir(d, !arranjo);
        arranjo = novo;
        for (const id of bolas.keys()) if (id && !d.nos.some((n) => n.id === id)) bolas.delete(id);
      }
      cena = nova;
      if (parado) requestAnimationFrame(desenhar);
      else agendar();
    },
    /** Com movimento reduzido o desenho é um quadro só: a rolagem pede outro. */
    rolou: () => parado && requestAnimationFrame(desenhar),
    /** As tarefas voltam a ser a esfera. */
    implodir(pronto: () => void) {
      if (parado || oculta()) return pronto();
      fim ??= { ini: performance.now(), pronto };
    },
    parar() {
      cancelAnimationFrame(quadroId);
      quadroId = -1;
      document.removeEventListener("visibilitychange", aoVoltar);
    },
  };
}
