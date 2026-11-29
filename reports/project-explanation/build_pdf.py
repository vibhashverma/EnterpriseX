"""Builds the explanation document.
  1. concatenates parts/*.md and resolves {{placeholders}} from the real evidence files (nothing typed by hand)
  2. writes the editable Markdown source
  3. converts to HTML, renders to PDF with Chromium (header/footer/page numbers), computes TOC page numbers, renders again
Usage: python build_pdf.py
"""
import datetime
import html
import json
import re
import subprocess
import sys
from pathlib import Path

import markdown

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
NAME = "EnterpriseX_Complete_Project_Explanation"


def read(p):
    f = ROOT / p
    return f.read_text(encoding="utf-8") if f.exists() else ""


def first(rx, s, default="?"):
    m = re.search(rx, s)
    return m.group(1) if m else default


def video_duration():
    mp4 = ROOT / "videos/final-demo/EnterpriseX_Project_Demo.mp4"
    if not mp4.exists():
        return "recording not available"
    import imageio_ffmpeg
    out = subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), "-hide_banner", "-i", str(mp4)], capture_output=True, text=True).stderr
    m = re.search(r"Duration: (\d+):(\d+):(\d+)", out)
    if not m:
        return "duration unknown"
    h, mi, s = map(int, m.groups())
    return f"{h * 60 + mi} min {s:02d} s"


def counts():
    api = int(first(r"Tests\s+(\d+) passed", read("evidence/assessment-02-backend/full-test-run.txt"), "0"))
    py = int(first(r"(\d+) passed", read("evidence/assessment-06-reporting/pytest-results.txt"), "0"))
    web = int(first(r"Tests\s+(\d+) passed", read("evidence/assessment-01-frontend/vitest-output.txt"), "0"))
    e2e = len(re.findall(r"^passed", read("evidence/assessment-12-e2e/playwright-e2e-results.txt"), re.M))
    return api, py, web, e2e


def posting_table():
    md = read("docs/api/STATE_MACHINES_AND_POSTING.md")
    i = md.index("## Posting rules")
    return "\n".join(l for l in md[i:].splitlines() if l.startswith("|"))


def state_machines():
    md = read("docs/api/STATE_MACHINES_AND_POSTING.md")
    out = ["## 17.1 Document state machines (generated)\n"]
    for block in re.split(r"\n(?=## )", md):
        if not block.startswith("## ") or block.startswith("## Posting"):
            continue
        title = block.splitlines()[0][3:]
        rows = [l for l in block.splitlines() if l.startswith("|")]
        out.append(f"**{title}**\n\n" + "\n".join(rows) + "\n")
    return "\n".join(out)


def build_markdown():
    api, py, web, e2e = counts()
    openapi = json.loads(read("docs/api/openapi.json"))
    routes = sum(len(v) for v in openapi["paths"].values())
    commits = subprocess.run(["git", "rev-list", "--count", "HEAD"], cwd=ROOT, capture_output=True, text=True).stdout.strip()
    repl = {
        "DATE": datetime.date.today().isoformat(), "ROUTES": str(routes), "MIGRATIONS": str(len(list((ROOT / "database/migrations").glob("*.sql")))),
        "COMMITS": commits, "API_TESTS": f"{api} passed", "PY_TESTS": f"{py} passed", "WEB_TESTS": f"{web} passed", "E2E_TESTS": f"{e2e} passed",
        "TESTS_TOTAL": str(api + py + web + e2e), "VIDEO_DURATION": video_duration(), "POSTING_TABLE": posting_table(), "STATE_MACHINES": state_machines(),
    }
    text = "\n\n".join((HERE / "parts" / f"part{i}.md").read_text(encoding="utf-8") for i in (1, 2, 3))
    for k, v in repl.items():
        text = text.replace("{{" + k + "}}", v)
    left = re.findall(r"\{\{[A-Z_]+\}\}", text)
    assert not left, f"unresolved placeholders: {left}"
    return text, repl


CSS = """
@page { size: A4; margin: 18mm 15mm 20mm 15mm; }
* { box-sizing: border-box; }
body { font-family: 'Segoe UI', Calibri, Arial, sans-serif; font-size: 10.2pt; line-height: 1.45; color: #0f172a; }
h1 { font-size: 20pt; color: #1e3a8a; border-bottom: 2px solid #2563eb; padding-bottom: 4px; margin: 0 0 10px; break-before: page; break-after: avoid; }
h2 { font-size: 14pt; color: #1d4ed8; margin: 16px 0 6px; break-after: avoid; }
h3 { font-size: 11.5pt; margin: 12px 0 4px; break-after: avoid; }
p, li { orphans: 3; widows: 3; }
code { font-family: Consolas, 'Courier New', monospace; font-size: 9pt; background: #f1f5f9; padding: 0 3px; border-radius: 3px; }
pre { background: #0f172a; color: #e2e8f0; padding: 10px 12px; border-radius: 6px; font-size: 8.6pt; line-height: 1.35; white-space: pre-wrap; word-break: break-word; break-inside: avoid; }
pre code { background: none; color: inherit; padding: 0; font-size: inherit; }
table { border-collapse: collapse; width: 100%; margin: 8px 0 12px; font-size: 9pt; break-inside: auto; }
tr { break-inside: avoid; }
th { background: #1e3a8a; color: #fff; text-align: left; padding: 5px 7px; }
td { border: 1px solid #cbd5e1; padding: 4px 7px; vertical-align: top; }
tbody tr:nth-child(even) td { background: #f8fafc; }
.tag { display: inline-block; font-size: 7.6pt; font-weight: 700; padding: 0 6px; border-radius: 9px; white-space: nowrap; }
.tag.v { background: #dcfce7; color: #166534; } .tag.m { background: #fef3c7; color: #92400e; } .tag.n { background: #fee2e2; color: #991b1b; }
.pagebreak { break-after: page; }
.cover { height: 250mm; display: flex; align-items: center; }
.cover-inner { width: 100%; border-left: 10px solid #2563eb; padding: 12px 0 12px 22px; }
.kicker { color: #2563eb; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; font-size: 10pt; margin: 0 0 8px; }
.cover-title { font-size: 54pt; margin: 0; color: #1e3a8a; border: 0; break-before: avoid; line-height: 1.05; }
.cover-sub { font-size: 20pt; margin: 6px 0 16px; color: #334155; }
.cover-desc { font-size: 11.5pt; color: #475569; max-width: 150mm; }
.cover-table { margin-top: 18px; } .cover-table th { width: 32mm; background: #eff6ff; color: #1e3a8a; } .cover-table td { background: #fff !important; }
.legend { margin-top: 18px; font-size: 9pt; color: #334155; }
.toc { break-before: page; } .toc h1 { break-before: avoid; }
.toc ol { list-style: none; padding: 0; margin: 0; } .toc li { display: flex; align-items: baseline; padding: 2.5px 0; font-size: 10.5pt; }
.toc .dots { flex: 1; border-bottom: 1px dotted #94a3b8; margin: 0 6px; transform: translateY(-3px); } .toc a { color: #0f172a; text-decoration: none; }
.diagram { break-inside: avoid; margin: 10px 0 14px; border: 1px solid #e2e8f0; border-radius: 8px; padding: 8px; background: #fff; }
.diagram svg { width: 100%; height: auto; display: block; } .caption { text-align: center; font-size: 8.6pt; color: #475569; margin: 4px 0 0; }
.shots { display: flex; flex-wrap: wrap; gap: 8px; margin: 8px 0 12px; }
figure { margin: 0; flex: 1 1 45%; break-inside: avoid; border: 1px solid #cbd5e1; border-radius: 6px; padding: 4px; background: #fff; }
figure img { width: 100%; height: auto; display: block; } figcaption { font-size: 8.4pt; color: #475569; text-align: center; padding-top: 3px; }
.shots figure:only-child, .shots figure:nth-child(3):last-child { flex-basis: 70%; }
"""


def html_doc(md_text, toc_pages=None):
    body = markdown.markdown(md_text, extensions=["tables", "fenced_code", "sane_lists"], output_format="html5")
    heads = []

    def add_id(m):
        title = re.sub(r"<[^>]+>", "", m.group(1)); hid = f"s{len(heads) + 1}"; heads.append((hid, html.unescape(title)))
        return f'<h1 id="{hid}">{m.group(1)}</h1>'
    body = re.sub(r"<h1>(.*?)</h1>", add_id, body)
    toc_items = [("cover", "1. Cover Page")] + heads
    li = "".join(f'<li><a href="#{i}">{html.escape(t)}</a><span class="dots"></span><span>{(toc_pages or {}).get(t, "")}</span></li>' for i, t in toc_items)
    toc = f'<nav class="toc"><h1>Table of Contents</h1><ol>{li}</ol></nav>'
    # put the TOC right after the cover (the cover is the first <section>)
    body = body.replace("</section>", "</section>" + toc, 1)
    return f'<!doctype html><html lang="en"><head><meta charset="utf-8"><title>EnterpriseX: Complete Project Explanation</title><style>{CSS}</style></head><body>{body}</body></html>', heads


def render(html_path, pdf_path):
    subprocess.run(["node", str(HERE / "render_pdf.mjs"), str(html_path), str(pdf_path)], check=True, cwd=ROOT / "apps/web")


def page_of_headings(pdf_path, heads):
    import fitz
    doc = fitz.open(str(pdf_path)); pages = {}
    texts = [doc[i].get_text() for i in range(len(doc))]
    for _id, title in heads:
        for i, t in enumerate(texts):
            if i >= 2 and title.split(". ", 1)[-1][:40] in t and any(l.strip() == title.strip() for l in t.splitlines()):
                pages[title] = i + 1; break
    doc.close()
    return pages


def main():
    text, repl = build_markdown()
    (HERE / f"{NAME}.md").write_text(text, encoding="utf-8")
    h1, heads = html_doc(text)
    html_path = HERE / "_build.html"; pdf_path = HERE / f"{NAME}.pdf"
    html_path.write_text(h1, encoding="utf-8"); render(html_path, pdf_path)
    pages = page_of_headings(pdf_path, heads); pages["1. Cover Page"] = 1
    h2, _ = html_doc(text, pages)
    html_path.write_text(h2, encoding="utf-8"); render(html_path, pdf_path)
    print("sections with page numbers:", len(pages), "| tests total:", repl["TESTS_TOTAL"], "| routes:", repl["ROUTES"], "| video:", repl["VIDEO_DURATION"])


if __name__ == "__main__":
    sys.exit(main())
