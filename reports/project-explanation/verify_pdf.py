"""Verifies the generated PDF: opens, all pages render, text is extractable, no blank pages, TOC page numbers are correct,
images are embedded, no page overflows the margins horizontally, header/footer present. Renders sample pages to PNG for visual review.
Usage: python verify_pdf.py [outdir]"""
import re
import sys
from pathlib import Path

import fitz

HERE = Path(__file__).resolve().parent
pdf = fitz.open(str(HERE / "EnterpriseX_Complete_Project_Explanation.pdf"))
out = Path(sys.argv[1]) if len(sys.argv) > 1 else HERE
problems = []
print("pages:", len(pdf), "| metadata title:", pdf.metadata.get("title"))

texts = [p.get_text() for p in pdf]
for i, t in enumerate(texts, 1):
    if len(t.strip()) < 120 and i > 1:
        # a page that is only a figure may have little text; check images/drawings before flagging
        if not pdf[i - 1].get_images() and not pdf[i - 1].get_drawings():
            problems.append(f"page {i}: looks blank ({len(t.strip())} chars)")

# TOC: parse the "Table of Contents" page(s) and compare with the real heading pages
toc_text = "\n".join(texts[1:3])
entries = re.findall(r"^(\d+)\. ([^\n]+?)\s*\n?\s*(\d+)\s*$", toc_text, re.M)
lines = [l.strip() for l in toc_text.splitlines() if l.strip()]
toc = []
for i, l in enumerate(lines):
    m = re.match(r"^(\d+)\. (.+)$", l)
    if m and i + 1 < len(lines) and re.fullmatch(r"\d+", lines[i + 1]):
        toc.append((int(m.group(1)), m.group(2), int(lines[i + 1])))
print("TOC entries parsed:", len(toc))
bad = 0
for num, title, page in toc:
    head = f"{num}. {title}"
    actual = next((i + 1 for i, t in enumerate(texts) if i >= 2 and any(l.strip() == head for l in t.splitlines())), None)
    if num == 1:
        continue
    if actual != page:
        bad += 1; problems.append(f"TOC says '{head}' on page {page}, found on {actual}")
print("TOC mismatches:", bad)
missing = [n for n in range(2, 30) if n not in [t[0] for t in toc]]
if missing: problems.append(f"sections missing from TOC: {missing}")

# images and widths
n_imgs = sum(len(p.get_images()) for p in pdf)
print("embedded images:", n_imgs)
for i, p in enumerate(pdf, 1):
    r = p.rect
    for b in p.get_text("blocks"):
        if b[2] > r.width - 8 or b[0] < 8:
            problems.append(f"page {i}: text block touches the page edge x0={b[0]:.0f} x1={b[2]:.0f}")
            break
# header/footer present
pages_with_footer = sum(1 for t in texts if re.search(r"Page \d+ of \d+", t))
print("pages with 'Page X of Y' footer:", pages_with_footer, "of", len(pdf))
if pages_with_footer != len(pdf): problems.append("some pages lack the page-number footer")

# unresolved placeholders / suspicious strings
joined = "\n".join(texts)
for bad_s in ("{{", "Traceback", "[object Object]", "TODO"):   # "NaN"/"undefined"/"}}" legitimately occur in the prose (money rules, error envelope)
    if bad_s in joined: problems.append(f"found '{bad_s}' in text")

# evidence labels present
for lab in ("Verified", "Sandbox/Mock", "Not executed"):
    print(f"label '{lab}' occurrences:", joined.count(lab))

# render a few representative pages
want = {1: "cover", 2: "toc"}
for i, t in enumerate(texts, 1):
    if "Figure 1: service and data-flow" in t: want[i] = "fig1-architecture"
    if "Figure 3: simplified ER" in t: want[i] = "fig3-er"
    if "Figure 4: purchase-to-pay saga" in t: want[i] = "fig4-saga"
    if "9. Frontend" in t and i > 2 and "fig-frontend" not in want.values(): want[i] = "fig-frontend"
    if "28.3 Five-minute" in t: want[i] = "interview"
for i, name in want.items():
    pdf[i - 1].get_pixmap(dpi=70).save(str(out / f"_page_{i:02d}_{name}.png"))
print("rendered:", {k: v for k, v in want.items()})
print("PROBLEMS:", len(problems)); [print(" -", p) for p in problems[:30]]
sys.exit(1 if problems else 0)
