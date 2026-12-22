"""Makes the PDF fonts: Noto Sans cut down to the characters a printout can need.

Run from this folder after changing the character set (needs fontTools: python -m pip install fonttools):

    python subset_fonts.py

It reads the full fonts in source/ and writes NotoSans-Regular.ttf and NotoSans-Bold.ttf here; both are
committed, so a build needs no Python (the build does not run it). What is kept: Latin (Basic, Latin-1,
Extended-A and -B, and Extended Additional: Vietnamese and other letters with two marks), the modifier
letters (the apostrophe ʼ), combining marks, Greek (Ω, μ, π in a part's note), Cyrillic and Cyrillic
Supplement (every Ukrainian and Russian letter), general punctuation, currency signs (₴ €),
letterlike symbols (№ ™), number forms, arrows and mathematical operators (whatever of those blocks
Noto Sans has). A character outside them prints as «?» (FontCache.clean in lib/pdf), never as a box. What is dropped: hinting, and the OpenType layout tables (GSUB, GPOS, GDEF) —
pdf-lib draws glyph by glyph and measures by advance widths, so they changed nothing on the page but
made every text measurement run the full shaping engine. lib/pdf normalises text to NFC, so letters
typed as a base and a combining mark (й, ї from some keyboards) still find their glyph.

Noto Sans is under the SIL Open Font License 1.1 (OFL.txt) with no Reserved Font Name, so the
modified fonts keep their name; the licence and copyright strings in the name table are kept.
"""

from pathlib import Path

from fontTools import subset

HERE = Path(__file__).resolve().parent

UNICODES = [
    (0x0020, 0x007E),  # Basic Latin
    (0x00A0, 0x00FF),  # Latin-1 Supplement: « » ° ² ³ × · NBSP
    (0x0100, 0x017F),  # Latin Extended-A
    (0x0180, 0x024F),  # Latin Extended-B
    (0x02B0, 0x02FF),  # Spacing Modifier Letters: the Ukrainian apostrophe ʼ (U+02BC)
    (0x0300, 0x036F),  # Combining marks: a stress mark NFC cannot compose
    (0x0370, 0x03FF),  # Greek and Coptic: Ω μ π
    (0x0400, 0x04FF),  # Cyrillic: і ї є ґ ё
    (0x0500, 0x052F),  # Cyrillic Supplement
    (0x1E00, 0x1EFF),  # Latin Extended Additional: Vietnamese ạ ế ữ
    (0x2000, 0x206F),  # General Punctuation: – — ’ … ″ NNBSP
    (0x20A0, 0x20CF),  # Currency Symbols: ₴ €
    (0x2100, 0x214F),  # Letterlike Symbols: № ™
    (0x2150, 0x218F),  # Number Forms
    (0x2190, 0x21FF),  # Arrows
    (0x2200, 0x22FF),  # Mathematical Operators
    (0xFFFD, 0xFFFD),  # replacement character
]


def make(name: str) -> None:
    options = subset.Options()
    options.layout_features = []
    options.drop_tables += ["GSUB", "GPOS", "GDEF", "STAT"]
    options.hinting = False
    options.name_IDs = ["*"]
    options.name_languages = ["*"]
    options.name_legacy = True
    options.notdef_outline = True
    options.glyph_names = False
    font = subset.load_font(str(HERE / "source" / name), options)
    sub = subset.Subsetter(options)
    sub.populate(unicodes=[u for a, b in UNICODES for u in range(a, b + 1)])
    sub.subset(font)
    subset.save_font(font, str(HERE / name), options)
    print(name, (HERE / name).stat().st_size, "bytes")


if __name__ == "__main__":
    for n in ("NotoSans-Regular.ttf", "NotoSans-Bold.ttf"):
        make(n)
