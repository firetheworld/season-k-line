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
├── output/                # 运行后生成的 Excel 报表存放目录（自动创建）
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
SLEEP_BETWEEN = 0.0         # 每只股票之间休眠秒数
```

---

## 常见问题

1. **接口被限流 / 报错**
   把 `SLEEP_BETWEEN` 调大为 `0.1` 或 `0.2`，或换个时间段再跑（建议收盘后运行）。
2. **`'Q' is deprecated` 警告**
   脚本会自动尝试新版的 `'QE'`，如出现告警可忽略。
3. **Excel 报表为空**
   说明当前没有股票同时满足 “MA30 连续向上 10 季” 的条件，可适当放宽 `TREND_QUARTERS`。
4. **无法导出 Excel**
   确认已安装 `openpyxl`（已在 `requirements.txt` 中）。

---

## 免责声明

本项目仅用于个人学习和数据分析，不构成任何投资建议。股市有风险，入市需谨慎。
