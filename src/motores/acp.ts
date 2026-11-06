// Cliente genérico do Agent Client Protocol (https://agentclientprotocol.com): JSON-RPC 2.0, uma mensagem por linha, por stdio.
// Serve qualquer agente ACP (agy acp, gemini --acp, ...). Sem dependências: o protocolo é pequeno.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

export class ErroRpc extends Error {
  constructor(
    message: string,
    readonly code?: number,
    readonly data?: unknown,
  ) {
    super(message);
  }
}

export interface OpcoesClienteAcp {
  exe: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  cwd?: string;
  /** Notificações do agente (ex.: session/update). */
  aoNotificar(metodo: string, params: any): void;
  /** Pedidos do agente ao cliente (ex.: session/request_permission). Lançar ErroRpc vira resposta de erro. */
  aoPedir(metodo: string, params: any): Promise<unknown>;
}

interface Pendente {
  resolver(v: any): void;
  rejeitar(e: Error): void;
  timer?: NodeJS.Timeout;
}

export class ClienteAcp {
  private proc: ChildProcessWithoutNullStreams;
  private proximoId = 1;
  private pendentes = new Map<number, Pendente>();
  private buffer = "";
  private fimErro = ""; // últimas linhas do stderr, para diagnóstico
  private encerrado = false;
  /** Resolve quando o processo sai (código ou null). */
  readonly saida: Promise<number | null>;

  constructor(private op: OpcoesClienteAcp) {
    this.proc = spawn(op.exe, op.args, { env: op.env, cwd: op.cwd, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    this.proc.stdout.setEncoding("utf8");
    this.proc.stdout.on("data", (d: string) => this.receber(d));
    this.proc.stderr.setEncoding("utf8");
    this.proc.stderr.on("data", (d: string) => (this.fimErro = (this.fimErro + d).slice(-2000)));
    this.proc.stdin.on("error", () => {}); // EPIPE quando o agente já saiu
    this.saida = new Promise((ok) => {
      const fim = (motivo: string, codigo: number | null) => {
        this.encerrado = true;
        for (const p of this.pendentes.values()) {
          clearTimeout(p.timer);
          p.rejeitar(new ErroRpc(motivo));
        }
        this.pendentes.clear();
        ok(codigo);
      };
      this.proc.on("error", (e) => fim(`Não foi possível iniciar ${op.exe}: ${e.message}`, null));
      this.proc.on("exit", (c) => fim(`O agente encerrou (código ${c}).`, c));
    });
  }

  get stderr(): string {
    return this.fimErro;
  }

  pedir<T = any>(metodo: string, params: unknown, timeoutMs?: number): Promise<T> {
    if (this.encerrado) return Promise.reject(new ErroRpc("O agente já encerrou."));
    const id = this.proximoId++;
    return new Promise<T>((resolver, rejeitar) => {
      const p: Pendente = { resolver, rejeitar };
      if (timeoutMs)
        p.timer = setTimeout(() => {
          this.pendentes.delete(id);
          rejeitar(new ErroRpc(`Sem resposta do agente para ${metodo}.`));
        }, timeoutMs);
      this.pendentes.set(id, p);
      this.escrever({ jsonrpc: "2.0", id, method: metodo, params });
    });
  }

  notificar(metodo: string, params: unknown): void {
    this.escrever({ jsonrpc: "2.0", method: metodo, params });
  }

  /** Fecha o stdin e mata a árvore do processo (no Windows o agy pode ter filhos). */
  encerrar(): Promise<number | null> {
    if (!this.encerrado) {
      this.proc.stdin.end();
      if (process.platform === "win32" && this.proc.pid)
        spawn("taskkill", ["/pid", String(this.proc.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }).on("error", () => this.proc.kill()); // assíncrono: spawnSync travava o servidor ~600 ms a cada turno
      else this.proc.kill();
    }
    return this.saida;
  }

  private escrever(msg: unknown) {
    if (!this.encerrado) this.proc.stdin.write(JSON.stringify(msg) + "\n");
  }

  private receber(pedaco: string) {
    this.buffer += pedaco;
    let i: number;
    while ((i = this.buffer.indexOf("\n")) >= 0) {
      const linha = this.buffer.slice(0, i).trim();
      this.buffer = this.buffer.slice(i + 1);
      if (!linha) continue;
      let msg: any;
      try {
        msg = JSON.parse(linha);
      } catch {
        continue; // linha que não é JSON-RPC (log perdido no stdout)
      }
      this.tratar(msg);
    }
  }

  private tratar(msg: any) {
    if (msg.method && msg.id !== undefined) {
      // pedido do agente ao cliente
      this.op.aoPedir(msg.method, msg.params).then(
        (result) => this.escrever({ jsonrpc: "2.0", id: msg.id, result: result ?? null }),
        (e) =>
          this.escrever({
            jsonrpc: "2.0",
            id: msg.id,
            error: { code: e instanceof ErroRpc && e.code !== undefined ? e.code : -32603, message: String(e?.message ?? e) },
          }),
      );
    } else if (msg.method) {
      try {
        this.op.aoNotificar(msg.method, msg.params);
      } catch {
        // um erro no tratamento não derruba a conexão
      }
    } else if (msg.id !== undefined) {
      const p = this.pendentes.get(msg.id);
      if (!p) return;
      this.pendentes.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.rejeitar(new ErroRpc(String(msg.error.message ?? "Erro do agente."), msg.error.code, msg.error.data));
      else p.resolver(msg.result);
    }
  }
}

/** Erro "método não existe", para pedidos do agente que o cliente não oferece. */
export const metodoInexistente = (metodo: string) => new ErroRpc(`Método não suportado: ${metodo}`, -32601);
