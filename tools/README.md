# 学习辅助脚本

## MarginNote → Obsidian

将本机 `.marginpkg` 包中的笔记导出为 Markdown 和 Obsidian Canvas：

```sh
python3 tools/export_marginpkg_to_obsidian.py /path/to/packages --output /path/to/export
```

仅使用 Python 标准库。脚本读取包内的 `.marginnotes` SQLite 数据库，导出笔记文字和节点关系；不解包附带的 PDF。不同 MarginNote 版本的数据库结构可能不同，当前按现有字段实现。

导出结果可能含有教材摘录、题面或个人笔记，需在本机查看后决定如何使用。默认公开目录白名单不会收录这些输出。

## 发布前检查

```sh
python3 tools/check_publish.py              # 检查已暂存内容
python3 tools/check_publish.py --tree HEAD  # 检查现有提交
```

检查文件清单、嵌套仓库、文件类型、大小及常见敏感内容；失败只报告类别和文件名，避免把敏感值再次输出。
