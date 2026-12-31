"""
Шрифты субтитров для libass (экспорт и предпросмотр): статические TTF на каждую насыщенность, только латиница и кириллица.
Исходники — официальный репозиторий Google Fonts (лицензия OFL), скачиваются отдельно в папку SRC.
У всех файлов одного шрифта одинаковое имя семейства, насыщенность — в OS/2: libass выбирает файл по \\b<насыщенность>.

    python3 scripts/fonts/build-fonts.py <SRC> resources/fonts   (нужен fontTools: pip install fonttools)
"""
import json
import shutil
import sys
from pathlib import Path

from fontTools.subset import Options, Subsetter
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

SRC = Path(sys.argv[1])
OUT = Path(sys.argv[2])
OUT.mkdir(parents=True, exist_ok=True)

STYLE = {400: 'Regular', 500: 'Medium', 600: 'SemiBold', 700: 'Bold', 800: 'ExtraBold', 900: 'Black'}
# id из shared/fonts.ts → (имя семейства, исходник: переменный файл или {насыщенность: файл}, насыщенности)
FONTS = {
    'montserrat': ('Montserrat', 'Montserrat-VF.ttf', [400, 500, 600, 700, 800, 900]),
    'commissioner': ('Commissioner', 'Commissioner-VF.ttf', [400, 500, 600, 700, 800, 900]),
    'plex': ('IBM Plex Sans', 'IBMPlexSans-VF.ttf', [400, 500, 600, 700]),
    'arsenal': ('Arsenal', {400: 'Arsenal-Regular.ttf', 700: 'Arsenal-Bold.ttf'}, [400, 700]),
    'spectral': ('Spectral', {400: 'Spectral-Regular.ttf', 600: 'Spectral-SemiBold.ttf', 700: 'Spectral-Bold.ttf', 800: 'Spectral-ExtraBold.ttf'}, [400, 600, 700, 800]),
    'prata': ('Prata', {400: 'Prata-Regular.ttf'}, [400]),
    'russo': ('Russo One', {400: 'RussoOne-Regular.ttf'}, [400]),
}
# имя «Russo» зарезервировано (OFL, Reserved Font Name): изменённый файл нельзя раздавать под ним — кладём исходник как есть
VERBATIM = {'russo'}
# латиница, кириллица, общая пунктуация, валюты, стрелки — субтитрам больше не нужно
UNICODES = [*range(0x20, 0x7F), *range(0xA0, 0x250), *range(0x300, 0x370), *range(0x400, 0x530), *range(0x2000, 0x2070),
            *range(0x20A0, 0x20D0), *range(0x2100, 0x2150), *range(0x2190, 0x2200), 0x2212, 0xFB01, 0xFB02]


def set_names(font: TTFont, family: str, weight: int) -> None:
    style = STYLE[weight]
    name = font['name']
    # одно семейство на все насыщенности (и в старом поле 1, и в типографском 16)
    for rec in list(name.names):
        if rec.nameID in (1, 2, 3, 4, 6, 16, 17, 21, 22, 25):
            name.removeNames(nameID=rec.nameID)
    for nid, val in ((1, family), (2, style), (3, f'{family.replace(" ", "")}-{style};bobina'), (4, f'{family} {style}'),
                     (6, f'{family.replace(" ", "")}-{style}'), (16, family), (17, style)):
        name.setName(val, nid, 3, 1, 0x409)
        name.setName(val, nid, 1, 0, 0)
    os2 = font['OS/2']
    os2.usWeightClass = weight
    # fsSelection: bit 0 italic=0, bit 5 bold, bit 6 regular
    os2.fsSelection = (os2.fsSelection & ~0b1100001) | (0b100000 if weight >= 700 else 0b1000000)
    if 'head' in font:
        font['head'].macStyle = 1 if weight >= 700 else 0
    if 'STAT' in font:
        del font['STAT']


def subset(font: TTFont) -> None:
    opt = Options()
    opt.layout_features = ['*']
    opt.name_IDs = ['*']
    opt.name_languages = ['*']
    opt.hinting = False
    opt.notdef_outline = True
    sub = Subsetter(options=opt)
    sub.populate(unicodes=UNICODES)
    sub.subset(font)


METRICS = {}


def metrics(font: TTFont) -> dict:
    """Вертикальные метрики: libass меряет кегль по winAscent+winDescent, Chromium ставит строку по hhea (или typo)."""
    os2, hhea, head = font['OS/2'], font['hhea'], font['head']
    use_typo = bool(os2.fsSelection & (1 << 7))
    return {
        'upm': head.unitsPerEm,
        'winAscent': os2.usWinAscent, 'winDescent': os2.usWinDescent,
        'ascender': os2.sTypoAscender if use_typo else hhea.ascent,
        'descender': os2.sTypoDescender if use_typo else hhea.descent,
    }


for fid, (family, src, weights) in FONTS.items():
    for w in weights:
        if isinstance(src, str):
            vf = TTFont(SRC / src)
            axes = {a.axisTag: a.defaultValue for a in vf['fvar'].axes}
            axes['wght'] = w
            if 'wdth' in axes:
                axes['wdth'] = 100
            font = instancer.instantiateVariableFont(vf, axes)
        else:
            font = TTFont(SRC / src[w])
        out = OUT / f'{family.replace(" ", "")}-{w}.ttf'
        if fid in VERBATIM:
            shutil.copy(SRC / src[w], out)
        else:
            set_names(font, family, w)
            subset(font)
            font.save(out)
        METRICS.setdefault(fid, {'family': family, 'weights': {}})['weights'][str(w)] = metrics(font)
        print(f'{out.name}: {out.stat().st_size // 1024} КБ')

(OUT / 'metrics.json').write_text(json.dumps(METRICS, ensure_ascii=False, indent=1), encoding='utf8')

for lic in SRC.glob('OFL-*.txt'):
    shutil.copy(lic, OUT / lic.name)
