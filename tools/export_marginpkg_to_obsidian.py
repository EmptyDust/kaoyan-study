from pathlib import Path
import argparse
import zipfile, sqlite3, tempfile, json, html, re, shutil

def safe(s):
    s = (s or '未命名').strip()
    return re.sub(r'[\\/:*?"<>|]+', '_', s)[:100] or '未命名'

def clean_html(s):
    if not s: return ''
    s = re.sub(r'<br\s*/?>', '\n', s, flags=re.I)
    s = re.sub(r'<[^>]+>', '', s)
    return html.unescape(s).strip()

def parse_package(pkg):
    with zipfile.ZipFile(pkg) as z, tempfile.TemporaryDirectory() as td:
        dbs = [n for n in z.namelist() if n.endswith('.marginnotes')]
        if not dbs: return []
        db = Path(td) / 'data.sqlite'; db.write_bytes(z.read(dbs[0]))
        con = sqlite3.connect(db)
        topics = con.execute('SELECT ZTOPICID,ZTITLE FROM ZTOPIC').fetchall()
        result=[]
        for tid, title in topics:
            rows=con.execute('''SELECT ZNOTEID,ZNOTETITLE,ZNOTES_TEXT,ZMINDPOS,ZMINDLINKS,ZGROUPNOTEID,
                                ZHIGHLIGHT_TEXT,ZSTARTPAGE,ZENDPAGE FROM ZBOOKNOTE WHERE ZTOPICID=?''',(tid,)).fetchall()
            if not rows: continue
            byid={r[0]:r for r in rows if r[0]}
            result.append((title or '未命名主题', rows, byid))
        con.close()
        return result

def main():
    parser = argparse.ArgumentParser(description='Export local MarginNote packages to Markdown and Obsidian Canvas.')
    parser.add_argument('source', type=Path, help='Directory containing .marginpkg files')
    parser.add_argument('--output', type=Path, help='Output directory (default: source/obsidian_export)')
    args = parser.parse_args()
    ROOT = args.source.resolve()
    if not ROOT.is_dir():
        parser.error('source must be an existing directory')
    OUT = args.output.resolve() if args.output else ROOT / 'obsidian_export'
    OUT.mkdir(parents=True, exist_ok=True)
    index=[]; total=0
    for pkg in sorted(ROOT.rglob('*.marginpkg')):
        rel=pkg.relative_to(ROOT)
        pkg_dir=OUT / safe(pkg.stem)
        pkg_dir.mkdir(parents=True, exist_ok=True)
        topics=parse_package(pkg)
        if not topics: continue
        for ix,(title, rows, byid) in enumerate(topics,1):
            base=safe(title) if len(topics)==1 else f'{ix:02d}-{safe(title)}'
            md=pkg_dir/f'{base}.md'; canvas=pkg_dir/f'{base}.canvas'
            lines=[f'# {title}','',f'> 来源：`{rel}`','',f'节点数：{len(rows)}','']
            nodes=[]; edges=[]; raw=[]
            for i,r in enumerate(rows):
                nid,nt,body,pos,links,group,highlight,sp,ep=r
                nt=(nt or '').strip() or '未命名节点'
                body=clean_html(body) or clean_html(highlight)
                lines += [f'## {nt}']
                if body: lines += [body]
                if sp is not None: lines += [f'> PDF 页码：{sp}' + (f'-{ep}' if ep and ep!=sp else '')]
                lines += ['']
                x=y=None
                try: x,y=map(float,(pos or '').split(',')[:2])
                except Exception: pass
                raw.append((nid or f'n{i}', nt, body, x, y, i))
            # MarginNote uses a large document coordinate system. Normalize it
            # so Obsidian opens at a useful scale and nodes remain visible.
            placed=[r for r in raw if r[3] is not None and r[4] is not None]
            minx=min((r[3] for r in placed), default=0); miny=min((r[4] for r in placed), default=0)
            maxx=max((r[3] for r in placed), default=0); maxy=max((r[4] for r in placed), default=0)
            span=max(maxx-minx, maxy-miny, 1)
            scale=min(0.55, 12000/span)
            for nid,nt,body,x,y,i in raw:
                if x is None or y is None:
                    x=(maxx-minx)*scale + 600 + (i%8)*340; y=(i//8)*190
                else:
                    x=(x-minx)*scale; y=(y-miny)*scale
                node={'id':nid,'type':'text','text':f'## {nt}\n\n{body}', 'x':x,'y':y,'width':300,'height':max(120,100+len(body)//3)}
                nodes.append(node)
                if links:
                    ids=[v for v in links.split('|') if v in byid]
                    for j,target in enumerate(ids):
                        if nid and target and nid!=target:
                            edges.append({'id':f'e{i}-{j}','fromNode':nid,'toNode':target,'fromSide':'right','toSide':'left'})
            md.write_text('\n'.join(lines),encoding='utf-8')
            canvas.write_text(json.dumps({'nodes':nodes,'edges':edges},ensure_ascii=False,indent=2),encoding='utf-8')
            index.append(f'- [[{pkg_dir.name}/{md.stem}|{title}]] — [[{pkg_dir.name}/{canvas.stem}.canvas|Canvas]]（{len(rows)} 节点）')
            total += len(rows)
    (OUT/'README.md').write_text('# MarginNote 导出\n\n将此文件夹复制到 Obsidian vault 后，可打开 Markdown 和 `.canvas` 文件。\n\n'+'\n'.join(index)+f'\n\n总节点数：{total}\n',encoding='utf-8')
    print(f'packages={len(index)} nodes={total} output={OUT}')

if __name__=='__main__': main()
