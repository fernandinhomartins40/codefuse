"""Ícone do Fuseco: a nuvem de partículas da Central, com o anel e as marcações, quase no escuro total.
Uso: python build/gerar-icone.py (precisa do Pillow e do numpy). Gera build/icon.ico e build/icon.png.
Cada tamanho é desenhado de novo: nos pequenos há menos partículas e elas são maiores, senão viram um borrão cinza."""
import math
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

AQUI = Path(__file__).parent
# lado: (partículas, raio da partícula em fração do lado, anel, marcações)
RECEITA = {16: (70, .030, 0, 0), 20: (90, .027, 0, 0), 24: (120, .024, 0, 0), 32: (150, .0175, .030, 0), 40: (220, .0145, .025, 0), 48: (300, .0125, .021, 0),
           64: (620, .0095, .016, 0), 128: (2400, .0046, .010, 72), 256: (5000, .0028, .0075, 96), 512: (8000, .0019, .006, 96)}


def relevo(x, y, z):
    """Soma de ondas em direções diferentes: a superfície respira como a nuvem do app, sem repetir."""
    return (.085 * np.sin(2.1 * x + 3.3 * y + .6) + .07 * np.sin(4.2 * y - 2.7 * z + 1.9) + .05 * np.sin(5.1 * z + 3.9 * x - .8) + .03 * np.sin(8.3 * x - 6.1 * y + 2.4 * z))


def desenhar(lado: int) -> Image.Image:
    n, ponto, anel, marcas = RECEITA[lado]
    S = max(768, min(2048, lado * 4))  # desenha grande e reduz
    yy, xx = np.mgrid[0:S, 0:S] / S
    luz = lambda cx, cy, r: np.clip(1 - np.hypot(xx - cx, yy - cy) / r, 0, 1)[..., None] ** 2.2
    # As três luzes do app: Claude (laranja), Codex (verde) e Antigravity (azul).
    fundo = (np.array([3, 4, 9], float) + luz(-.02, .02, .74) * np.array([150, 66, 34]) + luz(1.04, .0, .66) * np.array([10, 112, 84])
             + luz(.62, 1.10, .80) * np.array([20, 78, 168]) + luz(.5, .5, .40) * np.array([8, 11, 22]))
    img = Image.fromarray(np.clip(fundo, 0, 255).astype("uint8")).convert("RGBA")

    sorte = np.random.default_rng(11)
    i = np.arange(n)
    y = 1 - 2 * (i + .5) / n
    r, a = np.sqrt(1 - y * y), i * 2.399963
    solto = .9 / math.sqrt(n)  # tira a grade da espiral
    x, y, z = (v + sorte.normal(0, solto, n) for v in (np.cos(a) * r, y, np.sin(a) * r))
    onda = relevo(x, y, z)
    altura = 1 + .07 * onda + np.where(sorte.random(n) < .06, sorte.exponential(.05, n), 0)  # algumas escapam
    x, y, z = x * altura, y * altura, z * altura
    tl, ts = math.cos(.42), math.sin(.42)
    y, z = y * tl - z * ts, y * ts + z * tl
    f = 2.2 / (2.2 + z)
    R, c = S * (.295 if anel else .36), S / 2
    frente = np.clip((1 - z) / 2, 0, 1)
    crista = np.clip((onda + .08) / .24, 0, 1)  # o alto das ondas brilha mais
    brilho = np.clip(frente ** (1.7 if lado >= 64 else 3) * (.3 + .95 * crista if lado >= 64 else 1.6) * 1.2 + .04, .04, 1)
    tam = sorte.uniform(.65, 1.35, n) if lado >= 64 else np.ones(n)

    camada = Image.new("RGBA", (S, S), (235, 242, 255, 0))
    d = ImageDraw.Draw(camada)
    for k in np.argsort(-z):
        px, py, pr = c + x[k] * R * f[k], c + y[k] * R * f[k], S * ponto * f[k] * tam[k]
        frio = 1 - brilho[k]  # ao fundo, azulado; na frente, branco
        d.ellipse([px - pr, py - pr, px + pr, py + pr], fill=(int(250 - 90 * frio), int(252 - 60 * frio), 255, int(255 * brilho[k])))
    if anel:
        Ra = R * 1.42
        tr = lambda fator: max(1, round(S * anel * fator))
        d.ellipse([c - Ra, c - Ra, c + Ra, c + Ra], outline=(200, 214, 255, 70), width=tr(.4))
        for g, tamanho in ((-62, 52), (64, 44), (178, 40)):
            d.arc([c - Ra, c - Ra, c + Ra, c + Ra], g, g + tamanho, fill=(246, 249, 255, 240), width=tr(1.1))
        for k in range(marcas):
            g = k / marcas * 2 * math.pi
            de, ate = Ra + S * .012, Ra + S * (.028 if k % 8 == 0 else .019)
            d.line([c + math.cos(g) * de, c + math.sin(g) * de, c + math.cos(g) * ate, c + math.sin(g) * ate], fill=(214, 224, 255, 120), width=max(1, round(S * .0022)))
    halo = camada.filter(ImageFilter.GaussianBlur(S * .014))
    img = Image.alpha_composite(Image.alpha_composite(img, halo), camada)
    mascara = Image.new("L", (S, S))
    ImageDraw.Draw(mascara).rounded_rectangle([0, 0, S - 1, S - 1], radius=S * .225, fill=255)
    img.putalpha(mascara)
    return img.resize((lado, lado), Image.LANCZOS)


imagens = {l: desenhar(l) for l in RECEITA}
imagens[512].save(AQUI / "icon.png")
ico = [imagens[l] for l in RECEITA if l <= 256]
ico[-1].save(AQUI / "icon.ico", sizes=[i.size for i in ico], append_images=ico[:-1])
