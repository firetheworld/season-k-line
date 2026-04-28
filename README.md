# Season K-Line（A 股季线形态选股）

基于季度 K 线视角，使用 **AkShare + Pandas** 筛选 A 股长期向上的股票。

核心逻辑：

- 把日线合成为**季线**（每季度收盘价）
- 计算 **30 季均线（MA30）** 作为长期生命线
- 要求 MA30 **至少连续 10 个季度向上**
- 根据当前股价相对 MA30 的偏离度划分形态：买入区 / 关注区 / 持股 / 形态走坏
- 附带 PE 当前值及历史百分位，辅助判断估值水平

详细思路见 [`docs/gemini 思路.md`](docs/gemini%20思路.md)。

---

## 目录结构

```text
season-k-line/
├── docs/                  # 思路文档
├── cache/                 # 本地缓存（股票名单 + 每只股票日线，自动创建）
├── output/                # 运行后生成的 Excel 报表存放目录（自动创建）
├── logs/                  # 定时任务日志目录（自动创建）
├── scripts/
│   └── run.sh             # 定时任务包装脚本（被 cron 调用）
├── src/
│   └── main.py            # 主脚本
├── requirements.txt       # Python 依赖
└── README.md
```

---

## 环境要求

- Python **3.9+**（推荐 3.10 / 3.11）
- 网络可访问东方财富 / 乐咕等数据接口

> Python 项目**强烈建议使用虚拟环境**安装依赖，避免污染全局环境、避免不同项目互相冲突。下文 **方式 A（uv）** 与 **方式 B（venv + pip）** 任选其一。

---

## 安装依赖

### 方式 A：使用 uv（推荐）

[uv](https://github.com/astral-sh/uv) 是 Astral 团队（`ruff` 作者）出品的现代 Python 包/项目管理器，用 Rust 实现，比 `pip` 快 10~100 倍，且能一并管理 Python 解释器、虚拟环境与依赖锁定，是当前 Python 生态的最佳实践之一。

```bash
# 1. 在项目根目录创建虚拟环境（默认放到 .venv，自动选择合适的 Python）
uv venv

# 2. 激活虚拟环境
source .venv/bin/activate          # macOS / Linux
# .venv\Scripts\activate           # Windows PowerShell

# 3. 安装依赖
uv pip install -r requirements.txt
```

或者**完全免激活**，让 uv 替你在虚拟环境中执行：

```bash
uv venv
uv pip install -r requirements.txt
uv run python src/main.py
```

如需走国内镜像：

```bash
uv pip install -r requirements.txt --index-url https://pypi.tuna.tsinghua.edu.cn/simple
```

### 方式 B：使用 venv + pip（传统方式）

```bash
# 1. 创建并激活虚拟环境
python3 -m venv .venv
source .venv/bin/activate          # macOS / Linux
# .venv\Scripts\activate           # Windows PowerShell

# 2. 安装依赖
pip install -r requirements.txt
```

国内镜像：

```bash
pip install -r requirements.txt -i https://pypi.tuna.tsinghua.edu.cn/simple
```

---

## 运行脚本

在项目根目录下执行：

```bash
python src/main.py
```

uv 用户也可使用：

```bash
uv run python src/main.py
```

运行结束后，会在项目根目录的 **`output/`** 文件夹（自动创建）下生成形如 `A股季线形态分析_YYYYMMDD.xlsx` 的报表文件。

> 全市场约 5000+ 只股票，单线程跑下来时间较长。如需快速验证，请在 `src/main.py` 顶部把 `LIMIT = None` 改为 `LIMIT = 100` 等。

---

## 报表字段说明

| 字段 | 含义 |
| :--- | :--- |
| 代码 / 名称 | 股票代码与简称 |
| 当前价 | 最新季度收盘价 |
| 30季均线 | 当前 MA30 数值 |
| 偏离度(%) | (当前价 − MA30) / MA30 × 100% |
| 形态状态 | 见下表 |
| 当前PE | 最新 PE（来自 `stock_a_indicator_lg`） |
| PE历史分位(%) | 当前 PE 在 2015 年至今的历史百分位 |
| 备注 | MA30 连续向上的季度数 |

### 形态状态判定

| 状态 | 判定逻辑 | 含义 |
| :--- | :--- | :--- |
| **买入区** | `0 ≤ 偏离度 ≤ 5%` | 股价回踩到 MA30 附近，获得长期支撑 |
| **关注区** | `5% < 偏离度 ≤ 15%` | 股价向均线靠拢，可开始研究基本面 |
| **持股/高位** | `偏离度 > 15%` | 趋势中持有，性价比一般 |
| **形态走坏** | `股价 < MA30` | 跌破长期生命线，警惕基本面反转 |

---

## 参数调整

打开 `src/main.py`，顶部有可配置参数：

```python
START_DATE = "20150101"     # 历史数据起始日
MIN_DAILY_BARS = 600        # 最少日线数据量
MIN_QUARTER_BARS = 40       # 最少季线数据量
MA_WINDOW = 30              # 季均线窗口
TREND_QUARTERS = 10         # 要求 MA30 连续向上的季度数
LIMIT = None                # 限制扫描数量；None = 全市场
SLEEP_BETWEEN = 0.0         # 每只股票之间休眠秒数（仅对 cache miss 生效）

USE_CACHE = True            # 是否启用本地缓存
CACHE_TTL_DAYS = 365        # 缓存有效期（天），到期后自动重拉
```

---

## 本地缓存（每年自动刷新一次）

为了不每次运行都重新爬全 A 股数据，脚本带了一套基于 **pickle** 的本地文件缓存：

- **缓存内容**
  - `cache/stock_list.pkl`：全 A 股代码 + 名称
  - `cache/daily/{code}.pkl`：每只股票一份从 `START_DATE` 起的前复权日线
- **新鲜度判定**：根据**文件 mtime**，距今 `< CACHE_TTL_DAYS` 视为新鲜，直接读取
- **过期策略**：超过 `CACHE_TTL_DAYS`（默认 **365 天**）后下次访问会自动重拉并覆盖
- **失败回退**：缓存损坏（pickle 反序列化失败）时，自动落到网络源重拉
- **网络节流**：`SLEEP_BETWEEN` 仅对 cache miss 生效，cache hit 不再 sleep

### 性能差异（实测 LIMIT=20）

| 场景 | 耗时 | 缓存命中 |
| :--- | :--- | :--- |
| 冷启动（首次） | ~18 s | 0/20 |
| 二次运行 | **~0.1 s** | 20/20 |

冷启动后全 A 股 5500+ 只总缓存约 300 MB（每只 ~50 KB）。

### 强制刷新缓存

任意以下方式即可：

```bash
# 1. 删除整个缓存目录，下次运行重新拉
rm -rf cache/

# 2. 或者只删某只股票
rm cache/daily/600030.pkl

# 3. 或者临时关闭缓存（在 src/main.py 顶部把 USE_CACHE 改成 False）
```

### 调整刷新频率

修改 `src/main.py` 顶部 `CACHE_TTL_DAYS`：

| 场景 | 推荐值 |
| :--- | :--- |
| 季线分析（默认） | `365`（每年） |
| 跟踪到最新季度 | `90`（每季度） |
| 实时跟踪 | `1`（每天） |

---

## 定时调度（每周一至周五 20:00 自动执行）

仓库已附带包装脚本 `scripts/run.sh`，它会：

1. `cd` 到项目根目录
2. 优先使用项目内 `.venv/bin/python` 执行 `src/main.py`
3. 自动创建 `logs/` 目录，把每次运行的输出落到 `logs/run_YYYYMMDD_HHMMSS.log`

### 1. 确保脚本可执行

```bash
chmod +x scripts/run.sh
# 手动跑一次验证（结果会写到 logs/）
./scripts/run.sh && tail -n 20 logs/run_*.log | tail -n 20
```

### 2. 编辑 crontab

执行：

```bash
crontab -e
```

在打开的 cron 配置中加入下面这一行（**把路径换成本机仓库的绝对路径**）：

```cron
0 20 * * 1-5 /Users/zheng/Documents/GitHub/season-k-line/scripts/run.sh
```

字段含义：

| 字段 | 值 | 含义 |
| :--- | :--- | :--- |
| 分 | `0` | 第 0 分钟 |
| 时 | `20` | 20 时 |
| 日 | `*` | 任意日 |
| 月 | `*` | 任意月 |
| 周 | `1-5` | 周一至周五 |

保存退出后，可用以下命令确认：

```bash
crontab -l            # 查看当前用户的 cron 任务
```

### 3. 验证日志

每次到点跑完，可以查看最近一次日志：

```bash
ls -lt logs/ | head      # 最新生成的日志在最上面
tail -f logs/run_*.log   # 实时追看
```

### 4. macOS 注意事项

- macOS 默认 cron 在系统**休眠**期间不会执行；如果需要 Mac 睡眠唤醒后补跑，请改用 launchd（可单独告知，我再补一份 plist）。
- 首次运行 cron 可能弹出「终端 / cron 想要访问磁盘文件」的权限提示，需要在 **系统设置 → 隐私与安全性 → 完全磁盘访问** 中给 `cron`（路径 `/usr/sbin/cron`）勾选授权。
- cron 的环境变量极简，因此 `run.sh` 内部用的都是绝对路径；如果你把仓库换了路径，记得同步更新 crontab 中的路径。

### 5. 取消调度

```bash
crontab -e            # 编辑后删掉这一行保存
# 或者一键清空（慎用！会删除所有 cron 任务）
# crontab -r
```

---

## 常见问题

1. **接口被限流 / 报错**
   日线获取已使用**多源回退**（新浪 → 腾讯 → 东方财富），新浪/腾讯都失败的概率极低。如仍报错，可把 `SLEEP_BETWEEN` 调大到 `0.5`/`1.0`，或换网络环境（关代理）再跑。
2. **`'Q' is deprecated` 警告**
   脚本会自动尝试新版的 `'QE'`，如出现告警可忽略。
3. **Excel 报表为空**
   说明当前没有股票同时满足 "MA30 连续向上 10 季" 的条件，可适当放宽 `TREND_QUARTERS`。
4. **无法导出 Excel**
   确认已安装 `openpyxl`（已在 `requirements.txt` 中）。
5. **PE / PE 历史分位列全为空**
   akshare **1.18.x 起已移除** `stock_a_indicator_lg` 个股 PE 历史接口。脚本用 `getattr` 兼容了老版本：
   - 若你的 akshare 是 `1.12.x` 等旧版，PE 会正常填充
   - 若是 `1.18.x+`，PE 列保持 NaN，不影响主流程（MA30 形态判断仍准确）
6. **代码列前导 0 丢失（如 `000333` 显示成 `333`）**
   Excel 默认把纯数字字符串识别成数字。打开报表后，把 "代码" 列单元格格式改为「文本」，或在公式栏前加 `'`，即可保留前导 0。
7. **数据源说明（非问题，仅参考）**
   脚本目前调用的 akshare 接口及上游源站：
   - `stock_info_a_code_name`：上交所 + 深交所静态数据（稳定）
   - `stock_zh_a_daily`：新浪（首选）
   - `stock_zh_a_hist_tx`：腾讯（备用）
   - `stock_zh_a_hist`：东方财富 push2（兜底，反爬较严）

---

## 免责声明

本项目仅用于个人学习和数据分析，不构成任何投资建议。股市有风险，入市需谨慎。
