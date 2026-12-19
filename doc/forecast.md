# A3 安检看板推理

本版使用 GateMate A3 训练的费城机场 PHL 普通安检看板模型。预测目标是未来看板上的分钟数。白云 T2 演示只借用两组历史情景之间的预测差值。看板读数不能代表某位旅客的实际通行时间，模型尚未在白云机场校准。

## 输入及结果

模型由两组各 500 棵 LightGBM 分位数树构成，保留原始双精度分支阈值、叶节点权重和分档 P90 校准项。模型输入包含站点、当地目标时刻、星期、提前量、七次历史看板值、三个变化量、两个滚动均值和半小时极差。实际推理使用最新到最早的七次读数，时间间隔五分钟。运行文件不包含未来看板真值或预测结果表。

演示从留出集中刻意挑选对比明显的例子。两次均是 PHL B 站的 20 分钟前瞻，时刻按费城当地时间。P50 和 P90 先各自按秒取整。取 P50 与常规样本 P50 的差，供行程引擎叠加到安检耗时。P90 仅用于展示较高分位数。

| 情景 | 历史决策时刻 | 输入看板分钟值 | P50 | P90 | 安检变化 |
| --- | --- | --- | ---: | ---: | ---: |
| 常规 | 2026-12-03 14:35 | 7、8、9、11、12、9、9 | 420 秒 | 586 秒 | 0 秒 |
| 繁忙 | 2026-11-06 12:20 | 13、10、10、8、8、8、9 | 718 秒 | 992 秒 | +298 秒 |

## 复测

[后端推理](../backend/navigation/forecast.py)与[浏览器推理](../frontend/src/decision/forecast.ts)分别解码同一份[本地模型](../frontend/src/decision/phl-board.json)。双端运行时均无需网络或 LightGBM 依赖。Python 模块和浏览器脚本对原留出集 94,608 行逐一计算，P50 和 P90 秒数相对原 A3 预测文件的最大绝对差均为 0。该指标只衡量移植一致性，预测误差须另与真实公布值比较。示例中繁忙样本未来真实看板为 9 分钟，P50 高估约 3 分钟。

在项目根目录可用以下命令测试内置样本。前端测试使用项目已有的 esbuild。

```sh
python -m unittest discover -s tests -p test_forecast.py -v
(cd frontend && node tests/forecast.test.mjs)
```

全量复测另需原始 A3 实验目录，下面假定它与当前项目并列。完整测试数据不随演示包重复分发。

```sh
python tools/export_forecast.py ../A3_wait --audit
(cd frontend && node tests/forecast.test.mjs ../../A3_wait/results/test_predictions.csv.gz)
```

如需单独检查模型导出是否一致，可使用 `--check`。不带选项运行导出器会重写应用内置模型，需要重新构建前端才能使 HTML 同步。

## 来源及授权

原始数据由 Henry Williams 于 2026 年发布，见 [US Airport Security & Immigration Wait Times](https://huggingface.co/datasets/digitalhen/us-airport-wait-times) 及[所用 PHL 分区](https://huggingface.co/datasets/digitalhen/us-airport-wait-times/resolve/09f2ef73937ff68b559a283226c69efebb0422ab/data/waits_raw/airport=PHL/waits_raw_0.parquet)，采用 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)。GateMate 项目筛选、重采样并训练模型，应用端压缩原模型并提取两个历史看板窗口。分享时请保留署名、许可链接和所做修改的说明。数据发布者和机场未为本演示背书。

原 A3 的 `models/board.json` SHA-256 为 `84e2462e9bcf2fd2d64921e164ce76e1bb9b2e9cec9f4a2a93d9db390b4d505e`。
