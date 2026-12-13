import { createRequire } from "node:module"; import { criarTranscritor } from "./src/voz/transcricao.js";
const s = createRequire(import.meta.url)("sherpa-onnx-node"); const tr = criarTranscritor(process.env.APPDATA + "/codefuse/modelos");
const d = "C:/Users/fusea/AppData/Local/Temp/claude/s/849195238162/scratchpad/pocketpt/saida/";
for (const f of ["974016-0.wav", "974016-1.wav", "974016-2.wav", "249001-0.wav", "249001-1.wav"]) { const w = s.readWave(d + f); console.log(f, (w.samples.length / w.sampleRate).toFixed(1) + "s |", (await tr.transcrever(w.samples, w.sampleRate)).texto); }
await tr.descarregar();
