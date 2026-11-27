# 本地考研练习台

使用 Python 标准库提供本机作答页面，支持公式渲染、选择与文字作答、图片上传、交卷后核对、恢复答卷、计时以及标记不熟练题目。

## 启动

需要 Python 3.10 或更新版本，无需安装 Python 第三方依赖：

```sh
python3 kaoyan-exam/server.py
```

打开 <http://127.0.0.1:8765/>。服务仅监听本机。可通过 `KAOYAN_EXAM_PORT` 环境变量指定其他端口。

## 准备本机资料

公开版本提供程序与题目格式，题库初始为空。自行编写或准备有权使用的题目，将 JSON 文件放入 `kaoyan-exam/bank/`；一个文件可以是单题对象或题目对象数组。格式见 [question.schema.json](question.schema.json)。修改后刷新页面即可加载。

题目以 `id` 关联答卷，`exam` 保存科目与分组，`prompt.blocks` 描述 Markdown、选项或图片等题面内容，`answer` 与 `rubric` 描述交卷后的参考内容与评分项。导入时保持题目 ID 唯一。

来源索引可选，保存在本机 `sources.json`，其顶层为分组数组，每组含 `group` 与 `items` 字段。缺少该文件时接口返回空数组。

本机已有资料的原路径保持兼容：首页“本地资料”页面会在检测到旧版资料目录时显示入口。公开版本不提供原卷下载，也不提供完整题库或自动下载脚本。

## 文件说明

| 路径 | 用途 | 是否公开 |
| --- | --- | --- |
| `server.py`、`public/` 中的前端源码 | 练习台程序 | 是 |
| `public/vendor/` | 本地公式与 Markdown 渲染依赖，含许可证 | 是 |
| `question.schema.json`、通用 `tests/` | 题目格式与功能验证 | 是 |
| `bank/`、`resources/`、`papers/`、`public/assets/` | 本机题库、试卷、题面图片与生成文件 | 否 |
| `sessions/`、`study-state.json` | 作答图片、答卷、计时与标记状态 | 否 |
| `sources.json`、`scripts/` | 本机来源清单和资料导入、试卷构建脚本 | 否 |

服务启动时自动创建 `bank/` 与 `sessions/`。个人数据均保存在本机，升级源码前应自行备份。通用测试使用临时目录和合成数据，公开仓库可以独立运行；本机依赖真实资料的导入校验未收录。

## 验证

```sh
python3 -m unittest discover -s kaoyan-exam/tests -v
```

图片上传与删除、会话恢复、撤回交卷、计时与标记、原卷与题面图片路由的访问边界均有通用测试。
